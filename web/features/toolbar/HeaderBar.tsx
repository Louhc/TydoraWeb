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
  RefreshCw,
  Send,
} from "lucide-react";
import { BLOG_FRONTEND_URL, buildPostFrontendUrl } from "../../api/notesApi";
import type { EditorMode } from "../../editor/commands";
import type { SaveStatus } from "../../state/useAutoSave";

import { useEffect, useRef, useState } from "react";
import { useSlideExport } from "../slides/export/useSlideExport";
import type { Draft } from "../slides/export/snapshot";

function SlideExport({ draft }: { draft: Draft }) {
  const { start, busy, status } = useSlideExport(draft);
  const [open, setOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const begin = () => setComposing(true);
    const end = () => setComposing(false);
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("compositionstart", begin, true);
    document.addEventListener("compositionend", end, true);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("compositionstart", begin, true);
      document.removeEventListener("compositionend", end, true);
      document.removeEventListener("pointerdown", outside);
    };
  }, []);
  return <div className="relative" ref={root} onMouseDown={e => e.preventDefault()}
    onKeyDown={e => { if (e.key === "Escape") setOpen(false); }}>
    <button type="button" data-slide-export className="workspace-preview-button" aria-expanded={open}
      disabled={busy || composing} onClick={() => setOpen(!open)}>{busy ? "生成中…" : "导出 ▾"}</button>
    {open && <div className="absolute right-0 top-full mt-1 p-1 w-max flex flex-col rounded-md shadow-lg bg-[var(--bg-secondary)] z-50">
      {(["pdf", "html"] as const).map(format => (
        <button key={format} type="button" className="workspace-preview-button w-full whitespace-nowrap"
          data-export-pdf={format === "pdf" ? "" : undefined} data-export-html={format === "html" ? "" : undefined}
          disabled={busy || composing} onClick={() => {
            setOpen(false);
            setDismissed(false);
            void start(format);
          }}>{format === "pdf" ? "导出 PDF" : "导出独立 HTML"}</button>
      ))}
    </div>}
    <div role="status" aria-live="polite" aria-atomic="true" data-export-status
      className="absolute top-full mt-2 right-0 w-max max-w-xs text-sm bg-[var(--bg-secondary)] rounded-md shadow-lg z-40">
      {!open && !dismissed && status && <div className="p-2 max-h-[60vh] overflow-auto [overflow-wrap:anywhere]">{status}
        {!busy && <button type="button" className="ml-2" aria-label="关闭导出提示" onClick={() => setDismissed(true)}>×</button>}
      </div>}
    </div>
  </div>;
}

interface HeaderBarProps {
  slideDraft?: Draft;
  leftOpen: boolean;
  rightOpen: boolean;
  mode: EditorMode;
  activeSlug: string;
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
  slideDraft,
  leftOpen,
  rightOpen,
  mode,
  activeSlug,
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
            <span className="sr-only">文档路径：{activeSlug}.tydora</span>
          </div>
        )}
      </div>

      <div className="header-actions flex items-center justify-end gap-1 sm:gap-1.5">
        {slideDraft && <SlideExport key={slideDraft.activeSlug} draft={slideDraft} />}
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
