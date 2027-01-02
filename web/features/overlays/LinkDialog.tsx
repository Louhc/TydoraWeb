import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ExternalLink, Link2, Unlink, X } from "lucide-react";
import { decodePaperRef, PAPER_REF_SCHEME } from "@shared/paper-format";
import { useModalDismiss } from "./useModalDismiss";
import { isTouchDevice } from "../../state/viewportLock";

export interface LinkDialogState {
  text: string;
  href: string;
  /** 编辑已有超链接时的 ProseMirror 区间，或插入时的选区范围 */
  range?: { from: number; to: number };
  /** 是否在编辑已有超链接 */
  isEdit: boolean;
}

interface LinkDialogProps {
  text: string;
  href: string;
  isEdit?: boolean;
  readOnly?: boolean;
  onConfirm: (text: string, href: string) => void;
  onRemove?: () => void;
  onCancel: () => void;
}

export function isSafeNavigableHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "#") return false;
  if (trimmed.startsWith(PAPER_REF_SCHEME)) {
    return decodePaperRef(trimmed.slice(PAPER_REF_SCHEME.length)) !== null;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  try {
    const parsed = new URL(trimmed, typeof window !== "undefined" ? window.location.origin : "https://example.com");
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

export function navigateLinkHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.startsWith(PAPER_REF_SCHEME)) {
    const anchor = decodePaperRef(trimmed.slice(PAPER_REF_SCHEME.length));
    if (!anchor) return false;
    window.dispatchEvent(new CustomEvent("paper-ref-click", { detail: { anchor } }));
    return true;
  }
  if (!isSafeNavigableHref(trimmed)) return false;
  window.open(trimmed, "_blank", "noopener,noreferrer");
  return true;
}

export default function LinkDialog({
  text: initialText,
  href: initialHref,
  isEdit = false,
  readOnly = false,
  onConfirm,
  onRemove,
  onCancel,
}: LinkDialogProps) {
  const [text, setText] = useState(initialText);
  const [href, setHref] = useState(initialHref);
  const textInputRef = useRef<HTMLInputElement>(null);
  const hrefInputRef = useRef<HTMLInputElement>(null);

  const isDirty = !readOnly && (text !== initialText || href !== initialHref);
  const { backdropProps, nudging, dismissHint } = useModalDismiss({
    dirty: isDirty,
    onClose: onCancel,
  });

  useEffect(() => {
    if (readOnly) return;
    // 若已有选中显示文本且尚未填写链接地址，优先聚焦 URL 输入框
    const target = initialText.trim() && !initialHref.trim() ? hrefInputRef.current : textInputRef.current;
    if (!target) return;
    target.focus();
    if (isTouchDevice()) {
      const len = target.value.length;
      target.setSelectionRange(len, len);
    } else {
      target.select();
    }
  }, [initialText, initialHref, readOnly]);

  const cleanHref = href.trim();
  const cleanText = text.trim() || cleanHref;
  const canSubmit = !readOnly && cleanHref.length > 0;
  const canOpen = isSafeNavigableHref(cleanHref);

  const handleConfirm = useCallback(() => {
    if (!canSubmit) return;
    onConfirm(cleanText, cleanHref);
  }, [canSubmit, cleanText, cleanHref, onConfirm]);

  const titleText = readOnly ? "查看超链接" : isEdit ? "编辑超链接" : "插入超链接";

  return createPortal(
    <div
      className="link-dialog-overlay fixed inset-0 z-[10000] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      {...backdropProps}
      role="dialog"
      aria-modal="true"
      aria-label={titleText}
    >
      <div
        className={`link-dialog w-full max-w-[460px] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-t-border/75 shadow-2xl overflow-hidden ${nudging ? "modal-nudge" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        {dismissHint && (
          <div className="px-4 py-1.5 bg-amber-500/12 border-b border-amber-500/30 text-[11px] text-amber-500 font-medium text-center">
            {dismissHint}
          </div>
        )}
        {/* 顶栏 */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-t-border/50 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-t-accent/12 text-[var(--accent)] flex items-center justify-center shrink-0">
              <Link2 className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              {titleText}
            </h2>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {canOpen && (
              <button
                type="button"
                data-link-open="1"
                title={cleanHref.startsWith(PAPER_REF_SCHEME) ? "定位到论文对应位置" : "在新标签页打开链接"}
                onClick={() => {
                  if (navigateLinkHref(cleanHref) && cleanHref.startsWith(PAPER_REF_SCHEME)) {
                    onCancel();
                  }
                }}
                className="px-2 py-1 rounded-lg text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>打开</span>
              </button>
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

        {/* 主体 */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleConfirm();
          }}
          className="p-4 sm:p-5 space-y-3.5"
        >
          <label className="space-y-1.5 block">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              显示文本
            </span>
            <input
              ref={textInputRef}
              type="text"
              data-link-text="1"
              value={text}
              readOnly={readOnly}
              onChange={(e) => setText(e.target.value)}
              placeholder="留空则默认使用链接地址"
              className="w-full h-9 px-3 rounded-lg bg-[var(--bg-primary)] border border-t-border/70 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)]"
            />
          </label>

          <label className="space-y-1.5 block">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              链接地址 (URL)
            </span>
            <input
              ref={hrefInputRef}
              type="text"
              data-link-href="1"
              value={href}
              readOnly={readOnly}
              onChange={(e) => setHref(e.target.value)}
              placeholder="https://example.com"
              className="w-full h-9 px-3 rounded-lg bg-[var(--bg-primary)] border border-t-border/70 text-xs font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)]"
            />
          </label>

          <div className="text-[11px] text-[var(--text-tertiary)]">
            提示：正文内左键点击超链接可打开此对话框编辑，右键点击超链接可直接跳转。
          </div>

          {/* 底部按钮 */}
          <div className="pt-2 border-t border-t-border/45 flex items-center justify-between gap-2">
            <div>
              {isEdit && !readOnly && onRemove && (
                <button
                  type="button"
                  data-link-remove="1"
                  onClick={onRemove}
                  className="px-2.5 py-1.5 rounded-lg text-xs text-[var(--danger)] hover:bg-t-danger/12 inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  <span>取消链接</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="px-3 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                {readOnly ? "关闭" : "取消"}
              </button>
              {!readOnly && (
                <button
                  type="submit"
                  data-link-confirm="1"
                  disabled={!canSubmit}
                  className="px-3.5 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{isEdit ? "保存修改" : "插入链接"}</span>
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
