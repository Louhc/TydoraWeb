import { useEffect, useState } from "react";
import { RotateCcw, Save } from "lucide-react";
import {
  DEFAULT_TYPOGRAPHY_CONFIG,
  type HrSpacingPreset,
  type HrStylePreset,
  type SiteTypographyConfig,
} from "@shared/site-config";
import { IS_DEMO } from "../../api/notesApi";

export interface TypographyPanelProps {
  typography: SiteTypographyConfig;
  saving: boolean;
  isAdmin: boolean;
  onPreview: (next: SiteTypographyConfig | null) => void;
  onSave: (
    next: SiteTypographyConfig,
    allowServerSync: boolean,
  ) => Promise<{ ok: boolean; syncedServer: boolean; error?: string }>;
}

export default function TypographyPanel({
  typography,
  saving,
  isAdmin,
  onPreview,
  onSave,
}: TypographyPanelProps) {
  const canSyncServer = !IS_DEMO || isAdmin;
  const [draft, setDraft] = useState<SiteTypographyConfig>(typography);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const dirty = JSON.stringify(draft) !== JSON.stringify(typography);

  useEffect(() => {
    if (!dirty) setDraft(typography);
  }, [typography, dirty]);

  // 卸载时撤销未保存的实时预览
  useEffect(() => {
    return () => {
      onPreview(null);
    };
  }, [onPreview]);

  const updateDraft = (patch: Partial<SiteTypographyConfig>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setNotice("");
    setError("");
    onPreview(next);
  };

  const handleSave = async () => {
    setNotice("");
    setError("");
    const res = await onSave(draft, canSyncServer);
    if (res.ok) {
      setNotice(
        res.syncedServer
          ? "已保存并同步重建前台静态博客。"
          : "已保存到本地（Demo 访客模式仅本地生效）。",
      );
    } else if (res.error) {
      setError(res.error);
    }
  };

  return (
    <section className="rounded-xl bg-t-bg/55 border border-t-border/45 overflow-hidden">
      <div className="px-4 py-2.5 border-b border-t-border/35 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
            文章排版（前后台同步）
          </h3>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => updateDraft({ ...DEFAULT_TYPOGRAPHY_CONFIG })}
            className="h-6 px-2 rounded-md bg-[var(--bg-secondary)] border border-t-border/50 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>默认</span>
          </button>
          <button
            type="button"
            data-typo-save="1"
            disabled={saving}
            onClick={() => void handleSave()}
            className="h-6 px-2.5 rounded-md bg-[var(--accent)] text-[var(--bg-primary)] text-[11px] font-medium hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3 h-3" />
            <span>{saving ? "保存中..." : "保存"}</span>
          </button>
        </div>
      </div>

      <div className="divide-y divide-t-border/30 px-4">
        {/* 正文字号 */}
        <div className="py-2.5 flex items-center justify-between gap-4">
          <span className="text-xs text-[var(--text-primary)]">正文字号</span>
          <div className="flex items-center gap-2.5 shrink-0">
            <input
              type="range"
              aria-label="正文字号"
              data-typo-font-size="1"
              min={14}
              max={20}
              step={0.5}
              value={draft.fontSize}
              onChange={(e) => updateDraft({ fontSize: Number(e.target.value) })}
              className="w-28 accent-[var(--accent)] cursor-pointer"
            />
            <span className="w-12 text-right font-mono text-xs text-[var(--text-secondary)]">
              {draft.fontSize}px
            </span>
          </div>
        </div>

        {/* 正文行高 */}
        <div className="py-2.5 flex items-center justify-between gap-4">
          <span className="text-xs text-[var(--text-primary)]">正文行高</span>
          <div className="flex items-center gap-2.5 shrink-0">
            <input
              type="range"
              aria-label="正文行高"
              data-typo-line-height="1"
              min={1.4}
              max={2.1}
              step={0.05}
              value={draft.lineHeight}
              onChange={(e) => updateDraft({ lineHeight: Number(e.target.value) })}
              className="w-28 accent-[var(--accent)] cursor-pointer"
            />
            <span className="w-12 text-right font-mono text-xs text-[var(--text-secondary)]">
              {draft.lineHeight.toFixed(2)}
            </span>
          </div>
        </div>

        {/* 段落间距 */}
        <div className="py-2.5 flex items-center justify-between gap-4">
          <span className="text-xs text-[var(--text-primary)]">段落间距</span>
          <div className="flex items-center gap-2.5 shrink-0">
            <input
              type="range"
              aria-label="段落间距"
              data-typo-paragraph-spacing="1"
              min={0.4}
              max={1.4}
              step={0.05}
              value={draft.paragraphSpacing}
              onChange={(e) => updateDraft({ paragraphSpacing: Number(e.target.value) })}
              className="w-28 accent-[var(--accent)] cursor-pointer"
            />
            <span className="w-12 text-right font-mono text-xs text-[var(--text-secondary)]">
              {draft.paragraphSpacing.toFixed(2)}em
            </span>
          </div>
        </div>

        {/* 分隔线样式与上下间距 */}
        <div className="py-2.5 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-[var(--text-primary)]">分隔线样式</span>
          <div className="flex items-center gap-2 shrink-0">
            <select
              aria-label="分隔线样式"
              data-typo-hr-style="1"
              value={draft.hrStyle}
              onChange={(e) => updateDraft({ hrStyle: e.target.value as HrStylePreset })}
              className="h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            >
              <option value="dashed">短划渐隐线</option>
              <option value="solid">极简细实线</option>
              <option value="dotted">居中点线</option>
            </select>
            <select
              aria-label="分隔线间距"
              data-typo-hr-spacing="1"
              value={draft.hrSpacing}
              onChange={(e) => updateDraft({ hrSpacing: e.target.value as HrSpacingPreset })}
              className="h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            >
              <option value="compact">间距紧凑</option>
              <option value="standard">间距标准</option>
              <option value="relaxed">间距宽松</option>
            </select>
          </div>
        </div>

        {/* 行内公式左右间距 */}
        <div className="py-2.5 flex items-center justify-between gap-4">
          <span className="text-xs text-[var(--text-primary)]">行内公式左右间距</span>
          <div className="flex items-center gap-2.5 shrink-0">
            <input
              type="range"
              aria-label="行内公式左右间距"
              data-typo-inline-math-gap="1"
              min={0}
              max={8}
              step={0.5}
              value={draft.inlineMathGap}
              onChange={(e) => updateDraft({ inlineMathGap: Number(e.target.value) })}
              className="w-28 accent-[var(--accent)] cursor-pointer"
            />
            <span className="w-12 text-right font-mono text-xs text-[var(--text-secondary)]">
              {draft.inlineMathGap}px
            </span>
          </div>
        </div>

        {/* 块级公式上下间距 */}
        <div className="py-2.5 flex items-center justify-between gap-4">
          <span className="text-xs text-[var(--text-primary)]">块级公式上下间距</span>
          <div className="flex items-center gap-2.5 shrink-0">
            <input
              type="range"
              aria-label="块级公式上下间距"
              data-typo-block-math-gap="1"
              min={8}
              max={28}
              step={2}
              value={draft.blockMathGap}
              onChange={(e) => updateDraft({ blockMathGap: Number(e.target.value) })}
              className="w-28 accent-[var(--accent)] cursor-pointer"
            />
            <span className="w-12 text-right font-mono text-xs text-[var(--text-secondary)]">
              {draft.blockMathGap}px
            </span>
          </div>
        </div>

        {/* 公式缩放 */}
        <div className="py-2.5 flex items-center justify-between gap-4">
          <span className="text-xs text-[var(--text-primary)]">公式字号缩放</span>
          <div className="flex items-center gap-2.5 shrink-0">
            <input
              type="range"
              aria-label="公式字号缩放"
              data-typo-math-scale="1"
              min={0.95}
              max={1.15}
              step={0.01}
              value={draft.mathScale}
              onChange={(e) => updateDraft({ mathScale: Number(e.target.value) })}
              className="w-28 accent-[var(--accent)] cursor-pointer"
            />
            <span className="w-12 text-right font-mono text-xs text-[var(--text-secondary)]">
              {draft.mathScale.toFixed(2)}em
            </span>
          </div>
        </div>

        {/* H1 / H2 底边框 */}
        <div className="py-2.5 flex items-center justify-between gap-4">
          <span className="text-xs text-[var(--text-primary)]">H1 / H2 标题底边框</span>
          <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              data-typo-heading-underline="1"
              checked={draft.headingUnderline}
              onChange={(e) => updateDraft({ headingUnderline: e.target.checked })}
              className="accent-[var(--accent)] cursor-pointer"
            />
            <span>{draft.headingUnderline ? "开启" : "关闭"}</span>
          </label>
        </div>
      </div>

      {(error || notice || dirty) && (
        <div className="px-4 py-2 bg-[var(--bg-secondary)]/60 border-t border-t-border/35 text-[11px]">
          {error ? (
            <span className="text-[var(--danger)]">{error}</span>
          ) : notice ? (
            <span className="text-[var(--accent)]">{notice}</span>
          ) : (
            <span className="text-amber-400">已实时预览，点击右上角「保存」同步到前后台</span>
          )}
        </div>
      )}
    </section>
  );
}
