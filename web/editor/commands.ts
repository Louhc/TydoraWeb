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
import { getHighlighterColor, setHighlighterColor } from "@/Editor/highlighter";
import { suppressRubyAutoExpandOnce } from "@/Editor/extensions/ruby";
import type { WebSourceHandle } from "../web-source-editor";
import { notesApi } from "../api/notesApi";

export type EditorMode = "wysiwym" | "source";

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

function selectionHasMark(editor: Editor, name: string): boolean {
  const { from, to, empty } = editor.state.selection;
  if (empty) return editor.isActive(name);
  let all = true;
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (node.isText && !node.marks.some((m) => m.type.name === name)) {
      all = false;
    }
  });
  return all;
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

export function runBlockFormat(ctx: CommandContext, kind: BlockFormatKind, level?: number): void {
  if (ctx.mode === "source") {
    const map: Record<BlockFormatKind, string> = {
      heading: "#".repeat(level || 2) + " ",
      paragraph: "",
      bullet: "- ",
      ordered: "1. ",
      task: "- [ ] ",
      quote: "> ",
      codeblock: "```ts\n\n```",
      table: "| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |",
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
    case "table":
      chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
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
  const removing = ed.isActive("highlight", { color: c });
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
  if (ed.isActive("underline", { style })) {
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
    ctx.getSource()?.wrap("{{Ruby|", "|}}", "漢字");
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  const { from, to } = ed.state.selection;
  const selected = ed.state.doc.textBetween(from, to, " ").trim();
  const literal = `{{Ruby|${selected}|}}`;
  const caret = from + literal.length - 2;
  ed.chain()
    .focus()
    .insertContentAt({ from, to }, { type: "text", text: literal })
    .setTextSelection(caret)
    .run();
  suppressRubyAutoExpandOnce();
}

export function runInsertMath(ctx: CommandContext, block: boolean): void {
  const latex = window.prompt(
    block ? "LaTeX（块级公式）" : "LaTeX（行内公式）",
    block ? "E = mc^2" : "x^2 + y^2 = z^2",
  );
  if (!latex) return;
  if (ctx.mode === "source") {
    ctx.getSource()?.insert(block ? `$$\n${latex}\n$$` : `$${latex}$`);
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  ed.chain()
    .focus()
    .insertContent({ type: block ? "blockMath" : "inlineMath", attrs: { latex } })
    .run();
}

export function runInsertLink(ctx: CommandContext): void {
  const href = window.prompt("链接 URL", "https://");
  if (!href) return;
  if (ctx.mode === "source") {
    ctx.getSource()?.wrap("[", `](${href})`, "链接文字");
    return;
  }
  const ed = ctx.getEditor();
  if (!ed || ed.isDestroyed) return;
  ed.chain().focus().extendMarkRange("link").setLink({ href }).run();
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
