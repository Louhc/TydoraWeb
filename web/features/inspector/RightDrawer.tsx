import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  AlertCircle,
  CircleDot,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  Hash,
  Images,
  KeyRound,
  ListTree,
  Lock,
  Pin,
  Presentation,
  Search,
  ShieldCheck,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import type { NoteSummary } from "../../api/notesApi";
import {
  extractRawFrontmatterBlock,
  mergeLegacyTags,
  patchDocumentMetadata,
  parseFrontmatter,
  readDocumentMetadata,
} from "@shared/frontmatter-format";
import { extractLegacyBodyTags } from "@shared/tydora-format";
import { SIDE_MIN_W, type PullState } from "../../state/useSidebarLayout";
import { TagIndexService } from "@/tags/TagIndexService";
import {
  countMarkdownWords,
  extractTocFromMarkdown,
  formatRelativeTime,
  type TocHeading,
} from "../../utils/markdownMeta";
import GlobalSearchPanel from "./GlobalSearchPanel";
import SlidePageControls from "../slides/SlidePageControls";
import type { SlideSelectionSnapshot } from "@/Editor/extensions/slide-editor-model";
import { extractSlideTocFromMarkdown, type SlidePageMetaPatch } from "@shared/slides-format";

export type RightDrawerTab = "search" | "toc" | "meta";

const RIGHT_DRAWER_TABS: ReadonlyArray<RightDrawerTab> = ["search", "toc", "meta"];
const subscribeTags = (cb: () => void) => TagIndexService.subscribe(cb);
const getTagsVersion = () => TagIndexService.getVersion();

interface RightDrawerProps {
  open: boolean;
  isMobile?: boolean;
  tab: RightDrawerTab;
  searchQuery: string;
  searchFocusTrigger: number;
  width: number;
  pulling: PullState | null;
  pullWidth: number;
  activeSlug: string;
  currentNote: NoteSummary | undefined;
  md: string;
  hasActiveNote: boolean;
  readOnly: boolean;
  onCloseMobile?: () => void;
  onTabChange: (tab: RightDrawerTab) => void;
  onSearchQueryChange: (q: string) => void;
  onClearSearchHighlight: () => void;
  onSelectSearchResult: (slug: string, line?: number, highlightQuery?: string) => void;
  onStartPull: (e: React.MouseEvent) => void;
  onJumpHeading: (heading: TocHeading) => void;
  onJumpSlide?: (pageIndex: number, line: number) => void;
  slideSelection?: SlideSelectionSnapshot | null;
  onUpdateSlidePageMeta?: (pageIndex: number, patch: SlidePageMetaPatch) => boolean;
  onSwitchToSource?: () => void;
  onTogglePin?: (slug: string, pinned: boolean) => void;
  onPublish?: (slug: string) => void;
  onUnpublish?: (slug: string) => void;
  onEnableProtection?: (slug: string, token?: string) => Promise<{ ok: boolean; error?: string }>;
  onUnlockProtection?: (slug: string, token: string) => Promise<{ ok: boolean; error?: string }>;
  onOpenXhs?: () => void;
  onExport?: () => void;
  onCopySource?: () => void;
  onRequestDelete?: () => void;
  onAddFrontmatter: () => void;
  onMigrateLegacyTags: () => void;
  onHydrateIndexes: () => void;
}

/**
 * 右侧辅助工作栏（三分栏导航：搜索 / 大纲 / 文档）：
 * 集中承载当前文档的属性（含是否只读与只读保护管理）、YAML 元数据迁移及文档导出/源码/删除操作。
 */
