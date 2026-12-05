// 网页源码编辑器（CodeMirror 6）：
// - 使用 Compartment 动态响应 readOnly 变更；
// - 外部同步 value 时附加 Annotation 标记，严防触发 onChange 死循环；
// - 粘贴图片走 /api/assets 上传。
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  placeholder,
} from "@codemirror/view";
import { Annotation, Compartment, EditorState } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { tydoraMarkdownLanguage } from "@/Editor/markdown-language";

const externalSync = Annotation.define<boolean>();

const mdHighlight = HighlightStyle.define([
  { tag: tags.heading1, color: "var(--text-heading, inherit)", fontSize: "1.45em", fontWeight: "bold" },
  { tag: tags.heading2, color: "var(--text-heading, inherit)", fontSize: "1.25em", fontWeight: "bold" },
  { tag: tags.heading3, color: "var(--text-heading, inherit)", fontSize: "1.1em", fontWeight: "bold" },
  { tag: tags.heading4, color: "var(--text-heading, inherit)", fontWeight: "bold" },
  { tag: tags.heading5, color: "var(--text-heading, inherit)", fontWeight: "bold" },
  { tag: tags.heading6, color: "var(--text-heading, inherit)", fontWeight: "bold" },
  { tag: tags.emphasis, fontStyle: "italic", color: "var(--text-emphasis, inherit)" },
  { tag: tags.strong, fontWeight: "bold", color: "var(--text-strong, inherit)" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--text-secondary)" },
  { tag: tags.link, color: "var(--text-link, var(--accent))" },
  { tag: tags.url, color: "var(--text-url, var(--accent))", textDecoration: "underline" },
  { tag: tags.string, color: "var(--hljs-string)" },
  { tag: tags.keyword, color: "var(--hljs-keyword)" },
  { tag: tags.atom, color: "var(--hljs-built_in)" },
  { tag: tags.bool, color: "var(--hljs-keyword)" },
  { tag: tags.number, color: "var(--hljs-number)" },
  { tag: tags.comment, color: "var(--hljs-comment)", fontStyle: "italic" },
  { tag: tags.monospace, fontFamily: "var(--font-mono, Consolas, monospace)" },
  { tag: tags.processingInstruction, color: "var(--hljs-keyword)" },
  { tag: tags.special(tags.string), color: "var(--hljs-string)" },
  { tag: tags.contentSeparator, color: "var(--text-secondary)" },
  { tag: tags.meta, color: "var(--hljs-comment)" },
]);

const cmTheme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "var(--text-primary)",
    fontSize: "15px",
    height: "100%",
  },
  ".cm-content": {
    fontFamily: "var(--font-mono, Consolas, monospace)",
    caretColor: "var(--accent)",
    padding: "0 0 8rem 0",
  },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
  "&.cm-focused": { outline: "none" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--text-tertiary)",
    border: "none",
    paddingRight: "8px",
  },
  ".cm-activeLine": { backgroundColor: "rgba(var(--accent-rgb, 137, 180, 250), 0.06)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text-secondary)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "rgba(var(--accent-rgb, 137, 180, 250), 0.28) !important",
  },
  ".cm-line": { padding: "0 2px", lineHeight: "1.7" },
  ".cm-placeholder": { color: "var(--text-tertiary)" },
});

export interface WebSourceHandle {
  insert: (t: string) => void;
  wrap: (pre: string, suf: string, ph: string) => void;
  focus: () => void;
  select: (from: number, to: number) => void;
  cursor: () => number;
  getScrollTop: () => number;
  setScrollTop: (top: number) => void;
  scrollToLine: (lineNumber: number) => void;
}

interface WebSourceEditorProps {
  value: string;
  onChange: (v: string) => void;
  readOnly?: boolean;
  onUploadImage?: (file: File) => Promise<string | null>;
}

