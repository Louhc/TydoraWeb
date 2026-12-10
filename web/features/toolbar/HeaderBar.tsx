import {
  ChevronRight,
  Code2,
  Eye,
  FileText,
  Folder,
  Lock,
  PanelLeft,
  PanelRight,
  Send,
} from "lucide-react";
import { BLOG_FRONTEND_URL, buildPostFrontendUrl } from "../../api/notesApi";
import type { EditorMode } from "../../editor/commands";
import type { SaveStatus } from "../../state/useAutoSave";

interface HeaderBarProps {
  leftOpen: boolean;
  rightOpen: boolean;
  mode: EditorMode;
  activeSlug: string;
  title: string;
  displayTitle: string;
  saveStatus: SaveStatus;
  lastSaved: string;
  readOnly: boolean;
  hasActiveNote: boolean;
  published?: boolean;
  publishing: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onChangeMode: (next: EditorMode) => void;
  onTitleChange: (next: string) => void;
  onSaveNow?: () => void;
  onPublish: () => void;
}

export default function HeaderBar({
  leftOpen,
  rightOpen,
  mode,
  activeSlug,
  title,
  displayTitle,
  saveStatus,
  lastSaved,
  readOnly,
  hasActiveNote,
  published = false,
  publishing,
  onToggleLeft,
  onToggleRight,
  onChangeMode,
  onTitleChange,
  onSaveNow,
  onPublish,
}: HeaderBarProps) {
  const slugParts = activeSlug ? activeSlug.split("/") : [];
  const dirPath = slugParts.length > 1 ? slugParts.slice(0, -1).join("/") : "";
  const frontendUrl =
    hasActiveNote && published && activeSlug
      ? buildPostFrontendUrl(activeSlug)
      : BLOG_FRONTEND_URL;

  return (
    <header className="h-11 sm:h-12 px-2 sm:px-4 flex items-center justify-between gap-1 sm:gap-2 shrink-0 z-20 bg-[var(--bg-primary)] border-b border-t-border/35 sm:border-b-0">
      {/* 左侧：侧栏折叠 + 保存状态 */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <button
          type="button"
          onClick={onToggleLeft}
          title="切换左侧文章栏 (⌘\)"
          aria-label="切换左侧文章栏"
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
              <span className="text-[var(--accent)] whitespace-nowrap hidden sm:inline">保存中...</span>
            </>
          ) : saveStatus === "dirty" ? (
            <button
              type="button"
              onClick={onSaveNow}
              title="有未保存修改 · 点击立即保存 (Ctrl+S)"
              className="flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
              <span className="text-[var(--accent)] whitespace-nowrap hidden sm:inline">未保存</span>
            </button>
          ) : saveStatus === "error" ? (
            <button
              type="button"
              onClick={onSaveNow}
              title="保存失败 · 点击重试 (Ctrl+S)"
              className="flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] shrink-0" />
              <span className="text-[var(--danger)] whitespace-nowrap hidden sm:inline">保存失败</span>
            </button>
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

      {/* 中央：派生展示标题 / 可编辑备用元数据标题（与文件路径分离） */}
      <div className="flex-1 min-w-0 flex items-center justify-center px-0.5 sm:px-2">
        {hasActiveNote && (
          <div
            className="flex items-center gap-1 min-w-0 max-w-full"
            title={`博客展示标题：${displayTitle}\n备用标题（元数据）：${title || "（空）"}\n正文存在 H1 时，博客优先显示 H1。\n文档路径：${activeSlug}.tydora`}
          >
            {dirPath && (
              <>
                <span className="hidden md:inline-flex items-center gap-1 text-xs text-[var(--text-tertiary)] truncate max-w-[120px] shrink-0">
                  <Folder className="w-3 h-3 opacity-70 shrink-0" />
                  <span className="truncate">{dirPath}</span>
                </span>
                <ChevronRight className="hidden md:block w-3 h-3 text-t-muted/60 shrink-0" />
              </>
            )}

            {readOnly ? (
              <span className="inline-flex items-center gap-1.5 px-1.5 sm:px-2 py-1 text-[13px] font-medium text-[var(--text-primary)] truncate max-w-full sm:max-w-[240px]" aria-label="博客展示标题">
                <Lock className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
                <span data-display-title className="truncate">{displayTitle}</span>
              </span>
            ) : (
              <div className="min-w-0 max-w-full sm:max-w-[300px] xl:max-w-[400px] flex flex-col items-start">
                <div className="max-w-full flex items-center">
                  <span className="pl-1.5 sm:pl-2 text-[9px] leading-4 text-[var(--text-tertiary)] shrink-0">博客</span>
                  <span
                    data-display-title
                    aria-label="博客展示标题"
                    className="max-w-full px-1 sm:px-2 text-[13px] leading-4 font-medium text-[var(--text-primary)] truncate"
                  >
                    {displayTitle}
                  </span>
                </div>
                <label className="max-w-full flex items-center px-1.5 sm:px-2 text-[10px] leading-4 text-[var(--text-tertiary)]">
                  <span className="shrink-0">备用标题</span>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => onTitleChange(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.key === "Enter" || e.key === "Escape") && !e.nativeEvent.isComposing) {
                        e.currentTarget.blur();
                      }
                    }}
                    placeholder="元数据标题"
                    aria-label="备用标题（元数据）"
                    title="这是备用标题。正文存在 H1 时，博客优先显示 H1。此处不修改文件路径"
                    className="min-w-0 w-full px-1 py-0 rounded text-[10px] leading-4 text-[var(--text-tertiary)] bg-transparent border border-transparent hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-secondary)] focus:border-t-accent/60 focus:text-[var(--text-primary)] focus:outline-none transition-colors truncate"
                  />
                </label>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 右侧：即时/源码切换、前台、发布、右侧栏开关（主题与更多操作已移至右侧栏） */}
      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
        <div
          className="flex items-center p-0.5 rounded-md bg-[var(--bg-secondary)]"
          role="group"
          aria-label="编辑模式"
        >
          <button
            type="button"
            onClick={() => onChangeMode("wysiwym")}
            title="即时渲染 (Ctrl+/)"
            className={`px-1.5 sm:px-2 py-1 rounded text-xs flex items-center gap-1 transition-colors cursor-pointer ${
              mode === "wysiwym"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span className="hidden md:inline">即时</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeMode("source")}
            title="源码模式 (Ctrl+/)"
            className={`px-1.5 sm:px-2 py-1 rounded text-xs flex items-center gap-1 transition-colors cursor-pointer ${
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
          type="button"
          data-frontend-url={frontendUrl}
          onClick={() => window.location.assign(frontendUrl)}
          title={hasActiveNote && published ? "在博客前台查看当前文章" : "打开博客前台主页"}
          aria-label={hasActiveNote && published ? "在博客前台查看当前文章" : "打开博客前台主页"}
          className="p-1.5 sm:px-2 sm:py-1.5 rounded-md text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">前台</span>
        </button>

        <button
          type="button"
          onClick={onPublish}
          disabled={readOnly || !hasActiveNote || publishing}
          className="px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--accent)] hover:opacity-90 text-[var(--bg-secondary)] flex items-center gap-1 sm:gap-1.5 transition-opacity cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{publishing ? "发布中" : "发布"}</span>
        </button>

        <button
          type="button"
          onClick={onToggleRight}
          title="右侧工具栏（搜索 · 大纲 · 文档）"
          aria-label="切换右侧栏"
          className={`p-1.5 rounded-md transition-colors cursor-pointer ${
            rightOpen
              ? "text-[var(--accent)] bg-[var(--bg-hover)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          <PanelRight className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
