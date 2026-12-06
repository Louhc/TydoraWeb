import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Download,
  FileText,
  Hash,
  Images,
  Info,
  Link2,
  ListTree,
  Lock,
  LogOut,
  Palette,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import type { NoteSummary } from "../../api/notesApi";
import { SIDE_MIN_W, type PullState } from "../../state/useSidebarLayout";
import { THEME_OPTIONS, type ThemeId } from "../../state/useTheme";
import { LinkIndexService } from "@/wikilink/LinkIndexService";
import { TagIndexService } from "@/tags/TagIndexService";
import {
  countMarkdownWords,
  extractTocFromMarkdown,
  formatRelativeTime,
  type TocHeading,
} from "../../utils/markdownMeta";
import GlobalSearchPanel from "./GlobalSearchPanel";

export type RightDrawerTab = "search" | "toc" | "meta" | "tools";

const THEME_SWATCH: Record<ThemeId, { bg: string; accent: string; desc: string }> = {
  "black-yellow": { bg: "#272729", accent: "#f6d679", desc: "深灰底 · 暖金强调" },
  dark: { bg: "#1e1e2e", accent: "#89b4fa", desc: "夜色底 · 蔚蓝强调" },
  white: { bg: "#ffffff", accent: "#2563eb", desc: "纯白纸面 · 清爽蓝" },
};

const subscribeLinks = (cb: () => void) => LinkIndexService.subscribe(cb);
const getLinksVersion = () => LinkIndexService.getVersion();
const subscribeTags = (cb: () => void) => TagIndexService.subscribe(cb);
const getTagsVersion = () => TagIndexService.getVersion();

interface RightDrawerProps {
  open: boolean;
  isMobile?: boolean;
  tab: RightDrawerTab;
  selectedTag: string | null;
  searchQuery: string;
  searchFocusTrigger: number;
  theme: ThemeId;
  width: number;
  pulling: PullState | null;
  pullWidth: number;
  notes: NoteSummary[];
  activeSlug: string;
  currentNote: NoteSummary | undefined;
  title: string;
  md: string;
  readOnly: boolean;
  hasActiveNote: boolean;
  showLogout?: boolean;
  onCloseMobile?: () => void;
  onTabChange: (tab: RightDrawerTab) => void;
  onSelectTag: (tag: string | null) => void;
  onSearchQueryChange: (q: string) => void;
  onSearchTag: (tag: string) => void;
  onClearSearchHighlight: () => void;
  onSelectSearchResult: (slug: string, line?: number, highlightQuery?: string) => void;
  onThemeChange: (next: ThemeId) => void;
  onStartPull: (e: React.MouseEvent) => void;
  onJumpHeading: (heading: TocHeading) => void;
  onOpenNote: (slug: string) => void;
  onHydrateIndexes: () => void;
  onOpenXhs: () => void;
  onExport: () => void;
  onCopySource: () => void;
  onRequestDelete: () => void;
  onLogout?: () => void;
}

/**
 * 重新规划的三段式右侧工作栏：
 * - 顶部 48px 紧凑四分栏导航：搜索 / 大纲 / 属性 / 更多（图标+二字标签，窄宽亦不拥挤）；
 * - 中部独立滚动视图：各功能分区独占整屏高度，不再相互挤压；
 * - 底部常驻快捷条：3 枚主题色点一键切换 + 全局搜索快捷键提示（⌘⇧F）。
 */
