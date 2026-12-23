/**
 * 顶栏工具栏与右键菜单共享的统一编辑器命令注册表。
 *
 * - 统一消费 `shared/palette.ts` 语义调色板；
 * - 颜色/高亮命令直接作用于当前选区（不再覆盖选区为占位文字），
 *   序列化为 `{{Color|id|文字}}` / `{{Hilite|id|文字}}`；
 * - 图片上传走 `/api/assets`，不再使用 base64 塞进 Markdown；
 * - 剪贴板操作统一走 Clipboard API，彻底移除 `document.execCommand`。
 */

import type { Editor } from "@tiptap/core";
import {
  UNDERLINE_STYLES,
  findHighlightColor,
  findTextColor,
  type UnderlineStyleId,
} from "@shared/palette";
import { applyMarkToInlineNodes } from "@/Editor/extensions/highlight-ext";
import { getSelectedRubyNode } from "@/Editor/extensions/ruby";
import { getHighlighterColor, setHighlighterColor } from "@/Editor/highlighter";
import { findLinkRangeAt } from "@/Editor/link-source";
import type { WebSourceHandle } from "../web-source-editor";
import { notesApi } from "../api/notesApi";

export type EditorMode = "wysiwym" | "source";

/** 切换即时/源码模式时用于对齐光标与视口位置的锚点快照 */
export interface ModeSyncAnchor {
  /** 光标对应的 Markdown 源码字符偏移 */
  mdCursor: number;
  /** 视口顶部可见文本对应的 Markdown 源码字符偏移 */
  mdTop: number;
  /** 光标若在当前视口内，距滚动容器顶部的像素偏移；否则为 null */
  cursorViewportY: number | null;
  /** 兜底相对滚动比例 (0..1) */
  scrollRatio: number;
}

export interface CommandContext {
  mode: EditorMode;
  getEditor: () => Editor | null;
  getSource: () => WebSourceHandle | null;
  onToast?: (text: string, type?: "success" | "info" | "danger") => void;
}

export type InlineFormatKind = "bold" | "italic" | "strike" | "code";
export type BlockFormatKind =
  | "heading"
  | "paragraph"
  | "bullet"
  | "ordered"
  | "task"
  | "quote"
  | "codeblock"
  | "table"
  | "hr";

export function selectionHasMark(
  editor: Editor,
  name: string,
  attrs?: Record<string, any>,
): boolean {
  const { from, to, empty } = editor.state.selection;
  const type = editor.state.schema.marks[name];
  if (!type) return false;
  const matchesMark = (m: any): boolean => {
    if (m.type !== type) return false;
    if (!attrs) return true;
    return Object.entries(attrs).every(([k, v]) => m.attrs?.[k] === v);
  };
  if (empty) {
    if (attrs ? editor.isActive(name, attrs) : editor.isActive(name)) return true;
    const $from = editor.state.selection.$from;
    if ($from.parent.type.name === "ruby") {
      return $from.parent.marks.some(matchesMark);
    }
    return false;
  }
  let found = false;
  let all = true;
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (!node.isInline) return true;
    if (node.isText) {
      found = true;
      if (!node.marks.some(matchesMark)) {
        all = false;
      }
      return false;
    }
    if (node.type.name === "ruby") {
      found = true;
      if (!node.marks.some(matchesMark)) {
        all = false;
      }
      return false;
    }
    return false;
  });
  return found && all;
}

