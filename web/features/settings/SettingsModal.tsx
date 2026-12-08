import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  Images,
  Info,
  KeyRound,
  Keyboard,
  LayoutTemplate,
  Lock,
  LogOut,
  Palette,
  PenLine,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { BLOG_FRONTEND_URL, CLIENT_BUILD_ID, IS_DEMO, type NoteSummary } from "../../api/notesApi";
import { THEME_OPTIONS, type ThemeId } from "../../state/useTheme";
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

export type SettingsTabId =
  | "general"
  | "editor"
  | "templates"
  | "theme"
  | "actions"
  | "shortcuts"
  | "about";

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabId;
  settings: AppSettings;
  theme: ThemeId;
  resolvedCodeTheme: CodeTheme;
  notes: NoteSummary[];
  currentNote: NoteSummary | undefined;
  activeSlug: string;
  activeTitle: string;
  activeMd: string;
  hasActiveNote: boolean;
  readOnly: boolean;
  showLogout: boolean;
  builtinTemplates: ReadonlyArray<ArticleTemplate>;
  customTemplates: ReadonlyArray<ArticleTemplate>;
  allTemplates: ReadonlyArray<ArticleTemplate>;
  defaultTemplateId: string;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onResetSettings: () => void;
  onThemeChange: (next: ThemeId) => void;
  onCreateTemplate: (input: { label: string; desc?: string; md: string }) => Promise<ArticleTemplate | null>;
  onUpdateTemplate: (id: string, patch: { label: string; desc?: string; md: string }) => Promise<boolean>;
  onDeleteTemplate: (id: string) => Promise<boolean>;
  onSetDefaultTemplate: (id: string) => Promise<void>;
  onTogglePin: (slug: string, pinned: boolean) => Promise<boolean>;
  onEnableProtection: (slug: string, token?: string) => Promise<{ ok: boolean; error?: string }>;
  onUnlockProtection: (slug: string, token: string) => Promise<{ ok: boolean; error?: string }>;
  onOpenXhs: () => void;
  onExport: () => void;
  onCopySource: () => void;
  onRequestDelete: () => void;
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
    keywords: ["模板", "template", "新建", "自定义模板", "默认模板", "大纲", "变量", "占位符"],
  },
  {
    id: "theme",
    label: "主题与外观",
    icon: Palette,
    keywords: ["主题", "外观", "theme", "黑黄", "暗夜", "浅白", "代码高亮", "配色", "code"],
  },
  {
    id: "actions",
    label: "文档与账号",
    icon: SlidersHorizontal,
    keywords: [
      "更多",
      "文档",
      "操作",
      "置顶",
      "pin",
      "只读",
      "保护",
      "锁定",
      "解除",
      "token",
      "密钥",
      "导出",
      "卡片",
      "小红书",
      "tydora",
      "复制源码",
      "删除",
      "账号",
      "退出登录",
      "logout",
    ],
  },
  {
    id: "shortcuts",
    label: "快捷键",
    icon: Keyboard,
    keywords: ["快捷键", "shortcuts", "键盘", "热键", "搜索", "保存", "多选", "重命名"],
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
  theme,
  resolvedCodeTheme,
  notes,
  currentNote,
  activeSlug,
  activeTitle,
  activeMd,
  hasActiveNote,
  readOnly,
  showLogout,
  builtinTemplates,
  customTemplates,
  allTemplates,
  defaultTemplateId,
  onUpdateSettings,
  onResetSettings,
  onThemeChange,
  onCreateTemplate,
  onUpdateTemplate,
  onDeleteTemplate,
  onSetDefaultTemplate,
  onTogglePin,
  onEnableProtection,
  onUnlockProtection,
  onOpenXhs,
  onExport,
  onCopySource,
  onRequestDelete,
  onLogout,
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [navSearch, setNavSearch] = useState("");
  const [shortcutFilter, setShortcutFilter] = useState("");
  const [unlockSlug, setUnlockSlug] = useState("");
  const [unlockToken, setUnlockToken] = useState("");
  const [showUnlockToken, setShowUnlockToken] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [tplDraft, setTplDraft] = useState<
    | { mode: "create"; label: string; desc: string; md: string }
    | { mode: "edit"; id: string; label: string; desc: string; md: string }
    | null
  >(null);

  const protectedNotes = useMemo(() => notes.filter((n) => n.protected), [notes]);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setNavSearch("");
    setShortcutFilter("");
    setUnlockToken("");
    setShowUnlockToken(false);
    setUnlockError(null);
    setTplDraft(null);
  }, [open, initialTab]);

  // 自动选中当前打开的受保护文章，否则选中第一篇受保护文章
  useEffect(() => {
    if (protectedNotes.length === 0) {
      setUnlockSlug("");
      return;
    }
    if (protectedNotes.some((n) => n.slug === unlockSlug)) return;
    if (activeSlug && protectedNotes.some((n) => n.slug === activeSlug)) {
      setUnlockSlug(activeSlug);
    } else {
      setUnlockSlug(protectedNotes[0].slug);
    }
  }, [protectedNotes, activeSlug, unlockSlug]);

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockSlug || unlockBusy) return;
    setUnlockBusy(true);
    setUnlockError(null);
    const res = await onUnlockProtection(unlockSlug, unlockToken);
    setUnlockBusy(false);
    if (res.ok) {
      setUnlockToken("");
      setUnlockError(null);
    } else {
      setUnlockError(res.error || "管理密钥不正确，无法解除只读保护");
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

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
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="工作台设置"
        className="settings-modal w-[820px] max-w-[96vw] h-[600px] max-h-[88vh] rounded-2xl bg-[var(--bg-secondary)] border border-t-border/75 shadow-2xl flex flex-col sm:flex-row overflow-hidden text-[var(--text-primary)]"
      >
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
              onClick={onClose}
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
              onClick={onClose}
              title="关闭设置 (Esc)"
              aria-label="关闭设置"
              className="hidden sm:inline-flex p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 min-h-0">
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
                <SettingsCard title="画布与字体">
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
                    title="正文字号"
                    desc="即时渲染模式的基础字号"
                    control={
                      <SliderControl
                        value={settings.fontSize}
                        min={12}
                        max={28}
                        step={1}
                        display={`${settings.fontSize}px`}
                        label="正文字号"
                        onChange={(fontSize) => onUpdateSettings({ fontSize })}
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
                </SettingsCard>

                <SettingsCard title="行距与段落">
                  <SettingsRow
                    title="正文行高"
                    desc="正文段落的行间距倍数"
                    control={
                      <SliderControl
                        value={Math.round(settings.lineHeight * 10)}
                        min={14}
                        max={24}
                        step={1}
                        display={settings.lineHeight.toFixed(1)}
                        label="正文行高"
                        onChange={(v) => onUpdateSettings({ lineHeight: v / 10 })}
                      />
                    }
                  />
                  <SettingsRow
                    title="段落间距"
                    desc="块级段落之间的垂直间距（em）"
                    control={
                      <SliderControl
                        value={Math.round(settings.paragraphSpacing * 20)}
                        min={0}
                        max={40}
                        step={1}
                        display={`${settings.paragraphSpacing.toFixed(2)}em`}
                        label="段落间距"
                        onChange={(v) => onUpdateSettings({ paragraphSpacing: v / 20 })}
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
                <SettingsCard title="默认新建模板">
                  <SettingsRow
                    title="默认选中的初始模板"
                    desc="点击「新建文章」时默认预选该模板，随时可在新建页切换"
                    control={
                      <select
                        aria-label="默认新建模板"
                        data-default-template-select="1"
                        value={defaultTemplateId}
                        onChange={(e) => void onSetDefaultTemplate(e.target.value)}
                        className="h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] cursor-pointer max-w-[200px]"
                      >
                        {allTemplates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label}
                            {t.builtin ? "（内置）" : ""}
                          </option>
                        ))}
                      </select>
                    }
                  />
                </SettingsCard>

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
                        const isDef = defaultTemplateId === tpl.id;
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
                                {isDef && (
                                  <span className="px-1.5 py-0.5 rounded bg-t-accent/15 text-[var(--accent)] text-[10px] font-medium shrink-0">
                                    默认
                                  </span>
                                )}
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
                              {!isDef && (
                                <button
                                  type="button"
                                  title="设为默认新建模板"
                                  onClick={() => void onSetDefaultTemplate(tpl.id)}
                                  className="px-2 py-1 rounded-md text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                >
                                  设为默认
                                </button>
                              )}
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

                <SettingsCard title="内置模板（可基于此派生自定义模板）">
                  {builtinTemplates.map((tpl) => (
                    <SettingsRow
                      key={tpl.id}
                      title={tpl.label}
                      desc={tpl.desc}
                      control={
                        <button
                          type="button"
                          onClick={() =>
                            setTplDraft({
                              mode: "create",
                              label: `${tpl.label}（自定义）`,
                              desc: tpl.desc,
                              md: tpl.md,
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-t-accent/60 transition-colors cursor-pointer"
                        >
                          基于此新建
                        </button>
                      }
                    />
                  ))}
                </SettingsCard>
              </>
            )}

            {activeTab === "theme" && (
              <>
                <section className="space-y-2.5">
                  <h3 className="text-[11px] font-semibold text-[var(--text-tertiary)] uppercase tracking-wider px-0.5">
                    界面主题
                  </h3>
                  <div
                    className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
                    role="radiogroup"
                    aria-label="界面主题"
                  >
                    {THEME_OPTIONS.map((opt) => {
                      const active = theme === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-settings-theme={opt.id}
                          onClick={() => onThemeChange(opt.id)}
                          className={`p-3 rounded-xl text-left flex items-center gap-3 border transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--bg-surface)] border-t-accent/70 text-[var(--text-primary)]"
                              : "bg-t-bg/55 border-t-border/45 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <span
                            className="w-7 h-7 rounded-full border border-[var(--border)] flex items-center justify-center shrink-0"
                            style={{ backgroundColor: opt.bg }}
                            aria-hidden
                          >
                            <span
                              className="w-2.5 h-2.5 rounded-full"
                              style={{ backgroundColor: opt.accent }}
                            />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold leading-tight flex items-center gap-1">
                              <span>{opt.label}</span>
                              {active && (
                                <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 ml-auto" />
                              )}
                            </div>
                            <div className="text-[10px] text-[var(--text-tertiary)] truncate mt-1">
                              {opt.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2.5">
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
              </>
            )}

            {activeTab === "actions" && (
              <>
                <SettingsCard title="当前文章">
                  <div className="px-4 py-3 flex items-center gap-2.5">
                    <FileText className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[var(--text-primary)] truncate flex items-center gap-1.5">
                        <span className="truncate">
                          {hasActiveNote ? activeTitle || activeSlug : "当前未打开文章"}
                        </span>
                        {hasActiveNote && currentNote?.pinned && (
                          <span className="px-1.5 py-0.5 rounded bg-t-accent/15 text-[var(--accent)] text-[10px] font-medium inline-flex items-center gap-0.5 shrink-0">
                            <Pin className="w-2.5 h-2.5" />
                            <span>置顶</span>
                          </span>
                        )}
                        {hasActiveNote && currentNote?.protected && (
                          <span className="px-1.5 py-0.5 rounded bg-t-panel text-[var(--text-secondary)] border border-t-border/60 text-[10px] font-medium inline-flex items-center gap-0.5 shrink-0">
                            <Lock className="w-2.5 h-2.5" />
                            <span>只读保护</span>
                          </span>
                        )}
                      </div>
                      {hasActiveNote && (
                        <div className="text-[11px] font-mono text-[var(--text-tertiary)] truncate mt-0.5">
                          {activeSlug}.tydora
                        </div>
                      )}
                    </div>
                  </div>
                </SettingsCard>

                <SettingsCard title="博客置顶与只读保护">
                  <SettingsRow
                    title="置顶到博客首页"
                    desc={
                      !hasActiveNote
                        ? "请先打开一篇文章"
                        : readOnly
                          ? "当前文章为只读保护状态，无法修改置顶设置"
                          : currentNote?.published
                            ? "开启后将在博客首页顶部独立置顶展示"
                            : "可提前标记置顶，发布到博客后立即生效"
                    }
                    control={
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(currentNote?.pinned)}
                        aria-label="置顶到博客首页"
                        disabled={!hasActiveNote || readOnly}
                        onClick={() =>
                          hasActiveNote &&
                          void onTogglePin(activeSlug, !currentNote?.pinned)
                        }
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none ${
                          currentNote?.pinned ? "bg-[var(--accent)]" : "bg-[var(--border)]"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-[var(--bg-primary)] shadow transition-transform ${
                            currentNote?.pinned ? "translate-x-[18px]" : "translate-x-[3px]"
                          }`}
                        />
                      </button>
                    }
                  />
                  {(!IS_DEMO || currentNote?.protected) && (
                    <SettingsRow
                      title="只读保护当前文章"
                      desc={
                        currentNote?.protected
                          ? "已开启只读保护：禁止编辑、移动、删除或修改发布状态；需在下方输入管理 Token 解除"
                          : "开启后文章将被锁定为只读，防止误编辑或被访客篡改，仅可在此设置页输入 Token 解除"
                      }
                      control={
                        currentNote?.protected ? (
                          <span className="px-2.5 py-1 rounded-lg bg-t-accent/14 text-[var(--accent)] text-[11px] font-medium inline-flex items-center gap-1">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>已保护</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            data-enable-protect="1"
                            disabled={!hasActiveNote || readOnly}
                            onClick={() => hasActiveNote && void onEnableProtection(activeSlug)}
                            className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] hover:border-t-accent/60 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                          >
                            <Lock className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>开启保护</span>
                          </button>
                        )
                      }
                    />
                  )}
                  {IS_DEMO && !currentNote?.protected && (
                    <SettingsRow
                      title="只读保护（仅管理员）"
                      desc="公开演示环境下普通访客不可开启只读保护，以免草稿被锁定；管理员可通过管理密钥控制保护状态"
                      control={
                        <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-secondary)] border border-t-border/50 text-[11px] text-[var(--text-tertiary)] inline-flex items-center gap-1">
                          <Lock className="w-3 h-3" />
                          <span>管理员功能</span>
                        </span>
                      }
                    />
                  )}
                </SettingsCard>

                <SettingsCard title="解除只读保护（需输入管理 Token）">
                  {protectedNotes.length === 0 ? (
                    <div className="px-4 py-3.5 text-xs text-[var(--text-tertiary)] flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 opacity-60 shrink-0" />
                      <span>当前没有开启只读保护的文章</span>
                    </div>
                  ) : (
                    <form
                      onSubmit={(e) => void handleUnlockSubmit(e)}
                      className="p-4 space-y-3"
                      noValidate
                    >
                      <div className="space-y-1.5">
                        <label
                          htmlFor="tydora-unlock-select"
                          className="block text-[11px] font-medium text-[var(--text-secondary)]"
                        >
                          选择受保护文章（共 {protectedNotes.length} 篇）
                        </label>
                        <select
                          id="tydora-unlock-select"
                          data-unlock-select="1"
                          value={unlockSlug}
                          onChange={(e) => {
                            setUnlockSlug(e.target.value);
                            setUnlockError(null);
                          }}
                          className="w-full h-9 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] cursor-pointer"
                        >
                          {protectedNotes.map((n) => (
                            <option key={n.slug} value={n.slug}>
                              {n.title || n.slug}（{n.slug}）
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="tydora-unlock-token"
                          className="block text-[11px] font-medium text-[var(--text-secondary)]"
                        >
                          管理密钥（Token）
                        </label>
                        <div className="flex items-center gap-2">
                          <div
                            className={`flex-1 min-w-0 flex items-center gap-2 h-9 px-2.5 rounded-lg bg-[var(--bg-secondary)] border transition-colors ${
                              unlockError
                                ? "border-t-danger/70"
                                : "border-t-border/60 focus-within:border-[var(--accent)]"
                            }`}
                          >
                            <KeyRound className="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
                            <input
                              id="tydora-unlock-token"
                              data-unlock-token-input="1"
                              type={showUnlockToken ? "text" : "password"}
                              value={unlockToken}
                              onChange={(e) => {
                                setUnlockToken(e.target.value);
                                if (unlockError) setUnlockError(null);
                              }}
                              autoComplete="off"
                              spellCheck={false}
                              disabled={unlockBusy}
                              placeholder="输入管理 Token 以解除只读保护"
                              className="flex-1 min-w-0 bg-transparent border-0 outline-none text-xs font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)]"
                            />
                            <button
                              type="button"
                              onClick={() => setShowUnlockToken((v) => !v)}
                              aria-label={showUnlockToken ? "隐藏密钥" : "显示密钥"}
                              className="p-0.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              {showUnlockToken ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                          <button
                            type="submit"
                            data-unlock-submit="1"
                            disabled={unlockBusy || !unlockSlug || !unlockToken.trim()}
                            className="h-9 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40 disabled:pointer-events-none shrink-0"
                          >
                            <Unlock className="w-3.5 h-3.5" />
                            <span>{unlockBusy ? "验证中..." : "解除保护"}</span>
                          </button>
                        </div>
                        {unlockError && (
                          <div
                            role="alert"
                            data-unlock-error="1"
                            className="flex items-center gap-1.5 text-[11px] text-[var(--danger)] pt-0.5"
                          >
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>{unlockError}</span>
                          </div>
                        )}
                      </div>
                    </form>
                  )}
                </SettingsCard>

                <SettingsCard title="文档操作">
                  <SettingsRow
                    title="导出为小红书卡片"
                    desc="将当前文章排版为多页长图卡片预览与导出"
                    control={
                      <button
                        type="button"
                        disabled={!hasActiveNote}
                        onClick={() => {
                          onClose();
                          onOpenXhs();
                        }}
                        className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] hover:border-t-accent/60 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                      >
                        <Images className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>导出卡片</span>
                      </button>
                    }
                  />
                  <SettingsRow
                    title="导出 .tydora 源文件"
                    desc="下载包含前置元信息与完整 Markdown 的 .tydora 文件"
                    control={
                      <button
                        type="button"
                        disabled={!hasActiveNote}
                        onClick={onExport}
                        className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] hover:border-t-accent/60 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                      >
                        <Download className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                        <span>下载文件</span>
                      </button>
                    }
                  />
                  <SettingsRow
                    title="复制 Markdown 源码"
                    desc="复制当前文章纯正文 Markdown 到剪贴板"
                    control={
                      <button
                        type="button"
                        disabled={!hasActiveNote}
                        onClick={onCopySource}
                        className="px-3 py-1.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] hover:border-t-accent/60 inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                      >
                        <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                        <span>复制源码</span>
                      </button>
                    }
                  />
                  <SettingsRow
                    title="删除当前文章"
                    desc={
                      readOnly
                        ? "当前文章为只读保护文档，不可删除"
                        : "同时移除服务端 .tydora 源文件与已发布的静态页面"
                    }
                    control={
                      <button
                        type="button"
                        disabled={readOnly || !hasActiveNote}
                        onClick={() => {
                          onClose();
                          onRequestDelete();
                        }}
                        className="px-3 py-1.5 rounded-lg bg-t-danger/12 border border-t-danger/40 text-xs text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>删除文章</span>
                      </button>
                    }
                  />
                </SettingsCard>

                {showLogout && (
                  <SettingsCard title="账号安全">
                    <SettingsRow
                      title="退出登录"
                      desc="清除当前浏览器保存的管理密钥并返回登录页"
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
                  </SettingsCard>
                )}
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
                      LOUHC&apos;s BLOG · Tydora Web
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
                    desc="在新标签页打开已发布的静态博客站点"
                    control={
                      <a
                        href={BLOG_FRONTEND_URL}
                        target="_blank"
                        rel="noreferrer"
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
    </div>
  );
}