export default function RightDrawer({
  open,
  isMobile = false,
  tab,
  selectedTag,
  searchQuery,
  searchFocusTrigger,
  theme,
  width,
  pulling,
  pullWidth,
  notes,
  activeSlug,
  currentNote,
  title,
  md,
  readOnly,
  hasActiveNote,
  showLogout,
  onCloseMobile,
  onTabChange,
  onSelectTag,
  onSearchQueryChange,
  onSearchTag,
  onClearSearchHighlight,
  onSelectSearchResult,
  onThemeChange,
  onStartPull,
  onJumpHeading,
  onOpenNote,
  onHydrateIndexes,
  onOpenXhs,
  onExport,
  onCopySource,
  onRequestDelete,
  onLogout,
}: RightDrawerProps) {
  const linkVersion = useSyncExternalStore(subscribeLinks, getLinksVersion);
  const tagVersion = useSyncExternalStore(subscribeTags, getTagsVersion);
  const [showAllTags, setShowAllTags] = useState(false);

  // 打开「属性」或「搜索」面板时按需补齐标签/双链索引
  useEffect(() => {
    if (open && (tab === "meta" || tab === "search")) {
      onHydrateIndexes();
    }
  }, [open, tab, onHydrateIndexes]);

  const toc = useMemo(() => extractTocFromMarkdown(md), [md]);
  const wordCount = useMemo(() => countMarkdownWords(md), [md]);

  const backlinks = useMemo(() => {
    void linkVersion;
    if (!activeSlug) return [];
    const candidates = [title, activeSlug, activeSlug.split("/").pop() || ""].filter(Boolean);
    return LinkIndexService.findFilesReferencing(candidates).filter((s) => s !== activeSlug);
  }, [activeSlug, title, linkVersion]);

  const outlinks = useMemo(() => {
    void linkVersion;
    if (!activeSlug) return [];
    return Array.from(new Set(LinkIndexService.getOutlinks(activeSlug)));
  }, [activeSlug, linkVersion]);

  const currentTags = useMemo(() => {
    void tagVersion;
    return activeSlug ? TagIndexService.getFileTags(activeSlug) : [];
  }, [activeSlug, tagVersion]);

  const allTags = useMemo(() => {
    void tagVersion;
    return TagIndexService.getAllTags();
  }, [tagVersion]);

  const tagNotes = useMemo(() => {
    void tagVersion;
    return selectedTag ? TagIndexService.getTagFiles(selectedTag) : [];
  }, [selectedTag, tagVersion]);

  const resolveNoteByName = (name: string): NoteSummary | undefined =>
    notes.find((n) => n.slug === name || n.title === name || n.slug.endsWith(`/${name}`));

  const isResizing = !isMobile && pulling?.side === "right";
  const computedWidth = open ? (isResizing ? pullWidth : width) : 0;

  return (
    <aside
      style={isMobile ? undefined : { width: computedWidth }}
      aria-hidden={isMobile && !open ? true : undefined}
      className={
        isMobile
          ? `side-right side-mobile fixed inset-y-0 right-0 z-40 w-[min(88vw,340px)] bg-[var(--bg-secondary)] border-l border-[var(--border)]/60 shadow-2xl flex flex-col transition-transform duration-200 ease-out overflow-hidden ${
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

      {/* 顶部四分栏导航（48px 与主顶栏齐平，移动端附带关闭按钮） */}
      <div className="h-12 px-2.5 flex items-center gap-1.5 shrink-0">
        <div
          role="tablist"
          aria-label="右侧工具栏"
          className="flex-1 min-w-0 grid grid-cols-4 gap-0.5 p-0.5 rounded-lg bg-[var(--bg-primary)]/75"
        >
          {(
            [
              ["search", "搜索", Search, "全局搜索 (⌘⇧F)"],
              ["toc", "大纲", ListTree, "文档大纲"],
              ["meta", "属性", Info, "属性、双链与标签"],
              ["tools", "更多", SlidersHorizontal, "主题切换与更多操作"],
            ] as const
          ).map(([k, label, Icon, tip]) => {
            const active = tab === k;
            return (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={active}
                title={tip}
                onClick={() => onTabChange(k)}
                className={`py-1.5 px-1 rounded-md text-[11px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer min-w-0 ${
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
            className="shrink-0 h-8 w-8 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* 中部独立内容区 */}
      <div className="flex-1 overflow-y-auto px-3 pb-3 min-h-0 flex flex-col">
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
              {toc.map((h, i) => (
                <button
                  key={`${h.line}-${i}`}
                  type="button"
                  onClick={() => onJumpHeading(h)}
                  title={h.text}
                  className={`w-full text-left py-1.5 pr-2 rounded-md text-xs truncate hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                    h.level === 1
                      ? "font-semibold text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                  style={{ paddingLeft: (h.level - 1) * 12 + 8 }}
                >
                  {h.text}
                </button>
              ))}
            </nav>
          )
        ) : tab === "meta" ? (
          <div className="space-y-5 text-xs">
            {/* 1. 文章属性 */}
            <section className="space-y-2.5">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
                文章属性
              </div>
              <div className="rounded-lg bg-[var(--bg-primary)]/60 p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[var(--text-secondary)] shrink-0">Slug</span>
                  <span className="font-mono text-[11px] text-[var(--text-primary)] break-all text-right">
                    {activeSlug || "-"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">状态</span>
                  <span
                    className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                    style={
                      currentNote?.published
                        ? {
                            backgroundColor:
                              "color-mix(in srgb, var(--status-published) 16%, transparent)",
                            color: "var(--status-published)",
                          }
                        : {
                            backgroundColor: "var(--bg-hover)",
                            color: "var(--text-secondary)",
                          }
                    }
                  >
                    {currentNote?.published ? "已发布" : "草稿"}
                  </span>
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
                {readOnly && (
                  <div className="pt-1.5 mt-1 border-t border-[var(--border)]/40 flex items-center gap-1.5 text-[11px] text-[var(--accent)]">
                    <Lock className="w-3 h-3 shrink-0" />
                    <span>只读保护文档</span>
                  </div>
                )}
              </div>
            </section>

            {/* 2. 反向链接与出链 */}
            <section className="space-y-2">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5" />
                <span>双向链接</span>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] text-[var(--text-secondary)]">
                  反链（引用本篇 · {backlinks.length}）
                </div>
                {backlinks.length === 0 ? (
                  <div className="text-[11px] text-[var(--text-tertiary)] pl-1">暂无反链</div>
                ) : (
                  <div className="space-y-0.5">
                    {backlinks.map((slug) => {
                      const note = resolveNoteByName(slug);
                      return (
                        <button
                          key={slug}
                          type="button"
                          onClick={() => onOpenNote(note?.slug ?? slug)}
                          className="w-full text-left px-2 py-1.5 rounded-md text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-1.5 cursor-pointer"
                        >
                          <span className="truncate">{note?.title || slug}</span>
                          <ArrowUpRight className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-1 pt-1">
                <div className="text-[11px] text-[var(--text-secondary)]">
                  出链（本篇引用 · {outlinks.length}）
                </div>
                {outlinks.length === 0 ? (
                  <div className="text-[11px] text-[var(--text-tertiary)] pl-1">暂无出链</div>
                ) : (
                  <div className="space-y-0.5">
                    {outlinks.map((target) => {
                      const note = resolveNoteByName(target);
                      return (
                        <button
                          key={target}
                          type="button"
                          disabled={!note}
                          onClick={() => note && onOpenNote(note.slug)}
                          className="w-full text-left px-2 py-1.5 rounded-md text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-default"
                        >
                          <span className="truncate">{note?.title || target}</span>
                          {note && (
                            <ArrowUpRight className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>

            {/* 3. 标签 */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider flex items-center gap-1.5">
                  <Hash className="w-3.5 h-3.5" />
                  <span>标签</span>
                </div>
                {allTags.length > 0 && (
                  <button
                    type="button"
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

              {selectedTag ? (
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
                            {note?.title || slug}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (showAllTags ? allTags : currentTags).length === 0 ? (
                <div className="text-[11px] text-[var(--text-tertiary)] pl-1">
                  {showAllTags ? "全库暂无标签" : "本篇暂无标签"}
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {(showAllTags ? allTags : currentTags).map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => onSelectTag(tag)}
                      className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--bg-primary)]/70 text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                    >
                      #{tag}
                      {showAllTags && (
                        <span className="ml-1 opacity-60">{TagIndexService.getTagCount(tag)}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* Tab 4: 更多（主题切换 + 当前文档更多操作 + 账号） */
          <div className="space-y-5 text-xs">
            {/* 1. 外观主题 */}
            <section className="space-y-2">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5" />
                <span>外观主题</span>
              </div>
              <div className="space-y-1.5" role="radiogroup" aria-label="外观主题">
                {THEME_OPTIONS.map((opt) => {
                  const active = theme === opt.id;
                  const swatch = THEME_SWATCH[opt.id];
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => onThemeChange(opt.id)}
                      className={`w-full px-3 py-2 rounded-lg text-left flex items-center gap-2.5 border transition-colors cursor-pointer ${
                        active
                          ? "bg-[var(--bg-surface)] border-[var(--accent)]/55 text-[var(--text-primary)]"
                          : "bg-[var(--bg-primary)]/55 border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span
                        className="w-5 h-5 rounded-full border border-[var(--border)] flex items-center justify-center shrink-0"
                        style={{ backgroundColor: swatch.bg }}
                        aria-hidden
                      >
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: swatch.accent }}
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium leading-tight">{opt.label}</div>
                        <div className="text-[10px] text-[var(--text-tertiary)] truncate mt-0.5">
                          {swatch.desc}
                        </div>
                      </div>
                      {active && <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 2. 当前文档更多操作 */}
            <section className="space-y-2">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
                文档操作
              </div>
              <div className="rounded-lg bg-[var(--bg-primary)]/55 p-1.5 space-y-0.5">
                <button
                  type="button"
                  onClick={onOpenXhs}
                  disabled={!hasActiveNote}
                  className="w-full px-2.5 py-2 rounded-md text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Images className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                  <span className="flex-1">导出为卡片</span>
                </button>
                <button
                  type="button"
                  onClick={onExport}
                  disabled={!hasActiveNote}
                  className="w-full px-2.5 py-2 rounded-md text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                  <span className="flex-1">导出 .tydora</span>
                </button>
                <button
                  type="button"
                  onClick={onCopySource}
                  disabled={!hasActiveNote}
                  className="w-full px-2.5 py-2 rounded-md text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                  <span className="flex-1">复制源码</span>
                </button>
                <div className="my-1 border-t border-[var(--border)]/40" />
                <button
                  type="button"
                  onClick={onRequestDelete}
                  disabled={readOnly || !hasActiveNote}
                  className="w-full px-2.5 py-2 rounded-md text-left text-xs text-[var(--danger)] hover:bg-[var(--danger)]/10 flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="flex-1">删除文章</span>
                </button>
              </div>
            </section>

            {/* 3. 工作台账号（仅鉴权模式） */}
            {showLogout && onLogout && (
              <section className="space-y-2">
                <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
                  账号
                </div>
                <button
                  type="button"
                  onClick={onLogout}
                  className="w-full px-3 py-2 rounded-lg bg-[var(--bg-primary)]/55 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-2.5 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  <span>退出登录</span>
                </button>
              </section>
            )}
          </div>
        )}
      </div>

      {/* 底部常驻快捷条：快速切换主题色点 + 全局搜索快捷键 */}
      <div className="px-3 py-2 pb-safe bg-[var(--bg-tertiary)]/35 flex items-center justify-between gap-2 shrink-0 text-[11px] text-[var(--text-tertiary)]">
        <div className="flex items-center gap-1.5" role="group" aria-label="快捷切换主题">
          {THEME_OPTIONS.map((opt) => {
            const active = theme === opt.id;
            const swatch = THEME_SWATCH[opt.id];
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onThemeChange(opt.id)}
                title={`切换为${opt.label}主题`}
                aria-label={`切换为${opt.label}主题`}
                aria-pressed={active}
                className={`w-4 h-4 rounded-full border flex items-center justify-center transition-transform cursor-pointer ${
                  active
                    ? "border-[var(--accent)] scale-110 ring-1 ring-[var(--accent)]/50"
                    : "border-[var(--border)] opacity-75 hover:opacity-100"
                }`}
                style={{ backgroundColor: swatch.bg }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: swatch.accent }}
                />
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1.5 text-[10px] shrink-0">
          <kbd
            className="font-mono px-1.5 py-0.5 rounded bg-[var(--bg-hover)] cursor-pointer hover:text-[var(--text-primary)]"
            title="全局搜索 (Ctrl/Cmd+Shift+F)"
            onClick={() => onTabChange("search")}
          >
            ⌘⇧F
          </kbd>
        </div>
      </div>
    </aside>
  );
}
