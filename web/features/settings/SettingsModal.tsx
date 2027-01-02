import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Download,
  ExternalLink,
  FilePlus2,
  Globe,
  Images,
  Info,
  Keyboard,
  LayoutTemplate,
  LogOut,
  Palette,
  PenLine,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { BLOG_FRONTEND_URL, CLIENT_BUILD_ID, IS_DEMO, notesApi } from "../../api/notesApi";
import { type ThemeId } from "../../state/useTheme";
import ThemeCustomizer, { type ThemeCustomizerProps } from "./ThemeCustomizer";
import SiteSettingsPanel from "./SiteSettingsPanel";
import TypographyPanel, { type TypographyPanelProps } from "./TypographyPanel";
import {
  CODE_FONT_PRESETS,
  EDITOR_FONT_PRESETS,
  type AppSettings,
  type CodeBlockToolbarStyle,
  type DefaultEditorMode,
  type FontPreset,
  type MenuDensity,
} from "../../state/useSettings";
import { type ArticleTemplate } from "../../state/useTemplates";
import { CODE_THEMES, type CodeTheme } from "@/themes/codeThemes";
import TemplateEditorForm from "./TemplateEditorForm";
import { useModalDismiss } from "../overlays/useModalDismiss";
import { isStandalonePwa } from "../../state/viewportLock";
import AssetsManagerPanel from "./AssetsManagerPanel";

export type SettingsTabId =
  | "general"
  | "editor"
  | "templates"
  | "assets"
  | "theme"
  | "site"
  | "actions"
  | "shortcuts"
  | "about";

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabId;
  settings: AppSettings;
  theme: ThemeId;
  themeManager: ThemeCustomizerProps;
  typographyManager: Omit<TypographyPanelProps, "isAdmin">;
  resolvedCodeTheme: CodeTheme;
  activeSlug: string;
  activeTitle: string;
  activeMd: string;
  hasActiveNote: boolean;
  showLogout: boolean;
  cachingAllOffline?: boolean;
  cachedNoteCount?: number;
  totalNoteCount?: number;
  pendingOfflineCount?: number;
  autoOfflineCache?: boolean;
  onToggleAutoOfflineCache?: (next: boolean) => void;
  onCacheAllOffline?: () => void;
  customTemplates: ReadonlyArray<ArticleTemplate>;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onResetSettings: () => void;
  onThemeChange: (next: ThemeId) => void;
  onCreateTemplate: (input: { label: string; desc?: string; md: string }) => Promise<ArticleTemplate | null>;
  onUpdateTemplate: (id: string, patch: { label: string; desc?: string; md: string }) => Promise<boolean>;
  onDeleteTemplate: (id: string) => Promise<boolean>;
  onLogout: () => void;
  onClose: () => void;
}

interface NavDef {
  id: SettingsTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  keywords: string[];
}

const NAV_ITEMS: ReadonlyArray<NavDef> = [
  {
    id: "general",
    label: "通用",
    icon: Settings,
    keywords: ["通用", "general", "自动保存", "autosave", "默认模式", "文件图标", "菜单密度", "滚动条", "重置"],
  },
  {
    id: "editor",
    label: "编辑器",
    icon: PenLine,
    keywords: ["编辑器", "editor", "宽度", "字体", "字号", "行高", "段间距", "打字机", "行号", "代码块", "工具栏", "排版"],
  },
  {
    id: "templates",
    label: "文章模板",
    icon: LayoutTemplate,
    keywords: ["模板", "template", "新建", "自定义模板", "变量", "占位符"],
  },
  {
    id: "assets",
    label: "资源管理",
    icon: Images,
    keywords: ["资源", "assets", "图片", "附件", "pdf", "清理", "存储", "文件"],
  },
  {
    id: "theme",
    label: "主题与外观",
    icon: Palette,
    keywords: ["主题", "外观", "theme", "黑黄", "暗夜", "浅白", "代码高亮", "配色", "code"],
  },
  {
    id: "site",
    label: "站点",
    icon: Globe,
    keywords: ["站点", "博客", "名称", "标题", "副标题", "一言", "备案", "ICP", "页脚", "域名", "site"],
  },
  {
    id: "actions",
    label: "账号",
    icon: ShieldCheck,
    keywords: [
      "账号",
      "安全",
      "登录",
      "退出登录",
      "logout",
      "密钥",
      "token",
      "访客",
      "演示",
    ],
  },
  {
    id: "shortcuts",
    label: "快捷键",
    icon: Keyboard,
    keywords: ["快捷键", "shortcuts", "键盘", "热键", "搜索", "保存", "多选", "重命名", "公式", "latex", "格式化"],
  },
  {
    id: "about",
    label: "关于",
    icon: Info,
    keywords: ["关于", "about", "版本", "博客", "tydora"],
  },
];

interface ShortcutEntry {
  group: string;
  label: string;
  keys: string[];
}

