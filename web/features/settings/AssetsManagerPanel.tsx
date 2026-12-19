import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import {
  notesApi,
  resolveAssetUrl,
  type AssetSummary,
} from "../../api/notesApi";

type AssetFilter = "all" | "image" | "paper" | "unused";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface AssetsManagerPanelProps {
  canDelete: boolean;
  onGoToAccount: () => void;
}

export default function AssetsManagerPanel({ canDelete, onGoToAccount }: AssetsManagerPanelProps) {
  const [assets, setAssets] = useState<AssetSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState<AssetFilter>("all");
  const [query, setQuery] = useState("");
  const [uploading, setUploading] = useState(false);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [cleaningUnused, setCleaningUnused] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AssetSummary | null>(null);
  const [confirmCleanUnused, setConfirmCleanUnused] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const list = await notesApi.listAssets();
      setAssets(list);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "加载资源列表失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    let totalSize = 0;
    let imageCount = 0;
    let paperCount = 0;
    let unusedCount = 0;
    for (const item of assets) {
      totalSize += item.size;
      if (item.kind === "image") imageCount++;
      else paperCount++;
      if (item.usedBy.length === 0) unusedCount++;
    }
    return { totalSize, imageCount, paperCount, unusedCount };
  }, [assets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return assets.filter((item) => {
      if (filter === "image" && item.kind !== "image") return false;
      if (filter === "paper" && item.kind !== "paper") return false;
      if (filter === "unused" && item.usedBy.length > 0) return false;
      if (!q) return true;
      return (
        item.filename.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        item.usedBy.some((slug) => slug.toLowerCase().includes(q))
      );
    });
  }, [assets, filter, query]);

  const copyText = useCallback((key: string, text: string) => {
    const finish = () => {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1500);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(finish, () => {});
    }
  }, []);

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError("");
    setNotice("");
    let okCount = 0;
    try {
      for (const file of Array.from(files)) {
        await notesApi.uploadAsset(file);
        okCount++;
      }
      if (okCount > 0) {
        setNotice(`已上传 ${okCount} 个图片资源`);
        await load();
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "上传图片失败");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleConfirmDelete = async (item: AssetSummary) => {
    setBusyName(item.name);
    setError("");
    setNotice("");
    try {
      await notesApi.deleteAsset(item.name, { force: item.usedBy.length > 0 });
      setAssets((prev) => prev.filter((x) => x.name !== item.name));
      setPendingDelete(null);
      setNotice(`已删除 ${item.filename}`);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "删除资源失败");
    } finally {
      setBusyName(null);
    }
  };

  const handleCleanUnused = async () => {
    const unused = assets.filter((item) => item.usedBy.length === 0);
    if (unused.length === 0) {
      setConfirmCleanUnused(false);
      return;
    }
    setCleaningUnused(true);
    setError("");
    setNotice("");
    let removed = 0;
    const removedNames = new Set<string>();
    try {
      for (const item of unused) {
        await notesApi.deleteAsset(item.name, { force: false });
        removedNames.add(item.name);
        removed++;
      }
      setAssets((prev) => prev.filter((x) => !removedNames.has(x.name)));
      setConfirmCleanUnused(false);
      setNotice(`已清理 ${removed} 个未引用资源`);
    } catch (err) {
      if (removedNames.size > 0) {
        setAssets((prev) => prev.filter((x) => !removedNames.has(x.name)));
      }
      setError(err instanceof Error && err.message ? err.message : "清理未引用资源失败");
    } finally {
      setCleaningUnused(false);
    }
  };

  const filterTabs: Array<{ id: AssetFilter; label: string; count: number }> = [
    { id: "all", label: "全部", count: assets.length },
    { id: "image", label: "图片", count: stats.imageCount },
    { id: "paper", label: "论文 PDF", count: stats.paperCount },
    { id: "unused", label: "未引用", count: stats.unusedCount },
  ];

  return (
    <div className="space-y-4">
      {/* 顶部概览与操作栏 */}
      <div className="rounded-xl bg-t-bg/60 border border-t-border/45 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="space-y-0.5">
          <div className="text-[12.5px] font-medium text-t-fg">
            共 {assets.length} 个资源 · {formatBytes(stats.totalSize)}
          </div>
          <div className="text-[11px] text-[var(--text-tertiary)]">
            图片 {stats.imageCount} · 论文 PDF {stats.paperCount} · 未被文章引用 {stats.unusedCount}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
            hidden
            onChange={(e) => void handleUpload(e.target.files)}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-[var(--accent)] text-[#181a1f] hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            <span>{uploading ? "上传中…" : "上传图片"}</span>
          </button>
          {stats.unusedCount > 0 && canDelete && (
            <button
              type="button"
              disabled={cleaningUnused}
              onClick={() => setConfirmCleanUnused(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium border border-[var(--danger)]/40 text-[var(--danger)] hover:bg-[var(--danger)]/10 disabled:opacity-50 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>清理未引用 ({stats.unusedCount})</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            title="刷新资源列表"
            className="p-1.5 rounded-lg border border-t-border/60 text-[var(--text-secondary)] hover:text-t-fg hover:bg-t-hover disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5${loading ? " animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {!canDelete && (
        <div className="rounded-xl border border-t-border/60 bg-t-bg/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span>当前为访客模式，仅管理员可删除或清理资源。</span>
          </span>
          <button
            type="button"
            onClick={onGoToAccount}
            className="px-2.5 py-1 rounded-md text-[11px] font-medium border border-[var(--accent)]/45 text-[var(--accent)] hover:bg-[var(--accent)]/12 transition-colors cursor-pointer"
          >
            前往验证管理员密钥
          </button>
        </div>
      )}

      {/* 批量清理未引用二次确认 */}
      {confirmCleanUnused && (
        <div className="rounded-xl border border-[var(--danger)]/45 bg-[var(--danger)]/8 p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11.5px] text-t-fg">
            确认永久删除全部 <strong>{stats.unusedCount}</strong> 个未被任何笔记引用的资源？此操作不可撤销。
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={cleaningUnused}
              onClick={() => setConfirmCleanUnused(false)}
              className="px-2.5 py-1 rounded-md text-[11.5px] border border-t-border/60 text-[var(--text-secondary)] hover:bg-t-hover"
            >
              取消
            </button>
            <button
              type="button"
              disabled={cleaningUnused}
              onClick={() => void handleCleanUnused()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium bg-[var(--danger)] text-white hover:opacity-90 disabled:opacity-50"
            >
              {cleaningUnused && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>确认清理</span>
            </button>
          </div>
        </div>
      )}

      {/* 单项删除二次确认 */}
      {pendingDelete && (
        <div className="rounded-xl border border-[var(--danger)]/45 bg-[var(--danger)]/8 p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11.5px] text-t-fg space-y-0.5 min-w-0">
            <div>
              确认删除 <code className="font-mono text-[11px]">{pendingDelete.filename}</code>？
            </div>
            {pendingDelete.usedBy.length > 0 && (
              <div className="text-[11px] text-[var(--danger)]">
                注意：该资源正被 {pendingDelete.usedBy.join("、")} 引用，删除后文章中对应内容将无法显示。
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={busyName === pendingDelete.name}
              onClick={() => setPendingDelete(null)}
              className="px-2.5 py-1 rounded-md text-[11.5px] border border-t-border/60 text-[var(--text-secondary)] hover:bg-t-hover"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busyName === pendingDelete.name}
              onClick={() => void handleConfirmDelete(pendingDelete)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium bg-[var(--danger)] text-white hover:opacity-90 disabled:opacity-50"
            >
              {busyName === pendingDelete.name && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{pendingDelete.usedBy.length > 0 ? "仍然删除" : "确认删除"}</span>
            </button>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-3 py-2 text-[11.5px] text-[var(--danger)]">
          {error}
        </div>
      )}
      {notice && !error && (
        <div role="status" className="rounded-lg border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-3 py-2 text-[11.5px] text-t-fg">
          {notice}
        </div>
      )}

      {/* 筛选与搜索 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {filterTabs.map((item) => {
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id)}
                className={`px-2.5 py-1 rounded-md text-[11.5px] transition-colors ${
                  active
                    ? "bg-[var(--accent)]/15 text-[var(--accent)] font-medium border border-[var(--accent)]/40"
                    : "text-[var(--text-secondary)] border border-transparent hover:bg-t-hover hover:text-t-fg"
                }`}
              >
                {item.label} <span className="opacity-70">{item.count}</span>
              </button>
            );
          })}
        </div>
        <div className="relative flex-1 min-w-[160px] max-w-[240px]">
          <Search className="w-3.5 h-3.5 text-[var(--text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文件名或引用文章…"
            className="w-full h-7 pl-7 pr-2.5 rounded-lg bg-t-bg/80 border border-t-border/60 text-[11.5px] text-t-fg placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>
      </div>

      {/* 资源列表 */}
      {loading && assets.length === 0 ? (
        <div className="py-10 text-center text-[12px] text-[var(--text-tertiary)] flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>正在扫描资源目录…</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl bg-t-bg/40 border border-t-border/40 py-10 text-center text-[12px] text-[var(--text-tertiary)]">
          {assets.length === 0 ? "当前还没有上传任何资源文件。" : "没有符合筛选条件的资源。"}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {filtered.map((item) => {
            const href = resolveAssetUrl(item.url);
            const mdSnippet = item.kind === "image" ? `![](${item.url})` : item.url;
            const copied = copiedKey === item.name;
            return (
              <div
                key={item.name}
                data-asset-item={item.name}
                className="rounded-xl bg-t-bg/60 border border-t-border/45 p-2.5 flex items-center gap-3 min-w-0 hover:border-t-border transition-colors"
              >
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="在新标签页打开"
                  className="w-14 h-14 rounded-lg border border-t-border/50 bg-[var(--bg-surface)] shrink-0 overflow-hidden flex items-center justify-center"
                >
                  {item.kind === "image" ? (
                    <img
                      src={href}
                      alt={item.filename}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <FileText className="w-6 h-6 text-[var(--accent)]" />
                  )}
                </a>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {item.kind === "image" ? (
                      <ImageIcon className="w-3 h-3 text-[var(--text-tertiary)] shrink-0" />
                    ) : (
                      <FileText className="w-3 h-3 text-[var(--accent)] shrink-0" />
                    )}
                    <span className="text-[11.5px] font-mono text-t-fg truncate" title={item.url}>
                      {item.filename}
                    </span>
                  </div>
                  <div className="text-[10.5px] text-[var(--text-tertiary)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{formatBytes(item.size)}</span>
                    <span>{formatTime(item.updated)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-1.5 pt-0.5">
                    {item.usedBy.length > 0 ? (
                      <span
                        title={`引用文章：${item.usedBy.join("、")}`}
                        className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/12 text-emerald-400 border border-emerald-500/25 truncate max-w-[140px]"
                      >
                        被 {item.usedBy.length} 篇引用
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] bg-amber-500/12 text-amber-400 border border-amber-500/25">
                        未引用
                      </span>
                    )}
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        title={item.kind === "image" ? "复制 Markdown 图片语法" : "复制资源路径"}
                        onClick={() => copyText(item.name, mdSnippet)}
                        className="p-1 rounded-md text-[var(--text-secondary)] hover:text-t-fg hover:bg-t-hover transition-colors"
                      >
                        {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="在新标签页查看"
                        className="p-1 rounded-md text-[var(--text-secondary)] hover:text-t-fg hover:bg-t-hover transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      {canDelete && (
                        <button
                          type="button"
                          title="删除资源"
                          disabled={busyName === item.name}
                          onClick={() => setPendingDelete(item)}
                          className="p-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--danger)] hover:bg-[var(--danger)]/10 disabled:opacity-40 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
