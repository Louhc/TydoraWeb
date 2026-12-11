import {
  AlertCircle,
  Check,
  ChevronRight,
  Code2,
  Eye,
  FileText,
  Folder,
  Loader2,
  Lock,
  PanelLeft,
  PanelRight,
  Pencil,
  RefreshCw,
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

function SaveIndicator({
  status,
  lastSaved,
  onSaveNow,
}: {
  status: SaveStatus;
  lastSaved: string;
  onSaveNow?: () => void;
}) {
  if (status === "dirty" || status === "error") {
    const failed = status === "error";
    return (
      <button
        type="button"
        data-save-status={status}
        onClick={onSaveNow}
        title={failed ? "保存失败 · 点击重试 (Ctrl+S)" : "有未保存修改 · 点击立即保存 (Ctrl+S)"}
        className={`min-h-8 px-1.5 rounded-md inline-flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
          failed
            ? "text-[var(--danger)] bg-t-danger/10 hover:bg-t-danger/20"
            : "text-[var(--accent)] hover:bg-[var(--bg-hover)]"
        }`}
      >
        {failed ? <AlertCircle className="w-3.5 h-3.5 shrink-0" /> : <RefreshCw className="w-3.5 h-3.5 shrink-0" />}
        <span>{failed ? "保存失败 · 重试" : "未保存 · 保存"}</span>
      </button>
    );
  }

  const saving = status === "saving";
  return (
    <div
      data-save-status={status}
      className={`min-h-8 px-1.5 inline-flex items-center gap-1.5 text-[11px] whitespace-nowrap ${
        saving ? "text-[var(--accent)]" : "text-[var(--text-secondary)]"
      }`}
    >
      {saving ? (
        <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
      ) : (
        <Check className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--status-published)" }} />
      )}
      <span>{saving ? "保存中…" : "已保存"}</span>
      {!saving && lastSaved && lastSaved !== "--:--:--" && (
        <span className="font-mono text-[10px] text-[var(--text-tertiary)] hidden xl:inline">{lastSaved}</span>
      )}
    </div>
  );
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
  const frontendUrl = hasActiveNote && published && activeSlug ? buildPostFrontendUrl(activeSlug) : BLOG_FRONTEND_URL;
  const previewLabel = hasActiveNote && published ? "预览已发布文章" : "打开博客前台主页";

  return (
    <header className="workspace-header px-2 sm:px-4 shrink-0 z-20 bg-[var(--bg-primary)] border-b border-t-border/35">
      <div className="header-leading flex items-center">
        <button
          type="button"
          onClick={onToggleLeft}
          title="切换左侧文章栏 (Ctrl+\)"
          aria-label="切换左侧文章栏"
          aria-expanded={leftOpen}
          className={`workspace-icon-button ${leftOpen ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>
      </div>

      <div className="header-save flex items-center" role="status" aria-live="polite" aria-atomic="true">
        {hasActiveNote && <SaveIndicator status={saveStatus} lastSaved={lastSaved} onSaveNow={onSaveNow} />}
      </div>

      <div className="header-document min-w-0 flex items-center px-1 sm:px-3">
        {hasActiveNote && (
          <div className="min-w-0 max-w-full w-full" title={`文档路径：${activeSlug}.tydora`}>
            <div className="min-w-0 flex items-center gap-1 text-[13px] font-medium text-[var(--text-primary)]">
              {dirPath && (
                <>
                  <span className="hidden lg:inline-flex items-center gap-1 text-[10px] font-normal text-[var(--text-tertiary)] truncate max-w-[120px] shrink-0">
                    <Folder className="w-3 h-3 opacity-70 shrink-0" />
                    <span className="truncate">{dirPath}</span>
                  </span>
                  <ChevronRight className="hidden lg:block w-3 h-3 text-t-muted/60 shrink-0" />
                </>
              )}
              {readOnly && <Lock className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />}
              <span data-display-title aria-label="博客展示标题" className="truncate">{displayTitle}</span>
            </div>
            {!readOnly && (
              <label className="header-title-editor mt-0.5 max-w-full flex items-center gap-1 rounded-md px-1.5 text-[10px] text-[var(--text-tertiary)] border border-transparent hover:border-t-border/50 focus-within:border-t-accent/60 focus-within:bg-[var(--bg-secondary)] transition-colors">
                <Pencil className="w-3 h-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                <span className="shrink-0 hidden sm:inline">备用标题</span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => onTitleChange(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === "Escape") && !e.nativeEvent.isComposing) e.currentTarget.blur();
                  }}
                  placeholder="编辑备用标题"
                  aria-label="备用标题（元数据）"
                  title="这是备用标题。正文存在 H1 时，博客优先显示 H1。此处不修改文件路径"
                  className="min-w-0 w-full py-0.5 rounded text-[10px] leading-4 text-[var(--text-secondary)] bg-transparent border-0 focus:text-[var(--text-primary)] focus:outline-none placeholder:text-[var(--text-tertiary)]"
                />
              </label>
            )}
          </div>
        )}
      </div>

      <div className="header-actions flex items-center justify-end gap-1 sm:gap-1.5">
        <div className="flex items-center p-0.5 rounded-md bg-[var(--bg-secondary)]" role="group" aria-label="编辑模式">
          <button
            type="button"
            onClick={() => onChangeMode("wysiwym")}
            disabled={!hasActiveNote}
            aria-pressed={mode === "wysiwym"}
            title="即时渲染 (Ctrl+/)"
            className={`workspace-mode-button ${mode === "wysiwym" ? "workspace-mode-active" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>即时</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeMode("source")}
            disabled={!hasActiveNote}
            aria-pressed={mode === "source"}
            title="源码模式 (Ctrl+/)"
            className={`workspace-mode-button ${mode === "source" ? "workspace-mode-active" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>源码</span>
          </button>
        </div>

        <button
          type="button"
          data-frontend-url={frontendUrl}
          onClick={() => window.location.assign(frontendUrl)}
          title={previewLabel}
          aria-label={previewLabel}
          className="workspace-preview-button"
        >
          <Eye className="w-3.5 h-3.5" />
          <span className="hidden min-[480px]:inline">{hasActiveNote && published ? "预览" : "前台"}</span>
        </button>

        <button
          type="button"
          onClick={onPublish}
          disabled={readOnly || !hasActiveNote || publishing}
          title={published ? "保存并重新发布当前文章" : "保存并正式发布当前文章"}
          className="workspace-publish-button"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{publishing ? "发布中" : published ? "重新发布" : "发布"}</span>
        </button>

        <button
          type="button"
          onClick={onToggleRight}
          title="右侧工具栏（搜索 · 大纲 · 文档）"
          aria-label="切换右侧栏"
          aria-expanded={rightOpen}
          className={`workspace-icon-button ${rightOpen ? "text-[var(--accent)] bg-[var(--bg-hover)]" : "text-[var(--text-secondary)]"}`}
        >
          <PanelRight className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
