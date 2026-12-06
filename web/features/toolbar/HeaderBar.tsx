import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Code2,
  Copy,
  Download,
  Eye,
  FileText,
  Folder,
  Lock,
  LogOut,
  Moon,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Send,
  Sparkles,
  Sun,
  Trash2,
} from "lucide-react";
import { BLOG_FRONTEND_URL } from "../../api/notesApi";
import type { EditorMode } from "../../editor/commands";
import type { SaveStatus } from "../../state/useAutoSave";
import { THEME_OPTIONS, type ThemeId } from "../../state/useTheme";

const THEME_SWATCH: Record<ThemeId, { bg: string; accent: string }> = {
  "black-yellow": { bg: "#272729", accent: "#f6d679" },
  dark: { bg: "#1e1e2e", accent: "#89b4fa" },
  white: { bg: "#ffffff", accent: "#2563eb" },
};

interface HeaderBarProps {
  leftOpen: boolean;
  rightOpen: boolean;
  mode: EditorMode;
  theme: ThemeId;
  activeSlug: string;
  title: string;
  saveStatus: SaveStatus;
  lastSaved: string;
  readOnly: boolean;
  hasActiveNote: boolean;
  publishing: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onChangeMode: (next: EditorMode) => void;
  onThemeChange: (next: ThemeId) => void;
  onTitleChange: (next: string) => void;
  onPublish: () => void;
  onOpenXhs: () => void;
  onExport: () => void;
  onCopySource: () => void;
  onRequestDelete: () => void;
  showLogout?: boolean;
  onLogout?: () => void;
}

