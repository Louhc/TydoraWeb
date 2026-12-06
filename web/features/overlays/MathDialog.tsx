import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import katex from "katex";
import { AlertCircle, Check, Copy, Sigma, Trash2, X } from "lucide-react";

export interface MathDialogState {
  latex: string;
  block: boolean;
  /** 编辑已有公式节点时的 ProseMirror 文档位置；新建公式时为 null */
  pos: number | null;
  /** `$` / `$$` 回车触发时需原位替换的文本区间 */
  replace?: { from: number; to: number };
}

interface MathDialogProps {
  latex: string;
  block: boolean;
  lockBlock?: boolean;
  canDelete?: boolean;
  readOnly?: boolean;
  onConfirm: (latex: string, block: boolean) => void;
  onDelete?: () => void;
  onCancel: () => void;
}

interface MathSnippet {
  label: string;
  preview: string;
  insert: string;
  /** 插入后光标相对插入起点的偏移（未指定则落在末尾） */
  cursorOffset?: number;
}

const MATH_SNIPPETS: MathSnippet[] = [
  { label: "分数", preview: "a/b", insert: "\\frac{}{}", cursorOffset: 6 },
  { label: "根号", preview: "√x", insert: "\\sqrt{}", cursorOffset: 6 },
  { label: "上标", preview: "x²", insert: "^{}", cursorOffset: 2 },
  { label: "下标", preview: "xᵢ", insert: "_{}", cursorOffset: 2 },
  { label: "求和", preview: "∑", insert: "\\sum_{i=1}^{n} ", cursorOffset: 15 },
  { label: "积分", preview: "∫", insert: "\\int_{a}^{b} ", cursorOffset: 13 },
  { label: "极限", preview: "lim", insert: "\\lim_{x \\to \\infty} ", cursorOffset: 20 },
  { label: "矩阵", preview: "[ ]", insert: "\\begin{pmatrix}\na & b \\\\\nc & d\n\\end{pmatrix}" },
  { label: "对齐", preview: "align", insert: "\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}" },
  { label: "α", preview: "α", insert: "\\alpha " },
  { label: "β", preview: "β", insert: "\\beta " },
  { label: "θ", preview: "θ", insert: "\\theta " },
  { label: "π", preview: "π", insert: "\\pi " },
  { label: "∞", preview: "∞", insert: "\\infty " },
  { label: "⇒", preview: "⇒", insert: "\\Rightarrow " },
  { label: "≤", preview: "≤", insert: "\\le " },
  { label: "≥", preview: "≥", insert: "\\ge " },
  { label: "≠", preview: "≠", insert: "\\neq " },
  { label: "·", preview: "·", insert: "\\cdot " },
];

function cleanKatexError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^KaTeX parse error:\s*/i, "");
}

