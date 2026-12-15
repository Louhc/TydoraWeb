import { useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { fileName, type Draft, type Format } from "./snapshot";
import { useSlideExport } from "./useSlideExport";

function usePdfUrl(blob?: Blob) {
  const [url, setUrl] = useState("");
  useLayoutEffect(() => {
    if (!blob) {
      setUrl("");
      return;
    }
    const source = URL.createObjectURL(blob);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [blob]);
  return url;
}

function parsePages(value: string, total: number) {
  const selected = new Set<number>();
  for (const part of value.split(/[,，]/)) {
    const match = part.trim().match(/^([0-9]+)(?: *- *([0-9]+))?$/);
    if (!match) return [];
    const from = Number(match[1]);
    const to = Number(match[2] ?? from);
    if (from < 1 || from > to || to > total) return [];
    for (let i = from; i <= to; i++) selected.add(i);
  }
  return [...selected].sort((a, b) => a - b);
}

function Preview({ doc, page }: { doc: Document; page: number }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useLayoutEffect(() => {
    const element = frame.current!;
    const target = element.contentDocument!;
    // Keep the checked stage intact. Only the selected frame enters the visible sandbox.
    target.documentElement.dataset.theme = doc.documentElement.dataset.theme;
    target.head.replaceChildren(target.importNode(doc.head.querySelector("style")!, true));
    target.body.className = doc.body.className;
    target.body.replaceChildren(target.importNode(doc.querySelector("main")!, false));
    const observer = new ResizeObserver(([entry]) => {
      element.style.transform = "scale(" + entry.contentRect.width / 1120 + ")";
    });
    observer.observe(element.parentElement!);
    return () => observer.disconnect();
  }, [doc]);
  useLayoutEffect(() => {
    const target = frame.current!.contentDocument!;
    const slide = doc.querySelector("main")!.children[page];
    target.querySelector("main")!.replaceChildren(target.importNode(slide, true));
  }, [doc, page]);
  return <div className="export-canvas">
    <iframe title="幻灯片预览" sandbox="allow-same-origin" tabIndex={-1} ref={frame} />
  </div>;
}

interface Props {
  draft: Draft;
  format: Format;
  initialPage: number;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

export default function SlideExportDialog({ draft, format, initialPage, onClose, onSuccess }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const { busy, status, run, preview, job, total } = useSlideExport(draft, format, message => {
    onSuccess(message);
    onClose();
  });
  useLayoutEffect(() => {
    if (preview && !preview.pdf) modal.current?.querySelector<HTMLElement>(".export-preview")?.focus();
  }, [preview]);
  const [name, setName] = useState(job.displayTitle);
  const [index, setIndex] = useState(initialPage);
  const [range, setRange] = useState("all");
  const [custom, setCustom] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">();
  const [applied, setApplied] = useState("all");
  const pages = range === "all" ? undefined : parsePages(range === "custom" ? custom : range, total);
  const settings = (pages?.join(",") ?? "all") + (theme ?? "");
  const dirty = settings !== applied;
  const count = preview?.count ?? 0;
  const page = Math.min(index, count - 1);
  const pdfUrl = usePdfUrl(preview?.pdf?.blob);
  const pdfSrc = pdfUrl && pdfUrl + "#page=" + (page + 1);
  const label = format.toUpperCase();
  return <dialog ref={modal} aria-label={"导出 " + label} className="export-dialog"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (format === "pdf" || !count || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
        (event.target as HTMLElement).closest("input, select, textarea, [contenteditable]")) return;
      const keys: Record<string, number> = {
        ArrowLeft: page - 1, ArrowUp: page - 1, PageUp: page - 1,
        ArrowRight: page + 1, ArrowDown: page + 1, PageDown: page + 1,
        Home: 0, End: count - 1,
      };
      if (typeof keys[event.key] !== "number") return;
      event.preventDefault();
      setIndex(Math.max(0, Math.min(count - 1, keys[event.key])));
    }}>
    {preview?.pdf ? (pdfSrc && <iframe title="PDF 预览" className="export-pdf-frame" src={pdfSrc}
      onLoad={event => event.currentTarget.focus()} />) :
    <div className="export-preview" tabIndex={-1}>
      <header>预览
        {preview && <div className="page-step">
          <button aria-label="上一页" disabled={page <= 0} onClick={() => setIndex(page - 1)}><ChevronLeft size={16} /></button>
          {page + 1} / {count}
          <button aria-label="下一页" disabled={page + 1 >= count} onClick={() => setIndex(page + 1)}><ChevronRight size={16} /></button>
        </div>}
      </header>
      {preview?.stage && <Preview doc={preview.stage.doc} page={page} />}
      <p role="status" data-export-status>{status || (preview && "← → 或 PgUp / PgDn 翻页 · Home / End 首尾页")}</p>
    </div>}
    <div className="export-options">
      <header>导出 {label}<button aria-label="关闭" onClick={onClose}><X size={18} /></button></header>
      <label>文件名<input value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
      <p>{fileName({ ...job, displayTitle: name })}</p>
      {format === "pdf" && total > 0 && <>
        <label>导出页面<select disabled={busy} value={range} onChange={e => setRange(e.target.value)}>
          <option value="all">全部（{total} 页）</option>
          <option value={Math.min(total, initialPage + 1)}>当前幻灯片（第 {Math.min(total, initialPage + 1)} 页）</option>
          <option value="custom">自定义范围</option>
        </select></label>
        {range === "custom" && <label>原稿页码（1–{total}）<input disabled={busy} placeholder="例如 1-3, 5" value={custom}
          aria-invalid={!pages?.length} onChange={e => setCustom(e.target.value)} /></label>}
        {pages?.length === 0 && <p role="alert">请输入有效页码或连续范围，用逗号分隔。</p>}
        <label>导出主题<select disabled={busy} value={theme ?? ""} onChange={e =>
          setTheme(e.target.value === "dark" ? "dark" : e.target.value === "light" ? "light" : undefined)}>
          <option value="">跟随讲稿</option><option value="light">浅色</option><option value="dark">深色</option>
        </select></label>
      </>}
      {preview && <>
        <p>{dirty ? "设置已更改，请更新预览后下载。" :
          count + " 页 · " + (preview.theme === "dark" ? "深色" : "浅色") +
          (preview.pdf ? " · " + Math.ceil(preview.pdf.blob.size / 1024) + " KB" : " · 离线 HTML")}</p>
        {preview.lines.length > 0 && <p>已忽略空页，源行 {preview.lines.join("、")}</p>}
      </>}
      {pdfSrc && !dirty && <a href={pdfSrc} target="_blank" rel="noopener noreferrer">在新标签页打开 PDF ↗</a>}
      {preview?.pdf && status && <p role="status" data-export-status>{status}</p>}
      <footer>
        <button onClick={onClose}>取消</button>
        <button data-confirm-export disabled={busy || pages?.length === 0}
          onClick={() => {
            if (preview && !dirty) return void run(fileName({ ...job, displayTitle: name }));
            setApplied(settings);
            setIndex(pages ? 0 : initialPage);
            void run(undefined, pages, theme);
          }}>
          {busy ? "处理中…" : dirty ? "更新预览" : preview ? "下载 " + label : "重试"}
        </button>
      </footer>
    </div>
  </dialog>;
}
