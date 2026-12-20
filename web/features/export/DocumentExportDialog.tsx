import { useEffect, useMemo, useState } from "react";
import { Code2, Download, FileText, Image as ImageIcon, Loader2, X } from "lucide-react";
import {
  DOCUMENT_BASE_CSS,
  exportDocumentAsHtml,
  exportDocumentAsLongImage,
  exportDocumentAsPdf,
  renderDocumentPreview,
  type DocumentExportFormat,
  type DocumentExportTheme,
} from "./documentExport";

interface DocumentExportDialogProps {
  markdown: string;
  title: string;
  slug: string;
  initialFormat: DocumentExportFormat;
  defaultTheme: DocumentExportTheme;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

const FORMAT_TABS: { id: DocumentExportFormat; label: string; icon: typeof FileText }[] = [
  { id: "pdf", label: "PDF", icon: FileText },
  { id: "image", label: "长图", icon: ImageIcon },
  { id: "html", label: "HTML", icon: Code2 },
];

export default function DocumentExportDialog({
  markdown,
  title,
  slug,
  initialFormat,
  defaultTheme,
  onClose,
  onSuccess,
}: DocumentExportDialogProps) {
  const [format, setFormat] = useState<DocumentExportFormat>(initialFormat);
  const [theme, setTheme] = useState<DocumentExportTheme>(initialFormat === "pdf" ? "light" : defaultTheme);
  const [showHeader, setShowHeader] = useState(true);
  const [marginMm, setMarginMm] = useState<number>(18);
  const [imageWidth, setImageWidth] = useState<number>(800);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = useMemo(
    () => renderDocumentPreview({ markdown, title, slug }),
    [markdown, title, slug],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const handleExport = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const options = {
      markdown,
      title,
      slug,
      date: preview.date,
      theme,
      showHeader,
      marginMm,
      imageWidth,
    };
    try {
      if (format === "html") {
        const filename = await exportDocumentAsHtml(options);
        onSuccess(`已导出 HTML：${filename}`);
      } else if (format === "image") {
        const filename = await exportDocumentAsLongImage(options);
        onSuccess(`已导出长图：${filename}`);
      } else {
        const result = await exportDocumentAsPdf(options);
        onSuccess(
          result.usedPrintDialog
            ? "已打开系统打印窗口，请选择「另存为 PDF」"
            : `已导出 PDF：${result.filename}`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  };

  const previewWidth = format === "image" ? imageWidth : 820;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="文档导出"
      data-doc-export-dialog="1"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-5xl h-[88vh] max-h-[860px] flex flex-col rounded-xl border border-t-border bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-2xl overflow-hidden">
        {/* 顶栏 */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-t-border/60 bg-[var(--bg-secondary)] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-sm font-semibold truncate">导出文档</h2>
            <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-primary)] border border-t-border/60">
              {FORMAT_TABS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  disabled={busy}
                  data-export-tab={id}
                  onClick={() => {
                    setFormat(id);
                    setError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    format === id
                      ? "bg-[var(--accent)] text-[#181a1f]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            aria-label="关闭导出窗口"
            onClick={onClose}
            className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 选项条 */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-t-border/40 bg-[var(--bg-primary)] text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
              <span>主题</span>
              <select
                aria-label="导出主题"
                data-doc-export-theme="1"
                value={theme}
                disabled={busy}
                onChange={(event) => setTheme(event.target.value as DocumentExportTheme)}
                className="h-7 px-2 rounded-md border border-t-border bg-[var(--bg-secondary)] text-[var(--text-primary)] text-xs outline-none focus:border-[var(--accent)]"
              >
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
            </label>

            {format === "pdf" && (
              <label className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
                <span>页边距</span>
                <select
                  aria-label="PDF 页边距"
                  data-doc-export-margin="1"
                  value={marginMm}
                  disabled={busy}
                  onChange={(event) => setMarginMm(Number(event.target.value))}
                  className="h-7 px-2 rounded-md border border-t-border bg-[var(--bg-secondary)] text-[var(--text-primary)] text-xs outline-none focus:border-[var(--accent)]"
                >
                  <option value={12}>紧凑 (12mm)</option>
                  <option value={18}>标准 (18mm)</option>
                  <option value={24}>宽裕 (24mm)</option>
                </select>
              </label>
            )}

            {format === "image" && (
              <label className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
                <span>长图宽度</span>
                <select
                  aria-label="长图宽度"
                  data-doc-export-width="1"
                  value={imageWidth}
                  disabled={busy}
                  onChange={(event) => setImageWidth(Number(event.target.value))}
                  className="h-7 px-2 rounded-md border border-t-border bg-[var(--bg-secondary)] text-[var(--text-primary)] text-xs outline-none focus:border-[var(--accent)]"
                >
                  <option value={640}>640px（手机阅读）</option>
                  <option value={800}>800px（标准）</option>
                  <option value={1024}>1024px（宽幅）</option>
                </select>
              </label>
            )}

            <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showHeader}
                disabled={busy}
                onChange={(event) => setShowHeader(event.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>包含标题与日期</span>
            </label>
          </div>

          <button
            type="button"
            disabled={busy}
            data-doc-export-submit="1"
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--accent)] text-[#181a1f] font-medium text-xs hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
            <span>
              {busy
                ? "导出中…"
                : format === "pdf"
                  ? "导出 PDF"
                  : format === "image"
                    ? "导出长图 (PNG)"
                    : "导出 HTML"}
            </span>
          </button>
        </div>

        {error && (
          <div className="px-4 py-2 text-xs bg-t-danger/12 text-[var(--danger)] border-b border-t-danger/30 shrink-0" role="alert">
            {error}
          </div>
        )}

        {/* 预览区 */}
        <div className="flex-1 min-h-0 overflow-auto p-4 sm:p-6 bg-[var(--bg-secondary)]/70">
          <style>{DOCUMENT_BASE_CSS}</style>
          <div
            className="mx-auto rounded-lg shadow-lg border border-t-border/50 overflow-hidden"
            style={{ maxWidth: `${previewWidth}px` }}
            data-theme={theme === "dark" ? "black-yellow" : "white"}
          >
            <div
              className={`doc-export-page ${format === "image" ? "is-long-image" : ""}`}
              data-export-theme={theme}
            >
              <article className="doc-export-article">
                {showHeader && (
                  <header className="doc-export-header">
                    <h1 className="doc-export-title">{preview.displayTitle}</h1>
                    {(preview.date || preview.tags.length > 0) && (
                      <div className="doc-export-meta">
                        {preview.date && <time dateTime={preview.date}>{preview.date}</time>}
                        {preview.tags.length > 0 && (
                          <div className="doc-export-tags">
                            {preview.tags.map((tag) => (
                              <span key={tag} className="doc-export-tag">#{tag}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </header>
                )}
                <div className="prose" dangerouslySetInnerHTML={{ __html: preview.bodyHtml }} />
              </article>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
