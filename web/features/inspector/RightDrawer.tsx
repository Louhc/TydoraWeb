import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ArrowUpRight,
  Clock,
  FileText,
  Hash,
  Info,
  Link2,
  ListTree,
  Lock,
} from "lucide-react";
import type { NoteSummary } from "../../api/notesApi";
import { SIDE_MIN_W, type PullState } from "../../state/useSidebarLayout";
import { LinkIndexService } from "@/wikilink/LinkIndexService";
import { TagIndexService } from "@/tags/TagIndexService";
import {
  countMarkdownWords,
  extractTocFromMarkdown,
  formatRelativeTime,
  type TocHeading,
} from "../../utils/markdownMeta";

export type RightDrawerTab = "toc" | "meta";

const subscribeLinks = (cb: () => void) => LinkIndexService.subscribe(cb);
const getLinksVersion = () => LinkIndexService.getVersion();
const subscribeTags = (cb: () => void) => TagIndexService.subscribe(cb);
const getTagsVersion = () => TagIndexService.getVersion();

interface RightDrawerProps {
  open: boolean;
  tab: RightDrawerTab;
  selectedTag: string | null;
  width: number;
  pulling: PullState | null;
  pullWidth: number;
  notes: NoteSummary[];
  activeSlug: string;
  currentNote: NoteSummary | undefined;
  title: string;
  md: string;
  readOnly: boolean;
  onTabChange: (tab: RightDrawerTab) => void;
  onSelectTag: (tag: string | null) => void;
  onStartPull: (e: React.MouseEvent) => void;
  onJumpHeading: (heading: TocHeading) => void;
  onOpenNote: (slug: string) => void;
  onHydrateIndexes: () => void;
}

export default function RightDrawer({
  open,
  tab,
  selectedTag,
  width,
  pulling,
  pullWidth,
  notes,
  activeSlug,
  currentNote,
  title,
  md,
  readOnly,
  onTabChange,
  onSelectTag,
  onStartPull,
  onJumpHeading,
  onOpenNote,
  onHydrateIndexes,
}: RightDrawerProps) {
  const linkVersion = useSyncExternalStore(subscribeLinks, getLinksVersion);
  const tagVersion = useSyncExternalStore(subscribeTags, getTagsVersion);
  const [showAllTags, setShowAllTags] = useState(false);

  // 仅当用户打开「属性/反链/标签」面板时，按需补齐尚未入索引的笔记（绝不在自动保存时拉全库）
  useEffect(() => {
    if (open && tab === "meta") {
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

  const isResizing = pulling?.side === "right";
  const computedWidth = open ? (isResizing ? pullWidth : width) : 0;

  return (
    <aside
      style={{ width: computedWidth }}
      className={`side-right relative shrink-0 bg-[var(--bg-secondary)] flex flex-col transition-all duration-200 ease-out overflow-hidden ${
        open ? "opacity-100" : "opacity-0 pointer-events-none"
      }${isResizing ? " resizing" : ""}${open && isResizing && pullWidth < SIDE_MIN_W ? " pushing-in" : ""}`}
    >
      {open && (
        <div
          className="side-handle right"
          title="拖动调宽 · 单击收起"
          onMouseDown={onStartPull}
        />
      )}

      {/* Tab 头（48px 与主顶栏齐平） */}
      <div className="h-12 px-3 flex items-center gap-1 shrink-0">
        {(
          [
            ["toc", "大纲", ListTree],
            ["meta", "属性与关联", Info],
          ] as const
        ).map(([k, label, Icon]) => (
          <button
            key={k}
            onClick={() => onTabChange(k)}
            className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
              tab === k
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto px-3 pb-4 min-h-0">
        {tab === "toc" ? (
          toc.length === 0 ? (
            <div className="text-xs text-[var(--text-tertiary)] py-10 text-center">
              当前文档暂无标题
            </div>
          ) : (
            <nav className="space-y-0.5" aria-label="文档大纲">
              {toc.map((h, i) => (
                <button
                  key={`${h.line}-${i}`}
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
        ) : (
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
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[var(--accent)]">#{selectedTag}</span>
                    <button
                      onClick={() => onSelectTag(null)}
                      className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      返回
                    </button>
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
        )}
      </div>
    </aside>
  );
}