export default function MathDialog({
  latex: initialLatex,
  block: initialBlock,
  lockBlock = false,
  canDelete = false,
  readOnly = false,
  onConfirm,
  onDelete,
  onCancel,
}: MathDialogProps) {
  const [latex, setLatex] = useState(initialLatex);
  const [block, setBlock] = useState(initialBlock);
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const preview = useMemo(() => {
    if (!latex.trim()) return { html: "", error: null as string | null };
    try {
      const html = katex.renderToString(latex, {
        displayMode: block,
        throwOnError: true,
        strict: false,
      });
      return { html, error: null as string | null };
    } catch (e) {
      return { html: "", error: cleanKatexError(e) };
    }
  }, [latex, block]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  useEffect(() => {
    if (readOnly) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(0, el.value.length);
  }, [readOnly]);

  const handleConfirm = useCallback(() => {
    if (readOnly || !latex.trim()) return;
    onConfirm(latex.trim(), block);
  }, [readOnly, latex, block, onConfirm]);

  const handleInsertSnippet = useCallback(
    (snippet: MathSnippet) => {
      if (readOnly) return;
      const el = textareaRef.current;
      const start = el ? el.selectionStart : latex.length;
      const end = el ? el.selectionEnd : latex.length;
      const selected = latex.slice(start, end);

      let inserted = snippet.insert;
      let nextCaret = start + (snippet.cursorOffset ?? inserted.length);

      // 若当前已选中文字且模板包含 `{}`，自动把选中内容包裹进首个空花括号中
      if (selected && inserted.includes("{}")) {
        const idx = inserted.indexOf("{}");
        inserted = inserted.slice(0, idx + 1) + selected + inserted.slice(idx + 1);
        nextCaret = start + idx + 1 + selected.length + 1;
      }

      const next = latex.slice(0, start) + inserted + latex.slice(end);
      setLatex(next);
      requestAnimationFrame(() => {
        if (!textareaRef.current) return;
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCaret, nextCaret);
      });
    },
    [latex, readOnly],
  );

  const handleCopyLatex = useCallback(async () => {
    if (!latex.trim()) return;
    try {
      await navigator.clipboard.writeText(latex.trim());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* 剪贴板权限受限时静默忽略 */
    }
  }, [latex]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      handleConfirm();
      return;
    }
    if (e.key === "Tab" && !readOnly) {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = latex.slice(0, start) + "  " + latex.slice(end);
      setLatex(next);
      requestAnimationFrame(() => {
        el.setSelectionRange(start + 2, start + 2);
      });
    }
  };

  const titleText = readOnly ? "查看公式" : canDelete ? "编辑 LaTeX 公式" : "插入 LaTeX 公式";

  return createPortal(
    <div
      className="math-dialog-overlay fixed inset-0 z-[10000] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-label={titleText}
    >
      <div
        className="math-dialog w-full max-w-[560px] max-h-[90dvh] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-[var(--border)]/75 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏：标题 + 行内/块级切换 + 关闭 */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-[var(--border)]/50 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-[var(--accent)]/12 text-[var(--accent)] flex items-center justify-center shrink-0">
              <Sigma className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              {titleText}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {lockBlock || readOnly ? (
              <span className="px-2 py-0.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)]/60 text-[11px] font-mono text-[var(--text-secondary)]">
                {block ? "块级 $$" : "行内 $"}
              </span>
            ) : (
              <div
                className="flex items-center p-0.5 rounded-lg bg-[var(--bg-primary)] border border-[var(--border)]/50"
                role="group"
                aria-label="公式形态"
              >
                <button
                  type="button"
                  onClick={() => setBlock(false)}
                  className={`px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                    !block
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-sm"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  行内 <span className="font-mono opacity-75">$</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBlock(true)}
                  className={`px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                    block
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-sm"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  块级 <span className="font-mono opacity-75">$$</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onCancel}
              aria-label="关闭"
              className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 主体区域 */}
        <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto min-h-0">
          {/* 实时 KaTeX 渲染预览 */}
          <div className="relative rounded-xl border border-[var(--border)]/60 bg-[var(--bg-primary)] overflow-hidden">
            <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]/35 bg-[var(--bg-secondary)]/45">
              <span className="text-[10px] font-medium tracking-wide uppercase text-[var(--text-tertiary)]">
                实时预览
              </span>
              <button
                type="button"
                onClick={() => void handleCopyLatex()}
                disabled={!latex.trim()}
                title="复制 LaTeX 源码"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="w-3 h-3 text-[var(--status-published)]" />
                    <span className="text-[var(--status-published)]">已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>复制</span>
                  </>
                )}
              </button>
            </div>

            <div
              className={`math-dialog-preview min-h-[76px] max-h-[210px] overflow-auto px-4 flex items-center justify-center ${
                block ? "py-5" : "py-4"
              }`}
            >
              {preview.error ? (
                <div className="math-dialog-preview-error w-full rounded-lg bg-[var(--danger)]/10 border border-[var(--danger)]/30 px-3 py-2 flex items-start gap-2 text-xs text-[var(--danger)]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="break-words font-mono leading-relaxed">{preview.error}</span>
                </div>
              ) : preview.html ? (
                <div
                  className="math-dialog-preview-render w-full text-center text-[var(--text-primary)] text-[15px] overflow-x-auto"
                  dangerouslySetInnerHTML={{ __html: preview.html }}
                />
              ) : (
                <span className="text-xs text-[var(--text-tertiary)] select-none">
                  输入 LaTeX 公式后实时预览效果
                </span>
              )}
            </div>
          </div>

          {/* 快捷模板符号条（仅编辑模式显示） */}
          {!readOnly && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                {MATH_SNIPPETS.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    title={`${s.label}：${s.insert.replace(/\n/g, " ")}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleInsertSnippet(s)}
                    className="shrink-0 px-2 py-1 rounded-md border border-[var(--border)]/60 bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] hover:border-[var(--accent)]/60 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <span className="font-mono text-[var(--accent)]">{s.preview}</span>
                    {s.label !== s.preview && <span>{s.label}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* LaTeX 源码输入区 */}
          <div className="space-y-1">
            <textarea
              ref={textareaRef}
              className="math-dialog-input w-full min-h-[96px] sm:min-h-[108px] px-3.5 py-2.5 rounded-xl border border-[var(--border)]/70 bg-[var(--bg-primary)] text-[15px] sm:text-[13px] font-mono leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/15 resize-y transition-colors"
              value={latex}
              readOnly={readOnly}
              onChange={(e) => setLatex(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={block ? "例如：E = mc^2 或 \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}" : "例如：x^2 + y^2 = z^2"}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              rows={block ? 4 : 3}
            />
          </div>
        </div>

        {/* 底部操作栏 */}
        <div className="px-4 sm:px-5 py-3 border-t border-[var(--border)]/50 bg-[var(--bg-secondary)]/35 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {canDelete && !readOnly && onDelete && (
              <button
                type="button"
                onClick={onDelete}
                className="px-2.5 py-1.5 rounded-lg text-xs text-[var(--danger)] hover:bg-[var(--danger)]/10 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除</span>
              </button>
            )}
            {!readOnly && (
              <span className="hidden sm:inline text-[11px] text-[var(--text-tertiary)] truncate">
                ⌘/Ctrl + Enter 确认 · Esc 取消
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onCancel}
              className="px-3.5 py-1.5 min-h-[34px] rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              {readOnly ? "关闭" : "取消"}
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={handleConfirm}
                disabled={!latex.trim()}
                className="px-4 py-1.5 min-h-[34px] rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--bg-secondary)] hover:opacity-90 disabled:opacity-40 disabled:pointer-events-none transition-opacity cursor-pointer"
              >
                确认
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