const WebSourceEditor = forwardRef<WebSourceHandle, WebSourceEditorProps>(
  function WebSourceEditor({ value, onChange, readOnly = false, onUploadImage }, ref) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const readOnlyCompartmentRef = useRef(new Compartment());
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onUploadRef = useRef(onUploadImage);
    onUploadRef.current = onUploadImage;
    const readOnlyRef = useRef(readOnly);
    readOnlyRef.current = readOnly;
    const initialDocRef = useRef(value);

    useImperativeHandle(
      ref,
      () => ({
        insert: (t: string) => {
          const v = viewRef.current;
          if (!v || readOnlyRef.current) return;
          v.dispatch(v.state.replaceSelection(t));
          v.focus();
        },
        wrap: (pre: string, suf: string, ph: string) => {
          const v = viewRef.current;
          if (!v || readOnlyRef.current) return;
          const { from, to } = v.state.selection.main;
          const sel = v.state.sliceDoc(from, to) || ph;
          v.dispatch({
            changes: { from, to, insert: pre + sel + suf },
            selection: { anchor: from + pre.length, head: from + pre.length + sel.length },
          });
          v.focus();
        },
        focus: () => viewRef.current?.focus(),
        select: (from: number, to: number) => {
          const v = viewRef.current;
          if (!v) return;
          const max = v.state.doc.length;
          v.dispatch({
            selection: {
              anchor: Math.max(0, Math.min(from, max)),
              head: Math.max(0, Math.min(to, max)),
            },
            scrollIntoView: true,
          });
          v.focus();
        },
        cursor: () => viewRef.current?.state.selection.main.head ?? 0,
        getScrollTop: () => viewRef.current?.scrollDOM.scrollTop ?? 0,
        setScrollTop: (top: number) => {
          if (viewRef.current) viewRef.current.scrollDOM.scrollTop = top;
        },
        scrollToLine: (lineNumber: number) => {
          const v = viewRef.current;
          if (!v) return;
          const clamped = Math.max(1, Math.min(lineNumber, v.state.doc.lines));
          const line = v.state.doc.line(clamped);
          v.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
          v.focus();
        },
      }),
      [],
    );

    useEffect(() => {
      const roCompartment = readOnlyCompartmentRef.current;
      const view = new EditorView({
        parent: hostRef.current!,
        state: EditorState.create({
          doc: initialDocRef.current,
          extensions: [
            lineNumbers(),
            highlightActiveLine(),
            highlightActiveLineGutter(),
            history(),
            bracketMatching(),
            indentOnInput(),
            keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
            markdown({ base: tydoraMarkdownLanguage }),
            syntaxHighlighting(mdHighlight),
            EditorView.lineWrapping,
            placeholder("开始写作..."),
            cmTheme,
            roCompartment.of([
              EditorView.editable.of(!readOnlyRef.current),
              EditorState.readOnly.of(readOnlyRef.current),
            ]),
            EditorView.domEventHandlers({
              paste: (event) => {
                if (readOnlyRef.current || !onUploadRef.current) return false;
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
            }),
            EditorView.updateListener.of((u) => {
              if (!u.docChanged) return;
              // 忽略由外部 props 同步产生的事务，杜绝 onChange 死循环
              if (u.transactions.every((tr) => tr.annotation(externalSync))) return;
              onChangeRef.current(u.state.doc.toString());
            }),
          ],
        }),
      });
      viewRef.current = view;
      return () => {
        view.destroy();
        viewRef.current = null;
      };
    }, []);

    // 使用 Compartment 动态响应 readOnly
    useEffect(() => {
      const v = viewRef.current;
      if (!v) return;
      v.dispatch({
        effects: readOnlyCompartmentRef.current.reconfigure([
          EditorView.editable.of(!readOnly),
          EditorState.readOnly.of(readOnly),
        ]),
      });
    }, [readOnly]);

    // 外部 value 同步（附带 externalSync annotation）
    useEffect(() => {
      const v = viewRef.current;
      if (v && value !== v.state.doc.toString()) {
        v.dispatch({
          changes: { from: 0, to: v.state.doc.length, insert: value },
          annotations: externalSync.of(true),
        });
      }
    }, [value]);

    return <div ref={hostRef} className="h-full w-full" />;
  },
);

export default WebSourceEditor;