export default function HeaderBar({
  leftOpen,
  rightOpen,
  mode,
  theme,
  activeSlug,
  title,
  saveStatus,
  lastSaved,
  readOnly,
  hasActiveNote,
  publishing,
  onToggleLeft,
  onToggleRight,
  onChangeMode,
  onThemeChange,
  onTitleChange,
  onPublish,
  onOpenXhs,
  onExport,
  onCopySource,
  onRequestDelete,
  showLogout,
  onLogout,
}: HeaderBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const themeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen && !themeOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (moreOpen && moreRef.current && !moreRef.current.contains(target)) {
        setMoreOpen(false);
      }
      if (themeOpen && themeRef.current && !themeRef.current.contains(target)) {
        setThemeOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMoreOpen(false);
        setThemeOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [moreOpen, themeOpen]);

  const slugParts = activeSlug ? activeSlug.split("/") : [];
  const dirPath = slugParts.length > 1 ? slugParts.slice(0, -1).join("/") : "";
  const activeThemeMeta = THEME_OPTIONS.find((o) => o.id === theme) ?? THEME_OPTIONS[0];
  const ActiveThemeIcon = theme === "white" ? Sun : theme === "dark" ? Moon : Sparkles;

  return (
    <header className="h-12 px-3 sm:px-4 flex items-center justify-between gap-2 shrink-0 z-20 bg-[var(--bg-primary)]">
      {/* 左侧：侧栏折叠 + 保存状态 */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={onToggleLeft}
          title="切换左侧文章栏 (⌘\)"
          className={`p-1.5 rounded-md transition-colors cursor-pointer ${
            leftOpen
              ? "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-1.5 text-xs">
          {saveStatus === "saving" ? (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
              <span className="text-[var(--accent)] whitespace-nowrap">保存中...</span>
            </>
          ) : saveStatus === "error" ? (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] shrink-0" />
              <span className="text-[var(--danger)] whitespace-nowrap">保存失败</span>
            </>
          ) : (
            <>
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: "var(--status-published)" }}
              />
              <span className="text-[var(--text-secondary)] whitespace-nowrap hidden sm:inline">
                已保存
                <span className="font-mono text-[11px] ml-1 hidden xl:inline">{lastSaved}</span>
              </span>
            </>
          )}
        </div>
      </div>

      {/* 中央：当前文档路径 / 可编辑文件名（与下方正文彻底分离） */}
      <div className="flex-1 min-w-0 flex items-center justify-center px-1 sm:px-2">
        {hasActiveNote && (
          <div
            className="flex items-center gap-1 min-w-0 max-w-full"
            title={`文档路径：${activeSlug}.tydora`}
          >
            {dirPath && (
              <>
                <span className="hidden md:inline-flex items-center gap-1 text-xs text-[var(--text-tertiary)] truncate max-w-[120px] shrink-0">
                  <Folder className="w-3 h-3 opacity-70 shrink-0" />
                  <span className="truncate">{dirPath}</span>
                </span>
                <ChevronRight className="hidden md:block w-3 h-3 text-[var(--text-tertiary)]/60 shrink-0" />
              </>
            )}

            {readOnly ? (
              <span className="inline-flex items-center gap-1.5 px-2 py-1 text-[13px] font-medium text-[var(--text-primary)] truncate max-w-[240px]">
                <Lock className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
                <span className="truncate">{title || activeSlug}</span>
              </span>
            ) : (
              <div className="inline-grid items-center min-w-0 max-w-[180px] sm:max-w-[260px] xl:max-w-[360px]">
                <span
                  aria-hidden
                  className="col-start-1 row-start-1 invisible whitespace-pre px-2 py-1 text-[13px] font-medium border border-transparent truncate"
                >
                  {title || "无标题文章"}
                </span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => onTitleChange(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === "Escape") && !e.nativeEvent.isComposing) {
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="无标题文章"
                  aria-label="文档标题"
                  title={`点击修改文档标题 · ${activeSlug}.tydora`}
                  className="col-start-1 row-start-1 min-w-0 w-full px-2 py-1 rounded-md text-[13px] font-medium text-[var(--text-primary)] bg-transparent border border-transparent hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-secondary)] focus:border-[var(--accent)]/60 focus:outline-none transition-colors truncate"
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* 右侧：即时/源码切换、前台、发布、主题、右侧抽屉、更多菜单 */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div
          className="flex items-center p-0.5 rounded-md bg-[var(--bg-secondary)]"
          role="group"
          aria-label="编辑模式"
        >
          <button
            onClick={() => onChangeMode("wysiwym")}
            title="即时渲染 (Ctrl+/)"
            className={`px-2 py-1 rounded text-xs flex items-center gap-1 transition-colors cursor-pointer ${
              mode === "wysiwym"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span className="hidden md:inline">即时</span>
          </button>
          <button
            onClick={() => onChangeMode("source")}
            title="源码模式 (Ctrl+/)"
            className={`px-2 py-1 rounded text-xs flex items-center gap-1 transition-colors cursor-pointer ${
              mode === "source"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span className="hidden md:inline">源码</span>
          </button>
        </div>

        <button
          onClick={() => window.open(BLOG_FRONTEND_URL, "_blank")}
          title="打开博客前台"
          className="px-2 py-1.5 rounded-md text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">前台</span>
        </button>

        <button
          onClick={onPublish}
          disabled={readOnly || !hasActiveNote || publishing}
          className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--accent)] hover:opacity-90 text-[var(--bg-secondary)] flex items-center gap-1.5 transition-opacity cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{publishing ? "发布中" : "发布"}</span>
        </button>

        {/* 主题切换独立轻菜单 */}
        <div className="relative" ref={themeRef}>
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false);
              setThemeOpen((v) => !v);
            }}
            title={`切换主题（当前：${activeThemeMeta.label}）`}
            aria-label="切换主题"
            aria-haspopup="menu"
            aria-expanded={themeOpen}
            className={`p-1.5 rounded-md transition-colors cursor-pointer ${
              themeOpen
                ? "text-[var(--accent)] bg-[var(--bg-hover)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <ActiveThemeIcon className="w-4 h-4" />
          </button>

          {themeOpen && (
            <div
              role="menu"
              aria-label="主题选择"
              className="absolute right-0 mt-1.5 w-36 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)]/60 shadow-xl py-1 z-40"
            >
              {THEME_OPTIONS.map((opt) => {
                const active = theme === opt.id;
                const swatch = THEME_SWATCH[opt.id];
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => {
                      onThemeChange(opt.id);
                      setThemeOpen(false);
                    }}
                    className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      active
                        ? "text-[var(--text-primary)] bg-[var(--bg-hover)] font-medium"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-[var(--border)] flex items-center justify-center shrink-0"
                        style={{ backgroundColor: swatch.bg }}
                        aria-hidden
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: swatch.accent }}
                        />
                      </span>
                      <span>{opt.label}</span>
                    </span>
                    {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          onClick={onToggleRight}
          title="大纲与文章属性"
          className={`p-1.5 rounded-md transition-colors cursor-pointer ${
            rightOpen
              ? "text-[var(--accent)] bg-[var(--bg-hover)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <PanelRight className="w-4 h-4" />
        </button>

        <div className="relative" ref={moreRef}>
          <button
            onClick={() => {
              setThemeOpen(false);
              setMoreOpen((v) => !v);
            }}
            title="更多操作"
            className={`p-1.5 rounded-md transition-colors cursor-pointer ${
              moreOpen
                ? "text-[var(--text-primary)] bg-[var(--bg-hover)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {moreOpen && (
            <div className="absolute right-0 mt-1.5 w-44 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)]/60 shadow-xl py-1 z-40">
              <button
                onClick={() => {
                  setMoreOpen(false);
                  onOpenXhs();
                }}
                disabled={readOnly || !hasActiveNote}
                className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                <span>小红书卡片</span>
              </button>
              <button
                onClick={() => {
                  setMoreOpen(false);
                  onExport();
                }}
                disabled={!hasActiveNote}
                className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
              >
                <Download className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                <span>导出 .tydora</span>
              </button>
              <button
                onClick={() => {
                  setMoreOpen(false);
                  onCopySource();
                }}
                disabled={!hasActiveNote}
                className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
              >
                <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                <span>复制源码</span>
              </button>
              <div className="my-1 border-t border-[var(--border)]/50" />
              <button
                onClick={() => {
                  setMoreOpen(false);
                  onRequestDelete();
                }}
                disabled={readOnly || !hasActiveNote}
                className="w-full px-3 py-1.5 text-left text-xs text-[var(--danger)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除文章</span>
              </button>
              {showLogout && onLogout && (
                <>
                  <div className="my-1 border-t border-[var(--border)]/50" />
                  <button
                    onClick={() => {
                      setMoreOpen(false);
                      onLogout();
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>退出登录</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
