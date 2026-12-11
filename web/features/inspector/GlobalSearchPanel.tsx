import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, Hash, Loader2, Search, X } from "lucide-react";
import { parseTagSearchQuery } from "@shared/vault-search";
import { getNoteDisplayTitle, notesApi, type GlobalSearchResultItem } from "../../api/notesApi";
import { highlightSearchNodes } from "../../utils/searchHighlightNodes";

interface GlobalSearchPanelProps {
  query: string;
  focusTrigger: number;
  allTags: string[];
  onQueryChange: (next: string) => void;
  onClearSearchHighlight: () => void;
  onSelectResult: (slug: string, line?: number, highlightQuery?: string) => void;
}

/**
 * 右侧栏全局搜索面板（迁移自桌面端 Tydora 边栏全文搜索）：
 * - 支持全库标题 / 路径 / 正文搜索；
 * - 支持 `#标签` 与 `#标签 关键字` 组合筛选（仅匹配 YAML tags）；
 * - 支持 T1 繁简 / 异体字等价折叠（凍＝冻）与 `{{Ruby|本体|读音}}` 三形命中；
 * - 点击文章或具体命中行自动打开并跳转高亮，清空搜索框自动清除正文高亮。
 */
export default function GlobalSearchPanel({
  query,
  focusTrigger,
  allTags,
  onQueryChange,
  onClearSearchHighlight,
  onSelectResult,
}: GlobalSearchPanelProps) {
  const [results, setResults] = useState<GlobalSearchResultItem[]>([]);
  const [totalFiles, setTotalFiles] = useState(0);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusTrigger > 0) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [focusTrigger]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setTotalFiles(0);
      setSearching(false);
      setError("");
      onClearSearchHighlight();
      return;
    }

    const ac = new AbortController();
    setSearching(true);
    setError("");
    const timer = window.setTimeout(() => {
      notesApi
        .searchNotes(trimmed, ac.signal)
        .then((res) => {
          if (ac.signal.aborted) return;
          setResults(res.results);
          setTotalFiles(res.totalFiles);
        })
        .catch((err) => {
          if ((err as Error).name === "AbortError" || ac.signal.aborted) return;
          setError((err as Error).message || "搜索失败");
        })
        .finally(() => {
          if (!ac.signal.aborted) setSearching(false);
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [query, onClearSearchHighlight]);

  const trimmedQuery = query.trim();
  const parsedTag = useMemo(() => parseTagSearchQuery(trimmedQuery), [trimmedQuery]);
  const highlightQuery = parsedTag ? parsedTag.keyword : trimmedQuery;
  const totalLines = useMemo(
    () => results.reduce((sum, r) => sum + r.matches.length, 0),
    [results],
  );

  return (
    <div className="flex flex-col h-full min-h-0 gap-2.5">
      {/* 搜索框 */}
      <div className="relative shrink-0">
        <Search className="w-3.5 h-3.5 text-[var(--text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault();
              onQueryChange("");
            }
          }}
          placeholder="搜索全库，支持 #标签 关键字"
          aria-label="全局搜索"
          className="w-full bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] pl-8 pr-7 py-2 rounded-lg border border-transparent focus:border-t-accent/65 focus:outline-none transition-colors"
        />
        {query && (
          <button
            type="button"
            onClick={() => onQueryChange("")}
            title="清空搜索 (Esc)"
            aria-label="清空搜索"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* 结果统计行 */}
      {trimmedQuery && (
        <div role="status" aria-live="polite" className="flex items-center justify-between text-[11px] text-[var(--text-tertiary)] px-0.5 shrink-0">
          {searching ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="w-3 h-3 animate-spin text-[var(--accent)]" />
              <span>搜索中...</span>
            </span>
          ) : error ? (
            <span className="text-[var(--danger)]">{error}</span>
          ) : (
            <span className="tabular-nums">
              命中 {totalFiles} 篇文章
              {totalLines > 0 ? ` · ${totalLines} 行` : ""}
            </span>
          )}
          {parsedTag && (
            <span className="px-1.5 py-0.5 rounded bg-t-accent/15 text-[var(--accent)] font-mono text-[10px]">
              #{parsedTag.tag}
            </span>
          )}
        </div>
      )}

      {/* 结果列表 / 空态引导 */}
      <div className="flex-1 overflow-y-auto min-h-0 space-y-2 pr-0.5">
        {!trimmedQuery ? (
          <div className="space-y-4 pt-2">
            <div className="rounded-lg bg-t-bg/55 p-3 text-[11px] text-[var(--text-secondary)] leading-relaxed space-y-1.5">
              <div className="font-medium text-[var(--text-primary)]">全库即时搜索</div>
              <p className="text-[var(--text-tertiary)]">
                支持繁简 / 异体字等价（如 <span className="font-mono text-[var(--text-secondary)]">凍＝冻</span>）、注音本体与读音匹配。
              </p>
              <p className="text-[var(--text-tertiary)]">
                输入 <span className="font-mono text-[var(--accent)]">#标签 关键字</span> 可按 YAML 标签范围检索。
              </p>
            </div>

            {allTags.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-[var(--text-tertiary)] flex items-center gap-1">
                  <Hash className="w-3 h-3" />
                  <span>快捷标签筛选</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {allTags.slice(0, 14).map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => onQueryChange(`#${tag} `)}
                      className="px-2 py-0.5 rounded-full text-[11px] bg-t-bg/70 text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : !searching && !error && results.length === 0 ? (
          <div className="py-10 text-center text-xs text-[var(--text-tertiary)]">
            未找到匹配的文章或内容
          </div>
        ) : (
          results.map((r) => (
            <div
              key={r.slug}
              className="rounded-lg bg-t-bg/55 border border-t-border/35 overflow-hidden"
            >
              <button
                type="button"
                onClick={() => onSelectResult(r.slug, undefined, highlightQuery)}
                title={r.slug}
                className="w-full text-left px-2.5 py-2 hover:bg-[var(--bg-hover)] transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    backgroundColor: r.published
                      ? "var(--status-published)"
                      : "var(--status-draft)",
                  }}
                />
                <FileText className="w-3.5 h-3.5 shrink-0 text-[var(--accent)] opacity-80" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                    {highlightSearchNodes(getNoteDisplayTitle(r), highlightQuery)}
                  </div>
                  {r.slug.includes("/") && (
                    <div className="text-[10px] font-mono text-[var(--text-tertiary)] truncate">
                      {highlightSearchNodes(r.slug, highlightQuery)}
                    </div>
                  )}
                </div>
              </button>

              {r.matches.length > 0 && (
                <div className="border-t border-t-border/25 divide-y divide-t-border/15">
                  {r.matches.map((m, idx) => (
                    <button
                      key={`${r.slug}:${m.line}:${idx}`}
                      type="button"
                      onClick={() => onSelectResult(r.slug, m.line, highlightQuery)}
                      className="w-full min-h-10 text-left px-2.5 py-2 hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] transition-colors flex items-start gap-2 cursor-pointer"
                    >
                      <span className="text-[10px] font-mono text-[var(--text-tertiary)] tabular-nums shrink-0 pt-0.5 w-6 text-right">
                        {m.line}
                      </span>
                      <span className="text-[11.5px] leading-snug text-[var(--text-secondary)] break-all line-clamp-2 flex-1">
                        {highlightSearchNodes(m.content, highlightQuery)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
