import { useState } from "react";
import {
  AlertCircle,
  Code2,
  Eye,
  FileText,
  Loader2,
  PanelLeft,
  PanelRight,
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
  displayTitle: string;
  onEditTitle: (title: string) => void;
  saveStatus: SaveStatus;
  readOnly: boolean;
  hasActiveNote: boolean;
  published?: boolean;
  publishing: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onChangeMode: (next: EditorMode) => void;
  onSaveNow?: () => void;
  onPublish: () => void;
}

function DocumentTitle({
  displayTitle, readOnly, onEditTitle,
}: Pick<HeaderBarProps, "displayTitle" | "readOnly" | "onEditTitle">) {
  const [editing, setEditing] = useState(false);
  if (editing && !readOnly) {
    return (
      <input
        autoFocus
        aria-label="文档标题"
        className="header-title-editor w-full min-w-0 rounded-md bg-[var(--bg-secondary)] text-center outline-1 outline-[var(--accent)]"
        defaultValue={displayTitle}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") event.currentTarget.value = displayTitle;
          else if (event.key !== "Enter") return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.blur();
        }}
        onBlur={(event) => {
          const title = event.currentTarget.value.trim();
          setEditing(false);
          if (title && title !== displayTitle) onEditTitle(title);
        }}
      />
    );
  }

  return (
    <button
      type="button"
      data-display-title
      disabled={readOnly}
      title={readOnly ? displayTitle : `点击修改标题 · ${displayTitle}`}
      className="max-w-full truncate rounded-md px-2 enabled:cursor-text enabled:hover:bg-[var(--bg-hover)] focus-visible:outline-[var(--accent)]"
      onClick={() => setEditing(true)}
    >
      {displayTitle}
    </button>
  );
}

function SaveIndicator({
  status,
  onSaveNow,
}: {
  status: SaveStatus;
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

  if (status === "saved") return <span data-save-status="saved" hidden />;
  return (
    <div data-save-status={status} className="min-h-8 px-1.5 inline-flex items-center gap-1.5 text-[11px] whitespace-nowrap text-[var(--accent)]">
      <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
      <span>保存中…</span>
    </div>
  );
}

export default function HeaderBar({
  leftOpen,
  rightOpen,
  mode,
  activeSlug,
  displayTitle,
  onEditTitle,
  saveStatus,
  readOnly,
  hasActiveNote,
  published = false,
  publishing,
  onToggleLeft,
  onToggleRight,
  onChangeMode,
  onSaveNow,
  onPublish,
}: HeaderBarProps) {
  const frontendUrl = hasActiveNote && published && activeSlug ? buildPostFrontendUrl(activeSlug) : BLOG_FRONTEND_URL;
  const frontendLabel = hasActiveNote && published ? "前台查看已发布文章" : "打开博客前台主页";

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
        {hasActiveNote && <SaveIndicator status={saveStatus} onSaveNow={onSaveNow} />}
      </div>

      <div className="header-document min-w-0 flex items-center justify-center text-[13px] font-medium text-[var(--text-primary)]">
        {hasActiveNote && (
          <>
            <DocumentTitle key={JSON.stringify([activeSlug, displayTitle, readOnly])}
              displayTitle={displayTitle} readOnly={readOnly} onEditTitle={onEditTitle} />
            <span className="sr-only">文档路径：{activeSlug}.tydora</span>
          </>
        )}
      </div>

      <div className="header-mode flex items-center p-0.5 rounded-md bg-[var(--bg-secondary)]" role="group" aria-label="编辑模式">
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

      <div className="header-actions flex items-center justify-end gap-1 sm:gap-1.5">
        <button
          type="button"
          data-frontend-url={frontendUrl}
          onClick={() => window.location.assign(frontendUrl)}
          title={frontendLabel}
          aria-label={frontendLabel}
          className="workspace-preview-button"
        >
          <Eye className="w-3.5 h-3.5" />
          <span>前台</span>
        </button>

        <button
          type="button"
          onClick={onPublish}
          disabled={readOnly || !hasActiveNote || publishing}
          title={published ? "保存并重发当前文章" : "保存并正式发布当前文章"}
          className="workspace-publish-button"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{publishing ? "发布中" : published ? "重发" : "发布"}</span>
        </button>
      </div>

      <button
        type="button"
        onClick={onToggleRight}
        title="右侧工具栏（搜索 · 大纲 · 文档）"
        aria-label="切换右侧栏"
        aria-expanded={rightOpen}
        className={`header-trailing workspace-icon-button ${rightOpen ? "text-[var(--accent)] bg-[var(--bg-hover)]" : "text-[var(--text-secondary)]"}`}
      >
        <PanelRight className="w-4 h-4" />
      </button>
    </header>
  );
}
