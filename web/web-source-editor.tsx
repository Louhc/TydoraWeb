// 網頁源碼編輯器：遷自桌面 CodeMirror 精髓（去掉 vim／多語言／leader），
// 保留 markdown 語法高亮（tydoraMarkdownLanguage 含模板 tag）、自帶 undo/redo 歷史、
// 行號、活躍行、括號匹配、主題選中色。取代 textarea（順帶消掉右下角 resize 拖框）。
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, placeholder } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { tydoraMarkdownLanguage } from "@/Editor/markdown-language";

const mdHighlight = HighlightStyle.define([
  { tag: tags.heading1, color: "var(--text-heading, inherit)", fontSize: "1.5em", fontWeight: "bold" },
  { tag: tags.heading2, color: "var(--text-heading, inherit)", fontSize: "1.3em", fontWeight: "bold" },
  { tag: tags.heading3, color: "var(--text-heading, inherit)", fontSize: "1.1em", fontWeight: "bold" },
  { tag: tags.heading4, color: "var(--text-heading, inherit)", fontWeight: "bold" },
  { tag: tags.heading5, color: "var(--text-heading, inherit)", fontWeight: "bold" },
  { tag: tags.heading6, color: "var(--text-heading, inherit)", fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic", color: "var(--text-emphasis, inherit)" },
  { tag: tags.strong, fontWeight: "bold", color: "var(--text-strong, inherit)" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--text-secondary, #999)" },
  { tag: tags.link, color: "var(--text-link, var(--accent, #0969da))" },
  { tag: tags.url, color: "var(--text-url, var(--accent, #0969da))", textDecoration: "underline" },
  { tag: tags.string, color: "var(--hljs-string, #a5d6ff)" },
  { tag: tags.keyword, color: "var(--hljs-keyword, #ff7b72)" },
  { tag: tags.atom, color: "var(--hljs-built_in, #ffa657)" },
  { tag: tags.bool, color: "var(--hljs-keyword, #ff7b72)" },
  { tag: tags.number, color: "var(--hljs-number, #79c0ff)" },
  { tag: tags.comment, color: "var(--hljs-comment, #8b949e)", fontStyle: "italic" },
  { tag: tags.monospace, fontFamily: "var(--font-mono, Consolas, monospace)" },
  { tag: tags.processingInstruction, color: "var(--hljs-keyword, #ff7b72)" },
  { tag: tags.special(tags.string), color: "var(--hljs-string, #a5d6ff)" },
  { tag: tags.contentSeparator, color: "var(--text-secondary, #999)" },
  { tag: tags.meta, color: "var(--hljs-comment, #8b949e)" },
]);

const cmTheme = EditorView.theme({
  "&": { backgroundColor: "transparent", color: "var(--text-primary)", fontSize: "15px", height: "100%" },
  ".cm-content": { fontFamily: "var(--font-mono, Consolas, monospace)", caretColor: "var(--accent)", padding: "0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
  "&.cm-focused": { outline: "none" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--text-tertiary)", border: "none" },
  ".cm-activeLine": { backgroundColor: "rgba(var(--accent-rgb, 137, 180, 250), 0.06)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text-secondary)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "rgba(var(--accent-rgb, 137, 180, 250), 0.3) !important" },
  ".cm-line": { padding: "0 2px" },
  ".cm-placeholder": { color: "var(--text-tertiary)" },
}, { dark: true });

export interface WebSourceHandle { insert: (t: string) => void; wrap: (pre: string, suf: string, ph: string) => void; focus: () => void; select: (from: number, to: number) => void; cursor: () => number; }

const WebSourceEditor = forwardRef<WebSourceHandle, { value: string; onChange: (v: string) => void; readOnly?: boolean }>(
  function WebSourceEditor({ value, onChange, readOnly }, ref) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const onChangeRef = useRef(onChange); onChangeRef.current = onChange;
    const initial = useRef(value);

    useImperativeHandle(ref, () => ({
      insert: (t: string) => { const v = viewRef.current; if (!v) return; v.dispatch(v.state.replaceSelection(t)); v.focus(); },
      wrap: (pre: string, suf: string, ph: string) => {
        const v = viewRef.current; if (!v) return;
        const { from, to } = v.state.selection.main;
        const sel = v.state.sliceDoc(from, to) || ph;
        v.dispatch({ changes: { from, to, insert: pre + sel + suf }, selection: { anchor: from + pre.length, head: from + pre.length + sel.length } });
        v.focus();
      },
      focus: () => viewRef.current?.focus(),
      select: (from: number, to: number) => { const v = viewRef.current; if (!v) return; v.dispatch({ selection: { anchor: from, head: to } }); v.focus(); },
      cursor: () => viewRef.current?.state.selection.main.head ?? 0,
    }), []);

    useEffect(() => {
      const view = new EditorView({
        parent: hostRef.current!,
        state: EditorState.create({
          doc: initial.current,
          extensions: [
            lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(),
            history(), bracketMatching(), indentOnInput(),
            keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
            markdown({ base: tydoraMarkdownLanguage }),
            syntaxHighlighting(mdHighlight),
            EditorView.lineWrapping,
            placeholder("开始写作..."),
            cmTheme,
            EditorView.editable.of(!readOnly),
            EditorState.readOnly.of(!!readOnly),
            EditorView.updateListener.of((u) => { if (u.docChanged) onChangeRef.current(u.state.doc.toString()); }),
          ],
        }),
      });
      viewRef.current = view;
      return () => { view.destroy(); viewRef.current = null; };
    }, []);

    // 外部 value 變化（如切換笔记由 key 重掛；此處兜底同步）
    useEffect(() => {
      const v = viewRef.current;
      if (v && value !== v.state.doc.toString()) {
        v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
      }
    }, [value]);

    return <div ref={hostRef} className="h-full w-full" />;
  },
);
export default WebSourceEditor;