const SHORTCUT_LIST: ReadonlyArray<ShortcutEntry> = [
  { group: "工作台", label: "打开 / 关闭设置", keys: ["Ctrl", ","] },
  { group: "工作台", label: "手动保存当前文章", keys: ["Ctrl", "S"] },
  { group: "工作台", label: "切换即时渲染 / 源码模式", keys: ["Ctrl", "/"] },
  { group: "工作台", label: "折叠 / 展开左侧文章栏", keys: ["Ctrl", "\\"] },
  { group: "搜索", label: "全库全局搜索", keys: ["Ctrl", "Shift", "F"] },
  { group: "搜索", label: "当前文章内查找", keys: ["Ctrl", "F"] },
  { group: "搜索", label: "当前文章内查找并替换", keys: ["Ctrl", "H"] },
  { group: "文件树", label: "重命名选中文章或文件夹", keys: ["F2"] },
  { group: "文件树", label: "删除选中项目（支持多选）", keys: ["Delete"] },
  { group: "文件树", label: "全选可见文件树项目", keys: ["Ctrl", "A"] },
  { group: "文件树", label: "按范围连选文件", keys: ["Shift", "点击"] },
  { group: "文件树", label: "逐项增减多选", keys: ["Ctrl", "点击"] },
  { group: "文件树", label: "空白处拖动框选多个项目", keys: ["拖动框选"] },
  { group: "文件树", label: "取消当前多选", keys: ["Esc"] },
  { group: "编辑器", label: "加粗 / 斜体 / 行内代码", keys: ["Ctrl", "B / I / E"] },
  { group: "编辑器", label: "撤销 / 重做", keys: ["Ctrl", "Z / Y"] },
  { group: "公式编辑", label: "源码模式下在弹窗中编辑当前公式", keys: ["Ctrl", "Shift", "M"] },
  { group: "公式编辑", label: "公式弹窗内一键格式化 LaTeX", keys: ["Shift", "Alt", "F"] },
  { group: "公式编辑", label: "公式弹窗内确认插入 / 保存", keys: ["Ctrl", "Enter"] },
  { group: "公式编辑", label: "公式弹窗内触发命令与导言区宏补全", keys: ["\\"] },
];

// ── 轻量原子控件 ──

function SettingsCard({
  title,
  children,
}: {
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-2">
      {title && (
        <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider px-0.5">
          {title}
        </h3>
      )}
      <div className="rounded-xl bg-t-bg/60 border border-t-border/45 divide-y divide-t-border/35 overflow-hidden">
        {children}
      </div>
    </section>
  );
}

function SettingsRow({
  title,
  desc,
  control,
}: {
  title: string;
  desc?: string;
  control: React.ReactNode;
}) {
  return (
    <div className="px-4 py-3 flex items-center justify-between gap-4">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-[var(--text-primary)] leading-snug">
          {title}
        </div>
        {desc && (
          <div className="text-[11px] text-[var(--text-tertiary)] leading-relaxed mt-0.5">
            {desc}
          </div>
        )}
      </div>
      <div className="shrink-0 flex items-center gap-2">{control}</div>
    </div>
  );
}

