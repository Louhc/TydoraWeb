import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  AlertCircle,
  Check,
  CircleDot,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  Hash,
  Images,
  KeyRound,
  ListTree,
  Lock,
  Pin,
  Search,
  ShieldCheck,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { getNoteDisplayTitle, type NoteSummary } from "../../api/notesApi";
import { SIDE_MIN_W, type PullState } from "../../state/useSidebarLayout";
import { TagIndexService } from "@/tags/TagIndexService";
import {
  countMarkdownWords,
  extractTocFromMarkdown,
  formatRelativeTime,
  type TocHeading,
} from "../../utils/markdownMeta";
import GlobalSearchPanel from "./GlobalSearchPanel";

export type RightDrawerTab = "search" | "toc" | "meta";

const RIGHT_DRAWER_TABS: ReadonlyArray<RightDrawerTab> = ["search", "toc", "meta"];
const subscribeTags = (cb: () => void) => TagIndexService.subscribe(cb);
const getTagsVersion = () => TagIndexService.getVersion();

interface RightDrawerProps {
  open: boolean;
  isMobile?: boolean;
  tab: RightDrawerTab;
  selectedTag: string | null;
  searchQuery: string;
  searchFocusTrigger: number;
  width: number;
  pulling: PullState | null;
  pullWidth: number;
  notes: NoteSummary[];
  activeSlug: string;
  currentNote: NoteSummary | undefined;
  title: string;
  md: string;
  hasActiveNote: boolean;
  readOnly: boolean;
  onCloseMobile?: () => void;
  onTabChange: (tab: RightDrawerTab) => void;
  onSelectTag: (tag: string | null) => void;
  onToggleTag: (tag: string) => void;
  onSearchQueryChange: (q: string) => void;
  onSearchTag: (tag: string) => void;
  onClearSearchHighlight: () => void;
  onSelectSearchResult: (slug: string, line?: number, highlightQuery?: string) => void;
  onStartPull: (e: React.MouseEvent) => void;
  onJumpHeading: (heading: TocHeading) => void;
  onOpenNote: (slug: string) => void;
  onTogglePin?: (slug: string, pinned: boolean) => void;
  onPublish?: (slug: string) => void;
  onUnpublish?: (slug: string) => void;
  onEnableProtection?: (slug: string, token?: string) => Promise<{ ok: boolean; error?: string }>;
  onUnlockProtection?: (slug: string, token: string) => Promise<{ ok: boolean; error?: string }>;
  onOpenXhs?: () => void;
  onExport?: () => void;
  onCopySource?: () => void;
  onRequestDelete?: () => void;
  onHydrateIndexes: () => void;
}

/**
 * 右侧辅助工作栏（三分栏导航：搜索 / 大纲 / 文档）：
 * 集中承载当前文档的属性（含是否只读与只读保护管理）、标签增删及文档导出/源码/删除操作。
 */
