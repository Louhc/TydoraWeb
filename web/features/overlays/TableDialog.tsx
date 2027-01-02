import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Table2, X } from "lucide-react";
import { useModalDismiss } from "./useModalDismiss";
import { isTouchDevice } from "../../state/viewportLock";

export interface TableDialogState {
  rows: number;
  cols: number;
  withHeaderRow: boolean;
}

interface TableDialogProps {
  rows?: number;
  cols?: number;
  withHeaderRow?: boolean;
  onConfirm: (rows: number, cols: number, withHeaderRow: boolean) => void;
  onCancel: () => void;
}

const MIN_ROWS = 1;
const MAX_ROWS = 20;
const MIN_COLS = 1;
const MAX_COLS = 12;
const GRID_ROWS = 6;
const GRID_COLS = 6;

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export default function TableDialog({
  rows: initialRows = 3,
  cols: initialCols = 3,
  withHeaderRow: initialHeader = true,
  onConfirm,
  onCancel,
}: TableDialogProps) {
  const [rows, setRows] = useState(() => clamp(initialRows, MIN_ROWS, MAX_ROWS));
  const [cols, setCols] = useState(() => clamp(initialCols, MIN_COLS, MAX_COLS));
  const [withHeaderRow, setWithHeaderRow] = useState(initialHeader);
  const [hoverCell, setHoverCell] = useState<{ r: number; c: number } | null>(null);
  const rowsInputRef = useRef<HTMLInputElement>(null);

  const isDirty =
    rows !== clamp(initialRows, MIN_ROWS, MAX_ROWS) ||
    cols !== clamp(initialCols, MIN_COLS, MAX_COLS) ||
    withHeaderRow !== initialHeader;
  const { backdropProps, nudging, dismissHint } = useModalDismiss({
    dirty: isDirty,
    onClose: onCancel,
  });

  useEffect(() => {
    const el = rowsInputRef.current;
    if (!el) return;
    el.focus();
    if (!isTouchDevice()) {
      el.select();
    }
  }, []);

  const handleConfirm = useCallback(() => {
    const finalRows = clamp(rows, MIN_ROWS, MAX_ROWS);
    const finalCols = clamp(cols, MIN_COLS, MAX_COLS);
    onConfirm(finalRows, finalCols, withHeaderRow);
  }, [rows, cols, withHeaderRow, onConfirm]);

  const previewRows = hoverCell ? hoverCell.r : rows;
  const previewCols = hoverCell ? hoverCell.c : cols;

  return createPortal(
    <div
      className="table-dialog-overlay fixed inset-0 z-[10000] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      {...backdropProps}
      role="dialog"
      aria-modal="true"
      aria-label="插入表格"
    >
      <div
        className={`table-dialog w-full max-w-[420px] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-t-border/75 shadow-2xl overflow-hidden ${nudging ? "modal-nudge" : ""}`}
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
              <Table2 className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              插入表格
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
          {/* 快捷点选网格 */}
          <div className="rounded-xl border border-t-border/60 bg-[var(--bg-primary)] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--text-tertiary)]">点选网格快速设定大小</span>
              <span className="font-mono text-[var(--accent)] font-medium">
                {previewRows} 行 × {previewCols} 列
              </span>
            </div>
            <div
              className="grid gap-1.5 justify-center"
              style={{ gridTemplateColumns: `repeat(${GRID_COLS}, 28px)` }}
              onMouseLeave={() => setHoverCell(null)}
            >
              {Array.from({ length: GRID_ROWS }, (_, ri) =>
                Array.from({ length: GRID_COLS }, (_, ci) => {
                  const r = ri + 1;
                  const c = ci + 1;
                  const active = r <= previewRows && c <= previewCols;
                  return (
                    <button
                      key={`${r}-${c}`}
                      type="button"
                      data-table-cell={`${r}x${c}`}
                      aria-label={`${r} 行 ${c} 列`}
                      onMouseEnter={() => setHoverCell({ r, c })}
                      onClick={() => {
                        setRows(r);
                        setCols(c);
                        setHoverCell(null);
                      }}
                      className={`h-6 w-7 rounded border transition-colors cursor-pointer ${
                        active
                          ? r === 1 && withHeaderRow
                            ? "bg-t-accent/30 border-t-accent/80"
                            : "bg-t-accent/15 border-t-accent/55"
                          : "bg-[var(--bg-secondary)] border-t-border/55 hover:border-t-accent/40"
                      }`}
                    />
                  );
                }),
              )}
            </div>
          </div>

          {/* 精确行列数字输入 */}
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1.5 block">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                行数（{MIN_ROWS}–{MAX_ROWS}）
              </span>
              <input
                ref={rowsInputRef}
                type="number"
                data-table-rows="1"
                min={MIN_ROWS}
                max={MAX_ROWS}
                value={rows}
                onChange={(e) => setRows(clamp(Number(e.target.value), MIN_ROWS, MAX_ROWS))}
                className="w-full h-9 px-3 rounded-lg bg-[var(--bg-primary)] border border-t-border/70 text-xs font-mono text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>
            <label className="space-y-1.5 block">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                列数（{MIN_COLS}–{MAX_COLS}）
              </span>
              <input
                type="number"
                data-table-cols="1"
                min={MIN_COLS}
                max={MAX_COLS}
                value={cols}
                onChange={(e) => setCols(clamp(Number(e.target.value), MIN_COLS, MAX_COLS))}
                className="w-full h-9 px-3 rounded-lg bg-[var(--bg-primary)] border border-t-border/70 text-xs font-mono text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </label>
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={withHeaderRow}
              onChange={(e) => setWithHeaderRow(e.target.checked)}
              className="accent-[var(--accent)] cursor-pointer"
            />
            <span>首行作为表头</span>
          </label>

          {/* 底部按钮 */}
          <div className="pt-2 border-t border-t-border/45 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              data-table-confirm="1"
              className="px-3.5 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>插入表格</span>
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