export function runInlineFormat(ctx: CommandContext, kind: InlineFormatKind): void {
  if (ctx.mode === "source") {
    const map: Record<InlineFormatKind, [string, string, string]> = {
      bold: ["**", "**", "粗体文字"],
      italic: ["*", "*", "斜体文字"],
      strike: ["~~", "~~", "删除文字"],
      code: ["`", "`", "code"],
    };
    const [pre, suf, ph] = map[kind];
    ctx.getSource()?.wrap(pre, suf, ph);
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  if (kind === "code") {
    ed.chain().focus().toggleCode().run();
    return;
  }
  const apply = ed.state.selection.empty ? !ed.isActive(kind) : !selectionHasMark(ed, kind);
  const chain = ed.chain().focus();
  if (kind === "bold") (apply ? chain.setBold() : chain.unsetBold()).run();
  else if (kind === "italic") (apply ? chain.setItalic() : chain.unsetItalic()).run();
  else (apply ? chain.setStrike() : chain.unsetStrike()).run();
  applyMarkToInlineNodes(ed, kind, apply ? {} : null);
}

export function runInsertTable(_ctx: CommandContext): void {
  window.dispatchEvent(
    new CustomEvent("table-dialog-open", {
      detail: { rows: 3, cols: 3, withHeaderRow: true },
    }),
  );
}

export function runBlockFormat(ctx: CommandContext, kind: BlockFormatKind, level?: number): void {
  if (kind === "table") {
    runInsertTable(ctx);
    return;
  }
  if (ctx.mode === "source") {
    const map: Record<Exclude<BlockFormatKind, "table">, string> = {
      heading: "#".repeat(level || 2) + " ",
      paragraph: "",
      bullet: "- ",
      ordered: "1. ",
      task: "- [ ] ",
      quote: "> ",
      codeblock: "```ts\n\n```",
      hr: "\n---\n",
    };
    const snippet = map[kind];
    if (snippet) ctx.getSource()?.insert(snippet);
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  const chain = ed.chain().focus();
  switch (kind) {
    case "heading":
      chain.toggleHeading({ level: (level || 2) as 1 | 2 | 3 | 4 | 5 | 6 }).run();
      break;
    case "paragraph":
      chain.setParagraph().run();
      break;
    case "bullet":
      chain.toggleBulletList().run();
      break;
    case "ordered":
      chain.toggleOrderedList().run();
      break;
    case "task":
      chain.toggleTaskList().run();
      break;
    case "quote":
      chain.toggleBlockquote().run();
      break;
    case "codeblock":
      chain.toggleCodeBlock().run();
      break;
    case "hr":
      chain.setHorizontalRule().run();
      break;
  }
}

/** 对当前选区设置文字颜色（语义调色板，不覆盖选中文本） */
export function runTextColor(ctx: CommandContext, idOrColor: string): void {
  const entry = findTextColor(idOrColor);
  const color = entry?.color ?? idOrColor;
  const semanticId = entry?.id ?? idOrColor;

  if (ctx.mode === "source") {
    ctx.getSource()?.wrap(`{{Color|${semanticId}|`, "}}", "文字");
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  ed.chain().focus().setTextColor(color).run();
  applyMarkToInlineNodes(ed, "textColor", { color });
}

export function clearTextColor(ctx: CommandContext): void {
  if (ctx.mode !== "wysiwym") return;
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  ed.chain().focus().unsetTextColor().run();
  applyMarkToInlineNodes(ed, "textColor", null);
}

/** 对当前选区设置高亮底色（语义调色板，不覆盖选中文本） */
export function runHighlightColor(ctx: CommandContext, idOrColor: string): void {
  const entry = findHighlightColor(idOrColor);
  const color = entry?.color ?? idOrColor;
  const semanticId = entry?.id ?? idOrColor;
  setHighlighterColor(color);

  if (ctx.mode === "source") {
    ctx.getSource()?.wrap(`{{Hilite|${semanticId}|`, "}}", "文字");
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  ed.chain().focus().setHighlight({ color }).run();
  applyMarkToInlineNodes(ed, "highlight", { color });
}

export function toggleCurrentHighlight(ctx: CommandContext): void {
  const c = getHighlighterColor();
  if (ctx.mode === "source") {
    runHighlightColor(ctx, c);
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  const removing = selectionHasMark(ed, "highlight", { color: c });
  if (removing) {
    ed.chain().focus().unsetHighlight().run();
    applyMarkToInlineNodes(ed, "highlight", null);
  } else {
    ed.chain().focus().setHighlight({ color: c }).run();
    applyMarkToInlineNodes(ed, "highlight", { color: c });
  }
}

export function clearHighlight(ctx: CommandContext): void {
  if (ctx.mode !== "wysiwym") return;
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  ed.chain().focus().unsetHighlight().run();
  applyMarkToInlineNodes(ed, "highlight", null);
}

export function runUnderline(ctx: CommandContext, style: UnderlineStyleId): void {
  const option = UNDERLINE_STYLES.find((u) => u.id === style) ?? UNDERLINE_STYLES[0];
  if (ctx.mode === "source") {
    ctx.getSource()?.wrap(`{{${option.templateName}|||`, "}}", "文字");
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  window.dispatchEvent(new CustomEvent("underline-style-changed", { detail: { style } }));
  if (selectionHasMark(ed, "underline", { style })) {
    ed.chain().focus().unsetMark("underline").run();
    applyMarkToInlineNodes(ed, "underline", null);
  } else {
    const attrs = { style, color: null, width: null };
    ed.chain().focus().setMark("underline", attrs).run();
    applyMarkToInlineNodes(ed, "underline", attrs);
  }
}

export function clearUnderline(ctx: CommandContext): void {
  if (ctx.mode !== "wysiwym") return;
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  ed.chain().focus().unsetMark("underline").run();
  applyMarkToInlineNodes(ed, "underline", null);
}

export function runInsertRuby(ctx: CommandContext): void {
  if (ctx.mode === "source") {
    const sel = ctx.getSource()?.getSelection() ?? { from: 0, to: 0, text: "" };
    window.dispatchEvent(
      new CustomEvent("ruby-dialog-open", {
        detail: {
          base: sel.text.trim(),
          rt: "",
          pos: null,
          selection: { from: sel.from, to: sel.to },
        },
      }),
    );
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  const { from, to } = ed.state.selection;
  const selectedRuby = getSelectedRubyNode(ed.state);
  if (selectedRuby) {
    window.dispatchEvent(
      new CustomEvent("ruby-dialog-open", {
        detail: {
          base: selectedRuby.node.textContent ?? "",
          rt: String(selectedRuby.node.attrs?.rt ?? ""),
          pos: selectedRuby.pos,
        },
      }),
    );
    return;
  }
  const selected = ed.state.doc.textBetween(from, to, " ").trim();
  window.dispatchEvent(
    new CustomEvent("ruby-dialog-open", {
      detail: {
        base: selected,
        rt: "",
        pos: null,
        selection: { from, to },
      },
    }),
  );
}

export function runInsertMath(_ctx: CommandContext, block: boolean): void {
  window.dispatchEvent(
    new CustomEvent("math-dialog-open", {
      detail: { latex: "", block },
    }),
  );
}

function extendSameHrefRun(doc: any, from: number, to: number, href: string): { from: number; to: number } {
  const hasHref = (node: any) =>
    Boolean(node?.isText && (node.marks ?? []).some((m: any) => m.type.name === "link" && String(m.attrs?.href ?? "") === href));
  let start = from;
  let end = to;
  while (start > 0) {
    const $p = doc.resolve(start);
    if (!hasHref($p.nodeBefore)) break;
    start -= $p.nodeBefore.nodeSize;
  }
  while (end < doc.content.size) {
    const $p = doc.resolve(end);
    if (!hasHref($p.nodeAfter)) break;
    end += $p.nodeAfter.nodeSize;
  }
  return { from: start, to: end };
}

export function runInsertLink(ctx: CommandContext): void {
  if (ctx.mode === "source") {
    const sel = ctx.getSource()?.getSelection() ?? { from: 0, to: 0, text: "" };
    window.dispatchEvent(
      new CustomEvent("link-dialog-open", {
        detail: {
          text: sel.text.trim(),
          href: "",
          range: { from: sel.from, to: sel.to },
          isEdit: false,
        },
      }),
    );
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  const { from, to } = ed.state.selection;
  const existing =
    findLinkRangeAt(ed.state.doc, from, Math.max(1, to - from)) ||
    (from > 0 ? findLinkRangeAt(ed.state.doc, from - 1, 1) : null);
  if (existing && (from === to || (from >= existing.from && to <= existing.to))) {
    const run = extendSameHrefRun(ed.state.doc, existing.from, existing.to, existing.href);
    const text = ed.state.doc.textBetween(run.from, run.to);
    window.dispatchEvent(
      new CustomEvent("link-dialog-open", {
        detail: {
          text,
          href: existing.href,
          range: run,
          isEdit: true,
        },
      }),
    );
    return;
  }
  const selected = ed.state.doc.textBetween(from, to, " ").trim();
  window.dispatchEvent(
    new CustomEvent("link-dialog-open", {
      detail: {
        text: selected,
        href: "",
        range: { from, to },
        isEdit: false,
      },
    }),
  );
}

/** 上传图片到 /api/assets 并在光标处插入 Markdown 图片（严禁 base64 塞入正文） */
export async function uploadAndInsertImage(ctx: CommandContext, file: File): Promise<string | null> {
  try {
    const uploaded = await notesApi.uploadAsset(file);
    const alt = file.name.replace(/\.[^.]+$/, "") || "image";
    if (ctx.mode === "source") {
      ctx.getSource()?.insert(`![${alt}](${uploaded.url})`);
    } else {
      const ed = ctx.getEditor();
      if (ed && !ed.isDestroyed) {
        ed.chain()
          .focus()
          .insertContent({ type: "image", attrs: { src: uploaded.url, alt } })
          .run();
      }
    }
    return uploaded.url;
  } catch (e) {
    ctx.onToast?.(`图片上传失败：${(e as Error).message}`, "danger");
    return null;
  }
}

export async function runClipboardCopy(editor: Editor | null, cut = false): Promise<void> {
  if (!editor || editor.isDestroyed) return;
  const { from, to, empty } = editor.state.selection;
  if (empty) return;
  const text = editor.state.doc.textBetween(from, to, "\n");
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* 剪贴板权限受限时静默忽略 */
  }
  if (cut) {
    editor.chain().focus().deleteSelection().run();
  }
}

export async function runClipboardPaste(
  editor: Editor | null,
  plainOnly: boolean,
  onUploadImage?: (file: File) => Promise<string | null>,
): Promise<void> {
  if (!editor || editor.isDestroyed) return;
  try {
    if (!plainOnly && typeof navigator.clipboard.read === "function") {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find((t) => t.startsWith("image/"));
        if (imageType && onUploadImage) {
          const blob = await item.getType(imageType);
          const ext = imageType.split("/")[1] || "png";
          const file = new File([blob], `paste.${ext}`, { type: imageType });
          await onUploadImage(file);
          return;
        }
        if (item.types.includes("text/html")) {
          const html = await (await item.getType("text/html")).text();
          editor.chain().focus().insertContent(html).run();
          return;
        }
      }
    }
    const text = await navigator.clipboard.readText();
    if (text) editor.chain().focus().insertContent({ type: "text", text }).run();
  } catch {
    try {
      const text = await navigator.clipboard.readText();
      if (text) editor.chain().focus().insertContent({ type: "text", text }).run();
    } catch {
      /* 浏览器拒绝剪贴板读取时忽略 */
    }
  }
}
