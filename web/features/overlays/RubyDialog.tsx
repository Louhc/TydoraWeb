import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Languages, Trash2, X } from "lucide-react";
import { useModalDismiss } from "./useModalDismiss";
import { isTouchDevice } from "../../state/viewportLock";

export interface RubyDialogState {
  base: string;
  rt: string;
  /** 编辑已有 Ruby 节点时的 ProseMirror 位置；新建时为 null */
  pos: number | null;
  /** 选中正文插入 Ruby 时的选区范围（WYSIWYM 或源码） */
  selection?: { from: number; to: number };
}

interface RubyDialogProps {
  base: string;
  rt: string;
  canDelete?: boolean;
  readOnly?: boolean;
  onConfirm: (base: string, rt: string) => void;
  onDelete?: () => void;
  onCancel: () => void;
}

export default function RubyDialog({
  base: initialBase,
  rt: initialRt,
  canDelete = false,
  readOnly = false,
  onConfirm,
  onDelete,
  onCancel,
}: RubyDialogProps) {
  const [base, setBase] = useState(initialBase);
  const [rt, setRt] = useState(initialRt);
  const baseInputRef = useRef<HTMLInputElement>(null);
  const rtInputRef = useRef<HTMLInputElement>(null);

  const isDirty = !readOnly && (base !== initialBase || rt !== initialRt);
  const { backdropProps, nudging, dismissHint } = useModalDismiss({
    dirty: isDirty,
    onClose: onCancel,
  });

  useEffect(() => {
    if (readOnly) return;
    // 若已从选区带入本体文字且读音为空，直接聚焦读音输入框，减少一次 Tab
    const target = initialBase.trim() && !initialRt.trim() ? rtInputRef.current : baseInputRef.current;
    if (!target) return;
    target.focus();
    if (isTouchDevice()) {
      const len = target.value.length;
      target.setSelectionRange(len, len);
    } else {
      target.select();
    }
  }, [initialBase, initialRt, readOnly]);

  const cleanBase = base.trim();
  const cleanRt = rt.trim();
  const canSubmit = !readOnly && cleanBase.length > 0 && cleanRt.length > 0;

  const handleConfirm = useCallback(() => {
    if (!canSubmit) return;
    onConfirm(cleanBase, cleanRt);
  }, [canSubmit, cleanBase, cleanRt, onConfirm]);

  const titleText = readOnly ? "查看注音 (Ruby)" : canDelete ? "编辑注音 (Ruby)" : "插入注音 (Ruby)";

  return createPortal(
    <div
      className="ruby-dialog-overlay fixed inset-0 z-[10000] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      {...backdropProps}
      role="dialog"
      aria-modal="true"
      aria-label={titleText}
    >
      <div
        className={`ruby-dialog w-full max-w-[460px] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-t-border/75 shadow-2xl overflow-hidden ${nudging ? "modal-nudge" : ""}`}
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
              <Languages className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              {titleText}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体 */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleConfirm();
          }}
          className="p-4 sm:p-5 space-y-4"
        >
          {/* 实时注音预览 */}
          <div className="rounded-xl border border-t-border/60 bg-[var(--bg-primary)] overflow-hidden">
            <div className="px-3 py-1.5 border-b border-t-border/35 bg-t-panel/45 text-[10px] font-medium tracking-wide uppercase text-[var(--text-tertiary)]">
              实时预览
            </div>
            <div className="min-h-[68px] px-4 py-4 flex items-center justify-center text-[var(--text-primary)] text-lg">
              {cleanBase || cleanRt ? (
                <ruby className="md-ruby" style={{ rubyPosition: "over" }}>
                  {cleanBase || "本体文字"}
                  <rp>(</rp>
                  <rt className="text-[0.56em] text-[var(--accent)]">{cleanRt || "上方读音"}</rt>
                  <rp>)</rp>
                </ruby>
              ) : (
                <span className="text-xs text-[var(--text-tertiary)] select-none">
                  输入本体与上方读音后实时预览注音效果
                </span>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <label className="space-y-1.5 block">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                上方读音 / 注音文本
              </span>
              <input
                ref={rtInputRef}
                type="text"
                data-ruby-rt="1"
                value={rt}
                readOnly={readOnly}
                onChange={(e) => setRt(e.target.value)}
                placeholder="例如：とうきょう / pīn yīn"
                className="w-full h-9 px-3 rounded-lg bg-[var(--bg-primary)] border border-t-border/70 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)]"
              />
            </label>

            <label className="space-y-1.5 block">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                下方本体文本
              </span>
              <input
                ref={baseInputRef}
                type="text"
                data-ruby-base="1"
                value={base}
                readOnly={readOnly}
                onChange={(e) => setBase(e.target.value)}
                placeholder="例如：東京 / 拼音"
                className="w-full h-9 px-3 rounded-lg bg-[var(--bg-primary)] border border-t-border/70 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)]"
              />
            </label>
          </div>

          {/* 底部按钮 */}
          <div className="pt-2 border-t border-t-border/45 flex items-center justify-between gap-2">
            <div>
              {canDelete && !readOnly && onDelete && (
                <button
                  type="button"
                  data-ruby-delete="1"
                  onClick={onDelete}
                  className="px-2.5 py-1.5 rounded-lg text-xs text-[var(--danger)] hover:bg-t-danger/12 inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>移除注音</span>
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
                  data-ruby-confirm="1"
                  disabled={!canSubmit}
                  className="px-3.5 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{canDelete ? "保存修改" : "插入注音"}</span>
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
