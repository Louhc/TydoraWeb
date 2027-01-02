import { useMemo, useState } from "react";
import { X } from "lucide-react";

export interface ChipEditorProps {
  items: string[];
  onChange: (items: string[]) => void;
  addLabel: string;
  disabled?: boolean;
  /** 可选候选列表（如已有标签），点击即可快速添加 */
  suggestions?: ReadonlyArray<string>;
  className?: string;
  inputTestId?: string;
}

export default function ChipEditor({
  items,
  onChange,
  addLabel,
  disabled = false,
  suggestions,
  className = "",
  inputTestId,
}: ChipEditorProps) {
  const [draft, setDraft] = useState("");

  const addItems = (values: string[]) => {
    const next = [...items];
    for (const value of values) {
      const item = value.trim();
      if (item && !next.includes(item)) next.push(item);
    }
    if (next.length !== items.length) onChange(next);
  };

  const commitDraft = () => {
    if (!draft.trim()) return;
    addItems([draft]);
    setDraft("");
  };

  const filteredSuggestions = useMemo(() => {
    if (!suggestions || suggestions.length === 0 || disabled) return [];
    const existing = new Set(items);
    const q = draft.trim().toLowerCase();
    const available = suggestions.filter((s) => !existing.has(s));
    if (!q) return available.slice(0, 8);
    return available.filter((s) => s.toLowerCase().includes(q)).slice(0, 8);
  }, [suggestions, items, draft, disabled]);

  return (
    <div className="space-y-1.5 min-w-0">
      <div className={`fm-chip-list ${className}`.trim()}>
        {items.map((item) => (
          <span className="fm-chip" key={item}>
            <span>{item}</span>
            {!disabled && (
              <button
                type="button"
                aria-label={`删除 ${item}`}
                onClick={() => onChange(items.filter((candidate) => candidate !== item))}
              >
                <X aria-hidden="true" />
              </button>
            )}
          </span>
        ))}
        {!disabled && (
          <input
            className="fm-chip-input"
            value={draft}
            placeholder={addLabel}
            aria-label={addLabel}
            data-chip-input={inputTestId || undefined}
            onChange={(event) => {
              const value = event.target.value;
              if (/[,，]/.test(value)) {
                const parts = value.split(/[,，]/);
                addItems(parts.slice(0, -1));
                setDraft(parts[parts.length - 1]);
              } else {
                setDraft(value);
              }
            }}
            onBlur={commitDraft}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                commitDraft();
              } else if (event.key === "Escape") {
                if (draft) {
                  event.preventDefault();
                  event.stopPropagation();
                  setDraft("");
                }
              } else if (event.key === "Backspace" && !draft && items.length > 0) {
                onChange(items.slice(0, -1));
              }
            }}
          />
        )}
      </div>

      {filteredSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1" data-chip-suggestions={inputTestId || "1"}>
          <span className="text-[10.5px] text-[var(--text-tertiary)] mr-0.5">已有标签：</span>
          {filteredSuggestions.map((tag) => (
            <button
              key={tag}
              type="button"
              onMouseDown={(event) => {
                // 防止先触发 input blur 导致候选闪烁
                event.preventDefault();
                addItems([tag]);
                setDraft("");
              }}
              className="px-1.5 py-0.5 rounded-full text-[10.5px] bg-[var(--bg-secondary)] border border-t-border/45 text-[var(--text-secondary)] hover:text-[var(--accent)] hover:border-t-accent/50 transition-colors cursor-pointer"
            >
              + {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
