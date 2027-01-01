import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useModalDismiss } from "./useModalDismiss";

export interface ToastItem {
  id: number;
  text: string;
  type: "success" | "info" | "danger";
}

interface FindReplaceBarProps {
  open: boolean;
  showReplace: boolean;
  query: string;
  replace: string;
  matchCount: number;
  activeIndex: number;
  readOnly: boolean;
  onQueryChange: (q: string) => void;
  onReplaceChange: (r: string) => void;
  onToggleReplace: () => void;
  onPrev: () => void;
  onNext: () => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

export function FindReplaceBar({
  open,
  showReplace,
  query,
  replace,
  matchCount,
  activeIndex,
  readOnly,
  onQueryChange,
  onReplaceChange,
  onToggleReplace,
  onPrev,
  onNext,
  onReplaceOne,
  onReplaceAll,
  onClose,
}: FindReplaceBarProps) {
  if (!open) return null;
  return (
    <div className="absolute left-2 right-2 sm:left-auto sm:right-4 top-12 sm:top-14 z-40 w-auto sm:w-80 rounded-lg border border-t-border/60 bg-[var(--bg-surface)] shadow-xl p-2 flex flex-col gap-1.5">
      <div className="flex items-center gap-1">
        <input
          autoFocus
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            }
          }}
          placeholder="查找（Markdown 原文）"
          className="flex-1 min-w-0 px-2 py-1 rounded bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
        />
        <span className="text-[10px] font-mono text-[var(--text-secondary)] shrink-0 tabular-nums px-1">
          {matchCount ? activeIndex + 1 : 0}/{matchCount}
        </span>
        <button
          onClick={onPrev}
          title="上一个"
          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <ChevronUp className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={onNext}
          title="下一个"
          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={onClose}
          title="关闭 (Esc)"
          className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {showReplace && !readOnly && (
        <div className="flex items-center gap-1">
          <input
            value={replace}
            onChange={(e) => onReplaceChange(e.target.value)}
            placeholder="替换为"
            className="flex-1 min-w-0 px-2 py-1 rounded bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            onClick={onReplaceOne}
            className="px-2 py-1 rounded bg-[var(--bg-hover)] text-xs text-[var(--text-primary)] cursor-pointer"
          >
            替换
          </button>
          <button
            onClick={onReplaceAll}
            className="px-2 py-1 rounded bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold cursor-pointer"
          >
            全替
          </button>
        </div>
      )}

      {!showReplace && !readOnly && (
        <button
          onClick={onToggleReplace}
          className="self-start text-[10px] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
        >
          展开替换 (Ctrl+H)
        </button>
      )}
    </div>
  );
}

export function DeleteModal({
  open,
  title,
  heading = "删除文章",
  description,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  heading?: string;
  description?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { backdropProps } = useModalDismiss({ open, onClose: onCancel });
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      {...backdropProps}
    >
      <div
        className="w-full max-w-80 rounded-xl bg-[var(--bg-surface)] border border-t-border/60 shadow-2xl p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-sm font-semibold text-[var(--text-primary)] mb-2">{heading}</div>
        <div className="text-xs text-[var(--text-secondary)] leading-relaxed mb-4">
          {description ??
            `确认删除《${title}》？服务器 .tydora 源文件与已发布的静态页面将一并移除。`}
        </div>
        <div className="flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="px-3 py-1.5 rounded-md text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            取消
          </button>
          <button
            onClick={onConfirm}
            className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--danger)] text-white hover:opacity-90 cursor-pointer"
          >
            删除
          </button>
        </div>
      </div>
    </div>
  );
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-4 left-3 right-3 sm:left-auto sm:right-4 z-50 space-y-2 pb-safe">
      {toasts.map((t) => {
        const tone =
          t.type === "success"
            ? "var(--status-published)"
            : t.type === "danger"
              ? "var(--danger)"
              : "var(--accent)";
        return (
          <div
            key={t.id}
            className="px-3.5 py-2 rounded-lg bg-[var(--bg-surface)] border shadow-xl text-xs flex items-center gap-2"
            style={{
              borderColor: `color-mix(in srgb, ${tone} 40%, transparent)`,
              color: tone,
            }}
          >
            <span>{t.text}</span>
            <button
              onClick={() => onDismiss(t.id)}
              className="opacity-60 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
