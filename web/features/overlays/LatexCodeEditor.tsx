import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  drawSelection,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
} from "@codemirror/view";
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  syntaxHighlighting,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import type { LatexMacroMap } from "@shared/latex-preamble";
import {
  buildLatexCompletions,
  filterLatexCompletions,
  type LatexCompletionItem,
} from "./latexCompletions";

const externalSync = Annotation.define<boolean>();
const setErrorRangeEffect = StateEffect.define<{ from: number; to: number } | null>();

const errorMarkDecoration = Decoration.mark({ class: "cm-latex-error" });

const errorHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setErrorRangeEffect)) {
        const range = effect.value;
        if (!range) {
          next = Decoration.none;
        } else {
          const docLen = tr.state.doc.length;
          const from = Math.max(0, Math.min(range.from, docLen));
          const to = Math.max(from, Math.min(range.to, docLen));
          if (to > from) {
            next = Decoration.set([errorMarkDecoration.range(from, to)]);
          } else if (docLen > 0) {
            const fallbackFrom = Math.max(0, Math.min(from, docLen - 1));
            next = Decoration.set([errorMarkDecoration.range(fallbackFrom, fallbackFrom + 1)]);
          } else {
            next = Decoration.none;
          }
        }
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** 轻量 LaTeX 数学词法高亮（区分命令、环境名、括号、上下标、对齐符、数字、注释） */
const latexStreamLanguage = StreamLanguage.define<{ expectEnv: boolean }>({
  startState: () => ({ expectEnv: false }),
  token(stream, state) {
    if (stream.eatSpace()) return null;

    // 注释 % ...
    if (stream.peek() === "%") {
      stream.skipToEnd();
      state.expectEnv = false;
      return "comment";
    }

    // 环境名 {aligned}
    if (state.expectEnv && stream.peek() === "{") {
      stream.next();
      return "bracket";
    }
    if (state.expectEnv) {
      if (stream.match(/^[a-zA-Z0-9*]+/)) {
        state.expectEnv = false;
        return "typeName";
      }
      state.expectEnv = false;
    }

    // 反斜杠命令与换行符 \\
    if (stream.peek() === "\\") {
      if (stream.match(/^\\\\\*?/)) {
        return "operator";
      }
      if (stream.match(/^\\(?:begin|end)\b/)) {
        state.expectEnv = true;
        return "keyword";
      }
      if (stream.match(/^\\[a-zA-Z]+\*?/)) {
        return "tagName";
      }
      stream.next();
      if (!stream.eol()) stream.next();
      return "escape";
    }

    // 括号
    if (stream.match(/^[{}[\]()]/)) {
      return "bracket";
    }

    // 上下标、对齐符与常见运算符
    if (stream.match(/^[\^_&=<>\-+*/|]/)) {
      return "operator";
    }

    // 数字
    if (stream.match(/^\d+(?:\.\d+)?/)) {
      return "number";
    }

    stream.next();
    return null;
  },
});

const latexHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--hljs-keyword, var(--accent))", fontWeight: "600" },
  { tag: tags.typeName, color: "var(--hljs-string, #2da44e)", fontWeight: "600" },
  { tag: tags.tagName, color: "var(--accent)" },
  { tag: tags.escape, color: "var(--hljs-built_in, var(--accent))" },
  { tag: tags.bracket, color: "var(--hljs-built_in, #d97706)", fontWeight: "500" },
  { tag: tags.operator, color: "var(--hljs-keyword, #c678dd)" },
  { tag: tags.number, color: "var(--hljs-number, #d19a66)" },
  { tag: tags.comment, color: "var(--hljs-comment, var(--text-tertiary))", fontStyle: "italic" },
]);

const latexEditorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--bg-primary)",
    color: "var(--text-primary)",
    fontSize: "13px",
    fontFamily: "var(--font-mono, 'JetBrains Mono', Consolas, Menlo, monospace)",
    borderRadius: "12px",
    border: "1px solid color-mix(in srgb, var(--border-color, #444) 70%, transparent)",
    transition: "border-color 0.15s, box-shadow 0.15s",
    overflow: "hidden",
  },
  "&.cm-focused": {
    outline: "none",
    borderColor: "var(--accent)",
    boxShadow: "0 0 0 2px rgba(var(--accent-rgb, 74, 158, 255), 0.16)",
  },
  ".cm-scroller": {
    fontFamily: "inherit",
    lineHeight: "1.65",
    minHeight: "102px",
    maxHeight: "260px",
    overflow: "auto",
  },
  ".cm-content": {
    padding: "10px 14px",
    caretColor: "var(--accent)",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--text-tertiary)",
    border: "none",
    borderRight: "1px solid color-mix(in srgb, var(--border-color, #444) 40%, transparent)",
    paddingLeft: "4px",
    paddingRight: "4px",
    userSelect: "none",
  },
  ".cm-gutterElement": {
    padding: "0 4px 0 6px !important",
    minWidth: "22px",
    fontSize: "11px",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--text-secondary)",
  },
  ".cm-line": {
    padding: "0",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent)",
    borderLeftWidth: "2px",
    marginLeft: "-0.5px",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "rgba(var(--accent-rgb, 74, 158, 255), 0.25) !important",
  },
  ".cm-placeholder": {
    color: "var(--text-tertiary)",
  },
  "&.cm-focused .cm-matchingBracket": {
    backgroundColor: "rgba(var(--accent-rgb, 74, 158, 255), 0.16)",
    boxShadow: "inset 0 -1.5px 0 rgba(var(--accent-rgb, 74, 158, 255), 0.75)",
    borderRadius: "2px",
  },
  "&.cm-focused .cm-nonmatchingBracket": {
    backgroundColor: "rgba(229, 72, 77, 0.18)",
    boxShadow: "inset 0 -1.5px 0 rgba(229, 72, 77, 0.8)",
    borderRadius: "2px",
  },
  ".cm-latex-error": {
    textDecoration: "underline wavy var(--danger, #e5484d)",
    backgroundColor: "rgba(229, 72, 77, 0.14)",
    borderRadius: "2px",
  },
});

const AUTO_PAIR_OPEN: Record<string, string> = {
  "{": "}",
  "[": "]",
  "(": ")",
};
const AUTO_PAIR_CLOSE = new Set(["}", "]", ")"]);

export interface LatexCodeEditorHandle {
  focus: () => void;
  selectAll: () => void;
  insertSnippet: (insert: string, cursorOffset?: number) => void;
  applyFormatted: (formatted: string) => void;
}

export interface LatexErrorRange {
  from: number;
  to: number;
}

interface LatexCodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  showLineNumbers?: boolean;
  placeholder?: string;
  macros?: LatexMacroMap;
  errorRange?: LatexErrorRange | null;
  onConfirm?: () => void;
  onFormat?: () => void;
}

interface CompletionPopupState {
  from: number;
  to: number;
  items: LatexCompletionItem[];
  activeIndex: number;
  top: number;
  left: number;
}

function findCommandPrefixBefore(state: EditorState, pos: number): { from: number; query: string } | null {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const m = /\\[a-zA-Z]*$/.exec(before);
  if (!m) return null;
  const slashIdx = m.index;
  // 排除 `\\` 换行符后的字母
  let bs = 0;
  for (let i = slashIdx - 1; i >= 0 && before[i] === "\\"; i--) bs++;
  if (bs % 2 === 1) return null;
  return {
    from: line.from + slashIdx,
    query: m[0],
  };
}

