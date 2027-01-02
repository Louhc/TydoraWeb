// 网页版 TipTap 即时渲染编辑器外壳：
// - 通过 forwardRef 暴露干净命令句柄（无 DOM 嗅探、无 window.__dbg、无 showToolbar 死代码）；
// - 动态响应 editable 与外部 value 变更；
// - 粘贴/拖放图片自动走 /api/assets 上传。
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { Extension, type Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Bold from "@tiptap/extension-bold";
import Italic from "@tiptap/extension-italic";
import Strike from "@tiptap/extension-strike";
import Code from "@tiptap/extension-code";
import Blockquote from "@tiptap/extension-blockquote";
import BulletList from "@tiptap/extension-bullet-list";
import OrderedList from "@tiptap/extension-ordered-list";
import ListItem from "@tiptap/extension-list-item";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import Heading from "@tiptap/extension-heading";
import HardBreak from "@tiptap/extension-hard-break";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { common, createLowlight } from "lowlight";
import { TextColor } from "@/Editor/extensions/text-color";
import { FontFamily } from "@/Editor/extensions/font-family";
import { applyMarkToInlineNodes, TydoraHighlight } from "@/Editor/extensions/highlight-ext";
import { Markdown } from "tiptap-markdown";
import {
  Math as MathExtension,
  rewriteBracketMathInHtml,
  rewriteBracketMathInText,
} from "@/Editor/extensions/math";
import { Underline } from "@/Editor/extensions/underline";
import { Ruby } from "@/Editor/extensions/ruby";
import { Toc } from "@/Editor/extensions/toc";
import { CodeBlockToolbar } from "@/Editor/extensions/code-block-toolbar";
import { TableFloatingToolbar } from "@/Editor/extensions/table-floating-toolbar";
import { TableFloatingToolbar as TableFloatingToolbarComponent } from "@/Editor/TableFloatingToolbar";
import { SearchHighlight } from "@/Editor/extensions/search-highlight";
import { WikiLink } from "@/Editor/extensions/wiki-link";
import { Frontmatter } from "@/Editor/extensions/frontmatter";
import { SlideAwareHorizontalRule, SlideFrontmatter } from "@/Editor/extensions/slide-separator";
import { AtomicNavigation } from "@/Editor/extensions/atomic-navigation";
import { hitTestEditorPoint } from "@/Editor/extensions/selection/geometry";
import { getBodyStartOffset } from "@/Editor/extensions/selection/model";
import {
  readSlideSelection,
  scrollToSlide as scrollEditorToSlide,
  updateSlidePageMeta as updateSlidePageMetaTransaction,
  type SlideSelectionSnapshot,
} from "@/Editor/extensions/slide-editor-model";
import { TemplateError } from "@/Editor/extensions/template-error";
import { TemplateLive } from "@/Editor/extensions/template-live";
import { Callout } from "@/Editor/extensions/callout";
import { NestedListInput } from "@/Editor/extensions/nested-list-input";
import { StripStyle } from "@/Editor/extensions/strip-style";
import { HardBreakCleanup } from "@/Editor/extensions/hardbreak-cleanup";
import { LinkSource } from "@/Editor/extensions/link-source";
import { RubyMeasure } from "@/Editor/ruby-measure";
import { sanitizePastedHtml } from "@/Editor/paste-sanitize";
import { installEmptyParagraphRule, installMarkdownRuleOnce } from "@/Editor/extensions/markdown-setup";
import { useSmoothCaret } from "@/Editor/useSmoothCaret";
import {
  getCachedPositionMap,
  mdOffsetToPmPos,
  pmPosToMdOffset,
} from "@/Editor/markdown-position-map";
import { selectionHasMark, type ModeSyncAnchor } from "./editor/commands";
import { isSafeNavigableHref, navigateLinkHref } from "./features/overlays/LinkDialog";
import { DARK_CODE_VARS } from "./state/useTheme";
import { extractRawFrontmatterBlock } from "@shared/frontmatter-format";
import type { SlidePageMetaPatch } from "@shared/slides-format";
import YamlDashboardView from "./features/frontmatter/YamlDashboardView";
import SlideFrontmatterDashboardView from "./features/slides/SlideFrontmatterDashboardView";

export const CODE_THEME_VARS = DARK_CODE_VARS;

function setExternalContent(editor: Editor, value: string): void {
  editor
    .chain()
    .command(({ tr }) => {
      tr.setMeta("frontmatterExternalSetContent", true);
      return true;
    })
    .setContent(value, { emitUpdate: false })
    .run();
}

// 混排列表分裂规则：避免普通列表与任务列表同符号连写被 markdown-it 合并成空 taskList
const MixedListSplit = Extension.create({
  name: "mdMixedListSplit",
  addStorage() {
    return {
      markdown: {
        parse: {
          setup(md: any) {
            if (!installMarkdownRuleOnce(md, "md_mixed_list_split")) return;
            md.core.ruler.before("block", "md_mixed_list_split", (state: any) => {
              const src: string = state.src ?? "";
              if (!/\[[ xX]\]/.test(src)) return false;
              const lines = src.split("\n");
              let inList = false;
              let kind: string | null = null;
              let marker: string | null = null;
              let changed = false;
              for (let i = 0; i < lines.length; i++) {
                const m = lines[i].match(/^(\s*)([-*+])\s+(\[[ xX]\]\s+)?/);
                if (m && m[1].length === 0) {
                  const k = m[3] ? "task" : "plain";
                  if (inList && k !== kind && m[2] === marker) {
                    const alt: string = m[2] === "-" ? "*" : "-";
                    lines[i] = alt + lines[i].slice(1);
                    marker = alt;
                    kind = k;
                    changed = true;
                  } else if (!inList) {
                    inList = true;
                    kind = k;
                    marker = m[2];
                  } else {
                    kind = k;
                  }
                } else if (!m && lines[i].trim() !== "" && !/^\s/.test(lines[i])) {
                  inList = false;
                  kind = null;
                  marker = null;
                }
              }
              if (changed) state.src = lines.join("\n");
              return false;
            });
          },
        },
      },
    };
  },
});

export function buildWebExtensions(opts?: {
  onMathClick?: (node: any, pos: number) => void;
  onRubyClick?: (info: { base: string; rt: string; pos: number }) => void;
  onLinkClick?: (info: { text: string; href: string; from: number; to: number }) => void;
  onSwitchToSource?: () => void;
  onOpenSlideInspector?: (pageIndex: number) => void;
}) {
  return [
    StarterKit.configure({
      document: false,
      paragraph: false,
      codeBlock: false,
      link: false,
      bold: false,
      italic: false,
      strike: false,
      code: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      heading: false,
      hardBreak: false,
      horizontalRule: false,
    }),
    Document.extend({ content: "frontmatter? block+" }),
    Frontmatter.extend({
      addNodeView() {
        return ReactNodeViewRenderer(YamlDashboardView, {
          stopEvent: ({ event }) => event.target instanceof Element &&
            Boolean(event.target.closest(".fm-dashboard-wrapper")),
          ignoreMutation: () => true,
        });
      },
    }).configure({
      onSwitchToSource: opts?.onSwitchToSource,
    }),
    SlideAwareHorizontalRule.configure({
      onOpenSlideInspector: opts?.onOpenSlideInspector,
    }),
    AtomicNavigation,
    SlideFrontmatter.extend({
      addNodeView() {
        return ReactNodeViewRenderer(SlideFrontmatterDashboardView, {
          stopEvent: ({ event }) => event.target instanceof Element &&
            Boolean(event.target.closest(".fm-dashboard-wrapper")),
          ignoreMutation: () => true,
        });
      },
    }).configure({
      onSwitchToSource: opts?.onSwitchToSource,
      onOpenSlideInspector: opts?.onOpenSlideInspector,
    }),
    Paragraph.extend({
      addStorage() {
        return {
          markdown: {
            serialize(state: any, node: any, parent: any, index: number) {
              const hasInlineAtom = node.content.content.some((c: any) => !c.isText);
              if (!hasInlineAtom && !node.textContent.trim()) {
                const isImplicitFrontmatterBody = index === 1 &&
                  parent.childCount === 2 &&
                  parent.firstChild?.type.name === "frontmatter";
                if (!isImplicitFrontmatterBody) state.write("\n\n");
                return;
              }
              state.renderInline(node);
              state.closeBlock(node);
            },
            parse: {
              setup(md: any) {
                installEmptyParagraphRule(md);
              },
            },
          },
        };
      },
      addAttributes() {
        return {
          textAlign: {
            default: null,
            parseHTML: (el: HTMLElement) => el.style.textAlign || null,
            renderHTML: (attrs: any) =>
              attrs.textAlign ? { style: `text-align: ${attrs.textAlign}` } : {},
          },
        };
      },
    }),
    Bold.extend({
      addKeyboardShortcuts() {
        const parentShortcuts = this.parent?.() ?? {};
        const wrapped: Record<string, () => boolean> = {};
        for (const key of Object.keys(parentShortcuts)) {
          wrapped[key] = () => {
            const ed = this.editor;
            const apply = !selectionHasMark(ed, "bold");
            const ok = apply
              ? ed.chain().focus().setBold().run()
              : ed.chain().focus().unsetBold().run();
            applyMarkToInlineNodes(ed, "bold", apply ? {} : null);
            return ok;
          };
        }
        return wrapped;
      },
    }),
    Italic.extend({
      addKeyboardShortcuts() {
        const parentShortcuts = this.parent?.() ?? {};
        const wrapped: Record<string, () => boolean> = {};
        for (const key of Object.keys(parentShortcuts)) {
          wrapped[key] = () => {
            const ed = this.editor;
            const apply = !selectionHasMark(ed, "italic");
            const ok = apply
              ? ed.chain().focus().setItalic().run()
              : ed.chain().focus().unsetItalic().run();
            applyMarkToInlineNodes(ed, "italic", apply ? {} : null);
            return ok;
          };
        }
        return wrapped;
      },
    }),
    Strike.extend({
      addKeyboardShortcuts() {
        const parentShortcuts = this.parent?.() ?? {};
        const wrapped: Record<string, () => boolean> = {};
        for (const key of Object.keys(parentShortcuts)) {
          wrapped[key] = () => {
            const ed = this.editor;
            const apply = !selectionHasMark(ed, "strike");
            const ok = apply
              ? ed.chain().focus().setStrike().run()
              : ed.chain().focus().unsetStrike().run();
            applyMarkToInlineNodes(ed, "strike", apply ? {} : null);
            return ok;
          };
        }
        return wrapped;
      },
    }),
    // 禁用 @tiptap/extension-code 自带 markInputRule（多字符 IME 一次性提交 `` `中文` `` 时
    // 其 textEnd 计算越界会抛 TypeError: Cannot read properties of undefined (reading 'nodeSize')）；
    // 行内代码即时识别统一由 TemplateLive 在 appendTransaction 中安全处理（兼容单字、IME 与 `` 左移填字）。
    Code.extend({
      addInputRules() {
        return [];
      },
    }),
    Blockquote,
    BulletList,
    OrderedList,
    ListItem,
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: false }),
    TableRow,
    TableCell,
    TableHeader,
    Heading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    HardBreak,
    Link.configure({
      openOnClick: false,
      protocols: [{ scheme: "paperref", optionalSlashes: true }],
    }),
    Image.configure({ inline: true }).extend({
      addAttributes() {
        return {
          src: { default: null },
          alt: { default: null },
          title: { default: null },
          width: {
            default: null,
            parseHTML: (el: HTMLElement) => {
              const w = el.getAttribute("width");
              if (!w) return null;
              const n = parseInt(w, 10);
              return Number.isFinite(n) && n > 0 ? n : null;
            },
            renderHTML: (attrs: any) => (attrs.width ? { width: String(attrs.width) } : {}),
          },
        };
      },
      addStorage() {
        return {
          markdown: {
            serialize(state: any, node: any) {
              const src = node.attrs.src;
              if (!src) return;
              const alt = (node.attrs.alt || "") + (node.attrs.width ? `|${node.attrs.width}` : "");
              state.write(
                "![" +
                  state.esc(alt) +
                  "](" +
                  src +
                  (node.attrs.title ? ' "' + node.attrs.title.replace(/"/g, '\\"') + '"' : "") +
                  ")",
              );
            },
            parse: {
              setup(md: any) {
                if ((md as any).__tydoraImageWidthPatched) return;
                (md as any).__tydoraImageWidthPatched = true;
                const esc = (v: string) =>
                  String(v)
                    .replace(/&/g, "&amp;")
                    .replace(/"/g, "&quot;")
                    .replace(/</g, "&lt;")
                    .replace(/>/g, "&gt;");
                md.renderer.rules.image = (tokens: any[], idx: number) => {
                  const token = tokens[idx];
                  const src = token.attrGet("src") || "";
                  const alt = token.content || "";
                  const m = alt.match(/^(.*)\|(\d+)$/);
                  const width = m && m[1] !== "" ? m[2] : null;
                  const realAlt = width ? m[1] : alt;
                  const title = token.attrGet("title");
                  let html = `<img src="${esc(src)}" alt="${esc(realAlt)}"`;
                  if (title) html += ` title="${esc(title)}"`;
                  if (width) html += ` width="${width}"`;
                  return html + ">";
                };
              },
            },
          },
        };
      },
      renderHTML({ HTMLAttributes }) {
        const src = String(HTMLAttributes.src || "");
        const base =
          (window as unknown as { __blogAssetsBase?: string }).__blogAssetsBase || "/assets";
        const out = src.startsWith("/assets/") ? base + src.slice(7) : src;
        return [
          "img",
          {
            ...HTMLAttributes,
            src: out,
            loading: "lazy",
            decoding: "async",
            fetchpriority: "low",
          },
        ];
      },
    }),
    CodeBlockLowlight.configure({ lowlight: createLowlight(common) }),
    TydoraHighlight.configure({ multicolor: true }),
    TextColor,
    FontFamily,
    Markdown.configure({
      html: true,
      breaks: true,
      transformPastedText: true,
      transformCopiedText: false,
    }),
    StripStyle,
    HardBreakCleanup,
    LinkSource.configure({
      onClick: opts?.onLinkClick,
    }),
    Callout,
    MathExtension.configure({
      onClick: (node: any, pos: number) => {
        opts?.onMathClick?.(node, pos);
      },
    }),
    Ruby.configure({
      onClick: opts?.onRubyClick,
    }),
    RubyMeasure,
    Underline,
    TemplateError,
    TemplateLive,
    Toc,
    CodeBlockToolbar,
    TableFloatingToolbar,
    SearchHighlight,
    WikiLink,
    NestedListInput,
    MixedListSplit as any,
  ];
}

export interface WebEditorHandle {
  getEditor: () => Editor | null;
  focus: () => void;
  getMarkdown: () => string;
  setContent: (md: string) => void;
  updateFrontmatterSilently: (raw: string) => boolean;
  getCursor: () => number;
  setCursor: (pos: number) => void;
  setSelection: (from: number, to: number) => void;
  scrollIntoView: () => void;
  getScrollTop: () => number;
  setScrollTop: (top: number) => void;
  scrollToHeading: (text: string, occurrenceIndex?: number, select?: boolean) => void;
  scrollToSlide: (pageIndex: number) => boolean;
  updateSlidePageMeta: (pageIndex: number, patch: SlidePageMetaPatch) => boolean;
  setSearchHighlight: (query: string, fold?: boolean) => void;
  clearSearchHighlight: () => void;
  setSearchHighlightCurrent: (mdFrom: number, mdTo: number) => void;
  scrollToFirstSearchHighlight: () => void;
  cloneDomForExport: () => HTMLElement | null;
  abortPendingImages: () => void;
  captureModeAnchor: () => ModeSyncAnchor | null;
  restoreModeAnchor: (anchor: ModeSyncAnchor) => void;
}

interface WebEditorProps {
  value: string;
  onChange: (md: string) => void;
  editable?: boolean;
  showLineNumbers?: boolean;
  typewriterMode?: boolean;
  existingNotes?: ReadonlyArray<{ slug: string; title: string; displayTitle?: string }>;
  onUploadImage?: (file: File) => Promise<string | null>;
  onContextMenu?: (pos: { x: number; y: number }) => void;
  onMathClick?: (info: { latex: string; block: boolean; pos: number }) => void;
  onRubyClick?: (info: { base: string; rt: string; pos: number }) => void;
  onLinkClick?: (info: { text: string; href: string; from: number; to: number }) => void;
  onEditorReady?: (editor: Editor | null) => void;
  onSwitchToSource?: () => void;
  onOpenSlideInspector?: (pageIndex: number) => void;
  onSlideSelectionChange?: (selection: SlideSelectionSnapshot | null) => void;
}

function buildWikiTargetSet(
  list: ReadonlyArray<{ slug: string; title: string; displayTitle?: string }>,
): Set<string> {
  const targets = new Set<string>();
  for (const n of list) {
    if (n.slug) {
      targets.add(n.slug);
      const base = n.slug.split("/").pop();
      if (base) targets.add(base);
    }
    const displayTitle = n.displayTitle?.trim() || n.title?.trim();
    if (displayTitle) targets.add(displayTitle);
  }
  return targets;
}

const WebEditor = forwardRef<WebEditorHandle, WebEditorProps>(function WebEditor(
  {
    value,
    onChange,
    editable = true,
    showLineNumbers = false,
    typewriterMode = false,
    existingNotes,
    onUploadImage,
    onContextMenu,
    onMathClick,
    onRubyClick,
    onLinkClick,
    onEditorReady,
    onSwitchToSource,
    onOpenSlideInspector,
    onSlideSelectionChange,
  },
  ref,
) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onUploadRef = useRef(onUploadImage);
  onUploadRef.current = onUploadImage;
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const onMathClickRef = useRef(onMathClick);
  onMathClickRef.current = onMathClick;
  const onRubyClickRef = useRef(onRubyClick);
  onRubyClickRef.current = onRubyClick;
  const onLinkClickRef = useRef(onLinkClick);
  onLinkClickRef.current = onLinkClick;
  const onSwitchToSourceRef = useRef(onSwitchToSource);
  onSwitchToSourceRef.current = onSwitchToSource;
  const onOpenSlideInspectorRef = useRef(onOpenSlideInspector);
  onOpenSlideInspectorRef.current = onOpenSlideInspector;
  const existingNotesRef = useRef(existingNotes);
  existingNotesRef.current = existingNotes;

  const hostRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const pendingAnchorRef = useRef<ModeSyncAnchor | null>(null);
  const lastPointerTypeRef = useRef<string>("");
  const lastTouchAtRef = useRef<number>(0);
  const touchTapRef = useRef<{ x: number; y: number; at: number; target: EventTarget | null } | null>(null);

  const editor = useEditor({
    immediatelyRender: false,
    editable,
    extensions: buildWebExtensions({
      onMathClick: (node, pos) => {
        onMathClickRef.current?.({
          latex: String(node?.attrs?.latex ?? ""),
          block: node?.type?.name === "blockMath",
          pos,
        });
      },
      onRubyClick: (info) => {
        onRubyClickRef.current?.(info);
      },
      onLinkClick: (info) => {
        onLinkClickRef.current?.(info);
      },
      onSwitchToSource: () => onSwitchToSourceRef.current?.(),
      onOpenSlideInspector: (pageIndex) => onOpenSlideInspectorRef.current?.(pageIndex),
    }),
    content: value,
    editorProps: {
      clipboardTextSerializer: (slice) => {
        const serializeInline = (fragment: any): string => {
          let out = "";
          fragment.forEach((node: any) => {
            if (node.isText) {
              out += node.text || "";
              return;
            }
            switch (node.type.name) {
              case "hardBreak":
                out += "\n";
                break;
              case "ruby": {
                const base = node.textContent || "";
                const rt = String(node.attrs?.rt ?? "");
                out += rt ? `{{Ruby|${base}|${rt}}}` : base;
                break;
              }
              case "inlineMath":
                out += `$${String(node.attrs?.latex ?? "")}$`;
                break;
              case "image": {
                const alt = String(node.attrs?.alt ?? "");
                const src = String(node.attrs?.src ?? "");
                out += `![${alt}](${src})`;
                break;
              }
              case "wikiLink": {
                const note = String(node.attrs?.note ?? node.attrs?.target ?? "");
                const heading = String(node.attrs?.heading ?? "");
                const display = String(node.attrs?.display ?? node.attrs?.alias ?? "");
                const headPart = heading ? `#${heading}` : "";
                const dispPart = display && display !== note ? `|${display}` : "";
                out += note ? `[[${note}${headPart}${dispPart}]]` : display;
                break;
              }
              default:
                if (node.content?.size > 0) out += serializeInline(node.content);
                break;
            }
          });
          return out;
        };

        const serializeBlocks = (fragment: any): string => {
          const parts: string[] = [];
          let inlineBuf = "";
          const flushInline = () => {
            if (inlineBuf) {
              parts.push(inlineBuf);
              inlineBuf = "";
            }
          };
          fragment.forEach((node: any) => {
            if (node.isInline || node.isText) {
              inlineBuf += serializeInline({ forEach: (cb: any) => cb(node) });
              return;
            }
            flushInline();
            switch (node.type.name) {
              case "blockMath": {
                const latex = String(node.attrs?.latex ?? "");
                if (node.attrs?.multiline || latex.includes("\n")) {
                  const body = latex.endsWith("\n") ? latex : `${latex}\n`;
                  parts.push(`$$\n${body}$$`);
                } else {
                  parts.push(`$$${latex}$$`);
                }
                break;
              }
              case "horizontalRule":
                parts.push(String(node.attrs?.marker || "---"));
                break;
              case "slideFrontmatter":
                parts.push(String(node.attrs?.raw || ""));
                break;
              case "toc":
                parts.push("[TOC]");
                break;
              default:
                if (node.isTextblock) {
                  parts.push(serializeInline(node.content));
                } else if (node.content?.size > 0) {
                  parts.push(serializeBlocks(node.content));
                }
                break;
            }
          });
          flushInline();
          return parts.join("\n\n");
        };

        return serializeBlocks(slice.content);
      },
      transformPastedText: (text, _plain, view) => {
        const $from = view.state.selection.$from;
        const inCode =
          Boolean($from.parent.type.spec.code) ||
          $from.marks().some((m) => Boolean(m.type.spec.code));
        return inCode ? text : rewriteBracketMathInText(text);
      },
      transformPastedHTML: (html, view) => {
        const $from = view.state.selection.$from;
        const inCode =
          Boolean($from.parent.type.spec.code) ||
          $from.marks().some((m) => Boolean(m.type.spec.code));
        const withMath = inCode ? html : rewriteBracketMathInHtml(html);
        return sanitizePastedHtml(withMath);
      },
      handlePaste: (_view, event) => {
        if (!editableRef.current || !onUploadRef.current) return false;
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) =>
          f.type.startsWith("image/"),
        );
        if (files.length === 0) return false;
        event.preventDefault();
        for (const f of files) {
          void onUploadRef.current(f);
        }
        return true;
      },
      handleDrop: (_view, event) => {
        if (!editableRef.current || !onUploadRef.current) return false;
        const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
          f.type.startsWith("image/"),
        );
        if (files.length === 0) return false;
        event.preventDefault();
        for (const f of files) {
          void onUploadRef.current(f);
        }
        return true;
      },
    },
    onCreate: ({ editor: ed }) => {
      const wkStorage = (ed.storage as any)?.wikiLink;
      if (wkStorage && existingNotesRef.current) {
        const targets = buildWikiTargetSet(existingNotesRef.current);
        wkStorage.checkExists = (name: string) => targets.has(name);
        wkStorage.listeners?.forEach((fn: () => void) => fn());
      }
      const initial = (ed.storage as any).markdown?.getMarkdown?.() as string | undefined;
      if (typeof initial === "string") {
        lastEmittedRef.current = initial;
      }
    },
    onUpdate: ({ editor: ed }) => {
      const next = (ed.storage as any).markdown.getMarkdown() as string;
      if (next === lastEmittedRef.current) return;
      lastEmittedRef.current = next;
      onChangeRef.current(next);
    },
  });

  // 动态响应 editable（修复首次挂载后 readOnly 状态变化失效问题）
  useEffect(() => {
    if (editor && !editor.isDestroyed && editor.isEditable !== editable) {
      editor.setEditable(editable);
    }
  }, [editor, editable]);

  // 笔记列表变化时同步 WikiLink 存在/缺失状态（不触发文档事务）
  useEffect(() => {
    if (!editor || editor.isDestroyed || !existingNotes) return;
    const wkStorage = (editor.storage as any)?.wikiLink;
    if (!wkStorage) return;
    const targets = buildWikiTargetSet(existingNotes);
    wkStorage.checkExists = (name: string) => targets.has(name);
    wkStorage.listeners?.forEach((fn: () => void) => fn());
  }, [editor, existingNotes]);

  // 外部受控更新（例如查找替换、多标签页同步、YAML 元数据迁移）同步回 TipTap 且不回环触发 onChange
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (value === lastEmittedRef.current) return;
    const current = (editor.storage as any).markdown?.getMarkdown?.() as string | undefined;
    if (current !== value) {
      const currentFrontmatter = typeof current === "string"
        ? extractRawFrontmatterBlock(current)
        : null;
      const nextFrontmatter = extractRawFrontmatterBlock(value);
      if (
        currentFrontmatter &&
        nextFrontmatter &&
        currentFrontmatter.rest === nextFrontmatter.rest &&
        editor.state.doc.firstChild?.type.name === "frontmatter" &&
        editor.commands.updateFrontmatterSilently(nextFrontmatter.raw)
      ) {
        lastEmittedRef.current = value;
        return;
      }
      const scroller = scrollerRef.current;
      const savedScrollTop = scroller?.scrollTop ?? 0;
      lastEmittedRef.current = value;
      setExternalContent(editor, value);
      if (scroller) {
        requestAnimationFrame(() => {
          if (scrollerRef.current) scrollerRef.current.scrollTop = savedScrollTop;
        });
      }
    }
  }, [editor, value]);

  useSmoothCaret(editor, hostRef, true);

  // 打字机模式：键入或移动光标时将当前行保持在视口垂直居中（鼠标拖选期间不抢滚动）
  useEffect(() => {
    if (!typewriterMode || !editor || editor.isDestroyed) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;

    let pointerDown = false;
    const onPointerDown = () => {
      pointerDown = true;
    };
    const onPointerUp = () => {
      pointerDown = false;
    };
    scroller.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);

    let rafId = 0;
    const recenter = () => {
      if (pointerDown || editor.isDestroyed || !editor.isFocused) return;
      if (!editor.state.selection.empty) return;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const sc = scrollerRef.current;
        if (!sc || editor.isDestroyed) return;
        try {
          const coords = editor.view.coordsAtPos(editor.state.selection.head);
          const scRect = sc.getBoundingClientRect();
          const targetY = scRect.top + scRect.height * 0.45;
          const delta = coords.top - targetY;
          if (Math.abs(delta) > 6) {
            sc.scrollTop = Math.max(0, sc.scrollTop + delta);
          }
        } catch {
          /* ignore */
        }
      });
    };

    editor.on("selectionUpdate", recenter);
    editor.on("update", recenter);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      scroller.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      editor.off("selectionUpdate", recenter);
      editor.off("update", recenter);
    };
  }, [editor, typewriterMode]);

  const [tableToolbar, setTableToolbar] = useState<{ table: HTMLElement } | null>(null);
  useEffect(() => {
    const show = (e: Event) => {
      const t = (e as CustomEvent).detail?.table as HTMLElement | undefined;
      if (t && editor && !editor.isDestroyed) setTableToolbar({ table: t });
    };
    const hide = () => setTableToolbar(null);
    window.addEventListener("table-toolbar-show", show);
    window.addEventListener("table-toolbar-hide", hide);
    return () => {
      window.removeEventListener("table-toolbar-show", show);
      window.removeEventListener("table-toolbar-hide", hide);
    };
  }, [editor]);

  const applyModeAnchor = (ed: Editor, anchor: ModeSyncAnchor) => {
    const scroller = scrollerRef.current;
    if (!ed || ed.isDestroyed || !scroller) return;
    const map = getCachedPositionMap(ed);
    const maxPos = ed.state.doc.content.size;
    const rawPmCursor = mdOffsetToPmPos(map, anchor.mdCursor);
    const clampedCursor = Math.max(0, Math.min(rawPmCursor, maxPos));
    try {
      const sel = TextSelection.near(ed.state.doc.resolve(clampedCursor));
      ed.view.dispatch(ed.state.tr.setSelection(sel));
    } catch {
      ed.commands.setTextSelection(clampedCursor);
    }

    const alignScroll = () => {
      if (ed.isDestroyed || !scrollerRef.current) return;
      const sc = scrollerRef.current;
      const scRect = sc.getBoundingClientRect();
      if (anchor.cursorViewportY !== null) {
        try {
          const coords = ed.view.coordsAtPos(ed.state.selection.head);
          const targetTop = scRect.top + anchor.cursorViewportY;
          sc.scrollTop = Math.max(0, sc.scrollTop + (coords.top - targetTop));
          ed.commands.focus();
          return;
        } catch {
          /* fall through */
        }
      }
      if (anchor.mdTop > 0) {
        try {
          const pmTop = Math.max(0, Math.min(mdOffsetToPmPos(map, anchor.mdTop), ed.state.doc.content.size));
          const coords = ed.view.coordsAtPos(pmTop);
          sc.scrollTop = Math.max(0, sc.scrollTop + (coords.top - (scRect.top + 20)));
          return;
        } catch {
          /* fall through */
        }
      }
      const maxScroll = sc.scrollHeight - sc.clientHeight;
      if (maxScroll > 0 && anchor.scrollRatio > 0) {
        sc.scrollTop = Math.round(anchor.scrollRatio * maxScroll);
      }
    };

    requestAnimationFrame(() => {
      alignScroll();
      requestAnimationFrame(alignScroll);
    });
  };

  // 通知宿主当前 TipTap 实例就绪与销毁（供工具栏稳定追踪选区激活态，规避切文/异步加载时序竞态）
  useEffect(() => {
    onEditorReady?.(editor && !editor.isDestroyed ? editor : null);
    return () => {
      onEditorReady?.(null);
    };
  }, [editor, onEditorReady]);

  useEffect(() => {
    if (!onSlideSelectionChange) return;
    if (!editor || editor.isDestroyed) {
      onSlideSelectionChange(null);
      return;
    }
    const sync = () => {
      if (!editor.isDestroyed) onSlideSelectionChange(readSlideSelection(editor.state.doc, editor.state.selection.head, editor.isEditable));
    };
    sync();
    editor.on("selectionUpdate", sync);
    editor.on("transaction", sync);
    return () => {
      editor.off("selectionUpdate", sync);
      editor.off("transaction", sync);
    };
  }, [editor, onSlideSelectionChange]);

  // 若模式切换恢复请求在 TipTap 初始化前到达，待 editor 就绪后立即还原
  useEffect(() => {
    if (!editor || editor.isDestroyed || !pendingAnchorRef.current) return;
    const anchor = pendingAnchorRef.current;
    pendingAnchorRef.current = null;
    applyModeAnchor(editor, anchor);
  }, [editor]);

  useImperativeHandle(
    ref,
    () => ({
      getEditor: () => (editor && !editor.isDestroyed ? editor : null),
      focus: () => {
        if (editor && !editor.isDestroyed) editor.commands.focus();
      },
      getMarkdown: () =>
        editor && !editor.isDestroyed
          ? ((editor.storage as any).markdown.getMarkdown() as string)
          : lastEmittedRef.current,
      setContent: (md: string) => {
        if (!editor || editor.isDestroyed) return;
        lastEmittedRef.current = md;
        setExternalContent(editor, md);
      },
      updateFrontmatterSilently: (raw: string) => {
        if (!editor || editor.isDestroyed) return false;
        return editor.commands.updateFrontmatterSilently(raw);
      },
      getCursor: () =>
        editor && !editor.isDestroyed ? editor.state.selection.head : 0,
      setCursor: (pos: number) => {
        if (!editor || editor.isDestroyed) return;
        const clamped = Math.max(0, Math.min(pos, editor.state.doc.content.size));
        editor.commands.setTextSelection(clamped);
      },
      setSelection: (from: number, to: number) => {
        if (!editor || editor.isDestroyed) return;
        const max = editor.state.doc.content.size;
        editor.commands.setTextSelection({
          from: Math.max(0, Math.min(from, max)),
          to: Math.max(0, Math.min(to, max)),
        });
      },
      scrollIntoView: () => {
        if (editor && !editor.isDestroyed) editor.commands.scrollIntoView();
      },
      getScrollTop: () => scrollerRef.current?.scrollTop ?? 0,
      setScrollTop: (top: number) => {
        if (scrollerRef.current) scrollerRef.current.scrollTop = top;
      },
      scrollToHeading: (text: string, occurrenceIndex = 0, select = false) => {
        if (select && editor && !editor.isDestroyed) {
          let target = -1;
          let seen = 0;
          editor.state.doc.descendants((node, pos) => {
            if (target >= 0 || node.type.name !== "heading" || node.textContent.trim() !== text) return;
            if (seen === occurrenceIndex) target = pos;
            seen++;
          });
          if (target >= 0) {
            const selection = TextSelection.near(editor.state.doc.resolve(target + 1));
            editor.commands.focus();
            editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView());
            return;
          }
        }
        const root = editor && !editor.isDestroyed ? editor.view.dom : null;
        if (!root) return;
        const headings = Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6"));
        let seen = 0;
        for (const h of headings) {
          if ((h.textContent ?? "").trim() === text) {
            if (seen === occurrenceIndex) {
              h.scrollIntoView({ behavior: "smooth", block: "center" });
              return;
            }
            seen++;
          }
        }
        const fallback = headings.find((h) => (h.textContent ?? "").trim() === text);
        fallback?.scrollIntoView({ behavior: "smooth", block: "center" });
      },
      scrollToSlide: (pageIndex: number) => {
        if (!editor || editor.isDestroyed) return false;
        return scrollEditorToSlide(editor, pageIndex);
      },
      updateSlidePageMeta: (pageIndex: number, patch: SlidePageMetaPatch) => {
        if (!editor || editor.isDestroyed) return false;
        return updateSlidePageMetaTransaction(editor, pageIndex, patch);
      },
      setSearchHighlight: (query: string, fold = false) => {
        if (editor && !editor.isDestroyed) {
          (editor.commands as any).setSearchHighlight?.(query, fold);
        }
      },
      clearSearchHighlight: () => {
        if (editor && !editor.isDestroyed) (editor.commands as any).clearSearchHighlight?.();
      },
      setSearchHighlightCurrent: (mdFrom: number, mdTo: number) => {
        if (editor && !editor.isDestroyed) {
          (editor.commands as any).setSearchHighlightCurrent?.(mdFrom, mdTo);
        }
      },
      scrollToFirstSearchHighlight: () => {
        const root = editor && !editor.isDestroyed ? editor.view.dom : null;
        if (!root) return;
        const target =
          root.querySelector<HTMLElement>(".search-highlight-current") ||
          root.querySelector<HTMLElement>(".search-highlight");
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
      },
      cloneDomForExport: () => {
        if (!editor || editor.isDestroyed) return null;
        const dom = editor.view.dom;
        const clone = dom.cloneNode(true) as HTMLElement;
        clone.querySelectorAll('[data-type="frontmatter"]').forEach((el) => el.remove());
        const cs = getComputedStyle(dom);
        const ctx = document.createElement("canvas").getContext("2d");
        if (ctx) ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
        clone.querySelectorAll<HTMLElement>(".md-ruby[data-rt]").forEach((el) => {
          const rt = (el.getAttribute("data-rt") ?? "").trim();
          let t = el.textContent ?? "";
          while (rt && t.endsWith(rt)) t = t.slice(0, t.length - rt.length);
          el.textContent = t;
          if (ctx) {
            el.style.setProperty("--ruby-base-w", `${ctx.measureText(t).width.toFixed(2)}px`);
            el.style.setProperty("--ruby-rt-w", `${(ctx.measureText(rt).width + 2).toFixed(2)}px`);
          }
        });
        return clone;
      },
      abortPendingImages: () => {
        if (!editor || editor.isDestroyed) return;
        const imgs = editor.view.dom.querySelectorAll<HTMLImageElement>("img");
        imgs.forEach((img) => {
          if (!img.complete) {
            img.src = "";
            img.removeAttribute("src");
          }
        });
      },
      captureModeAnchor: () => {
        if (!editor || editor.isDestroyed || !scrollerRef.current) return null;
        const sc = scrollerRef.current;
        const scRect = sc.getBoundingClientRect();
        const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
        const scrollRatio = maxScroll > 0 ? sc.scrollTop / maxScroll : 0;
        const map = getCachedPositionMap(editor);
        const head = editor.state.selection.head;
        const mdCursor = pmPosToMdOffset(map, head);

        let cursorViewportY: number | null = null;
        try {
          const caret = editor.view.coordsAtPos(head);
          if (caret.top >= scRect.top - 4 && caret.bottom <= scRect.bottom + 4) {
            cursorViewportY = Math.max(0, Math.min(scRect.height - 24, caret.top - scRect.top));
          }
        } catch {
          cursorViewportY = null;
        }

        let mdTop = 0;
        try {
          const contentEl = editor.view.dom;
          const contentRect = contentEl.getBoundingClientRect();
          const probeX = Math.max(scRect.left + 16, contentRect.left + 24);
          const probeY = scRect.top + 24;
          const topHit = editor.view.posAtCoords({ left: probeX, top: probeY });
          if (topHit) mdTop = pmPosToMdOffset(map, topHit.pos);
        } catch {
          mdTop = 0;
        }

        return { mdCursor, mdTop, cursorViewportY, scrollRatio };
      },
      restoreModeAnchor: (anchor: ModeSyncAnchor) => {
        if (!editor || editor.isDestroyed) {
          pendingAnchorRef.current = anchor;
          return;
        }
        applyModeAnchor(editor, anchor);
      },
    }),
    [editor],
  );

  const getNavigableAnchorHref = (target: EventTarget | null): string | null => {
    const anchor = (target as HTMLElement | null)?.closest?.("a:not(.wiki-link)") as HTMLAnchorElement | null;
    const rawHref = anchor?.getAttribute("href")?.trim() || "";
    return anchor && isSafeNavigableHref(rawHref) ? rawHref : null;
  };

  const handlePointerDownCapture = (e: React.PointerEvent) => {
    lastPointerTypeRef.current = e.pointerType || "";
    if (e.pointerType === "touch" || e.pointerType === "pen") {
      lastTouchAtRef.current = Date.now();
    } else if (e.pointerType === "mouse") {
      lastTouchAtRef.current = 0;
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    lastPointerTypeRef.current = "touch";
    lastTouchAtRef.current = Date.now();
    if (e.touches.length !== 1) {
      touchTapRef.current = null;
      return;
    }
    const t = e.touches[0];
    touchTapRef.current = { x: t.clientX, y: t.clientY, at: Date.now(), target: e.target };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    lastTouchAtRef.current = Date.now();
    const start = touchTapRef.current;
    touchTapRef.current = null;
    if (!start || !editableRef.current || !editor || editor.isDestroyed) return;
    if (e.changedTouches.length !== 1) return;

    const dt = Date.now() - start.at;
    if (dt > 400) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (dx * dx + dy * dy > 100) return;

    const view = editor.view;
    const scroller = scrollerRef.current;
    // 仅在手指点中块间 flex gap 或编辑区空白留白（而非段落/文字本身）时兜底落光标并唤起软键盘；
    // 点中段落或文本节点时完全交由 Safari/WebKit 原生处理，不干扰长按选词与水滴手柄。
    if (start.target !== view.dom && start.target !== scroller) return;

    const hit = hitTestEditorPoint(view, t.clientX, t.clientY, { tableAsObject: false });
    if (!hit) return;

    const doc = view.state.doc;
    const bodyStart = getBodyStartOffset(doc);
    let targetPos: number | null = null;
    if (hit.kind === "point") {
      targetPos = hit.pos;
    } else if (hit.kind === "gap") {
      const { prev, next } = hit;
      const chosen =
        prev && next
          ? t.clientY < (prev.bottom + next.top) / 2
            ? prev
            : next
          : next ?? prev;
      if (chosen?.kind === "textblock") {
        targetPos = chosen === prev ? chosen.to - 1 : chosen.from + 1;
      } else {
        targetPos = hit.pos;
      }
    }

    if (targetPos !== null) {
      const clamped = Math.max(bodyStart, Math.min(targetPos, doc.content.size));
      try {
        const nextSel = TextSelection.near(doc.resolve(clamped));
        if (!nextSel.eq(view.state.selection)) {
          view.dispatch(view.state.tr.setSelection(nextSel).setMeta("addToHistory", false));
        }
      } catch {
        /* 忽略非法位置 */
      }
    }
    view.focus();
  };

  const handleTouchCancel = () => {
    touchTapRef.current = null;
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 1 && getNavigableAnchorHref(e.target)) {
      e.preventDefault();
    }
  };

  const handleAuxClick = (e: React.MouseEvent) => {
    if (e.button !== 1) return;
    const href = getNavigableAnchorHref(e.target);
    if (!href) return;
    e.preventDefault();
    e.stopPropagation();
    navigateLinkHref(href);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    // 触摸 / 触控笔长按放行给 iPadOS 原生选区菜单（拷贝 / 粘贴 / 查找等）
    const isTouchContext =
      lastPointerTypeRef.current === "touch" ||
      lastPointerTypeRef.current === "pen" ||
      (lastTouchAtRef.current > 0 && Date.now() - lastTouchAtRef.current < 1000);
    if (isTouchContext) return;

    const href = getNavigableAnchorHref(e.target);
    if (href) {
      e.preventDefault();
      e.stopPropagation();
      navigateLinkHref(href);
      return;
    }
    if (!editable || !onContextMenu) return;
    e.preventDefault();
    onContextMenu({ x: e.clientX, y: e.clientY });
  };

  return (
    <div
      ref={hostRef}
      className="h-full flex flex-col min-h-0"
      onPointerDownCapture={handlePointerDownCapture}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchCancel}
      onMouseDown={handleMouseDown}
      onAuxClick={handleAuxClick}
      onContextMenu={handleContextMenu}
    >
      <div
        ref={scrollerRef}
        className={`tiptap-editor${showLineNumbers ? "" : " hide-ir-line-numbers"} flex-1 min-h-0 relative`}
      >
        <EditorContent editor={editor} />
        {tableToolbar && editor && !editor.isDestroyed && (
          <TableFloatingToolbarComponent
            editor={editor}
            tableElement={tableToolbar.table}
            onClose={() => setTableToolbar(null)}
          />
        )}
      </div>
    </div>
  );
});

export default WebEditor;
