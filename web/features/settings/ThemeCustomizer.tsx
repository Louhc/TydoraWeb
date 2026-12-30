import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  Save,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import {
  BUILTIN_THEMES,
  THEME_FONT_PRESETS,
  THEME_RADIUS_PRESETS,
  THEME_WIDTH_PRESETS,
  evaluateThemeContrast,
  findThemeById,
  normalizeCustomTheme,
  parseThemeImportJson,
  resolveThemeCssVars,
  sanitizeThemeId,
  type ThemeCoreColors,
  type ThemeDefinition,
  type ThemeMode,
  type ThemePairConfig,
  type ThemeStrongStyle,
} from "@shared/themes";
import { CODE_THEMES } from "@/themes/codeThemes";
import type { ThemeCommitPayload } from "../../state/useTheme";

export interface ThemeCustomizerProps {
  savedTheme: ThemeDefinition;
  workbench: ThemePairConfig;
  frontend: ThemePairConfig;
  customThemes: ThemeDefinition[];
  previewTheme: ThemeDefinition | null;
  canSyncServer: boolean;
  savingSiteThemes: boolean;
  onPreviewTheme: (theme: ThemeDefinition | null) => void;
  onCommitThemeSettings: (
    payload: ThemeCommitPayload,
  ) => Promise<{ ok: boolean; syncedServer: boolean; error?: string }>;
  onDirtyChange?: (dirty: boolean) => void;
  saveActionRef?: MutableRefObject<(() => Promise<boolean>) | null>;
  extraSection?: ReactNode;
}

const CORE_COLOR_FIELDS: ReadonlyArray<{ key: keyof ThemeCoreColors; label: string }> = [
  { key: "bgPrimary", label: "主背景" },
  { key: "bgSecondary", label: "侧栏 / 顶栏底" },
  { key: "bgSurface", label: "卡片 / 表面" },
  { key: "textPrimary", label: "主正文色" },
  { key: "textSecondary", label: "次要文字" },
  { key: "accent", label: "强调 / 链接色" },
];

function createDraftFromBase(base: ThemeDefinition): ThemeDefinition {
  const suffix = Math.random().toString(36).slice(2, 6);
  return {
    id: sanitizeThemeId(`custom-${base.id}-${suffix}`) || `custom-${suffix}`,
    label: `${base.label}（自定义）`,
    desc: base.desc || "自定义主题",
    mode: base.mode,
    builtin: false,
    colors: { ...base.colors },
    ...(base.overrides ? { overrides: { ...base.overrides } } : {}),
    codeTheme: base.codeTheme || "auto",
    fontPreset: base.fontPreset || "sans",
    radiusPreset: base.radiusPreset || "standard",
    widthPreset: base.widthPreset || "standard",
    ...(base.strongStyle ? { strongStyle: base.strongStyle } : {}),
    ...(base.strongGradientFrom ? { strongGradientFrom: base.strongGradientFrom } : {}),
    ...(base.strongGradientTo ? { strongGradientTo: base.strongGradientTo } : {}),
  };
}