function ToggleSwitch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
        checked ? "bg-[var(--accent)]" : "bg-[var(--border)]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-[var(--bg-primary)] shadow transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-[3px]"
        }`}
      />
    </button>
  );
}

function SliderControl({
  value,
  min,
  max,
  step = 1,
  display,
  label,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  display: string;
  label: string;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="settings-range w-28 sm:w-32 cursor-pointer"
      />
      <span className="font-mono text-[11px] text-[var(--text-secondary)] w-12 text-right tabular-nums">
        {display}
      </span>
    </div>
  );
}

function SegmentControl<T extends string>({
  value,
  options,
  label,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  label: string;
  onChange: (next: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/45"
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              active
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function FontSelectControl({
  value,
  presets,
  label,
  placeholder,
  onChange,
}: {
  value: string;
  presets: ReadonlyArray<FontPreset>;
  label: string;
  placeholder: string;
  onChange: (next: string) => void;
}) {
  const isPreset = presets.some((p) => p.id === value);
  const [customMode, setCustomMode] = useState(!isPreset);
  const [customDraft, setCustomDraft] = useState(isPreset ? "" : value);

  useEffect(() => {
    const matched = presets.some((p) => p.id === value);
    setCustomMode(!matched);
    if (!matched) setCustomDraft(value);
  }, [value, presets]);

  return (
    <div className="flex flex-col items-end gap-1.5">
      <select
        aria-label={label}
        value={customMode ? "__custom__" : value}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "__custom__") {
            setCustomMode(true);
            return;
          }
          setCustomMode(false);
          onChange(v);
        }}
        className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] cursor-pointer max-w-[200px]"
      >
        {presets.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
        <option value="__custom__">自定义字体...</option>
      </select>
      {customMode && (
        <input
          type="text"
          value={customDraft}
          onChange={(e) => setCustomDraft(e.target.value)}
          onBlur={() => {
            const trimmed = customDraft.trim();
            if (trimmed) onChange(trimmed);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              const trimmed = customDraft.trim();
              if (trimmed) onChange(trimmed);
              (e.target as HTMLInputElement).blur();
            }
          }}
          placeholder={placeholder}
          className="h-7 w-[200px] px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/60 text-[11px] font-mono text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)]"
        />
      )}
    </div>
  );
}

export default function SettingsModal({
  open,
  initialTab = "general",
  settings,
  theme: _theme,
  themeManager,
  typographyManager,
  resolvedCodeTheme,
  activeSlug,
  activeTitle,
  activeMd,
  hasActiveNote,
  showLogout,
  cachingAllOffline = false,
  cachedNoteCount = 0,
  totalNoteCount = 0,
  pendingOfflineCount = 0,
  autoOfflineCache = false,
  onToggleAutoOfflineCache,
  onCacheAllOffline,
  customTemplates,
  onUpdateSettings,
  onResetSettings,
  onThemeChange: _onThemeChange,
  onCreateTemplate,
  onUpdateTemplate,
  onDeleteTemplate,
  onLogout,
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [navSearch, setNavSearch] = useState("");
  const [shortcutFilter, setShortcutFilter] = useState("");
  const [themeDirty, setThemeDirty] = useState(false);
  const [confirmUnsavedClose, setConfirmUnsavedClose] = useState(false);
  const [savingBeforeClose, setSavingBeforeClose] = useState(false);
  const themeSaveRef = useRef<(() => Promise<boolean>) | null>(null);
  const [adminStatus, setAdminStatus] = useState<{ authRequired: boolean; isAdmin: boolean }>({
    authRequired: showLogout,
    isAdmin: showLogout,
  });
  const [adminTokenInput, setAdminTokenInput] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState("");
  const [adminNotice, setAdminNotice] = useState("");

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setAdminError("");
    setAdminNotice("");
    notesApi
      .getAdminStatus()
      .then((res) => {
        if (alive) {
          setAdminStatus({ authRequired: res.authRequired, isAdmin: Boolean(res.isAdmin) });
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open]);

  const handleVerifyAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = adminTokenInput.trim();
    if (!candidate || adminBusy) return;
    setAdminBusy(true);
    setAdminError("");
    setAdminNotice("");
    try {
      const res = await notesApi.login(candidate);
      if (!res.isAdmin) throw new Error("管理员密钥无效，请核对后重试");
      setAdminStatus({ authRequired: res.authRequired, isAdmin: Boolean(res.isAdmin) });
      setAdminTokenInput("");
      setAdminNotice("管理员身份已生效，现在可以删除资源或解除只读保护。");
    } catch (err) {
      setAdminError(err instanceof Error && err.message ? err.message : "管理员密钥无效，请核对后重试");
    } finally {
      setAdminBusy(false);
    }
  };

  const handleExitAdmin = async () => {
    if (adminBusy) return;
    setAdminBusy(true);
    setAdminError("");
    setAdminNotice("");
    try {
      await notesApi.logout();
      setAdminStatus((prev) => ({ ...prev, isAdmin: false }));
      setAdminNotice("已退出管理员身份。");
    } finally {
      setAdminBusy(false);
    }
  };
  const [tplDraft, setTplDraft] = useState<
    | { mode: "create"; label: string; desc: string; md: string }
    | { mode: "edit"; id: string; label: string; desc: string; md: string }
    | null
  >(null);

  useEffect(() => {
    if (!open) {
      setThemeDirty(false);
      setConfirmUnsavedClose(false);
      setSavingBeforeClose(false);
      return;
    }
    setActiveTab(initialTab);
    setNavSearch("");
    setShortcutFilter("");
    setTplDraft(null);
    setConfirmUnsavedClose(false);
  }, [open, initialTab]);

  const requestClose = useCallback(() => {
    if (themeDirty) {
      setConfirmUnsavedClose(true);
      return;
    }
    onClose();
  }, [themeDirty, onClose]);

  const handleDismissRequest = useCallback(() => {
    if (confirmUnsavedClose) {
      setConfirmUnsavedClose(false);
      return;
    }
    requestClose();
  }, [confirmUnsavedClose, requestClose]);

  const { backdropProps, nudging, dismissHint } = useModalDismiss({
    open,
    dirty: !confirmUnsavedClose && tplDraft !== null,
    onClose: handleDismissRequest,
    captureEscape: true,
  });

  const filteredNav = useMemo(() => {
    const q = navSearch.trim().toLowerCase();
    if (!q) return NAV_ITEMS;
    return NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.keywords.some((k) => k.toLowerCase().includes(q)),
    );
  }, [navSearch]);

  useEffect(() => {
    if (filteredNav.length > 0 && !filteredNav.some((item) => item.id === activeTab)) {
      setActiveTab(filteredNav[0].id);
    }
  }, [filteredNav, activeTab]);

  const groupedShortcuts = useMemo(() => {
    const q = shortcutFilter.trim().toLowerCase();
    const list = q
      ? SHORTCUT_LIST.filter(
          (s) =>
            s.label.toLowerCase().includes(q) ||
            s.group.toLowerCase().includes(q) ||
            s.keys.join(" ").toLowerCase().includes(q),
        )
      : SHORTCUT_LIST;
    const map = new Map<string, ShortcutEntry[]>();
    for (const item of list) {
      const arr = map.get(item.group) ?? [];
      arr.push(item);
      map.set(item.group, arr);
    }
    return Array.from(map.entries());
  }, [shortcutFilter]);

  if (!open) return null;

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-6"
      {...backdropProps}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="工作台设置"
        className={`settings-modal relative w-[820px] max-w-[96vw] h-[600px] max-h-[88vh] rounded-2xl bg-[var(--bg-secondary)] border border-t-border/75 shadow-2xl flex flex-col sm:flex-row overflow-hidden text-[var(--text-primary)] ${nudging ? "modal-nudge" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        {dismissHint && (
          <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-500/40 text-[11px] text-amber-500 font-medium shadow-md pointer-events-none">
            {dismissHint}
          </div>
        )}
        {/* 左侧导航栏（移动端转为顶部横向标签条） */}
        <nav
          aria-label="设置分类"
          className="sm:w-[208px] shrink-0 bg-t-bg/45 border-b sm:border-b-0 sm:border-r border-t-border/50 flex flex-col"
        >
          <div className="px-3.5 pt-3.5 pb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Settings className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>工作台设置</span>
            </div>
            <button
              type="button"
              onClick={requestClose}
              aria-label="关闭设置"
              className="sm:hidden p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="px-3 pb-2.5 hidden sm:block">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={navSearch}
                onChange={(e) => setNavSearch(e.target.value)}
                placeholder="筛选设置项..."
                className="w-full h-8 pl-8 pr-7 rounded-lg bg-[var(--bg-secondary)] border border-t-border/50 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-t-accent/70"
              />
              {navSearch && (
                <button
                  type="button"
                  onClick={() => setNavSearch("")}
                  aria-label="清空筛选"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className="px-2 pb-2 sm:pb-3 flex sm:flex-col gap-1 overflow-x-auto sm:overflow-y-auto no-scrollbar flex-1">
            {filteredNav.length === 0 ? (
              <div className="text-[11px] text-[var(--text-tertiary)] text-center py-6 w-full">
                未找到匹配的设置分类
              </div>
            ) : (
              filteredNav.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-settings-tab={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={`px-2.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 shrink-0 transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        active ? "text-[var(--accent)]" : "opacity-80"
                      }`}
                    />
                    <span className="whitespace-nowrap">{item.label}</span>
                    {item.id === "theme" && themeDirty && (
                      <span
                        title="主题有未保存的更改"
                        className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0 ml-auto"
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </nav>

        {/* 右侧设置内容区 */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <header className="px-5 py-3.5 border-b border-t-border/45 flex items-center justify-between gap-2 shrink-0">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {activeNav.label}
            </h2>
            <button
              type="button"
              onClick={requestClose}
              title="关闭设置 (Esc)"
              aria-label="关闭设置"
              className="hidden sm:inline-flex p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </header>

          <div
            className={`flex-1 overflow-y-auto px-5 space-y-5 min-h-0 ${
              activeTab === "theme" || activeTab === "site" ? "pt-4 pb-0" : "py-4"
            }`}
          >
            {activeTab === "general" && (
              <>
                <SettingsCard title="写作与保存">
                  <SettingsRow
                    title="自动保存"
                    desc="编辑停顿后自动写回服务端；关闭后可按 Ctrl+S 手动保存"
                    control={
                      <ToggleSwitch
                        checked={settings.autoSave}
                        label="自动保存"
                        onChange={(autoSave) => onUpdateSettings({ autoSave })}
                      />
                    }
                  />
                  <SettingsRow
                    title="默认编辑模式"
                    desc="下次打开工作台时优先进入的编辑视图"
                    control={
                      <SegmentControl<DefaultEditorMode>
                        value={settings.defaultMode}
                        label="默认编辑模式"
                        options={[
                          { value: "wysiwym", label: "即时渲染" },
                          { value: "source", label: "源码模式" },
                        ]}
                        onChange={(defaultMode) => onUpdateSettings({ defaultMode })}
                      />
                    }
                  />
                </SettingsCard>

                <SettingsCard title="界面与文件树">
                  <SettingsRow
                    title="文件树显示文件图标"
                    desc="在左侧文章树每行标题前显示文档图标"
                    control={
                      <ToggleSwitch
                        checked={settings.showFileIcons}
                        label="文件树显示文件图标"
                        onChange={(showFileIcons) => onUpdateSettings({ showFileIcons })}
                      />
                    }
                  />
                  <SettingsRow
                    title="右键菜单密度"
                    desc="调整文件树与编辑器右键菜单的条目间距"
                    control={
                      <SegmentControl<MenuDensity>
                        value={settings.menuDensity}
                        label="右键菜单密度"
                        options={[
                          { value: "compact", label: "紧凑" },
                          { value: "normal", label: "标准" },
                          { value: "comfortable", label: "宽松" },
                        ]}
                        onChange={(menuDensity) => onUpdateSettings({ menuDensity })}
                      />
                    }
                  />
                  <SettingsRow
                    title="隐藏滚动条"
                    desc="隐藏编辑区与侧栏视觉滚动条，滚轮与触控板滚动不受影响"
                    control={
                      <ToggleSwitch
                        checked={settings.hideScrollbars}
                        label="隐藏滚动条"
                        onChange={(hideScrollbars) => onUpdateSettings({ hideScrollbars })}
                      />
                    }
                  />
                </SettingsCard>

                <SettingsCard title="重置">
                  <SettingsRow
                    title="恢复默认设置"
                    desc="仅重置界面与编辑器偏好，不影响文章内容、登录态或星标折叠记录"
                    control={
                      <button
                        type="button"
                        onClick={onResetSettings}
                        className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-t-accent/60 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>恢复默认</span>
                      </button>
                    }
                  />
                </SettingsCard>
              </>
            )}

            {activeTab === "editor" && (
              <>
                <TypographyPanel {...typographyManager} isAdmin={adminStatus.isAdmin} />

                <SettingsCard title="工作台布局与字体">
                  <SettingsRow
                    title="写作画布最大宽度"
                    desc="控制即时渲染与源码编辑区的最大排版列宽"
                    control={
                      <SliderControl
                        value={settings.editorMaxWidth}
                        min={600}
                        max={1200}
                        step={20}
                        display={`${settings.editorMaxWidth}px`}
                        label="写作画布最大宽度"
                        onChange={(editorMaxWidth) => onUpdateSettings({ editorMaxWidth })}
                      />
                    }
                  />
                  <SettingsRow
                    title="正文字体"
                    desc="仅改变编辑器显示字体，不影响文章源文件"
                    control={
                      <FontSelectControl
                        value={settings.editorFont}
                        presets={EDITOR_FONT_PRESETS}
                        label="正文字体"
                        placeholder='例如 "LXGW WenKai"'
                        onChange={(editorFont) => onUpdateSettings({ editorFont })}
                      />
                    }
                  />
                  <SettingsRow
                    title="代码与源码字体"
                    desc="用于代码块、行内代码及源码模式"
                    control={
                      <FontSelectControl
                        value={settings.codeFont}
                        presets={CODE_FONT_PRESETS}
                        label="代码与源码字体"
                        placeholder='例如 "JetBrains Mono"'
                        onChange={(codeFont) => onUpdateSettings({ codeFont })}
                      />
                    }
                  />
                  <SettingsRow
                    title="代码字号"
                    desc="代码块与源码模式的字号"
                    control={
                      <SliderControl
                        value={settings.codeFontSize}
                        min={11}
                        max={24}
                        step={1}
                        display={`${settings.codeFontSize}px`}
                        label="代码字号"
                        onChange={(codeFontSize) => onUpdateSettings({ codeFontSize })}
                      />
                    }
                  />
                  <SettingsRow
                    title="代码行高"
                    desc="代码块与源码编辑区的行高倍数"
                    control={
                      <SliderControl
                        value={Math.round(settings.codeLineHeight * 20)}
                        min={24}
                        max={44}
                        step={1}
                        display={settings.codeLineHeight.toFixed(2)}
                        label="代码行高"
                        onChange={(v) => onUpdateSettings({ codeLineHeight: v / 20 })}
                      />
                    }
                  />
                </SettingsCard>

                <SettingsCard title="编辑辅助">
                  <SettingsRow
                    title="打字机模式"
                    desc="写作时光标所在行自动保持在编辑视口居中位置"
                    control={
                      <ToggleSwitch
                        checked={settings.typewriterMode}
                        label="打字机模式"
                        onChange={(typewriterMode) => onUpdateSettings({ typewriterMode })}
                      />
                    }
                  />
                  <SettingsRow
                    title="即时模式显示行号"
                    desc="在即时渲染模式段落右侧显示块级行号"
                    control={
                      <ToggleSwitch
                        checked={settings.irLineNumbers}
                        label="即时模式显示行号"
                        onChange={(irLineNumbers) => onUpdateSettings({ irLineNumbers })}
                      />
                    }
                  />
                  <SettingsRow
                    title="源码模式显示行号"
                    desc="在 CodeMirror 源码模式左侧显示行号边栏"
                    control={
                      <ToggleSwitch
                        checked={settings.sourceLineNumbers}
                        label="源码模式显示行号"
                        onChange={(sourceLineNumbers) => onUpdateSettings({ sourceLineNumbers })}
                      />
                    }
                  />
                  <SettingsRow
                    title="公式弹窗显示行号"
                    desc="在 LaTeX 公式编辑弹窗左侧显示行号边栏"
                    control={
                      <ToggleSwitch
                        checked={settings.mathLineNumbers}
                        label="公式弹窗显示行号"
                        onChange={(mathLineNumbers) => onUpdateSettings({ mathLineNumbers })}
                      />
                    }
                  />
                  <SettingsRow
                    title="代码块工具栏样式"
                    desc="极简为右上角悬浮语言切换；经典为顶部工具栏带复制/删除按钮"
                    control={
                      <SegmentControl<CodeBlockToolbarStyle>
                        value={settings.codeBlockToolbarStyle}
                        label="代码块工具栏样式"
                        options={[
                          { value: "minimal", label: "极简" },
                          { value: "classic", label: "经典" },
                        ]}
                        onChange={(codeBlockToolbarStyle) =>
                          onUpdateSettings({ codeBlockToolbarStyle })
                        }
                      />
                    }
                  />
                </SettingsCard>
              </>
            )}

            {activeTab === "templates" && (
              <>
                <section className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                    <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
                      自定义模板（{customTemplates.length}）
                    </h3>
                    <div className="flex items-center gap-1.5">
                      {hasActiveNote && (
                        <button
                          type="button"
                          data-save-current-as-tpl="1"
                          onClick={() =>
                            setTplDraft({
                              mode: "create",
                              label: `${activeTitle || activeSlug} 模板`,
                              desc: "提取自当前文章",
                              md: activeMd,
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[var(--bg-primary)] border border-t-border/60 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-t-accent/60 inline-flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <FilePlus2 className="w-3 h-3 text-[var(--accent)]" />
                          <span>当前文章存为模板</span>
                        </button>
                      )}
                      <button
                        type="button"
                        data-new-template-btn="1"
                        onClick={() =>
                          setTplDraft({
                            mode: "create",
                            label: "",
                            desc: "",
                            md: "# {{title}}\n\n> 日期：{{date}}\n\n",
                          })
                        }
                        className="px-2.5 py-1 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-[11px] font-semibold inline-flex items-center gap-1 hover:opacity-90 transition-opacity cursor-pointer"
                      >
                        <Plus className="w-3 h-3 stroke-[2.5]" />
                        <span>新建模板</span>
                      </button>
                    </div>
                  </div>

                  {tplDraft && (
                    <TemplateEditorForm
                      key={tplDraft.mode === "edit" ? tplDraft.id : `new-${tplDraft.label}`}
                      heading={tplDraft.mode === "edit" ? `编辑模板「${tplDraft.label}」` : "新建自定义模板"}
                      initialLabel={tplDraft.label}
                      initialDesc={tplDraft.desc}
                      initialMd={tplDraft.md}
                      submitText={tplDraft.mode === "edit" ? "保存修改" : "创建模板"}
                      onCancel={() => setTplDraft(null)}
                      onSubmit={async (vals) => {
                        if (tplDraft.mode === "edit") {
                          const ok = await onUpdateTemplate(tplDraft.id, vals);
                          if (ok) setTplDraft(null);
                        } else {
                          const created = await onCreateTemplate(vals);
                          if (created) setTplDraft(null);
                        }
                      }}
                    />
                  )}

                  {customTemplates.length === 0 ? (
                    <div className="rounded-xl bg-t-bg/60 border border-t-border/45 px-4 py-6 text-center text-xs text-[var(--text-tertiary)]">
                      还没有自定义模板，点击右上角「新建模板」或将当前文章保存为模板。
                    </div>
                  ) : (
                    <div className="rounded-xl bg-t-bg/60 border border-t-border/45 divide-y divide-t-border/35 overflow-hidden">
                      {customTemplates.map((tpl) => {
                        return (
                          <div
                            key={tpl.id}
                            data-custom-template-row={tpl.id}
                            className="px-4 py-3 flex items-start justify-between gap-3"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                                  {tpl.label}
                                </span>

                              </div>
                              {tpl.desc && (
                                <div className="text-[11px] text-[var(--text-tertiary)] truncate">
                                  {tpl.desc}
                                </div>
                              )}
                              <pre className="mt-1.5 px-2.5 py-1.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/40 text-[10.5px] font-mono text-[var(--text-secondary)] max-h-16 overflow-hidden whitespace-pre-wrap break-all leading-relaxed">
                                {tpl.md.trim() || "（空内容）"}
                              </pre>
                            </div>

                            <div className="flex items-center gap-1 shrink-0 pt-0.5">

                              <button
                                type="button"
                                title="编辑模板"
                                aria-label={`编辑模板 ${tpl.label}`}
                                onClick={() =>
                                  setTplDraft({
                                    mode: "edit",
                                    id: tpl.id,
                                    label: tpl.label,
                                    desc: tpl.desc,
                                    md: tpl.md,
                                  })
                                }
                                className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title="删除模板"
                                aria-label={`删除模板 ${tpl.label}`}
                                onClick={() => void onDeleteTemplate(tpl.id)}
                                className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--danger)] hover:bg-t-danger/10 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            )}

            {activeTab === "assets" && (
              <AssetsManagerPanel
                canDelete={adminStatus.authRequired || adminStatus.isAdmin}
                onGoToAccount={() => setActiveTab("actions")}
              />
            )}

            <div className={activeTab === "theme" ? "" : "hidden"}>
              <ThemeCustomizer
                {...themeManager}
                onDirtyChange={setThemeDirty}
                saveActionRef={themeSaveRef}
                extraSection={
                  <section className="space-y-2.5 pt-2 border-t border-t-border/45">
                    <div className="flex items-center justify-between px-0.5">
                      <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider">
                        代码语法高亮主题
                      </h3>
                      <span className="text-[11px] text-[var(--text-tertiary)]">
                        当前生效：{resolvedCodeTheme.name}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="代码高亮主题">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={settings.codeTheme === "auto"}
                        data-settings-code-theme="auto"
                        onClick={() => onUpdateSettings({ codeTheme: "auto" })}
                        className={`px-3 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          settings.codeTheme === "auto"
                            ? "bg-[var(--bg-surface)] border-t-accent/70 text-[var(--text-primary)]"
                            : "bg-t-bg/55 border-t-border/45 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium">跟随界面主题</div>
                          <div className="text-[10px] text-[var(--text-tertiary)] mt-0.5">
                            深色配 GitHub Dark · 浅白配 GitHub Light
                          </div>
                        </div>
                        {settings.codeTheme === "auto" && (
                          <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        )}
                      </button>

                      {CODE_THEMES.map((ct) => {
                        const active = settings.codeTheme === ct.id;
                        const swatches = [
                          ct.variables["--hljs-keyword"],
                          ct.variables["--hljs-string"],
                          ct.variables["--hljs-number"],
                          ct.variables["--hljs-built_in"],
                          ct.variables["--hljs-comment"],
                        ];
                        return (
                          <button
                            key={ct.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            data-settings-code-theme={ct.id}
                            onClick={() => onUpdateSettings({ codeTheme: ct.id })}
                            className={`px-3 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                              active
                                ? "bg-[var(--bg-surface)] border-t-accent/70 text-[var(--text-primary)]"
                                : "bg-t-bg/55 border-t-border/45 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium flex items-center gap-1.5">
                                <span>{ct.name}</span>
                                <span className="text-[10px] text-[var(--text-tertiary)]">
                                  {ct.isDark ? "深色" : "浅色"}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 mt-1.5" aria-hidden>
                                {swatches.map((hex, idx) => (
                                  <span
                                    key={idx}
                                    className="w-3 h-3 rounded-full border border-black/15"
                                    style={{ backgroundColor: hex }}
                                  />
                                ))}
                              </div>
                            </div>
                            {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                }
              />
            </div>

            {activeTab === "site" && (
              <SiteSettingsPanel isAdmin={adminStatus.isAdmin} />
            )}

            {activeTab === "actions" && (
              <>
                <SettingsCard title="账号状态">
                  <SettingsRow
                    title={IS_DEMO ? "公开演示模式（免登录）" : showLogout ? "管理员会话" : "免鉴权模式"}
                    desc={
                      adminStatus.isAdmin
                        ? "当前浏览器已通过管理员密钥认证并签发 HttpOnly 会话，可执行删除资源等管理操作。"
                        : IS_DEMO
                          ? "当前处于演示沙盒环境，无需登录；输入管理员密钥后可获得管理权限。"
                          : "当前实例未启用登录门禁；验证管理员密钥后可删除资源或解除只读保护。"
                    }
                    control={
                      <span className="px-2.5 py-1 rounded-lg bg-t-accent/14 text-[var(--accent)] text-[11px] font-medium inline-flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>{adminStatus.isAdmin ? "管理员" : IS_DEMO ? "访客演示" : "访客"}</span>
                      </span>
                    }
                  />
                  {!adminStatus.authRequired && (
                    <div className="px-4 py-3 border-t border-t-border/35 space-y-2.5">
                      {adminStatus.isAdmin ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11.5px] text-[var(--text-secondary)]">
                            已启用管理员权限（HttpOnly 会话）
                          </span>
                          <button
                            type="button"
                            disabled={adminBusy}
                            onClick={() => void handleExitAdmin()}
                            className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] hover:border-t-danger/60 hover:text-[var(--danger)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                            <span>退出管理员身份</span>
                          </button>
                        </div>
                      ) : (
                        <form onSubmit={(e) => void handleVerifyAdmin(e)} className="space-y-2">
                          <div className="text-[11.5px] font-medium text-t-fg">切换为管理员</div>
                          <div className="flex items-center gap-2">
                            <input
                              type="password"
                              value={adminTokenInput}
                              onChange={(e) => {
                                setAdminTokenInput(e.target.value);
                                setAdminError("");
                              }}
                              placeholder="输入管理员密钥（Token）"
                              autoComplete="current-password"
                              className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-t-bg border border-t-border/60 text-xs text-t-fg placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
                            />
                            <button
                              type="submit"
                              disabled={adminBusy || !adminTokenInput.trim()}
                              className="px-3 h-8 rounded-lg bg-[var(--accent)] text-[#181a1f] text-xs font-medium hover:opacity-90 disabled:opacity-50 transition-opacity shrink-0 cursor-pointer"
                            >
                              {adminBusy ? "验证中…" : "验证"}
                            </button>
                          </div>
                        </form>
                      )}
                      {adminError && (
                        <div role="alert" className="text-[11px] text-[var(--danger)]">
                          {adminError}
                        </div>
                      )}
                      {adminNotice && !adminError && (
                        <div role="status" className="text-[11px] text-emerald-400">
                          {adminNotice}
                        </div>
                      )}
                    </div>
                  )}
                  {onToggleAutoOfflineCache && isStandalonePwa() && (
                    <SettingsRow
                      title="有网时自动缓存全部笔记与资源"
                      desc="仅在当前设备生效（默认关闭）：联网时自动增量缓存全部未加密笔记与图片/PDF 资源，供离线使用"
                      control={
                        <ToggleSwitch
                          checked={autoOfflineCache}
                          label="有网时自动缓存全部笔记与资源"
                          onChange={onToggleAutoOfflineCache}
                        />
                      }
                    />
                  )}
                  {onCacheAllOffline && (
                    <SettingsRow
                      title="离线缓存全部笔记与资源"
                      desc={
                        pendingOfflineCount > 0
                          ? `本机已缓存 ${cachedNoteCount}/${totalNoteCount} 篇笔记（有 ${pendingOfflineCount} 篇待联网同步）`
                          : `本机已缓存 ${cachedNoteCount}/${totalNoteCount} 篇笔记，联网点击可补齐全部未加密笔记与图片/PDF 资源`
                      }
                      control={
                        <button
                          type="button"
                          disabled={cachingAllOffline}
                          onClick={onCacheAllOffline}
                          className="banner-action-btn px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] hover:border-t-accent/60 hover:text-[var(--accent)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{cachingAllOffline ? "缓存中…" : "一键缓存"}</span>
                        </button>
                      }
                    />
                  )}
                  {showLogout && (
                    <SettingsRow
                      title="退出登录"
                      desc="清除当前浏览器会话并返回登录页"
                      control={
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onLogout();
                          }}
                          className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] hover:border-t-danger/60 hover:text-[var(--danger)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          <span>退出登录</span>
                        </button>
                      }
                    />
                  )}
                </SettingsCard>
              </>
            )}

            {activeTab === "shortcuts" && (
              <div className="space-y-4">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[var(--text-tertiary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={shortcutFilter}
                    onChange={(e) => setShortcutFilter(e.target.value)}
                    placeholder="搜索快捷键或功能名称..."
                    className="w-full h-9 pl-8 pr-3 rounded-lg bg-t-bg/60 border border-t-border/50 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-t-accent/70"
                  />
                </div>

                {groupedShortcuts.length === 0 ? (
                  <div className="text-xs text-[var(--text-tertiary)] text-center py-8">
                    没有匹配的快捷键
                  </div>
                ) : (
                  groupedShortcuts.map(([group, items]) => (
                    <SettingsCard key={group} title={group}>
                      {items.map((item) => (
                        <div
                          key={`${group}-${item.label}`}
                          className="px-4 py-2.5 flex items-center justify-between gap-3"
                        >
                          <span className="text-xs text-[var(--text-primary)]">{item.label}</span>
                          <div className="flex items-center gap-1 shrink-0">
                            {item.keys.map((k, idx) => (
                              <React.Fragment key={idx}>
                                {idx > 0 && (
                                  <span className="text-[10px] text-[var(--text-tertiary)]">+</span>
                                )}
                                <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-t-border/65 font-mono text-[10.5px] text-[var(--text-secondary)]">
                                  {k}
                                </kbd>
                              </React.Fragment>
                            ))}
                          </div>
                        </div>
                      ))}
                    </SettingsCard>
                  ))
                )}
              </div>
            )}

            {activeTab === "about" && (
              <div className="space-y-4">
                <div className="rounded-xl bg-t-bg/60 border border-t-border/45 p-5 flex items-center gap-4">
                  <div className="w-12 h-12 rounded-xl bg-[var(--bg-surface)] border border-t-border/60 flex items-center justify-center shrink-0">
                    <PenLine className="w-6 h-6 text-[var(--accent)]" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                      Tydora Web
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                      极简即时渲染 Markdown 博客写作工作台，支持双向链接、标签索引、公式与注音排版。
                    </div>
                  </div>
                </div>

                <SettingsCard title="运行信息">
                  <SettingsRow
                    title="运行模式"
                    control={
                      <span className="font-mono text-xs text-[var(--accent)]">
                        {IS_DEMO ? "DEMO 展示实例" : "PROD 正式实例"}
                      </span>
                    }
                  />
                  <SettingsRow
                    title="前端构建标识"
                    control={
                      <span className="font-mono text-xs text-[var(--text-secondary)]">
                        {CLIENT_BUILD_ID}
                      </span>
                    }
                  />
                  <SettingsRow
                    title="博客前台"
                    desc="在当前标签页打开已发布的静态博客站点"
                    control={
                      <a
                        href={BLOG_FRONTEND_URL}
                        
                        
                        className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] hover:border-t-accent/60 inline-flex items-center gap-1.5 transition-colors"
                      >
                        <span>打开前台</span>
                        <ExternalLink className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                      </a>
                    }
                  />
                </SettingsCard>
              </div>
            )}
          </div>
        </div>
      </div>

      {confirmUnsavedClose && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="未保存的主题更改"
          data-theme-unsaved-dialog="1"
          className="fixed inset-0 z-[60] bg-black/55 flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmUnsavedClose(false);
          }}
        >
          <div className="w-full max-w-[360px] rounded-2xl bg-[var(--bg-primary)] border border-t-border/70 shadow-2xl p-5 space-y-4">
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                主题更改尚未保存
              </h3>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                你在「主题」页还有未保存的更改，关闭设置后这些更改将会丢失。
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmUnsavedClose(false);
                  setActiveTab("theme");
                }}
                className="h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                继续编辑
              </button>
              <button
                type="button"
                data-theme-unsaved-discard="1"
                onClick={() => {
                  setConfirmUnsavedClose(false);
                  setThemeDirty(false);
                  themeManager.onPreviewTheme(null);
                  onClose();
                }}
                className="h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-t-danger/45 text-xs text-[var(--danger)] hover:bg-t-danger/10 cursor-pointer"
              >
                放弃并关闭
              </button>
              <button
                type="button"
                data-theme-unsaved-save="1"
                disabled={savingBeforeClose}
                onClick={async () => {
                  setSavingBeforeClose(true);
                  const ok = (await themeSaveRef.current?.()) ?? false;
                  setSavingBeforeClose(false);
                  if (ok) {
                    setConfirmUnsavedClose(false);
                    onClose();
                  } else {
                    setConfirmUnsavedClose(false);
                    setActiveTab("theme");
                  }
                }}
                className="h-8 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--bg-primary)] text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {savingBeforeClose ? "保存中..." : "保存并关闭"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