const LatexCodeEditor = forwardRef<LatexCodeEditorHandle, LatexCodeEditorProps>(
  function LatexCodeEditor(
    {
      value,
      onChange,
      readOnly = false,
      showLineNumbers = true,
      placeholder = "",
      macros,
      errorRange = null,
      onConfirm,
      onFormat,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const readOnlyCompartmentRef = useRef(new Compartment());
    const lineNumbersCompartmentRef = useRef(new Compartment());
    const placeholderCompartmentRef = useRef(new Compartment());

    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const onConfirmRef = useRef(onConfirm);
    onConfirmRef.current = onConfirm;
    const onFormatRef = useRef(onFormat);
    onFormatRef.current = onFormat;
    const readOnlyRef = useRef(readOnly);
    readOnlyRef.current = readOnly;
    const showLineNumbersRef = useRef(showLineNumbers);
    showLineNumbersRef.current = showLineNumbers;
    const initialDocRef = useRef(value);

    const allCompletions = useMemo(() => buildLatexCompletions(macros), [macros]);
    const allCompletionsRef = useRef(allCompletions);
    allCompletionsRef.current = allCompletions;

    const [popup, setPopup] = useState<CompletionPopupState | null>(null);
    const popupRef = useRef<CompletionPopupState | null>(null);
    popupRef.current = popup;

    const closePopup = useCallback(() => {
      setPopup(null);
    }, []);

    const acceptCompletion = useCallback((item: LatexCompletionItem, stateOverride?: CompletionPopupState) => {
      const view = viewRef.current;
      const cur = stateOverride ?? popupRef.current;
      if (!view || !cur || readOnlyRef.current) return;
      const caret = cur.from + (item.cursorOffset ?? item.insert.length);
      view.dispatch({
        changes: { from: cur.from, to: cur.to, insert: item.insert },
        selection: EditorSelection.cursor(caret),
        scrollIntoView: true,
      });
      setPopup(null);
      view.focus();
    }, []);

    const acceptCompletionRef = useRef(acceptCompletion);
    acceptCompletionRef.current = acceptCompletion;

    const refreshCompletions = useCallback((view: EditorView) => {
      if (readOnlyRef.current || !view.hasFocus) {
        setPopup(null);
        return;
      }
      const sel = view.state.selection.main;
      if (!sel.empty) {
        setPopup(null);
        return;
      }
      const hit = findCommandPrefixBefore(view.state, sel.head);
      if (!hit) {
        setPopup(null);
        return;
      }
      const items = filterLatexCompletions(allCompletionsRef.current, hit.query, 10);
      if (items.length === 0) {
        setPopup(null);
        return;
      }
      // 完全精确匹配唯一一项且已无更长候选时不打扰
      if (items.length === 1 && items[0].label === hit.query) {
        setPopup(null);
        return;
      }
      const coords = view.coordsAtPos(sel.head);
      if (!coords) {
        setPopup(null);
        return;
      }
      const popupWidth = 260;
      const popupMaxHeight = 220;
      const left = Math.max(8, Math.min(coords.left, window.innerWidth - popupWidth - 12));
      const fitsBelow = coords.bottom + popupMaxHeight + 12 <= window.innerHeight;
      const top = fitsBelow ? coords.bottom + 4 : Math.max(8, coords.top - popupMaxHeight - 4);
      setPopup((prev) => ({
        from: hit.from,
        to: sel.head,
        items,
        activeIndex: prev && prev.from === hit.from ? Math.min(prev.activeIndex, items.length - 1) : 0,
        top,
        left,
      }));
    }, []);

    const refreshCompletionsRef = useRef(refreshCompletions);
    refreshCompletionsRef.current = refreshCompletions;

    useImperativeHandle(
      ref,
      () => ({
        focus: () => viewRef.current?.focus(),
        selectAll: () => {
          const v = viewRef.current;
          if (!v) return;
          v.focus();
          v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } });
        },
        insertSnippet: (insert: string, cursorOffset?: number) => {
          const v = viewRef.current;
          if (!v || readOnlyRef.current) return;
          const { from, to } = v.state.selection.main;
          const selected = v.state.sliceDoc(from, to);
          let text = insert;
          let nextCaret = from + (cursorOffset ?? text.length);

          if (selected && text.includes("{}")) {
            const idx = text.indexOf("{}");
            text = text.slice(0, idx + 1) + selected + text.slice(idx + 1);
            nextCaret = from + idx + 1 + selected.length + 1;
          }

          v.dispatch({
            changes: { from, to, insert: text },
            selection: EditorSelection.cursor(nextCaret),
            scrollIntoView: true,
          });
          setPopup(null);
          v.focus();
        },
        applyFormatted: (formatted: string) => {
          const v = viewRef.current;
          if (!v || readOnlyRef.current) return;
          const current = v.state.doc.toString();
          if (formatted === current) return;
          const prevHead = v.state.selection.main.head;
          const clamped = Math.min(prevHead, formatted.length);
          v.dispatch({
            changes: { from: 0, to: current.length, insert: formatted },
            selection: EditorSelection.cursor(clamped),
            scrollIntoView: true,
          });
          setPopup(null);
          v.focus();
        },
      }),
      [],
    );

    useEffect(() => {
      const roComp = readOnlyCompartmentRef.current;
      const lnComp = lineNumbersCompartmentRef.current;
      const phComp = placeholderCompartmentRef.current;

      const view = new EditorView({
        parent: hostRef.current!,
        state: EditorState.create({
          doc: initialDocRef.current,
          extensions: [
            lnComp.of(
              showLineNumbersRef.current ? [lineNumbers(), highlightActiveLineGutter()] : [],
            ),
            drawSelection(),
            history(),
            bracketMatching(),
            latexStreamLanguage,
            syntaxHighlighting(latexHighlightStyle),
            errorHighlightField,
            EditorView.lineWrapping,
            latexEditorTheme,
            phComp.of(cmPlaceholder(placeholder)),
            roComp.of([
              EditorView.editable.of(!readOnlyRef.current),
              EditorState.readOnly.of(readOnlyRef.current),
            ]),
            // 括号自动配对与跳过已有闭合符
            EditorView.inputHandler.of((v, from, to, text) => {
              if (readOnlyRef.current || text.length !== 1) return false;
              const closePair = AUTO_PAIR_OPEN[text];
              if (closePair) {
                const selected = v.state.sliceDoc(from, to);
                if (selected.length > 0) {
                  v.dispatch({
                    changes: { from, to, insert: `${text}${selected}${closePair}` },
                    selection: EditorSelection.range(from + 1, from + 1 + selected.length),
                  });
                } else {
                  v.dispatch({
                    changes: { from, to, insert: `${text}${closePair}` },
                    selection: EditorSelection.cursor(from + 1),
                  });
                }
                return true;
              }
              if (AUTO_PAIR_CLOSE.has(text) && from === to) {
                const nextChar = v.state.sliceDoc(to, to + 1);
                if (nextChar === text) {
                  v.dispatch({ selection: EditorSelection.cursor(to + 1) });
                  return true;
                }
              }
              return false;
            }),
            // 高优先级快捷键（补全导航、确认、格式化、\begin 自动闭合、退格删空括号对、Tab 两空格）
            keymap.of([
              {
                key: "ArrowDown",
                run: () => {
                  const cur = popupRef.current;
                  if (!cur) return false;
                  setPopup((p) => (p ? { ...p, activeIndex: (p.activeIndex + 1) % p.items.length } : null));
                  return true;
                },
              },
              {
                key: "ArrowUp",
                run: () => {
                  const cur = popupRef.current;
                  if (!cur) return false;
                  setPopup((p) =>
                    p ? { ...p, activeIndex: (p.activeIndex - 1 + p.items.length) % p.items.length } : null,
                  );
                  return true;
                },
              },
              {
                key: "Escape",
                run: () => {
                  if (!popupRef.current) return false;
                  setPopup(null);
                  return true;
                },
              },
              {
                key: "Mod-Enter",
                run: () => {
                  setPopup(null);
                  onConfirmRef.current?.();
                  return true;
                },
              },
              {
                key: "Shift-Alt-f",
                run: () => {
                  if (readOnlyRef.current) return false;
                  onFormatRef.current?.();
                  return true;
                },
              },
              {
                key: "Enter",
                run: (v) => {
                  const cur = popupRef.current;
                  if (cur) {
                    const item = cur.items[cur.activeIndex];
                    if (item) {
                      acceptCompletionRef.current(item, cur);
                      return true;
                    }
                  }
                  if (readOnlyRef.current) return false;
                  // 检测 \begin{env} 回车自动补齐 \end{env}
                  const sel = v.state.selection.main;
                  if (!sel.empty) return false;
                  const line = v.state.doc.lineAt(sel.head);
                  const before = line.text.slice(0, sel.head - line.from);
                  const after = line.text.slice(sel.head - line.from);
                  const m = /^(\s*)\\begin\{([a-zA-Z0-9*]+)\}(?:\[[^\]]*\])*(?:\{[^}]*\})*\s*$/.exec(before);
                  if (m && after.trim() === "") {
                    const indent = m[1];
                    const env = m[2];
                    const restDoc = v.state.sliceDoc(sel.head);
                    if (!restDoc.includes(`\\end{${env}}`)) {
                      const inserted = `\n${indent}  \n${indent}\\end{${env}}`;
                      v.dispatch({
                        changes: { from: sel.from, to: sel.to, insert: inserted },
                        selection: EditorSelection.cursor(sel.from + 1 + indent.length + 2),
                        scrollIntoView: true,
                      });
                      return true;
                    }
                  }
                  return false;
                },
              },
              {
                key: "Tab",
                run: (v) => {
                  const cur = popupRef.current;
                  if (cur) {
                    const item = cur.items[cur.activeIndex];
                    if (item) {
                      acceptCompletionRef.current(item, cur);
                      return true;
                    }
                  }
                  if (readOnlyRef.current) return false;
                  const { from, to } = v.state.selection.main;
                  v.dispatch({
                    changes: { from, to, insert: "  " },
                    selection: EditorSelection.cursor(from + 2),
                  });
                  return true;
                },
              },
              {
                key: "Backspace",
                run: (v) => {
                  if (readOnlyRef.current) return false;
                  const sel = v.state.selection.main;
                  if (!sel.empty || sel.from === 0) return false;
                  const prev = v.state.sliceDoc(sel.from - 1, sel.from);
                  const next = v.state.sliceDoc(sel.from, sel.from + 1);
                  if (AUTO_PAIR_OPEN[prev] && AUTO_PAIR_OPEN[prev] === next) {
                    v.dispatch({
                      changes: { from: sel.from - 1, to: sel.from + 1, insert: "" },
                      selection: EditorSelection.cursor(sel.from - 1),
                    });
                    return true;
                  }
                  return false;
                },
              },
              ...defaultKeymap,
              ...historyKeymap,
            ]),
            EditorView.domEventHandlers({
              keydown: (event) => {
                // 补全浮层打开时，Esc 仅关浮层，不冒泡触发 MathDialog 关闭
                if (event.key === "Escape" && popupRef.current) {
                  event.preventDefault();
                  event.stopPropagation();
                  setPopup(null);
                  return true;
                }
                return false;
              },
              blur: () => {
                window.setTimeout(() => {
                  if (!viewRef.current?.hasFocus) setPopup(null);
                }, 120);
                return false;
              },
            }),
            EditorView.updateListener.of((u) => {
              if (u.docChanged && !u.transactions.every((tr) => tr.annotation(externalSync))) {
                onChangeRef.current(u.state.doc.toString());
              }
              if (u.docChanged || u.selectionSet) {
                if (u.docChanged) {
                  refreshCompletionsRef.current(u.view);
                } else if (popupRef.current) {
                  refreshCompletionsRef.current(u.view);
                }
              }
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

    // 同步行号显示开关
    useEffect(() => {
      const v = viewRef.current;
      if (!v) return;
      v.dispatch({
        effects: lineNumbersCompartmentRef.current.reconfigure(
          showLineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : [],
        ),
      });
    }, [showLineNumbers]);

    // 同步 readOnly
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

    // 同步 placeholder
    useEffect(() => {
      const v = viewRef.current;
      if (!v) return;
      v.dispatch({
        effects: placeholderCompartmentRef.current.reconfigure(cmPlaceholder(placeholder)),
      });
    }, [placeholder]);

    // 同步外部 value
    useEffect(() => {
      const v = viewRef.current;
      if (!v) return;
      const current = v.state.doc.toString();
      if (value !== current) {
        v.dispatch({
          changes: { from: 0, to: current.length, insert: value },
          annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
        });
      }
    }, [value]);

    // 同步 KaTeX 报错波浪下划线
    useEffect(() => {
      const v = viewRef.current;
      if (!v) return;
      v.dispatch({
        effects: setErrorRangeEffect.of(errorRange),
      });
    }, [errorRange]);

    return (
      <>
        <div
          ref={hostRef}
          className="math-dialog-input w-full"
          data-latex-cm-editor="1"
        />
        {popup &&
          createPortal(
            <div
              className="fixed z-[10020] w-[260px] max-h-[220px] overflow-y-auto rounded-xl border border-t-border/80 bg-[var(--bg-surface)] shadow-xl py-1"
              style={{ top: popup.top, left: popup.left }}
              onMouseDown={(e) => e.preventDefault()}
              role="listbox"
              aria-label="LaTeX 命令补全"
            >
              {popup.items.map((item, idx) => {
                const active = idx === popup.activeIndex;
                return (
                  <button
                    key={`${item.source}:${item.label}`}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onMouseEnter={() =>
                      setPopup((p) => (p ? { ...p, activeIndex: idx } : null))
                    }
                    onClick={() => acceptCompletion(item, popup)}
                    className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                      active
                        ? "bg-t-accent/15 text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span className="font-mono font-medium text-[var(--accent)] truncate">
                      {item.label}
                    </span>
                    <span className="flex items-center gap-1.5 min-w-0 shrink-0">
                      {item.source === "preamble" && (
                        <span className="px-1 py-0.2 rounded bg-t-accent/15 text-[10px] text-[var(--accent)]">
                          宏
                        </span>
                      )}
                      <span className="text-[11px] text-[var(--text-tertiary)] truncate max-w-[110px]">
                        {item.detail}
                      </span>
                    </span>
                  </button>
                );
              })}
              <div className="px-2.5 pt-1 pb-0.5 mt-0.5 border-t border-t-border/40 text-[10px] text-[var(--text-tertiary)] flex items-center justify-between">
                <span>↑↓ 选择 · Enter/Tab 插入</span>
                <button
                  type="button"
                  onClick={closePopup}
                  className="hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Esc
                </button>
              </div>
            </div>,
            document.body,
          )}
      </>
    );
  },
);

export default LatexCodeEditor;