function clearOverridesForCoreColor(
  overrides: ThemeDefinition["overrides"],
  key: keyof ThemeCoreColors,
): ThemeDefinition["overrides"] {
  if (!overrides) return undefined;
  const next = { ...overrides };
  if (key === "bgPrimary" || key === "bgSurface") {
    delete next.bgTertiary;
    delete next.bgCode;
    delete next.border;
  } else if (key === "textSecondary") {
    delete next.textTertiary;
  } else if (key === "accent") {
    delete next.accentHover;
    delete next.textStrong;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function pairsEqual(a: ThemePairConfig, b: ThemePairConfig): boolean {
  return a.lightThemeId === b.lightThemeId && a.darkThemeId === b.darkThemeId;
}

const CORNER_POSITIONS = [
  "top-1 left-1",
  "top-1 right-1",
  "bottom-1 left-1",
  "bottom-1 right-1",
] as const;

function ThemeCard({
  item,
  previewing,
  badges,
  onPreview,
  onEdit,
  onExport,
  onDelete,
}: {
  item: ThemeDefinition;
  previewing: boolean;
  badges?: string[];
  onPreview: () => void;
  onEdit?: () => void;
  onExport?: () => void;
  onDelete?: () => void;
}) {
  const hasActions = Boolean(onEdit || onExport || onDelete);
  const cornerBadges = (badges || []).slice(0, 4);

  return (
    <div
      className={`group relative rounded-xl border transition-colors ${
        previewing
          ? "bg-[var(--bg-surface)] border-[var(--accent)] ring-1 ring-t-accent/40"
          : "bg-t-bg/55 border-t-border/45 hover:bg-[var(--bg-hover)]"
      }`}
    >
      <button
        type="button"
        data-settings-theme={item.id}
        data-previewing={previewing ? "1" : "0"}
        onClick={onPreview}
        className="w-full p-2 text-left flex flex-col gap-1.5 cursor-pointer"
      >
        <div
          className="relative h-14 rounded-lg border border-black/15 p-2 flex flex-col justify-between overflow-hidden"
          style={{ background: item.colors.bgPrimary }}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="h-1.5 w-10 rounded-full" style={{ background: item.colors.accent }} />
            <span
              className="h-2.5 w-2.5 rounded-full border border-black/15"
              style={{ background: item.colors.bgSurface }}
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-1.5 w-12 rounded-full opacity-85" style={{ background: item.colors.textPrimary }} />
            <span className="h-1.5 w-7 rounded-full opacity-55" style={{ background: item.colors.textSecondary }} />
          </div>

          {cornerBadges.map((label, idx) => (
            <span
              key={label}
              data-theme-corner-badge={idx}
              className={`absolute ${CORNER_POSITIONS[idx]} px-1.5 py-0.5 rounded text-[9px] leading-none font-medium bg-black/55 text-white/95 backdrop-blur-[2px] border border-white/15 pointer-events-none`}
            >
              {label}
            </span>
          ))}
        </div>

        <div className="flex items-center justify-between gap-1 px-0.5">
          <div className="flex items-center gap-1 min-w-0">
            <span className="text-xs font-medium text-[var(--text-primary)] truncate">{item.label}</span>
            <span className="text-[9px] px-1 py-0.25 rounded bg-[var(--bg-secondary)] text-[var(--text-tertiary)] shrink-0">
              {item.mode === "light" ? "浅" : "深"}
            </span>
          </div>
          <Eye
            className={`w-3 h-3 shrink-0 transition-opacity ${
              previewing ? "text-[var(--accent)] opacity-100" : "text-[var(--text-tertiary)] opacity-40 group-hover:opacity-100"
            }`}
          />
        </div>
      </button>

      {hasActions && (
        <div className="px-2 pb-1.5 flex items-center justify-end gap-1 border-t border-t-border/25 pt-1">
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              className="h-6 px-1.5 rounded text-[10px] text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-secondary)] cursor-pointer"
            >
              编辑
            </button>
          )}
          {onExport && (
            <button
              type="button"
              title="导出为 JSON"
              onClick={onExport}
              className="h-6 px-1.5 rounded text-[10px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              title="删除自定义主题"
              onClick={onDelete}
              className="h-6 px-1.5 rounded text-[10px] text-[var(--text-tertiary)] hover:text-[var(--danger)] hover:bg-t-danger/10 inline-flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function PairConfigCard({
  title,
  icon,
  pair,
  allThemes,
  onChange,
  testPrefix,
}: {
  title: string;
  icon: ReactNode;
  pair: ThemePairConfig;
  allThemes: ThemeDefinition[];
  onChange: (next: ThemePairConfig) => void;
  testPrefix: "workbench" | "frontend";
}) {
  const lightThemes = allThemes.filter((t) => t.mode === "light");
  const darkThemes = allThemes.filter((t) => t.mode === "dark");

  return (
    <div className="p-3 rounded-xl bg-t-bg/55 border border-t-border/45 space-y-2.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
        {icon}
        <span>{title}</span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <Sun className="w-3 h-3 text-amber-400" />
            <span>白天</span>
          </span>
          <select
            value={lightThemes.some((t) => t.id === pair.lightThemeId) ? pair.lightThemeId : "white"}
            data-theme-light={testPrefix}
            onChange={(e) => onChange({ ...pair, lightThemeId: e.target.value })}
            className="h-8 px-2 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          >
            {lightThemes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <Moon className="w-3 h-3 text-sky-400" />
            <span>黑夜</span>
          </span>
          <select
            value={darkThemes.some((t) => t.id === pair.darkThemeId) ? pair.darkThemeId : "black-yellow"}
            data-theme-dark={testPrefix}
            onChange={(e) => onChange({ ...pair, darkThemeId: e.target.value })}
            className="h-8 px-2 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          >
            {darkThemes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

export default function ThemeCustomizer({
  savedTheme,
  workbench,
  frontend,
  customThemes,
  previewTheme,
  canSyncServer: _canSyncServer,
  savingSiteThemes,
  onPreviewTheme,
  onCommitThemeSettings,
  onDirtyChange,
  saveActionRef,
  extraSection,
}: ThemeCustomizerProps) {
  const [draftCustomThemes, setDraftCustomThemes] = useState<ThemeDefinition[]>(customThemes);
  const [draftWorkbench, setDraftWorkbench] = useState<ThemePairConfig>(workbench);
  const [draftFrontend, setDraftFrontend] = useState<ThemePairConfig>(frontend);
  const [editingCustom, setEditingCustom] = useState<ThemeDefinition | null>(null);
  const [cloneSourceId, setCloneSourceId] = useState<string>(savedTheme.id || BUILTIN_THEMES[0].id);
  const [statusNotice, setStatusNotice] = useState<string>("");
  const [errorNotice, setErrorNotice] = useState<string>("");
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // 外部服务端配置加载完成且当前没有未保存更改时同步草稿
  const dirty = useMemo(() => {
    if (editingCustom) return true;
    if (!pairsEqual(draftWorkbench, workbench)) return true;
    if (!pairsEqual(draftFrontend, frontend)) return true;
    return JSON.stringify(draftCustomThemes) !== JSON.stringify(customThemes);
  }, [editingCustom, draftWorkbench, workbench, draftFrontend, frontend, draftCustomThemes, customThemes]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const syncedRef = useRef(false);
  useEffect(() => {
    if (!syncedRef.current) {
      syncedRef.current = true;
      return;
    }
    if (!dirty) {
      setDraftCustomThemes(customThemes);
      setDraftWorkbench(workbench);
      setDraftFrontend(frontend);
    }
  }, [customThemes, workbench, frontend, dirty]);

  // 退出主题页或关闭弹窗时自动恢复已保存主题，不残留预览态
  useEffect(() => {
    return () => {
      onPreviewTheme(null);
    };
  }, [onPreviewTheme]);

  const allDraftThemes = useMemo(
    () => [...BUILTIN_THEMES, ...draftCustomThemes],
    [draftCustomThemes],
  );

  const draftContrast = useMemo(
    () => (editingCustom ? evaluateThemeContrast(editingCustom) : null),
    [editingCustom],
  );

  const draftPreviewVars = useMemo(
    () => (editingCustom ? resolveThemeCssVars(editingCustom) : null),
    [editingCustom],
  );

  const getBadges = (id: string): string[] => {
    const out: string[] = [];
    if (draftWorkbench.lightThemeId === id) out.push("工作台白天");
    if (draftWorkbench.darkThemeId === id) out.push("工作台黑夜");
    if (draftFrontend.lightThemeId === id) out.push("前台白天");
    if (draftFrontend.darkThemeId === id) out.push("前台黑夜");
    return out;
  };

  const togglePreview = (item: ThemeDefinition) => {
    setStatusNotice("");
    setErrorNotice("");
    if (previewTheme?.id === item.id) {
      onPreviewTheme(null);
    } else {
      onPreviewTheme(item);
    }
  };

  const handleApplyCustomDraft = () => {
    if (!editingCustom) return;
    setErrorNotice("");
    const clean = normalizeCustomTheme(editingCustom);
    if (!clean) {
      setErrorNotice("主题 ID 或名称无效（不能与内置主题重名，名称不能为空）。");
      return;
    }
    setDraftCustomThemes((prev) => {
      const exists = prev.some((t) => t.id === clean.id);
      return exists ? prev.map((t) => (t.id === clean.id ? clean : t)) : [...prev, clean];
    });
    // 若编辑时切换了自定义主题的深浅基调，自动回退不再匹配的白天/黑夜配对
    if (clean.mode === "dark") {
      setDraftWorkbench((cur) => (cur.lightThemeId === clean.id ? { ...cur, lightThemeId: "white" } : cur));
      setDraftFrontend((cur) => (cur.lightThemeId === clean.id ? { ...cur, lightThemeId: "white" } : cur));
    } else {
      setDraftWorkbench((cur) => (cur.darkThemeId === clean.id ? { ...cur, darkThemeId: "black-yellow" } : cur));
      setDraftFrontend((cur) => (cur.darkThemeId === clean.id ? { ...cur, darkThemeId: "black-yellow" } : cur));
    }
    setEditingCustom(null);
    onPreviewTheme(clean);
    setStatusNotice(`已加入自定义列表「${clean.label}」，请点击底部「保存」生效。`);
  };

  const handleDeleteCustomDraft = (id: string) => {
    setDraftCustomThemes((prev) => prev.filter((t) => t.id !== id));
    setDraftWorkbench((cur) => ({
      ...cur,
      lightThemeId: cur.lightThemeId === id ? "white" : cur.lightThemeId,
      darkThemeId: cur.darkThemeId === id ? "black-yellow" : cur.darkThemeId,
    }));
    setDraftFrontend((cur) => ({
      ...cur,
      lightThemeId: cur.lightThemeId === id ? "white" : cur.lightThemeId,
      darkThemeId: cur.darkThemeId === id ? "black-yellow" : cur.darkThemeId,
    }));
    if (previewTheme?.id === id) onPreviewTheme(null);
    if (editingCustom?.id === id) setEditingCustom(null);
    setStatusNotice("已从草稿移除自定义主题，请点击底部「保存」确认。");
  };

  const handleExportTheme = (t: ThemeDefinition) => {
    const blob = new Blob([JSON.stringify(t, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tydora-theme-${t.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File) => {
    setErrorNotice("");
    setStatusNotice("");
    try {
      const text = await file.text();
      const parsed = parseThemeImportJson(text);
      if (parsed.length === 0) {
        setErrorNotice("未在 JSON 文件中识别到有效主题配置。");
        return;
      }
      setDraftCustomThemes((prev) => {
        const map = new Map<string, ThemeDefinition>();
        for (const t of prev) map.set(t.id, t);
        for (const t of parsed) map.set(t.id, t);
        return Array.from(map.values());
      });
      setStatusNotice(`已导入 ${parsed.length} 套自定义主题到草稿，请点击底部「保存」生效。`);
    } catch {
      setErrorNotice("主题 JSON 解析失败，请检查文件格式。");
    }
  };

  const handleDiscard = () => {
    setDraftCustomThemes(customThemes);
    setDraftWorkbench(workbench);
    setDraftFrontend(frontend);
    setEditingCustom(null);
    onPreviewTheme(null);
    setErrorNotice("");
    setStatusNotice("已放弃未保存更改。");
  };

  const handleSaveAll = async (): Promise<boolean> => {
    setErrorNotice("");
    setStatusNotice("");
    // 若编辑器正处于编辑自定义主题状态，先合并进草稿再一并保存
    let nextCustom = draftCustomThemes;
    if (editingCustom) {
      const clean = normalizeCustomTheme(editingCustom);
      if (!clean) {
        setErrorNotice("当前编辑的自定义主题名称或 ID 无效，请修正后再保存。");
        return false;
      }
      const exists = nextCustom.some((t) => t.id === clean.id);
      nextCustom = exists ? nextCustom.map((t) => (t.id === clean.id ? clean : t)) : [...nextCustom, clean];
      setDraftCustomThemes(nextCustom);
      setEditingCustom(null);
    }

    const res = await onCommitThemeSettings({
      customThemes: nextCustom,
      workbench: draftWorkbench,
      frontend: draftFrontend,
    });
    if (res.ok) {
      setStatusNotice(
        res.syncedServer
          ? "已保存并同步到前台静态博客。"
          : "已保存到本地（Demo 访客模式不修改公网站点配置）。",
      );
      return true;
    } else if (res.error) {
      setErrorNotice(res.error);
    }
    return false;
  };

  if (saveActionRef) {
    saveActionRef.current = handleSaveAll;
  }

  return (
    <div className="space-y-5">
      {/* 1. 顶部：主题卡片（点击仅实时预览，不更改当前主题） */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
            主题卡片
          </h3>
          {previewTheme && (
            <button
              type="button"
              data-theme-exit-preview="1"
              onClick={() => onPreviewTheme(null)}
              className="h-7 px-2.5 rounded-lg bg-t-accent/15 border border-t-accent/45 text-[11px] text-[var(--accent)] hover:bg-t-accent/25 inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <EyeOff className="w-3.5 h-3.5" />
              <span>退出预览</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {BUILTIN_THEMES.map((item) => (
            <ThemeCard
              key={item.id}
              item={item}
              previewing={previewTheme?.id === item.id}
              badges={getBadges(item.id)}
              onPreview={() => togglePreview(item)}
            />
          ))}
        </div>
      </section>

      {/* 2. 中上：自定义主题 */}
      <section className="space-y-2.5 pt-2 border-t border-t-border/45">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5">
            <Palette className="w-3.5 h-3.5 text-[var(--accent)]" />
            <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
              自定义主题（{draftCustomThemes.length}）
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex items-center rounded-lg bg-[var(--bg-secondary)] border border-t-border/50 overflow-hidden">
              <select
                aria-label="选择要克隆的源主题"
                data-theme-clone-source="1"
                value={cloneSourceId}
                onChange={(e) => setCloneSourceId(e.target.value)}
                className="h-7 pl-2 pr-1 bg-transparent text-[11px] text-[var(--text-secondary)] outline-none cursor-pointer"
              >
                {allDraftThemes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-theme-clone="1"
                title="基于所选主题克隆一份自定义主题"
                onClick={() => {
                  const base = findThemeById(cloneSourceId, draftCustomThemes) || BUILTIN_THEMES[0];
                  const forked = createDraftFromBase(base);
                  setEditingCustom(forked);
                  onPreviewTheme(forked);
                }}
                className="h-7 px-2 border-l border-t-border/50 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                <span>克隆</span>
              </button>
            </div>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportFile(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="h-7 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/50 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3 h-3" />
              <span>导入 JSON</span>
            </button>
            <button
              type="button"
              data-theme-new="1"
              onClick={() => {
                const base = findThemeById(savedTheme.id, draftCustomThemes) || BUILTIN_THEMES[0];
                const next = createDraftFromBase(base);
                setEditingCustom(next);
                onPreviewTheme(next);
              }}
              className="h-7 px-2.5 rounded-lg bg-[var(--accent)] text-[var(--bg-primary)] text-[11px] font-medium hover:opacity-90 inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建主题</span>
            </button>
          </div>
        </div>

        {draftCustomThemes.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {draftCustomThemes.map((item) => (
              <ThemeCard
                key={item.id}
                item={item}
                previewing={previewTheme?.id === item.id}
                badges={getBadges(item.id)}
                onPreview={() => togglePreview(item)}
                onEdit={() => {
                  setEditingCustom({
                    ...item,
                    colors: { ...item.colors },
                    ...(item.overrides ? { overrides: { ...item.overrides } } : {}),
                  });
                  onPreviewTheme(item);
                }}
                onExport={() => handleExportTheme(item)}
                onDelete={() => handleDeleteCustomDraft(item.id)}
              />
            ))}
          </div>
        ) : (
          <div className="px-3.5 py-3 rounded-xl bg-t-bg/40 border border-dashed border-t-border/45 text-[11px] text-[var(--text-tertiary)]">
            暂无自定义主题。可在此选择已有主题「克隆」，或点击「新建主题」/「导入 JSON」创建专属配色。
          </div>
        )}

        {/* 自定义主题内联可视化编辑器 */}
        {editingCustom && draftPreviewVars && draftContrast && (
          <div className="p-3.5 rounded-xl bg-[var(--bg-secondary)] border border-t-accent/45 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-medium text-[var(--text-primary)]">
                编辑自定义主题
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditingCustom(null);
                    onPreviewTheme(null);
                  }}
                  className="h-7 px-2.5 rounded-lg bg-t-bg/70 border border-t-border/50 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-theme-draft-apply="1"
                  onClick={handleApplyCustomDraft}
                  className="h-7 px-3 rounded-lg bg-[var(--accent)] text-[var(--bg-primary)] text-[11px] font-medium hover:opacity-90 cursor-pointer"
                >
                  加入自定义列表
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span>主题名称</span>
                <input
                  type="text"
                  data-theme-draft-label="1"
                  value={editingCustom.label}
                  onChange={(e) => {
                    const updated = { ...editingCustom, label: e.target.value };
                    setEditingCustom(updated);
                    onPreviewTheme(updated);
                  }}
                  placeholder="例如：暮色暖纸"
                  className="h-8 px-2.5 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span>基调模式</span>
                <select
                  value={editingCustom.mode}
                  onChange={(e) => {
                    const updated = { ...editingCustom, mode: e.target.value as ThemeMode };
                    setEditingCustom(updated);
                    onPreviewTheme(updated);
                  }}
                  className="h-8 px-2 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  <option value="dark">深色系</option>
                  <option value="light">浅色系</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span>简短说明</span>
                <input
                  type="text"
                  value={editingCustom.desc}
                  onChange={(e) => setEditingCustom({ ...editingCustom, desc: e.target.value })}
                  placeholder="配色风格描述"
                  className="h-8 px-2.5 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </label>
            </div>

            {/* 核心 6 色选择器 */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {CORE_COLOR_FIELDS.map(({ key, label }) => (
                <label
                  key={key}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-primary)] border border-t-border/50 text-[11px] text-[var(--text-secondary)]"
                >
                  <span>{label}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[var(--text-tertiary)]">
                      {editingCustom.colors[key]}
                    </span>
                    <input
                      type="color"
                      value={editingCustom.colors[key]}
                      onChange={(e) => {
                        const nextOverrides = clearOverridesForCoreColor(editingCustom.overrides, key);
                        const updated: ThemeDefinition = {
                          ...editingCustom,
                          colors: { ...editingCustom.colors, [key]: e.target.value },
                          ...(nextOverrides ? { overrides: nextOverrides } : { overrides: undefined }),
                        };
                        setEditingCustom(updated);
                        onPreviewTheme(updated);
                      }}
                      className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer"
                    />
                  </div>
                </label>
              ))}
            </div>

            {/* 字体 / 圆角 / 正文宽度 / 代码高亮 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span>正文排版</span>
                <select
                  value={editingCustom.fontPreset}
                  onChange={(e) => {
                    const updated = { ...editingCustom, fontPreset: e.target.value as ThemeDefinition["fontPreset"] };
                    setEditingCustom(updated);
                    onPreviewTheme(updated);
                  }}
                  className="h-8 px-2 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-primary)]"
                >
                  {THEME_FONT_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span>圆角风格</span>
                <select
                  value={editingCustom.radiusPreset}
                  onChange={(e) => {
                    const updated = { ...editingCustom, radiusPreset: e.target.value as ThemeDefinition["radiusPreset"] };
                    setEditingCustom(updated);
                    onPreviewTheme(updated);
                  }}
                  className="h-8 px-2 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-primary)]"
                >
                  {THEME_RADIUS_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span>版心宽度</span>
                <select
                  value={editingCustom.widthPreset}
                  onChange={(e) => {
                    const updated = { ...editingCustom, widthPreset: e.target.value as ThemeDefinition["widthPreset"] };
                    setEditingCustom(updated);
                    onPreviewTheme(updated);
                  }}
                  className="h-8 px-2 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-primary)]"
                >
                  {THEME_WIDTH_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>{p.label} ({p.px})</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                <span>代码高亮</span>
                <select
                  value={editingCustom.codeTheme}
                  onChange={(e) => {
                    const updated = { ...editingCustom, codeTheme: e.target.value };
                    setEditingCustom(updated);
                    onPreviewTheme(updated);
                  }}
                  className="h-8 px-2 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-primary)]"
                >
                  <option value="auto">跟随主题明暗</option>
                  {CODE_THEMES.map((ct) => (
                    <option key={ct.id} value={ct.id}>{ct.name}</option>
                  ))}
                </select>
              </label>
            </div>

            {/* 高级选项（默认折叠：粗体渐变强调与独立粗体色） */}
            <details className="rounded-lg bg-[var(--bg-primary)]/70 border border-t-border/45 px-3 py-2">
              <summary className="text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer select-none">
                高级选项（粗体强调与渐变）
              </summary>
              <div className="mt-2.5 space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="flex flex-col gap-1 text-[11px] text-[var(--text-secondary)]">
                    <span>粗体强调样式</span>
                    <select
                      data-theme-strong-style="1"
                      value={editingCustom.strongStyle || "solid"}
                      onChange={(e) => {
                        const style = e.target.value as ThemeStrongStyle;
                        const updated: ThemeDefinition = {
                          ...editingCustom,
                          strongStyle: style,
                          ...(style === "custom-gradient"
                            ? {
                                strongGradientFrom: editingCustom.strongGradientFrom || editingCustom.colors.accent,
                                strongGradientTo: editingCustom.strongGradientTo || editingCustom.colors.textPrimary,
                              }
                            : {}),
                        };
                        setEditingCustom(updated);
                        onPreviewTheme(updated);
                      }}
                      className="h-8 px-2 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)]"
                    >
                      <option value="solid">纯色强调</option>
                      <option value="gradient">主题渐变（黑黄风格）</option>
                      <option value="custom-gradient">自定义双色渐变</option>
                    </select>
                  </label>

                  {(editingCustom.strongStyle || "solid") === "solid" && (
                    <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/50 text-[11px] text-[var(--text-secondary)] self-end h-8">
                      <span>粗体颜色</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[10px] text-[var(--text-tertiary)]">
                          {editingCustom.overrides?.textStrong || draftPreviewVars["--text-strong"]}
                        </span>
                        <input
                          type="color"
                          value={editingCustom.overrides?.textStrong || draftPreviewVars["--text-strong"]}
                          onChange={(e) => {
                            const updated: ThemeDefinition = {
                              ...editingCustom,
                              overrides: { ...(editingCustom.overrides || {}), textStrong: e.target.value },
                            };
                            setEditingCustom(updated);
                            onPreviewTheme(updated);
                          }}
                          className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer"
                        />
                      </div>
                    </label>
                  )}

                  {editingCustom.strongStyle === "custom-gradient" && (
                    <>
                      <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/50 text-[11px] text-[var(--text-secondary)] self-end h-8">
                        <span>渐变起点色</span>
                        <input
                          type="color"
                          value={editingCustom.strongGradientFrom || editingCustom.colors.accent}
                          onChange={(e) => {
                            const updated: ThemeDefinition = {
                              ...editingCustom,
                              strongGradientFrom: e.target.value,
                            };
                            setEditingCustom(updated);
                            onPreviewTheme(updated);
                          }}
                          className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer"
                        />
                      </label>
                      <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/50 text-[11px] text-[var(--text-secondary)] self-end h-8">
                        <span>渐变终点色</span>
                        <input
                          type="color"
                          value={editingCustom.strongGradientTo || editingCustom.colors.textPrimary}
                          onChange={(e) => {
                            const updated: ThemeDefinition = {
                              ...editingCustom,
                              strongGradientTo: e.target.value,
                            };
                            setEditingCustom(updated);
                            onPreviewTheme(updated);
                          }}
                          className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer"
                        />
                      </label>
                    </>
                  )}
                </div>
              </div>
            </details>

            {/* 实时预览卡片 + WCAG 2.1 AA 对比度检测 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-stretch">
              <div
                className="rounded-lg p-3 border space-y-1.5"
                style={{
                  background: draftPreviewVars["--bg-primary"],
                  borderColor: draftPreviewVars["--border"],
                  color: draftPreviewVars["--text-primary"],
                  fontFamily: draftPreviewVars["--font-sans"],
                  borderRadius: draftPreviewVars["--radius-block"],
                }}
              >
                <div className="text-xs font-semibold" style={{ color: draftPreviewVars["--text-primary"] }}>
                  {editingCustom.label || "未命名主题"} · 实时预览
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: draftPreviewVars["--text-secondary"] }}>
                  正文段落、
                  <strong
                    style={{
                      fontWeight: 650,
                      color: draftPreviewVars["--strong-color"],
                      backgroundImage: draftPreviewVars["--strong-bg-image"],
                      WebkitBackgroundClip: "text",
                      backgroundClip: "text",
                      filter: draftPreviewVars["--strong-filter"],
                    }}
                  >
                    粗体强调
                  </strong>
                  与{" "}
                  <span style={{ color: draftPreviewVars["--accent"], textDecoration: "underline" }}>
                    强调链接
                  </span>{" "}
                  效果预览。
                </p>
                <div
                  className="px-2 py-1 text-[10px] font-mono"
                  style={{
                    background: draftPreviewVars["--bg-code"],
                    color: draftPreviewVars["--text-code"],
                    borderRadius: draftPreviewVars["--radius-inline"],
                  }}
                >
                  const theme = &quot;{editingCustom.id}&quot;;
                </div>
              </div>

              <div
                className={`rounded-lg p-2.5 border text-[11px] flex flex-col justify-center gap-1 ${
                  draftContrast.ok
                    ? "bg-emerald-500/10 border-emerald-500/30 text-[var(--text-secondary)]"
                    : "bg-amber-500/10 border-amber-500/40 text-amber-300"
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium">
                  {draftContrast.ok ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>对比度达标（WCAG 2.1 AA · 最低 {draftContrast.minRatio.toFixed(2)}:1）</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                      <span>部分文字对比度偏低（最低 {draftContrast.minRatio.toFixed(2)}:1 &lt; 4.5:1）</span>
                    </>
                  )}
                </div>
                {!draftContrast.ok && draftContrast.issues.length > 0 && (
                  <div className="text-[10px] opacity-85">
                    建议微调：{draftContrast.issues.slice(0, 2).join("；")}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 3. 中下：工作台 & 前台（各选白天 / 黑夜两套主题） */}
      <section className="space-y-2.5 pt-2 border-t border-t-border/45">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <PairConfigCard
            title="工作台"
            icon={<Sun className="w-3.5 h-3.5 text-[var(--accent)]" />}
            pair={draftWorkbench}
            allThemes={allDraftThemes}
            onChange={setDraftWorkbench}
            testPrefix="workbench"
          />

          <PairConfigCard
            title="前台"
            icon={<Moon className="w-3.5 h-3.5 text-[var(--accent)]" />}
            pair={draftFrontend}
            allThemes={allDraftThemes}
            onChange={setDraftFrontend}
            testPrefix="frontend"
          />
        </div>
      </section>

      {extraSection}

      {/* 4. 最底部：保存栏（只有点击「保存」才真正提交） */}
      <div className="sticky bottom-0 -mx-5 px-5 py-3 bg-[var(--bg-secondary)]/95 backdrop-blur border-t border-t-border/60 flex items-center justify-between gap-3 z-10">
        <div className="min-w-0 text-[11px]">
          {errorNotice ? (
            <span className="text-[var(--danger)]">{errorNotice}</span>
          ) : statusNotice ? (
            <span className="text-[var(--accent)]">{statusNotice}</span>
          ) : dirty ? (
            <span className="text-amber-400">有未保存的主题更改</span>
          ) : previewTheme ? (
            <span className="text-[var(--text-secondary)]">正在预览「{previewTheme.label}」</span>
          ) : (
            <span className="text-[var(--text-tertiary)]">所有主题设置均已保存</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {dirty && (
            <button
              type="button"
              data-theme-discard="1"
              onClick={handleDiscard}
              className="h-8 px-3 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>放弃更改</span>
            </button>
          )}
          <button
            type="button"
            data-theme-save="1"
            disabled={savingSiteThemes}
            onClick={() => void handleSaveAll()}
            className="h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--bg-primary)] text-xs font-medium hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{savingSiteThemes ? "保存中..." : "保存"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
