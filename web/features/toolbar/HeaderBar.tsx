import { useEffect, useRef, useState } from "react";
import {
  Code2,
  Copy,
  Download,
  Eye,
  FileText,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import { BLOG_FRONTEND_URL } from "../../api/notesApi";
import type { EditorMode } from "../../editor/commands";
import type { SaveStatus } from "../../state/useAutoSave";

interface HeaderBarProps {
  leftOpen: boolean;
  rightOpen: boolean;
  mode: EditorMode;
  saveStatus: SaveStatus;
  lastSaved: string;
  readOnly: boolean;
  hasActiveNote: boolean;
  publishing: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onChangeMode: (next: EditorMode) => void;
  onPublish: () => void;
  onOpenXhs: () => void;
  onExport: () => void;
  onCopySource: () => void;
  onRequestDelete: () => void;
}

export default function HeaderBar({
  leftOpen,
  rightOpen,
  mode,
  saveStatus,
  lastSaved,
  readOnly,
  hasActiveNote,
  publishing,
  onToggleLeft,
  onToggleRight,
  onChangeMode,
  onPublish,
  onOpenXhs,
  onExport,
  onCopySource,
  onRequestDelete,
}: HeaderBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [moreOpen]);

  return (
    <header className="h-12 px-3 sm:px-4 flex items-center justify-between gap-2 shrink-0 z-20 bg-[var(--bg-primary)]">
      {/* 左侧：侧栏折叠 + 保存状态 */}
      <div className="flex items-center gap-2.5 min-w-0">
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

        <div className="flex items-center gap-1.5 text-xs min-w-0">
          {saveStatus === "saving" ? (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
              <span className="text-[var(--accent)] truncate">保存中...</span>
            </>
          ) : saveStatus === "error" ? (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] shrink-0" />
              <span className="text-[var(--danger)] truncate">保存失败</span>
            </>
          ) : (
            <>
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: "var(--status-published)" }}
              />
              <span className="text-[var(--text-secondary)] whitespace-nowrap hidden sm:inline">
                已保存
                <span className="font-mono text-[11px] ml-1 hidden lg:inline">{lastSaved}</span>
              </span>
            </>
          )}
        </div>
      </div>

      {/* 右侧：即时/源码切换、前台、发布、右侧抽屉、更多菜单 */}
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
          <span className="hidden md:inline">前台</span>
        </button>

        <button
          onClick={onPublish}
          disabled={readOnly || !hasActiveNote || publishing}
          className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--accent)] hover:opacity-90 text-[var(--bg-secondary)] flex items-center gap-1.5 transition-opacity cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{publishing ? "发布中" : "发布"}</span>
        </button>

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
            onClick={() => setMoreOpen((v) => !v)}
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
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
