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
import { Annotation, Compartment, EditorState, Transaction } from "@codemirror/state";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  indentOnInput,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import {
  templateErrorShorthandTag,
  templateShorthandTag,
  tydoraMarkdownLanguage,
} from "@/Editor/markdown-language";
import type { ModeSyncAnchor } from "./editor/commands";
import { extractRawFrontmatterBlock } from "@shared/frontmatter-format";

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
  { tag: tags.typeName, color: "var(--hljs-string, #2da44e)", fontWeight: "600" },
  { tag: tags.tagName, color: "var(--accent)" },
  { tag: tags.escape, color: "var(--hljs-built_in, var(--accent))" },
  { tag: tags.bracket, color: "var(--hljs-built_in, #d97706)" },
  { tag: tags.operator, color: "var(--hljs-keyword, #c678dd)" },
  { tag: tags.monospace, fontFamily: "var(--font-mono, Consolas, monospace)" },
  { tag: tags.processingInstruction, color: "var(--hljs-keyword)" },
  { tag: tags.special(tags.string), color: "var(--hljs-string)" },
  { tag: tags.contentSeparator, color: "var(--text-secondary)" },
  { tag: tags.meta, color: "var(--hljs-comment)" },
  { tag: templateShorthandTag, color: "var(--accent)" },
  {
    tag: templateErrorShorthandTag,
    color: "var(--danger, #e06c75)",
    textDecoration: "underline wavy var(--danger, #e06c75)",
  },
]);

const cmTheme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "var(--text-primary)",
    fontSize: "var(--font-mono-size, 14px)",
    height: "100%",
  },
  ".cm-content": {
    fontFamily: "var(--font-mono, Consolas, monospace)",
    caretColor: "var(--accent)",
    padding: "0 0 calc(8rem + var(--editor-end-scroll-space, 0px)) 0",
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
  ".cm-line": { padding: "0 2px", lineHeight: "var(--code-line-height, 1.55)" },
  ".cm-placeholder": { color: "var(--text-tertiary)" },
});

export interface WebSourceHandle {
  insert: (t: string) => void;
  wrap: (pre: string, suf: string, ph: string) => void;
  getSelection: () => { from: number; to: number; text: string };
  replaceRange: (from: number, to: number, text: string) => void;
  focus: () => void;
  select: (from: number, to: number) => void;
  cursor: () => number;
  getScrollTop: () => number;
  setScrollTop: (top: number) => void;
  scrollToLine: (lineNumber: number) => void;
  captureModeAnchor: () => ModeSyncAnchor | null;
  restoreModeAnchor: (anchor: ModeSyncAnchor) => void;
}

interface WebSourceEditorProps {
  value: string;
  onChange: (v: string) => void;
  readOnly?: boolean;
  showLineNumbers?: boolean;
  typewriterMode?: boolean;
  onUploadImage?: (file: File) => Promise<string | null>;
}