export default function RightDrawer({
  open,
  isMobile = false,
  tab,
  searchQuery,
  searchFocusTrigger,
  width,
  pulling,
  pullWidth,
  activeSlug,
  currentNote,
  md,
  hasActiveNote,
  readOnly,
  onCloseMobile,
  onTabChange,
  onSearchQueryChange,
  onClearSearchHighlight,
  onSelectSearchResult,
  onStartPull,
  onJumpHeading,
  onJumpSlide,
  slideSelection,
  onUpdateSlidePageMeta,
  onSwitchToSource,
  onTogglePin,
  onPublish,
  onUnpublish,
  onEnableProtection,
  onUnlockProtection,
  onOpenXhs,
  onExport,
  onCopySource,
  onRequestDelete,
  onAddFrontmatter,
  onMigrateLegacyTags,
  onHydrateIndexes,
}: RightDrawerProps) {
  const tagVersion = useSyncExternalStore(subscribeTags, getTagsVersion, getTagsVersion);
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
  const isSlides = useMemo(() => {
    const extracted = extractRawFrontmatterBlock(md);
    return Boolean(extracted && parseFrontmatter(extracted.raw).kind === "slides");
  }, [md]);
  const slideToc = useMemo(() => isSlides ? extractSlideTocFromMarkdown(md) : [], [isSlides, md]);
  const slideHeadingCount = useMemo(() => slideToc.reduce((count, slide) => count + slide.headings.length, 0), [slideToc]);
  const wordCount = useMemo(() => countMarkdownWords(md), [md]);
  const hasFrontmatter = Boolean(extractRawFrontmatterBlock(md));
  const hasBrokenFrontmatter = !hasFrontmatter && /^[^\S\n]*---[ \t]*\r?(?:\n|$)/.test(md);
  const showAddFrontmatter = hasActiveNote && !hasFrontmatter && !hasBrokenFrontmatter;

  const pendingLegacyTags = useMemo(() => {
    if (!hasActiveNote) return [];
    const yamlTags = new Set(readDocumentMetadata(md).tags);
    return extractLegacyBodyTags(md).filter((tag) => !yamlTags.has(tag));
  }, [hasActiveNote, md]);
  const legacyMigrationPreview = useMemo(
    () => pendingLegacyTags.length > 0
      ? patchDocumentMetadata(md, { tags: mergeLegacyTags(md) })
      : md,
    [md, pendingLegacyTags],
  );
  const showMigrateLegacyTags = hasActiveNote && hasFrontmatter && pendingLegacyTags.length > 0;
  const canMigrateLegacyTags = legacyMigrationPreview !== md;

  const allTags = useMemo(() => {
    void tagVersion;
    return TagIndexService.getAllTags();
  }, [tagVersion]);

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
              ["meta", "文档", FileText, "文档属性、YAML 迁移与操作"],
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
          isSlides ? (
            slideToc.length === 0 ? (
              <div className="text-xs text-[var(--text-tertiary)] py-10 text-center">
                当前文档暂无可用 Slide
              </div>
            ) : (
              <nav className="slide-toc space-y-2" aria-label="Slides 大纲">
                {slideToc.map((slide) => {
                  const slideCurrent = slideSelection?.pageIndex === slide.index;
                  return (
                    <section key={slide.index} className="slide-toc-group" data-slide-toc-group={slide.index + 1}>
                      <button
                        type="button"
                        data-slide-toc={slide.index + 1}
                        data-current-slide={slideCurrent ? "true" : undefined}
                        aria-current={slideCurrent ? "location" : undefined}
                        onClick={() => {
                          setActiveHeading(null);
                          onJumpSlide?.(slide.index, slide.line);
                        }}
                        title={`第 ${slide.index + 1} 页：${slide.title}`}
                        className={`slide-toc-page w-full min-h-10 text-left py-2 px-2 rounded-md text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                          slideCurrent
                            ? "bg-t-accent/15 text-[var(--accent)] font-semibold shadow-[inset_3px_0_0_var(--accent)]"
                            : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span className="slide-toc-number">{String(slide.index + 1).padStart(2, "0")}</span>
                        <span className="slide-toc-title">{slide.title}</span>
                      </button>
                      {slide.headings.length > 0 && (
                        <div className="slide-toc-children mt-0.5 space-y-0.5">
                          {slide.headings.map((heading) => {
                            const headingKey = `${heading.line}:${heading.occurrence}`;
                            const current = slideSelection
                              ? slideSelection.headingText === heading.text && slideSelection.headingOccurrence === heading.occurrence
                              : activeHeading === headingKey;
                            return (
                              <button
                                key={headingKey}
                                type="button"
                                data-toc-heading={headingKey}
                                aria-current={current ? "location" : undefined}
                                onClick={() => {
                                  setActiveHeading(headingKey);
                                  onJumpHeading(heading);
                                }}
                                title={heading.text}
                                className={`slide-toc-heading w-full min-h-8 text-left py-1.5 pr-2 rounded-md text-[11px] truncate transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                                  current
                                    ? "bg-[var(--bg-hover)] text-[var(--accent)] font-medium"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                }`}
                                style={{ paddingLeft: (heading.level - 1) * 10 + 28 }}
                              >
                                {heading.text}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                })}
              </nav>
            )
          ) : toc.length === 0 ? (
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
            {isSlides && (
              <section className="slide-current-inspector space-y-2.5" data-current-slide-inspector="1">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider flex items-center gap-1.5">
                    <Presentation className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                    当前页面 · Slide {String((slideSelection?.pageIndex ?? 0) + 1).padStart(2, "0")}
                  </div>
                  {slideSelection && (
                    <span className="text-[10px] text-[var(--text-tertiary)] tabular-nums">
                      {slideSelection.pageIndex + 1} / {slideSelection.pageCount}
                    </span>
                  )}
                </div>
                {slideSelection && onUpdateSlidePageMeta ? (
                  <div className="rounded-lg bg-t-bg/60 p-3">
                    <SlidePageControls
                      key={slideSelection.pageIndex}
                      raw={slideSelection.raw}
                      pageIndex={slideSelection.pageIndex}
                      defaultLayout={slideSelection.defaultLayout}
                      disabled={readOnly || !slideSelection.editable}
                      onPatch={(patch) => {
                        void onUpdateSlidePageMeta(slideSelection.pageIndex, patch);
                      }}
                      onSwitchToSource={onSwitchToSource}
                    />
                  </div>
                ) : (
                  <p className="rounded-lg bg-t-bg/60 p-3 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                    在即时渲染模式中定位光标后可编辑当前页；源码中的单页 Frontmatter 会完整保留。
                  </p>
                )}
              </section>
            )}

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

            {(showAddFrontmatter || showMigrateLegacyTags) && (
              <section className="space-y-2" data-frontmatter-migration="1">
                <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
                  YAML 文档属性
                </div>
                {showAddFrontmatter && (
                  <button
                    type="button"
                    data-add-frontmatter="1"
                    disabled={readOnly}
                    onClick={onAddFrontmatter}
                    title={readOnly ? "只读文档不能添加 YAML 文档属性" : "以当前展示标题和旧正文标签初始化 YAML；正文与路径保持不变"}
                    className="w-full text-left px-2.5 py-2 rounded-md bg-t-bg/60 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <FilePlus2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span>添加 YAML 文档属性</span>
                  </button>
                )}
                {showMigrateLegacyTags && (
                  <>
                    <button
                      type="button"
                      data-migrate-legacy-tags="1"
                      disabled={readOnly || !canMigrateLegacyTags}
                      onClick={onMigrateLegacyTags}
                      title={readOnly
                        ? "只读文档不能迁移标签"
                        : canMigrateLegacyTags
                          ? `将 ${pendingLegacyTags.length} 个旧正文标签合并到 YAML tags；正文保持不变`
                          : "YAML tags 结构不支持自动合并，请先在源码模式修复"}
                      className="w-full text-left px-2.5 py-2 rounded-md bg-t-bg/60 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Hash className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span>迁移 {pendingLegacyTags.length} 个旧正文标签到 YAML</span>
                    </button>
                    {!canMigrateLegacyTags && (
                      <p className="text-[11px] text-[var(--danger)]" role="alert">
                        tags 结构不支持自动合并，请先在源码模式修复。
                      </p>
                    )}
                  </>
                )}
                <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                  标签只在 YAML tags 中管理；正文 #tag 仅作为普通文本保留。
                </p>
              </section>
            )}

            {/* 2. 文档操作（原设置「文档与账号」中的文档操作迁移至此） */}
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
        <span className="tabular-nums truncate">
          {wordCount} 字 · {isSlides ? `${slideToc.length} 页 · ${slideHeadingCount} 标题` : `${toc.length} 标题`}
        </span>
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
