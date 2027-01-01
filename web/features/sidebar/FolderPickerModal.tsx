import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Folder, FolderPlus, Home, X } from "lucide-react";
import { validateSlug } from "@shared/tydora-format";
import { useModalDismiss } from "../overlays/useModalDismiss";

export interface MoveTargetEntry {
  path: string;
  isDirectory: boolean;
  label: string;
}

interface FolderPickerModalProps {
  open: boolean;
  items: MoveTargetEntry[];
  existingDirs: string[];
  onConfirm: (targetDir: string) => void;
  onCancel: () => void;
}

function normalizeDir(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

/**
 * 移动到文件夹选择器（支持单选与多选批量移动）：
 * - 支持选择根目录或任意已有文件夹；
 * - 支持直接输入新目录路径（如 `技术/笔记`），提交时自动创建对应目录层级；
 * - 自动过滤任何待移动文件夹的自身及其子目录，防止非法自包含移动。
 */
export default function FolderPickerModal({
  open,
  items,
  existingDirs,
  onConfirm,
  onCancel,
}: FolderPickerModalProps) {
  const isBatch = items.length > 1;
  const firstItem = items[0];
  const singleParent = useMemo(() => {
    if (items.length === 0) return "";
    const parents = new Set(items.map((it) => parentDirOf(it.path)));
    return parents.size === 1 ? [...parents][0] : "";
  }, [items]);
  const allShareSameParent = useMemo(() => {
    if (items.length === 0) return false;
    return new Set(items.map((it) => parentDirOf(it.path))).size === 1;
  }, [items]);

  const [selectedDir, setSelectedDir] = useState(singleParent);
  const [customInput, setCustomInput] = useState("");
  const [creatingCustom, setCreatingCustom] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const itemsKey = useMemo(() => items.map((i) => i.path).join("\0"), [items]);

  useEffect(() => {
    if (!open) return;
    setSelectedDir(singleParent);
    setCustomInput("");
    setCreatingCustom(false);
  }, [open, singleParent, itemsKey]);

  useEffect(() => {
    if (creatingCustom) inputRef.current?.focus();
  }, [creatingCustom]);

  const isDirty = creatingCustom && customInput.trim().length > 0;
  const { backdropProps, nudging, dismissHint } = useModalDismiss({
    open: open && items.length > 0,
    dirty: isDirty,
    onClose: onCancel,
  });

  const movingDirs = useMemo(
    () => items.filter((it) => it.isDirectory).map((it) => it.path),
    [items],
  );

  const isForbiddenTarget = (dir: string): boolean => {
    if (!dir) return false;
    return movingDirs.some((d) => dir === d || dir.startsWith(`${d}/`));
  };

  const selectableDirs = useMemo(
    () => existingDirs.filter((d) => !movingDirs.some((m) => d === m || d.startsWith(`${m}/`))),
    [existingDirs, movingDirs],
  );

  if (!open || items.length === 0) return null;

  const effectiveTarget = creatingCustom ? normalizeDir(customInput) : selectedDir;
  const isSelfOrChild = isForbiddenTarget(effectiveTarget);
  const isUnchanged = items.every((it) => parentDirOf(it.path) === effectiveTarget);
  const targetDirValidation =
    effectiveTarget === "" ? { valid: true } : validateSlug(effectiveTarget, { kind: "folder" });
  const movedPathError = (() => {
    if (!targetDirValidation.valid) return targetDirValidation.message || "目标目录路径不合法";
    for (const it of items) {
      const leaf = it.path.split("/").pop() || it.path;
      const nextPath = effectiveTarget ? `${effectiveTarget}/${leaf}` : leaf;
      const check = validateSlug(nextPath, { kind: it.isDirectory ? "folder" : "doc" });
      if (!check.valid) return check.message || "目标路径不合法";
    }
    return null;
  })();
  const isInvalid = Boolean(movedPathError) || isSelfOrChild;

  const previewText = isBatch
    ? `将 ${items.length} 项移动至「${effectiveTarget || "根目录"}」`
    : (() => {
        const leaf = firstItem.path.split("/").pop() || firstItem.path;
        return effectiveTarget ? `${effectiveTarget}/${leaf}` : leaf;
      })();

  const canConfirm = !isUnchanged && !isInvalid && (!creatingCustom || customInput.trim() !== "");

  const handleSubmit = () => {
    if (!canConfirm) return;
    onConfirm(effectiveTarget);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      {...backdropProps}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="移动到文件夹"
        className={`w-96 max-w-full rounded-xl bg-[var(--bg-surface)] border border-t-border/70 shadow-2xl overflow-hidden flex flex-col ${nudging ? "modal-nudge" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        {dismissHint && (
          <div className="px-4 py-1.5 bg-amber-500/12 border-b border-amber-500/30 text-[11px] text-amber-500 font-medium text-center">
            {dismissHint}
          </div>
        )}
        <div className="px-4 py-3 border-b border-t-border/45 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[var(--text-primary)]">
              {isBatch
                ? `移动 ${items.length} 个项目`
                : `移动${firstItem.isDirectory ? "文件夹" : "文章"}`}
            </div>
            <div className="text-[11px] text-[var(--text-tertiary)] truncate mt-0.5">
              {isBatch ? items.map((i) => i.label).join("、") : firstItem.label}
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 max-h-64 overflow-y-auto space-y-0.5">
          <button
            type="button"
            onClick={() => {
              setCreatingCustom(false);
              setSelectedDir("");
            }}
            className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs flex items-center gap-2 transition-colors cursor-pointer ${
              !creatingCustom && selectedDir === ""
                ? "bg-t-accent/18 text-[var(--text-primary)] font-medium"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Home className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
            <span className="flex-1 truncate">根目录</span>
            {allShareSameParent && singleParent === "" && (
              <span className="text-[10px] text-[var(--text-tertiary)]">当前</span>
            )}
            {!creatingCustom && selectedDir === "" && (
              <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            )}
          </button>

          {selectableDirs.map((dir) => {
            const active = !creatingCustom && selectedDir === dir;
            const depth = dir.split("/").length - 1;
            return (
              <button
                key={dir}
                type="button"
                onClick={() => {
                  setCreatingCustom(false);
                  setSelectedDir(dir);
                }}
                style={{ paddingLeft: `${10 + depth * 12}px` }}
                className={`w-full text-left pr-2.5 py-1.5 rounded-md text-xs flex items-center gap-2 transition-colors cursor-pointer ${
                  active
                    ? "bg-t-accent/18 text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Folder className="w-3.5 h-3.5 shrink-0 text-[var(--accent)] opacity-85" />
                <span className="flex-1 truncate">{dir}</span>
                {allShareSameParent && singleParent === dir && (
                  <span className="text-[10px] text-[var(--text-tertiary)]">当前</span>
                )}
                {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
              </button>
            );
          })}

          <div className="pt-2 mt-2 border-t border-t-border/35">
            {creatingCustom ? (
              <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-md bg-[var(--bg-primary)] border border-t-accent/60">
                <FolderPlus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <input
                  ref={inputRef}
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleSubmit();
                    }
                  }}
                  placeholder="输入新目录，如 技术/笔记"
                  className="flex-1 min-w-0 bg-transparent border-0 outline-none text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCreatingCustom(true)}
                className="w-full text-left px-2.5 py-1.5 rounded-md text-xs flex items-center gap-2 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                <span>移动到新建目录...</span>
              </button>
            )}
          </div>
        </div>

        <div className="px-4 py-3 border-t border-t-border/45 bg-t-panel/55 space-y-2.5">
          <div className="text-[11px] truncate">
            {isSelfOrChild ? (
              <span className="text-[var(--danger)]">不能移动到自身或其子目录下</span>
            ) : isInvalid ? (
              <span className="text-[var(--danger)]">{movedPathError || "目标目录路径不合法"}</span>
            ) : (
              <span className="text-[var(--text-tertiary)]">
                目标：<span className="font-mono text-[var(--text-secondary)]">{previewText}</span>
              </span>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 rounded-md text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={!canConfirm}
              className="px-3.5 py-1.5 rounded-md text-xs font-semibold bg-[var(--accent)] text-[var(--bg-secondary)] hover:opacity-90 cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
            >
              确认移动
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