const WebSourceEditor = forwardRef<WebSourceHandle, WebSourceEditorProps>(
  function WebSourceEditor(
    { value, onChange, readOnly = false, showLineNumbers = true, typewriterMode = false, onUploadImage },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const readOnlyCompartmentRef = useRef(new Compartment());
    const lineNumbersCompartmentRef = useRef(new Compartment());
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onUploadRef = useRef(onUploadImage);
    onUploadRef.current = onUploadImage;
    const readOnlyRef = useRef(readOnly);
    readOnlyRef.current = readOnly;
    const showLineNumbersRef = useRef(showLineNumbers);
    showLineNumbersRef.current = showLineNumbers;
    const typewriterRef = useRef(typewriterMode);
    typewriterRef.current = typewriterMode;
    const pointerDownRef = useRef(false);
    const initialDocRef = useRef(value);
    const pendingAnchorRef = useRef<ModeSyncAnchor | null>(null);

    const applyModeAnchor = (v: EditorView, anchor: ModeSyncAnchor) => {
      const max = v.state.doc.length;
      const cursor = Math.max(0, Math.min(anchor.mdCursor, max));
      v.dispatch({
        selection: { anchor: cursor, head: cursor },
        scrollIntoView: false,
      });

      const alignScroll = () => {
        const sc = v.scrollDOM;
        const scRect = sc.getBoundingClientRect();
        if (anchor.cursorViewportY !== null) {
          try {
            const block = v.lineBlockAt(cursor);
            sc.scrollTop = Math.max(0, block.top - anchor.cursorViewportY);
            v.focus();
            return;
          } catch {
            /* fall through */
          }
        }
        if (anchor.mdTop > 0) {
          try {
            const topPos = Math.max(0, Math.min(anchor.mdTop, v.state.doc.length));
            const block = v.lineBlockAt(topPos);
            sc.scrollTop = Math.max(0, block.top - 20);
            return;
          } catch {
            /* fall through */
          }
        }
        const maxScroll = Math.max(0, sc.scrollHeight - scRect.height);
        if (maxScroll > 0 && anchor.scrollRatio > 0) {
          sc.scrollTop = Math.round(anchor.scrollRatio * maxScroll);
        }
      };

      requestAnimationFrame(() => {
        alignScroll();
        requestAnimationFrame(alignScroll);
      });
    };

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
        getSelection: () => {
          const v = viewRef.current;
          if (!v) return { from: 0, to: 0, text: "" };
          const { from, to } = v.state.selection.main;
          return { from, to, text: v.state.sliceDoc(from, to) };
        },
        replaceRange: (from: number, to: number, text: string) => {
          const v = viewRef.current;
          if (!v) return;
          const max = v.state.doc.length;
          const safeFrom = Math.max(0, Math.min(from, max));
          const safeTo = Math.max(safeFrom, Math.min(to, max));
          v.dispatch({
            changes: { from: safeFrom, to: safeTo, insert: text },
            selection: { anchor: safeFrom + text.length },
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
        captureModeAnchor: () => {
          const v = viewRef.current;
          if (!v) return null;
          const sc = v.scrollDOM;
          const scRect = sc.getBoundingClientRect();
          const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
          const scrollRatio = maxScroll > 0 ? sc.scrollTop / maxScroll : 0;
          const mdCursor = v.state.selection.main.head;

          let cursorViewportY: number | null = null;
          try {
            const coords = v.coordsAtPos(mdCursor);
            if (coords && coords.top >= scRect.top - 4 && coords.bottom <= scRect.bottom + 4) {
              cursorViewportY = Math.max(0, Math.min(scRect.height - 24, coords.top - scRect.top));
            }
          } catch {
            cursorViewportY = null;
          }

          let mdTop = 0;
          try {
            const topBlock = v.lineBlockAtHeight(sc.scrollTop + 20);
            mdTop = topBlock.from;
          } catch {
            mdTop = 0;
          }

          return { mdCursor, mdTop, cursorViewportY, scrollRatio };
        },
        restoreModeAnchor: (anchor: ModeSyncAnchor) => {
          const v = viewRef.current;
          if (!v) {
            pendingAnchorRef.current = anchor;
            return;
          }
          applyModeAnchor(v, anchor);
        },
      }),
      [],
    );

    useEffect(() => {
      const roCompartment = readOnlyCompartmentRef.current;
      const lnCompartment = lineNumbersCompartmentRef.current;
      const onPointerUp = () => {
        pointerDownRef.current = false;
      };
      window.addEventListener("pointerup", onPointerUp);
      const view = new EditorView({
        parent: hostRef.current!,
        state: EditorState.create({
          doc: initialDocRef.current,
          extensions: [
            lnCompartment.of(
              showLineNumbersRef.current ? [lineNumbers(), highlightActiveLineGutter()] : [],
            ),
            highlightActiveLine(),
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
              pointerdown: () => {
                pointerDownRef.current = true;
                return false;
              },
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
              if (
                typewriterRef.current &&
                !pointerDownRef.current &&
                u.view.hasFocus &&
                (u.selectionSet || u.docChanged) &&
                u.state.selection.main.empty
              ) {
                const head = u.state.selection.main.head;
                requestAnimationFrame(() => {
                  const v = viewRef.current;
                  if (!v || !typewriterRef.current || pointerDownRef.current) return;
                  try {
                    const block = v.lineBlockAt(head);
                    const sc = v.scrollDOM;
                    const targetTop = Math.max(0, block.top - sc.clientHeight * 0.45);
                    if (Math.abs(sc.scrollTop - targetTop) > 6) {
                      sc.scrollTop = targetTop;
                    }
                  } catch {
                    /* ignore */
                  }
                });
              }
              if (!u.docChanged) return;
              // 忽略由外部 props 同步产生的事务，杜绝 onChange 死循环
              if (u.transactions.every((tr) => tr.annotation(externalSync))) return;
              onChangeRef.current(u.state.doc.toString());
            }),
          ],
        }),
      });
      viewRef.current = view;
      if (pendingAnchorRef.current) {
        const anchor = pendingAnchorRef.current;
        pendingAnchorRef.current = null;
        applyModeAnchor(view, anchor);
      }
      return () => {
        window.removeEventListener("pointerup", onPointerUp);
        view.destroy();
        viewRef.current = null;
      };
    }, []);

    // 使用 Compartment 动态响应行号开关
    useEffect(() => {
      const v = viewRef.current;
      if (!v) return;
      v.dispatch({
        effects: lineNumbersCompartmentRef.current.reconfigure(
          showLineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : [],
        ),
      });
    }, [showLineNumbers]);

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
        const current = v.state.doc.toString();
        const currentFrontmatter = extractRawFrontmatterBlock(current);
        const nextFrontmatter = extractRawFrontmatterBlock(value);
        const changes = currentFrontmatter && nextFrontmatter && currentFrontmatter.rest === nextFrontmatter.rest
          ? { from: 0, to: currentFrontmatter.raw.length, insert: nextFrontmatter.raw }
          : { from: 0, to: current.length, insert: value };
        v.dispatch({
          changes,
          annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
        });
      }
    }, [value]);

    return <div ref={hostRef} className="h-full w-full" />;
  },
);

export default WebSourceEditor;