export default function RightDrawer({
  open,
  isMobile = false,
  tab,
  selectedTag,
  searchQuery,
  searchFocusTrigger,
  width,
  pulling,
  pullWidth,
  notes,
  activeSlug,
  currentNote,
  md,
  hasActiveNote,
  readOnly,
  onCloseMobile,
  onTabChange,
  onSelectTag,
  onToggleTag,
  onSearchQueryChange,
  onSearchTag,
  onClearSearchHighlight,
  onSelectSearchResult,
  onStartPull,
  onJumpHeading,
  onOpenNote,
  onTogglePin,
  onPublish,
  onUnpublish,
  onEnableProtection,
  onUnlockProtection,
  onOpenXhs,
  onExport,
  onCopySource,
  onRequestDelete,
  onHydrateIndexes,
}: RightDrawerProps) {
  const tagVersion = useSyncExternalStore(subscribeTags, getTagsVersion, getTagsVersion);
  const [showAllTags, setShowAllTags] = useState(false);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const [unlockToken, setUnlockToken] = useState("");
  const [showUnlockToken, setShowUnlockToken] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  // 切换文档或保护状态变化时清空上一次的密钥错误提示
  useEffect(() => {
    setUnlockError(null);
    setActiveHeading(null);
  }, [activeSlug, currentNote?.protected]);

  // 打开「文档」或「搜索」面板时按需补齐标签索引
  useEffect(() => {
    if (open && (tab === "meta" || tab === "search")) {
      onHydrateIndexes();
    }
  }, [open, tab, onHydrateIndexes]);

  const toc = useMemo(() => extractTocFromMarkdown(md), [md]);
  const wordCount = useMemo(() => countMarkdownWords(md), [md]);

  const currentTags = useMemo(() => {
    void tagVersion;
    return activeSlug ? TagIndexService.getFileTags(activeSlug) : [];
  }, [activeSlug, tagVersion]);

  const currentTagSet = useMemo(() => new Set(currentTags), [currentTags]);

  const allTags = useMemo(() => {
    void tagVersion;
    return TagIndexService.getAllTags();
  }, [tagVersion]);

  const tagNotes = useMemo(() => {
    void tagVersion;
    return selectedTag ? TagIndexService.getTagFiles(selectedTag) : [];
  }, [selectedTag, tagVersion]);

  const resolveNoteByName = (name: string): NoteSummary | undefined =>
    notes.find(
      (n) =>
        n.slug === name ||
        n.title === name ||
        getNoteDisplayTitle(n) === name ||
        n.slug.endsWith(`/${name}`),
    );

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // 只允许解除当前正在查看的受保护文章，避免误操作其他文章。
    if (!activeSlug || !currentNote?.protected || unlockBusy || !onUnlockProtection) return;
    setUnlockBusy(true);
    setUnlockError(null);
    const res = await onUnlockProtection(activeSlug, unlockToken);
    setUnlockBusy(false);
    if (res.ok) {
      setUnlockToken("");
      setUnlockError(null);
    } else {
      setUnlockError(res.error || "管理密钥不正确，无法解除只读保护");
    }
  };

  const handleEnableSubmit = async () => {
    if (!activeSlug || !onEnableProtection || unlockBusy) return;
    setUnlockBusy(true);
    setUnlockError(null);
    const res = await onEnableProtection(activeSlug);
    setUnlockBusy(false);
    if (res.ok) {
      setUnlockToken("");
      setUnlockError(null);
    }
  };

  const isResizing = !isMobile && pulling?.side === "right";
  const computedWidth = open ? (isResizing ? pullWidth : width) : 0;

  return (
    <aside
      style={isMobile ? undefined : { width: computedWidth }}
      aria-hidden={isMobile && !open ? true : undefined}
      aria-label="右侧工作栏"
      className={
        isMobile
          ? `side-right side-mobile fixed inset-y-0 right-0 z-40 w-[min(88vw,340px)] bg-[var(--bg-secondary)] border-l border-t-border/60 shadow-2xl flex flex-col transition-transform duration-200 ease-out overflow-hidden ${
              open ? "translate-x-0" : "translate-x-full pointer-events-none"
            }`
          : `side-right relative shrink-0 bg-[var(--bg-secondary)] flex flex-col transition-all duration-200 ease-out overflow-hidden ${
              open ? "opacity-100" : "opacity-0 pointer-events-none"
            }${isResizing ? " resizing" : ""}${open && isResizing && pullWidth < SIDE_MIN_W ? " pushing-in" : ""}`
      }
    >
      {!isMobile && open && (
        <div
          className="side-handle right"
          title="拖动调宽 · 单击收起"
          onMouseDown={onStartPull}
        />
      )}

      {/* 顶部三分栏导航（48px 与主顶栏齐平，移动端附带关闭按钮） */}
      <div className="h-12 px-2.5 flex items-center gap-1.5 shrink-0">
        <div
          role="tablist"
          aria-label="右侧工具栏"
          onKeyDown={(e) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
            e.preventDefault();
            const current = RIGHT_DRAWER_TABS.indexOf(tab);
            const next = e.key === "Home"
              ? 0
              : e.key === "End"
                ? RIGHT_DRAWER_TABS.length - 1
                : (current + (e.key === "ArrowRight" ? 1 : -1) + RIGHT_DRAWER_TABS.length) % RIGHT_DRAWER_TABS.length;
            const nextTab = RIGHT_DRAWER_TABS[next];
            onTabChange(nextTab);
            requestAnimationFrame(() => document.getElementById(`right-tab-${nextTab}`)?.focus());
          }}
          className="flex-1 min-w-0 grid grid-cols-3 gap-0.5 p-0.5 rounded-lg bg-t-bg/75"
        >
          {(
            [
              ["search", "搜索", Search, "全局搜索 (⌘⇧F)"],
              ["toc", "大纲", ListTree, "文档大纲"],
              ["meta", "文档", FileText, "文档属性、标签与操作"],
            ] as const
          ).map(([k, label, Icon, tip]) => {
            const active = tab === k;
            return (
              <button
                key={k}
                type="button"
                role="tab"
                id={`right-tab-${k}`}
                aria-selected={active}
                aria-controls={`right-panel-${k}`}
                tabIndex={active ? 0 : -1}
                title={tip}
                onClick={() => onTabChange(k)}
                className={`min-h-9 sm:min-h-8 py-1.5 px-1 rounded-md text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  active
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </div>
        {isMobile && onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="关闭右侧栏"
            className="shrink-0 h-11 w-11 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* 中部独立内容区 */}
      <div
        role="tabpanel"
        id={`right-panel-${tab}`}
        aria-labelledby={`right-tab-${tab}`}
        className="flex-1 overflow-y-auto px-3 pb-3 min-h-0 flex flex-col"
      >
        {tab === "search" ? (
          <GlobalSearchPanel
            query={searchQuery}
            focusTrigger={searchFocusTrigger}
            allTags={allTags}
            onQueryChange={onSearchQueryChange}
            onClearSearchHighlight={onClearSearchHighlight}
            onSelectResult={onSelectSearchResult}
          />
        ) : tab === "toc" ? (
          toc.length === 0 ? (
            <div className="text-xs text-[var(--text-tertiary)] py-10 text-center">
              当前文档暂无标题
            </div>
          ) : (
            <nav className="space-y-0.5" aria-label="文档大纲">
              {toc.map((h, i) => {
                const headingKey = `${h.line}:${h.occurrence}`;
                const current = activeHeading === headingKey;
                return (
                  <button
                    key={`${h.line}-${i}`}
                    type="button"
                    data-toc-heading={headingKey}
                    aria-current={current ? "location" : undefined}
                    onClick={() => {
                      setActiveHeading(headingKey);
                      onJumpHeading(h);
                    }}
                    title={h.text}
                    className={`w-full min-h-9 text-left py-2 pr-2 rounded-md text-xs truncate transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      current
                        ? "bg-t-accent/15 text-[var(--accent)] font-medium shadow-[inset_2px_0_0_var(--accent)]"
                        : h.level === 1
                          ? "font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                    style={{ paddingLeft: (h.level - 1) * 12 + 8 }}
                  >
                    {h.text}
                  </button>
                );
              })}
            </nav>
          )
        ) : (
          <div className="space-y-5 text-xs">
            {/* 1. 文章属性（含是否只读与只读保护入口） */}
            <section className="space-y-2.5">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
                文章属性
              </div>
              <div className="rounded-lg bg-t-bg/60 p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[var(--text-secondary)] flex items-center gap-1 shrink-0">
                    <Hash className="w-3 h-3" />
                    Slug
                  </span>
                  <span className="font-mono text-[11px] text-[var(--text-primary)] break-all text-right">
                    {activeSlug || "-"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-secondary)] flex items-center gap-1 shrink-0">
                    <CircleDot className="w-3 h-3" />
                    状态
                  </span>
                  {activeSlug && hasActiveNote && !readOnly && (onPublish || onUnpublish) ? (
                    <button
                      type="button"
                      onClick={() =>
                        currentNote?.published ? onUnpublish?.(activeSlug) : onPublish?.(activeSlug)
                      }
                      className={`px-2 py-0.5 rounded text-[10.5px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                        currentNote?.published
                          ? "bg-[color-mix(in_srgb,var(--status-published)_16%,transparent)] text-[var(--status-published)] hover:bg-[color-mix(in_srgb,var(--status-published)_24%,transparent)]"
                          : "bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                      title={currentNote?.published ? "取消发布" : "发布到博客"}
                    >
                      {currentNote?.published ? "已发布 · 取消" : "草稿 · 发布"}
                    </button>
                  ) : (
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                      style={
                        currentNote?.published
                          ? {
                              backgroundColor:
                                "color-mix(in srgb, var(--status-published) 16%, transparent)",
                              color: "var(--status-published)",
                            }
                          : { backgroundColor: "var(--bg-hover)", color: "var(--text-secondary)" }
                      }
                    >
                      {currentNote?.published ? "已发布" : "草稿"}
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-secondary)] flex items-center gap-1 shrink-0">
                    <Lock className="w-3 h-3" />
                    是否只读
                  </span>
                  <div className="flex items-center gap-1.5 min-w-0">
                    {currentNote?.protected ? (
                      <span className="px-1.5 py-0.5 rounded bg-t-accent/15 text-[var(--accent)] text-[10.5px] font-medium inline-flex items-center gap-1">
                        <ShieldCheck className="w-3 h-3 shrink-0" />
                        <span>是（只读保护）</span>
                      </span>
                    ) : readOnly ? (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-hover)] text-[var(--text-secondary)] text-[10.5px] font-medium">
                        是（不可编辑）
                      </span>
                    ) : (
                      <>
                        <span className="text-[11px] text-[var(--text-primary)]">否</span>
                        {hasActiveNote && onEnableProtection && (
                          <button
                            type="button"
                            data-enable-protect="1"
                            disabled={unlockBusy}
                            onClick={() => void handleEnableSubmit()}
                            className="px-2 py-0.5 rounded text-[10.5px] font-medium bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            开启保护
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)] flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    更新
                  </span>
                  <span className="font-mono text-[11px] text-[var(--text-primary)]">
                    {currentNote ? formatRelativeTime(currentNote.updated) : "-"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)] flex items-center gap-1">
                    <FileText className="w-3 h-3" />
                    字数
                  </span>
                  <span className="font-mono text-[11px] text-[var(--text-primary)]">
                    {wordCount} 字
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)] flex items-center gap-1">
                    <Pin className="w-3 h-3" />
                    博客置顶
                  </span>
                  {activeSlug && !readOnly && onTogglePin ? (
                    <button
                      type="button"
                      onClick={() => onTogglePin(activeSlug, !currentNote?.pinned)}
                      className={`px-2 py-0.5 rounded text-[10.5px] font-medium transition-colors cursor-pointer ${
                        currentNote?.pinned
                          ? "bg-t-accent/15 text-[var(--accent)] hover:bg-t-accent/25"
                          : "bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {currentNote?.pinned ? "已置顶 · 取消" : "未置顶 · 置顶"}
                    </button>
                  ) : (
                    <span className="text-[11px] text-[var(--text-tertiary)]">
                      {currentNote?.pinned ? "已置顶" : "否"}
                    </span>
                  )}
                </div>
              </div>

              {currentNote?.protected && activeSlug && onUnlockProtection && (
                <form
                  onSubmit={(e) => void handleUnlockSubmit(e)}
                  className="rounded-lg bg-t-bg/60 border border-t-border/45 p-3 space-y-2.5"
                  noValidate
                >
                  <div className="text-[11px] font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
                    <Unlock className="w-3 h-3 text-[var(--accent)] shrink-0" />
                    <span>解除只读保护（管理密钥）</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div
                      className={`flex-1 min-w-0 flex items-center gap-1.5 h-8 px-2 rounded-md bg-[var(--bg-secondary)] border transition-colors ${
                        unlockError
                          ? "border-t-danger/70"
                          : "border-t-border/60 focus-within:border-[var(--accent)]"
                      }`}
                    >
                      <KeyRound className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
                      <input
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
                        placeholder="输入管理 Token"
                        className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[11px] font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowUnlockToken((v) => !v)}
                        aria-label={showUnlockToken ? "隐藏密钥" : "显示密钥"}
                        className="p-0.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {showUnlockToken ? (
                          <EyeOff className="w-3 h-3" />
                        ) : (
                          <Eye className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                    <button
                      type="submit"
                      data-unlock-submit="1"
                      disabled={unlockBusy || !activeSlug || !unlockToken.trim()}
                      className="h-8 px-2.5 rounded-md bg-[var(--accent)] text-[var(--bg-secondary)] text-[11px] font-semibold inline-flex items-center gap-1 hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40 disabled:pointer-events-none shrink-0"
                    >
                      <span>{unlockBusy ? "验证中" : "解除"}</span>
                    </button>
                  </div>
                  {unlockError && (
                    <div
                      role="alert"
                      data-unlock-error="1"
                      className="flex items-center gap-1 text-[11px] text-[var(--danger)]"
                    >
                      <AlertCircle className="w-3 h-3 shrink-0" />
                      <span>{unlockError}</span>
                    </div>
                  )}
                </form>
              )}
            </section>

            {/* 2. 标签（收起时点击移除，展开全部标签后可增删） */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider flex items-center gap-1.5">
                  <Hash className="w-3.5 h-3.5" />
                  <span>标签</span>
                </div>
                {allTags.length > 0 && (
                  <button
                    type="button"
                    data-tags-toggle-all="1"
                    onClick={() => {
                      setShowAllTags((v) => !v);
                      onSelectTag(null);
                    }}
                    className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    {showAllTags ? "仅看本篇" : `全部 (${allTags.length})`}
                  </button>
                )}
              </div>

              {showAllTags ? (
                allTags.length === 0 ? (
                  <div className="text-[11px] text-[var(--text-tertiary)] pl-1">全库暂无标签</div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="text-[10.5px] text-[var(--text-tertiary)] pl-0.5">
                      {readOnly || !hasActiveNote
                        ? "当前文档不可编辑，无法增删标签"
                        : "点击标签为当前文档添加或移除"}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {allTags.map((tag) => {
                        const attached = currentTagSet.has(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            data-all-tag={tag}
                            aria-pressed={attached}
                            disabled={readOnly || !hasActiveNote}
                            title={
                              readOnly || !hasActiveNote
                                ? "当前文档不可编辑"
                                : attached
                                  ? `点击从本篇移除 #${tag}`
                                  : `点击为本篇添加 #${tag}`
                            }
                            onClick={() => onToggleTag(tag)}
                            className={`px-2 py-0.5 rounded-full text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                              attached
                                ? "bg-t-accent/15 text-[var(--accent)] ring-1 ring-t-accent/45 font-medium"
                                : "bg-t-bg/70 text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            {attached && <Check className="w-2.5 h-2.5 shrink-0" />}
                            <span>#{tag}</span>
                            <span className="opacity-60">{TagIndexService.getTagCount(tag)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )
              ) : selectedTag ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--accent)] truncate">
                      #{selectedTag}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onSearchTag(selectedTag)}
                        className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
                      >
                        全文搜
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectTag(null)}
                        className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        返回
                      </button>
                    </div>
                  </div>
                  {tagNotes.length === 0 ? (
                    <div className="text-[11px] text-[var(--text-tertiary)]">无关联文章</div>
                  ) : (
                    <div className="space-y-0.5">
                      {tagNotes.map((slug) => {
                        const note = resolveNoteByName(slug);
                        return (
                          <button
                            key={slug}
                            type="button"
                            onClick={() => onOpenNote(note?.slug ?? slug)}
                            className="w-full text-left px-2 py-1.5 rounded-md text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] truncate cursor-pointer"
                          >
                            {note ? getNoteDisplayTitle(note) : slug}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : currentTags.length === 0 ? (
                <div className="text-[11px] text-[var(--text-tertiary)] pl-1">本篇暂无标签</div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {currentTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      disabled={readOnly || !hasActiveNote}
                      onClick={() => onToggleTag(tag)}
                      title={readOnly || !hasActiveNote ? "当前文档不可编辑" : `点击从本篇移除 #${tag}`}
                      className="px-2 py-0.5 rounded-full text-[11px] bg-t-bg/70 text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* 3. 文档操作（原设置「文档与账号」中的文档操作迁移至此） */}
            <section className="space-y-2">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
                文档操作
              </div>
              <div className="rounded-lg bg-t-bg/60 p-1.5 space-y-0.5">
                {onOpenXhs && (
                  <button
                    type="button"
                    disabled={!hasActiveNote}
                    onClick={onOpenXhs}
                    className="w-full text-left px-2.5 py-2 rounded-md text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <Images className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span>导出为小红书卡片</span>
                  </button>
                )}
                {onExport && (
                  <button
                    type="button"
                    disabled={!hasActiveNote}
                    onClick={onExport}
                    className="w-full text-left px-2.5 py-2 rounded-md text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <Download className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                    <span>导出 .tydora 源文件</span>
                  </button>
                )}
                {onCopySource && (
                  <button
                    type="button"
                    disabled={!hasActiveNote}
                    onClick={onCopySource}
                    className="w-full text-left px-2.5 py-2 rounded-md text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                    <span>复制 Markdown 源码</span>
                  </button>
                )}
                {onRequestDelete && (
                  <button
                    type="button"
                    disabled={readOnly || !hasActiveNote}
                    onClick={onRequestDelete}
                    title={readOnly ? "当前文章为只读保护文档，不可删除" : "删除当前文章"}
                    className="w-full text-left px-2.5 py-2 rounded-md text-xs text-[var(--danger)] hover:bg-t-danger/12 flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>删除当前文章</span>
                  </button>
                )}
              </div>
            </section>
          </div>
        )}
      </div>

      {/* 底部快捷提示条 */}
      <div className="px-3 py-2 pb-safe bg-t-tertiary border-t border-t-border/30 flex items-center justify-between gap-2 shrink-0 text-[11px] text-[var(--text-tertiary)]">
        <span className="tabular-nums truncate">{wordCount} 字 · {toc.length} 标题</span>
        <kbd
          className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-hover)] cursor-pointer hover:text-[var(--text-primary)] shrink-0"
          title="全局搜索 (Ctrl/Cmd+Shift+F)"
          onClick={() => onTabChange("search")}
        >
          ⌘⇧F
        </kbd>
      </div>
    </aside>
  );
}
