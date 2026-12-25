import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft, ChevronRight, ChevronDown, Code2,
  Download,
  FilePlus2,
  FileText,
  Hash,
  Image as ImageIcon,
  Images,
  ListTree,
  Loader2,
  Lock,
  Presentation,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { NoteSummary } from "../../api/notesApi";
import {
  extractRawFrontmatterBlock,
  parseFrontmatter,
} from "@shared/frontmatter-format";
import { RIGHT_DRAWER_TABS, SIDE_MIN_W, type PullState, type RightDrawerTab } from "../../state/useSidebarLayout";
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
  activeDocId?: string;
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
  onEnableProtection?: (slug: string) => Promise<{ ok: boolean; error?: string }>;
  onUnlockProtection?: (slug: string) => Promise<{ ok: boolean; error?: string }>;
  onEnableEncryption?: (slug: string, password: string, publicTitle?: string) => Promise<{ ok: boolean; error?: string }>;
  onDisableEncryption?: (slug: string) => Promise<{ ok: boolean; error?: string }>;
  locked?: boolean;
  onOpenXhs?: () => void;
  onExport?: () => void;
  pageRequest: number;
  onSlideExport: (format: "pdf" | "html") => void;
  onDocumentExport?: (format: "pdf" | "image" | "html") => void;
  onRequestDelete?: () => void;
  onAddFrontmatter: () => void;
  onHydrateIndexes: () => void;
  isPaper?: boolean;
  hasPaperPdf?: boolean;
  onReplacePaperPdf?: (file: File) => Promise<void>;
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
  activeDocId,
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
  onEnableEncryption,
  onDisableEncryption,
  locked = false,
  onOpenXhs,
  onExport,
  pageRequest,
  onSlideExport,
  onDocumentExport,
  onRequestDelete,
  onAddFrontmatter,
  onHydrateIndexes,
  isPaper = false,
  hasPaperPdf = false,
  onReplacePaperPdf,
}: RightDrawerProps) {
  const tagVersion = useSyncExternalStore(subscribeTags, getTagsVersion, getTagsVersion);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const [protectionBusy, setProtectionBusy] = useState(false);
  const [encryptBusy, setEncryptBusy] = useState(false);
  const [encryptModalOpen, setEncryptModalOpen] = useState(false);
  const [encryptPublicTitle, setEncryptPublicTitle] = useState("");
  const [encryptPassword, setEncryptPassword] = useState("");
  const [encryptError, setEncryptError] = useState("");
  const [paperPdfBusy, setPaperPdfBusy] = useState(false);
  const paperPdfInputRef = React.useRef<HTMLInputElement>(null);

  const handleReplacePaperPdf = async (file: File) => {
    if (!onReplacePaperPdf || readOnly || paperPdfBusy) return;
    setPaperPdfBusy(true);
    try {
      await onReplacePaperPdf(file);
    } finally {
      setPaperPdfBusy(false);
    }
  };

  const lastRequest = React.useRef(pageRequest);
  const pageCard = React.useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    const card = pageCard.current;
    if (!card || lastRequest.current === pageRequest) return;
    lastRequest.current = pageRequest;
    setCollapsed(false);
    card.scrollIntoView({ block: "start", behavior: "smooth" });
    card.getAnimations().forEach(animation => animation.cancel());
    card.animate([
      { boxShadow: "0 0 0 1px transparent" },
      { boxShadow: "0 0 0 2px #f4cb69, 0 0 20px #f4cb6955", offset: .25 },
      { boxShadow: "0 0 0 1px transparent" },
    ], { duration: 1100 });
  }, [pageRequest]);

  useEffect(() => {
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

  const allTags = useMemo(() => {
    void tagVersion;
    return TagIndexService.getAllTags();
  }, [tagVersion]);

  const toggleProtection = async () => {
    const change = currentNote?.protected ? onUnlockProtection : onEnableProtection;
    if (!activeSlug || !change || protectionBusy) return;
    setProtectionBusy(true);
    try {
      await change(activeSlug);
    } finally {
      setProtectionBusy(false);
    }
  };

  const handleToggleEncryption = async () => {
    if (!activeSlug || encryptBusy) return;
    if (currentNote?.encrypted) {
      if (!onDisableEncryption) return;
      setEncryptBusy(true);
      try {
        await onDisableEncryption(activeSlug);
      } finally {
        setEncryptBusy(false);
      }
      return;
    }
    if (readOnly || !onEnableEncryption) return;
    setEncryptPublicTitle(currentNote?.displayTitle || currentNote?.title || activeSlug);
    setEncryptPassword("");
    setEncryptError("");
    setEncryptModalOpen(true);
  };

  const handleSubmitEncryption = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeSlug || !onEnableEncryption || encryptBusy) return;
    if (!encryptPassword) {
      setEncryptError("请输入密码");
      return;
    }
    if (encryptPassword.length > 200) {
      setEncryptError("密码长度不能超过 200 位");
      return;
    }
    setEncryptBusy(true);
    setEncryptError("");
    try {
      const res = await onEnableEncryption(activeSlug, encryptPassword, encryptPublicTitle.trim());
      if (res.ok) {
        setEncryptPublicTitle("");
        setEncryptPassword("");
        setEncryptModalOpen(false);
      } else {
        setEncryptError(res.error || "开启加密失败");
      }
    } finally {
      setEncryptBusy(false);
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
        className="no-scrollbar flex-1 overflow-y-auto px-3 pb-3 min-h-0 flex flex-col"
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
                            ? "bg-t-accent/15 text-[var(--accent)] font-semibold"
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
                        ? "bg-t-accent/15 text-[var(--accent)] font-medium"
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
          <div className="document-cards text-xs">
            {isSlides && (
              <section ref={pageCard} className="slide-current-inspector" data-current-slide-inspector="1"
                data-page={slideSelection ? slideSelection.pageIndex + 1 : undefined}>
                <div className="page-card-heading">
                  <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(v => !v)}>
                    <Presentation size={15} />当前页面<ChevronDown size={13} />
                  </button>
                  {slideSelection && <div className="page-step">
                    <button aria-label="上一页" disabled={!slideSelection.pageIndex}
                      onClick={() => onJumpSlide?.(slideSelection.pageIndex - 1, 0)}><ChevronLeft size={14} /></button>
                    {slideSelection.pageIndex + 1}/{slideSelection.pageCount}
                    <button aria-label="下一页" disabled={slideSelection.pageIndex + 1 >= slideSelection.pageCount}
                      onClick={() => onJumpSlide?.(slideSelection.pageIndex + 1, 0)}><ChevronRight size={14} /></button>
                  </div>}
                </div>
                <div hidden={collapsed}>
                {slideSelection && onUpdateSlidePageMeta ? (
                  <div>
                    <SlidePageControls
                      key={JSON.stringify([activeDocId ?? activeSlug, slideSelection.pageIndex])}
                      documentKey={activeDocId ?? activeSlug}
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
                </div>
              </section>
            )}

            {/* 1. 文章属性（含是否只读与只读保护入口） */}
            <section className="space-y-2.5">
              <h3>文章属性</h3>
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[var(--text-secondary)] flex items-center gap-1 shrink-0">
                    <Hash className="w-3 h-3" />
                    Slug
                  </span>
                  <span className="font-mono text-[11px] text-[var(--text-primary)] break-all text-right">
                    {activeSlug || "-"}
                  </span>
                </div>
                <label>发布状态
                  <button role="switch" aria-checked={!!currentNote?.published}
                    disabled={!hasActiveNote || readOnly || !(currentNote?.published ? onUnpublish : onPublish)}
                    onClick={() => currentNote?.published ? onUnpublish?.(activeSlug) : onPublish?.(activeSlug)} />
                </label>
                <label>只读保护
                  <button role="switch" aria-checked={!!currentNote?.protected}
                    data-enable-protect={!currentNote?.protected ? "1" : undefined}
                    disabled={!hasActiveNote || protectionBusy || (currentNote?.protected ? !onUnlockProtection : readOnly || !onEnableProtection)}
                    data-unlock-submit={currentNote?.protected ? "1" : undefined}
                    title={currentNote?.protected && !onUnlockProtection ? "仅管理员可解除只读保护" : undefined}
                    onClick={() => void toggleProtection()} />
                </label>
                <label>文章加密
                  <button role="switch" aria-checked={!!currentNote?.encrypted}
                    data-toggle-encrypt="1"
                    disabled={!hasActiveNote || encryptBusy || (currentNote?.encrypted ? !onDisableEncryption : readOnly || !onEnableEncryption)}
                    title={currentNote?.encrypted && !onDisableEncryption ? "仅管理员可取消文章加密" : undefined}
                    onClick={() => void handleToggleEncryption()} />
                </label>
                <label>博客置顶
                  <button role="switch" aria-checked={!!currentNote?.pinned}
                    disabled={!hasActiveNote || readOnly || !onTogglePin}
                    onClick={() => onTogglePin?.(activeSlug, !currentNote?.pinned)} />
                </label>
                <div className="flex justify-between text-[var(--text-secondary)]">
                  <span>更新于 {currentNote ? formatRelativeTime(currentNote.updated) : "-"}</span>
                  <span>{wordCount} 字</span>
                </div>
              </div>
            </section>

            {isPaper && (
              <section className="space-y-2" data-paper-pdf-section="1">
                <h3>论文 PDF</h3>
                <input
                  ref={paperPdfInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void handleReplacePaperPdf(file);
                  }}
                />
                <button
                  type="button"
                  data-replace-paper-pdf="1"
                  disabled={!hasActiveNote || readOnly || locked || paperPdfBusy || !onReplacePaperPdf}
                  onClick={() => paperPdfInputRef.current?.click()}
                  title={readOnly ? "只读文档不可替换 PDF" : "上传新的 PDF 替换当前论文"}
                  className="w-full text-left px-2.5 py-2 rounded-md bg-t-bg/60 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {paperPdfBusy
                    ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
                    : <Upload className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                  <span>{paperPdfBusy ? "正在上传 PDF…" : hasPaperPdf ? "替换 PDF" : "上传 PDF"}</span>
                </button>
              </section>
            )}

            {showAddFrontmatter && (
              <section className="space-y-2" data-frontmatter-migration="1">
                <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
                  YAML 文档属性
                </div>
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
                <p className="text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                  标签只在 YAML tags 中管理；正文 #tag 仅作为普通文本保留。
                </p>
              </section>
            )}

            <section className="export-actions">
              <h3>导出与分享 {isSlides && <kbd>Ctrl / ⌘ E</kbd>}</h3>
              {isSlides ? <>
                <button disabled={!hasActiveNote || locked} data-export-pdf onClick={() => onSlideExport("pdf")}>
                  <FileText size={18} /><span>导出为 PDF<small>预览与打印设置</small></span><ChevronRight size={14} />
                </button>
                <button disabled={!hasActiveNote || locked} data-export-html onClick={() => onSlideExport("html")}>
                  <Code2 size={18} /><span>导出为 HTML<small>预览与网页设置</small></span><ChevronRight size={14} />
                </button>
              </> : <>
                {onDocumentExport && <>
                  <button disabled={!hasActiveNote || locked} data-doc-export="pdf" onClick={() => onDocumentExport("pdf")}>
                    <FileText size={18} /><span>导出为 PDF<small>A4 智能分页排版导出</small></span><ChevronRight size={14} />
                  </button>
                  <button disabled={!hasActiveNote || locked} data-doc-export="image" onClick={() => onDocumentExport("image")}>
                    <ImageIcon size={18} /><span>导出为长图<small>高清 PNG 长图导出</small></span><ChevronRight size={14} />
                  </button>
                  <button disabled={!hasActiveNote || locked} data-doc-export="html" onClick={() => onDocumentExport("html")}>
                    <Code2 size={18} /><span>导出为 HTML<small>独立单文件网页导出</small></span><ChevronRight size={14} />
                  </button>
                </>}
                {onOpenXhs && (
                  <button disabled={!hasActiveNote || locked} onClick={onOpenXhs}>
                    <Images size={18} /><span>小红书卡片<small>预览与多图设置</small></span><ChevronRight size={14} />
                  </button>
                )}
              </>}
              {onExport && <button disabled={!hasActiveNote || locked} onClick={onExport}>
                <Download size={18} /><span>.tydora 源文件<small>直接下载本地备份</small></span>
              </button>}
            </section>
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
        )}
      </div>

      {/* 底部快捷提示条 */}
      <div className="px-3 py-2 pb-safe bg-[var(--bg-secondary)] border-t border-t-border/30 flex items-center justify-between gap-2 shrink-0 text-[11px] text-[var(--text-tertiary)]">
        <span className="tabular-nums truncate">
          {locked ? "已加密" : `${wordCount} 字 · ${isSlides ? `${slideToc.length} 页 · ${slideHeadingCount} 标题` : `${toc.length} 标题`}`}
        </span>
        <kbd
          className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-hover)] cursor-pointer hover:text-[var(--text-primary)] shrink-0"
          title="全局搜索 (Ctrl/Cmd+Shift+F)"
          onClick={() => onTabChange("search")}
        >
          ⌘⇧F
        </kbd>
      </div>

      {encryptModalOpen && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
          role="dialog"
          aria-modal="true"
          aria-label="设置文章密码"
          data-encrypt-modal="1"
          onClick={(event) => {
            if (event.target === event.currentTarget && !encryptBusy) {
              setEncryptPassword("");
              setEncryptModalOpen(false);
            }
          }}
        >
          <form
            onSubmit={(event) => void handleSubmitEncryption(event)}
            className="w-full max-w-sm rounded-xl border border-t-border bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-[var(--accent)]" />
                <h2 className="text-sm font-semibold">设置文章密码</h2>
              </div>
              <button
                type="button"
                disabled={encryptBusy}
                aria-label="关闭密码设置"
                onClick={() => {
                  setEncryptPassword("");
                  setEncryptModalOpen(false);
                }}
                className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              加密后仅输入密码可查看；密码不会以任何形式保存或展示，管理员也无法找回，请妥善牢记。
            </p>
            <div className="space-y-2.5">
              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">显示标题（未解锁前对外展示）</span>
                <input
                  type="text"
                  data-encrypt-public-title="1"
                  placeholder="默认显示原标题"
                  aria-label="加密后显示的标题"
                  value={encryptPublicTitle}
                  disabled={encryptBusy}
                  onChange={(event) => {
                    setEncryptPublicTitle(event.target.value);
                    setEncryptError("");
                  }}
                  className="w-full h-9 px-3 rounded-lg border border-t-border bg-[var(--bg-secondary)] text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </label>
              <input
                type="password"
                autoFocus
                autoComplete="new-password"
                data-encrypt-password="1"
                placeholder="输入访问密码"
                aria-label="输入访问密码"
                value={encryptPassword}
                disabled={encryptBusy}
                onChange={(event) => {
                  setEncryptPassword(event.target.value);
                  setEncryptError("");
                }}
                className="w-full h-9 px-3 rounded-lg border border-t-border bg-[var(--bg-secondary)] text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            {encryptError && (
              <div role="alert" data-encrypt-error="1" className="text-xs text-[var(--danger)]">
                {encryptError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={encryptBusy}
                onClick={() => {
                  setEncryptPassword("");
                  setEncryptModalOpen(false);
                }}
                className="px-3 py-1.5 rounded-md text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={encryptBusy}
                data-encrypt-submit="1"
                className="px-3.5 py-1.5 rounded-md bg-[var(--accent)] text-[#181a1f] font-medium text-xs hover:opacity-90 cursor-pointer disabled:opacity-50"
              >
                {encryptBusy ? "加密中…" : "确认加密"}
              </button>
            </div>
          </form>
        </div>,
        document.body,
      )}
    </aside>
  );
}
