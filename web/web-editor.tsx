// 網頁版精簡編輯器：只留博客所需能力。
// 砍：mermaid、思维导图、vim、wikilink、tag、frontmatter、
//     搜索/标题高亮、代码块/表格浮动工具栏、Toc。
// 留：核心格式 + 表格/任务列表 + KaTeX 数学 + 下划线/注音/行内模板 + callout + 链接字面量
//     + lowlight 代碼高亮（common 37 語；全語言懶加載未遷）。
// 序列化与桌面同源：tiptap-markdown 同配置 + 空段落互逆规则（installEmptyParagraphRule）。
import React from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { Editor, Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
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
import { TydoraHighlight } from "@/Editor/extensions/highlight-ext";
import { Markdown } from "tiptap-markdown";
import { Math as MathExtension } from "@/Editor/extensions/math";
import { Underline } from "@/Editor/extensions/underline";
import { Ruby } from "@/Editor/extensions/ruby";
import { Toc } from "@/Editor/extensions/toc";
import { CodeBlockToolbar } from "@/Editor/extensions/code-block-toolbar";
import { TableFloatingToolbar } from "@/Editor/extensions/table-floating-toolbar";
import { TableFloatingToolbar as TableFloatingToolbarComponent } from "@/Editor/TableFloatingToolbar";
import { SearchHighlight } from "@/Editor/extensions/search-highlight";
import { WikiLink } from "@/Editor/extensions/wiki-link";
import { Tag } from "@/Editor/extensions/tag";
import { TemplateLive } from "@/Editor/extensions/template-live";
import { Callout } from "@/Editor/extensions/callout";
import { StripStyle } from "@/Editor/extensions/strip-style";
import { HardBreakCleanup } from "@/Editor/extensions/hardbreak-cleanup";
import { LinkSource } from "@/Editor/extensions/link-source";
import { RubyMeasure } from "@/Editor/ruby-measure";
import { installEmptyParagraphRule, installMarkdownRuleOnce } from "@/Editor/extensions/markdown-setup";
import { useSmoothCaret } from "@/Editor/useSmoothCaret";

// 代碼配色 github-dark（桌面黑黄默認代碼主題同款 token 變量）
export const CODE_THEME_VARS: Record<string, string> = {
  "--hljs-keyword": "#ff7b72",
  "--hljs-string": "#a5d6ff",
  "--hljs-comment": "#8b949e",
  "--hljs-number": "#79c0ff",
  "--hljs-built_in": "#ffa657",
};

// 混排列表分裂規則：markdown-it 会把同符號的「普通列表＋任務列表」併成一個 loose list，
// PM 再拆時在頭部留下空 taskList（憑空多一個空復選框，源碼↔IR 不一致）。
// 解析期把頂層混排項的符號換掉强制分塊；只改解析源碼，序列化仍寫原符號／原空行（往返逐字节）。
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
              let inList = false, kind: string | null = null, marker: string | null = null;
              let changed = false;
              for (let i = 0; i < lines.length; i++) {
                const m = lines[i].match(/^(\s*)([-*+])\s+(\[[ xX]\]\s+)?/);
                if (m && m[1].length === 0) {
                  const k = m[3] ? "task" : "plain";
                  if (inList && k !== kind && m[2] === marker) {
                    const alt: string = m[2] === "-" ? "*" : "-";
                    lines[i] = alt + lines[i].slice(1);
                    marker = alt; kind = k; changed = true;
                  } else if (!inList) { inList = true; kind = k; marker = m[2]; }
                  else { kind = k; }
                } else if (!m && lines[i].trim() !== "" && !/^\s/.test(lines[i])) {
                  inList = false; kind = null; marker = null;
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

export function buildWebExtensions() {
  (window as any).__dbg = { Editor, buildWebExtensions };
  return [
      StarterKit.configure({
        paragraph: false, codeBlock: false, link: false, bold: false, italic: false,
        strike: false, code: false, blockquote: false, bulletList: false, orderedList: false,
        listItem: false, heading: false, hardBreak: false,
      }),
      Paragraph.extend({
        addStorage() {
          return {
            markdown: {
              serialize(state: any, node: any) {
                const hasInlineAtom = node.content.content.some((c: any) => !c.isText);
                if (!hasInlineAtom && !node.textContent.trim()) { state.write("\n\n"); return; }
                state.renderInline(node);
                state.closeBlock(node);
              },
              parse: { setup(md: any) { installEmptyParagraphRule(md); } },
            },
          };
        },
        addAttributes() {
          return {
            textAlign: {
              default: null,
              parseHTML: (el: HTMLElement) => el.style.textAlign || null,
              renderHTML: (attrs: any) => (attrs.textAlign ? { style: `text-align: ${attrs.textAlign}` } : {}),
            },
          };
        },
      }),
      Bold, Italic, Strike, Code, Blockquote, BulletList, OrderedList, ListItem,
      TaskList, TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }), TableRow, TableCell, TableHeader,
      Heading.configure({ levels: [1, 2, 3, 4, 5, 6] }), HardBreak,
      Link.configure({ openOnClick: false }),
      Image.configure({ inline: true }).extend({
        // 圖片寬度 `![alt|466](src)`（Obsidian 風格）：parse／serialize 往返逐字节，顯示層 width 屬性。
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
                state.write("![" + state.esc(alt) + "](" + src + (node.attrs.title ? ' "' + node.attrs.title.replace(/"/g, '\\"') + '"' : "") + ")");
              },
              parse: {
                setup(md: any) {
                  if ((md as any).__tydoraImageWidthPatched) return;
                  (md as any).__tydoraImageWidthPatched = true;
                  const esc = (v: string) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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
        // 顯示層把 /assets/ 前綴解析到本实例 assets base；序列化仍用 attrs.src 原值（逐字节不变）
        renderHTML({ HTMLAttributes }) {
          const src = String(HTMLAttributes.src || "");
          const base = (window as any).__blogAssetsBase || "/assets";
          const out = src.startsWith("/assets/") ? base + src.slice(7) : src;
          return ["img", { ...HTMLAttributes, src: out }];
        },
      }),
      CodeBlockLowlight.configure({ lowlight: createLowlight(common) }), TydoraHighlight.configure({ multicolor: true }), TextColor,
      Markdown.configure({ html: true, breaks: true, transformPastedText: true, transformCopiedText: true }),
      StripStyle, HardBreakCleanup, LinkSource,
      Callout,
      MathExtension.configure({ onClick: () => {} }),
      Ruby, RubyMeasure, Underline, TemplateLive,
      Toc,
      CodeBlockToolbar, TableFloatingToolbar,
      SearchHighlight,
      WikiLink, Tag,
      MixedListSplit as any,
  ];
}

export default function WebEditor({ value, onChange, showToolbar = true, editable = true }: { value: string; onChange: (md: string) => void; showToolbar?: boolean; editable?: boolean }) {
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const editor = useEditor({
    immediatelyRender: false,
    editable,
    extensions: buildWebExtensions(),
    content: value,
    onUpdate: ({ editor: ed }) => {
      onChangeRef.current((ed.storage as any).markdown.getMarkdown());
    },
  });

  // 桌面同款自繪光标（原生 caret 透明＋.tydora-caret 平滑滑動/淡入淡出）✓
  useSmoothCaret(editor, hostRef, true);

  // 表格浮動工具栏：extension 發事件，此處掛组件（同桌面 TipTapEditor）
  const [tableToolbar, setTableToolbar] = React.useState<{ table: HTMLElement } | null>(null);
  React.useEffect(() => {
    const show = (e: Event) => { const t = (e as CustomEvent).detail?.table; if (t && editor) setTableToolbar({ table: t }); };
    const hide = () => setTableToolbar(null);
    window.addEventListener("table-toolbar-show", show);
    window.addEventListener("table-toolbar-hide", hide);
    return () => { window.removeEventListener("table-toolbar-show", show); window.removeEventListener("table-toolbar-hide", hide); };
  }, [editor]);

  const btn: React.CSSProperties = { padding: "2px 8px", borderRadius: 5, border: "1px solid var(--border,#333)", background: "transparent", color: "inherit", cursor: "pointer", fontSize: 12 };
  const run = (fn: (c: any) => any) => () => { if (editor) fn(editor.chain().focus()); };
  const insertMath = () => {
    const latex = window.prompt("LaTeX（行内）", "\\frac12");
    if (latex && editor) editor.chain().focus().insertContent({ type: "inlineMath", attrs: { latex } }).run();
  };
  const insertBlockMath = () => {
    const latex = window.prompt("LaTeX（块级）", "E=mc^2");
    if (latex && editor) editor.chain().focus().insertContent({ type: "blockMath", attrs: { latex } }).run();
  };
  return (
    <div ref={hostRef} style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      {showToolbar && (
      <div style={{ display: "flex", gap: 4, padding: "6px 10px", borderBottom: "1px solid var(--border,#333)", flexWrap: "wrap" }}>
        <button style={btn} onClick={run((c) => c.toggleBold().run())}><b>B</b></button>
        <button style={btn} onClick={run((c) => c.toggleItalic().run())}><i>I</i></button>
        <button style={btn} onClick={run((c) => c.toggleStrike().run())}><s>S</s></button>
        <button style={btn} onClick={run((c) => c.toggleCode().run())}>code</button>
        <button style={btn} onClick={run((c) => c.toggleHeading({ level: 1 }).run())}>H1</button>
        <button style={btn} onClick={run((c) => c.toggleHeading({ level: 2 }).run())}>H2</button>
        <button style={btn} onClick={run((c) => c.toggleHeading({ level: 3 }).run())}>H3</button>
        <button style={btn} onClick={run((c) => c.toggleBulletList().run())}>• list</button>
        <button style={btn} onClick={run((c) => c.toggleOrderedList().run())}>1. list</button>
        <button style={btn} onClick={run((c) => c.toggleTaskList().run())}>☑ task</button>
        <button style={btn} onClick={run((c) => c.toggleBlockquote().run())}>quote</button>
        <button style={btn} onClick={run((c) => c.toggleCodeBlock().run())}>codeblock</button>
        <button style={btn} onClick={run((c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}>table</button>
        <button style={btn} onClick={insertMath}>$ math</button>
        <button style={btn} onClick={insertBlockMath}>$$ block</button>
        <button style={btn} onClick={run((c) => c.insertContent("{{Wavy|||波浪}}").run())}>wavy</button>
        <button style={btn} onClick={run((c) => c.insertContent('{{Color|red|紅}}').run())}>color</button>
        <button style={btn} onClick={run((c) => c.insertContent('{{Hilite|yellow|黃}}').run())}>hilite</button>
        <button style={btn} onClick={run((c) => c.insertContent('{{Ruby|漢字|かんじ}}').run())}>ruby</button>
      </div>
      )}
      <div className="tiptap-editor hide-ir-line-numbers" style={{ flex: 1, minHeight: 0, height: "auto", position: "relative" }}>
        <EditorContent editor={editor} />
        {tableToolbar && editor && (
          <TableFloatingToolbarComponent
            editor={editor}
            tableElement={tableToolbar.table}
            onClose={() => setTableToolbar(null)}
            onContentChange={(md) => { editor.commands.setContent(md); }}
          />
        )}
      </div>
    </div>
  );
}
