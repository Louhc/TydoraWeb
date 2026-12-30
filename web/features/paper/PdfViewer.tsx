import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileUp,
  Loader2,
  MapPin,
  Maximize2,
  Square,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PageViewport } from "pdfjs-dist";
import type { PaperMeta, PaperRefAnchor, PaperReadingProgress } from "@shared/paper-format";
import { resolveAssetUrl } from "../../api/notesApi";
import PdfPageView from "./PdfPageView";
import { anchorScrollTop, clientRectToPdfRect, pdfRectToOverlay } from "./pdfCoordinates";
import {
  capturePdfViewportCenter,
  clampPdfScale,
  nextScaleFromWheel,
  restorePdfViewportCenter,
  type PdfZoomAnchor,
} from "./pdfZoom";
import usePdfDocument from "./shared/usePdfDocument";

export interface PdfViewerHandle {
  jumpToAnchor: (anchor: PaperRefAnchor) => Promise<boolean>;
  getScrollTop: () => number;
  restoreScrollTop: (top: number) => void;
}

interface PdfViewerProps {
  meta: PaperMeta;
  readOnly: boolean;
  onMetaChange: (patch: Partial<Omit<PaperMeta, "schema" | "readingProgress">> & {
    readingProgress?: Partial<PaperReadingProgress>;
  }) => void;
  onUpload: (file: File) => Promise<void>;
  onToast: (message: string, type?: "success" | "info" | "danger") => void;
  onBeforeInteract: () => void;
  onCreateAnchor: (anchor: PaperRefAnchor) => void;
}

interface SelectionPopup {
  anchor: PaperRefAnchor;
  left: number;
  top: number;
}

const PdfViewer = forwardRef<PdfViewerHandle, PdfViewerProps>(function PdfViewer({
  meta,
  readOnly,
  onMetaChange,
  onUpload,
  onToast,
  onBeforeInteract,
  onCreateAnchor,
}, ref) {
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(meta.readingProgress.pageIndex);
  const [pageDraft, setPageDraft] = useState(String(meta.readingProgress.pageIndex + 1));
  const [scale, setScale] = useState(meta.readingProgress.scale);
  const [scaleMode, setScaleMode] = useState(meta.readingProgress.scaleMode);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set());
  const [pageError, setPageError] = useState("");
  const [highlight, setHighlight] = useState<{ pageIndex: number; rects: PaperRefAnchor["rects"]; nonce: number } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [selectionPopup, setSelectionPopup] = useState<SelectionPopup | null>(null);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pageElementsRef = useRef(new Map<number, HTMLDivElement>());
  const pageViewportsRef = useRef(new Map<number, { viewport: PageViewport; scale: number }>());
  const renderWaitersRef = useRef(new Map<number, Array<() => void>>());
  const progressTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const pendingScrollRef = useRef<{ pageIndex: number; offsetRatio: number; scale: number } | null>(null);
  const pendingZoomAnchorRef = useRef<PdfZoomAnchor | null>(null);
  const pendingAnchorRef = useRef<PaperRefAnchor | null>(null);
  const fitRequestRef = useRef(0);
  const restoredUrlRef = useRef("");
  const latestRef = useRef({ currentPage, scale, scaleMode, pageCount });
  latestRef.current = { currentPage, scale, scaleMode, pageCount };
  const onMetaChangeRef = useRef(onMetaChange);
  onMetaChangeRef.current = onMetaChange;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  useEffect(() => setPageDraft(String(currentPage + 1)), [currentPage]);

  const { doc, loading, loadProgress, error, retry } = usePdfDocument({
    url: resolveAssetUrl(meta.pdfUrl),
    onPageCount: (count) => {
      if (meta.pageCount !== count) onMetaChangeRef.current({ pageCount: count });
    },
  });

  useEffect(() => {
    const count = doc?.numPages || 0;
    latestRef.current.pageCount = count;
    setPageCount(count);
    if (!doc || pendingAnchorRef.current) return;
    const initialPage = Math.max(0, Math.min(meta.readingProgress.pageIndex, doc.numPages - 1));
    latestRef.current.currentPage = initialPage;
    setCurrentPage(initialPage);
  }, [doc]);

  useEffect(() => {
    setVisiblePages(new Set());
    setSelectionPopup(null);
    pendingAnchorRef.current = null;
    pendingScrollRef.current = null;
    pendingZoomAnchorRef.current = null;
    pageViewportsRef.current.clear();
    renderWaitersRef.current.forEach((waiters) => waiters.forEach((resolve) => resolve()));
    renderWaitersRef.current.clear();
  }, [meta.pdfUrl]);

  const emitProgress = useCallback((pageIndex: number, offsetRatio = 0) => {
    const latest = latestRef.current;
    onMetaChangeRef.current({
      readingProgress: {
        pageIndex,
        offsetRatio,
        viewMode: "continuous",
        scale: latest.scale,
        scaleMode: latest.scaleMode,
        rotation: 0,
      },
    });
  }, []);

  const flushPendingScroll = useCallback((pageIndex?: number) => {
    const pending = pendingScrollRef.current;
    const latest = latestRef.current;
    const scroller = scrollerRef.current;
    if (!pending || !scroller || (pageIndex !== undefined && pending.pageIndex !== pageIndex)) return;
    if (pending.scale !== latest.scale) return;
    if (scroller.clientWidth <= 0 || scroller.clientHeight <= 0) return;
    const element = pageElementsRef.current.get(pending.pageIndex);
    if (!element) return;
    setVisiblePages((previous) => previous.has(pending.pageIndex) ? previous : new Set(previous).add(pending.pageIndex));
    scroller.scrollTop = element.offsetTop + Math.max(0, Math.min(1, pending.offsetRatio)) * Math.max(0, element.offsetHeight - scroller.clientHeight * 0.4);
    pendingScrollRef.current = null;
  }, []);

  const goToPage = useCallback((pageIndex: number, offsetRatio = 0) => {
    const count = latestRef.current.pageCount;
    if (count <= 0) return;
    const target = Math.max(0, Math.min(pageIndex, count - 1));
    setPageError("");
    latestRef.current.currentPage = target;
    setCurrentPage(target);
    pendingScrollRef.current = {
      pageIndex: target,
      offsetRatio,
      scale: latestRef.current.scale,
    };
    requestAnimationFrame(() => flushPendingScroll(target));
    emitProgress(target, offsetRatio);
  }, [emitProgress, flushPendingScroll]);

  useEffect(() => {
    if (!doc || restoredUrlRef.current === meta.pdfUrl) return;
    restoredUrlRef.current = meta.pdfUrl;
    if (pendingAnchorRef.current) return;
    const timer = window.setTimeout(() => {
      goToPage(meta.readingProgress.pageIndex, meta.readingProgress.offsetRatio);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [doc, goToPage, meta.pdfUrl, meta.readingProgress.pageIndex, meta.readingProgress.offsetRatio]);

  const registerPage = useCallback((pageIndex: number, element: HTMLDivElement | null) => {
    if (element) pageElementsRef.current.set(pageIndex, element);
    else pageElementsRef.current.delete(pageIndex);
  }, []);

  const onRendered = useCallback((pageIndex: number, viewport: PageViewport) => {
    const latest = latestRef.current;
    pageViewportsRef.current.set(pageIndex, { viewport, scale: latest.scale });
    const waiters = renderWaitersRef.current.get(pageIndex) || [];
    renderWaitersRef.current.delete(pageIndex);
    waiters.forEach((resolve) => resolve());
    requestAnimationFrame(() => flushPendingScroll(pageIndex));
  }, [flushPendingScroll]);

  const onPageReleased = useCallback((pageIndex: number) => {
    pageViewportsRef.current.delete(pageIndex);
  }, []);

  const waitForPage = useCallback((pageIndex: number) => {
    const latest = latestRef.current;
    const rendered = pageViewportsRef.current.get(pageIndex);
    if (
      rendered?.scale === latest.scale &&
      pageElementsRef.current.has(pageIndex)
    ) return Promise.resolve();
    setVisiblePages((previous) => new Set(previous).add(pageIndex));
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(finish, 10000);
      const waiters = renderWaitersRef.current.get(pageIndex) || [];
      waiters.push(finish);
      renderWaitersRef.current.set(pageIndex, waiters);
    });
  }, []);

  useEffect(() => {
    const root = scrollerRef.current;
    if (!root || !doc) return;
    const observer = new IntersectionObserver((entries) => {
      setVisiblePages((previous) => {
        const next = new Set(previous);
        for (const entry of entries) {
          const pageIndex = Number((entry.target as HTMLElement).dataset.pageIndex);
          if (entry.isIntersecting) next.add(pageIndex);
          else next.delete(pageIndex);
        }
        return next;
      });
    }, { root, rootMargin: "120% 0px", threshold: 0 });
    pageElementsRef.current.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [doc, pageCount, scale]);

  const onScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (scroller.scrollLeft !== 0) scroller.scrollLeft = 0;
    if (scroller.scrollTop !== lastScrollTopRef.current) {
      lastScrollTopRef.current = scroller.scrollTop;
      setSelectionPopup(null);
    }
    if (pendingScrollRef.current || latestRef.current.pageCount <= 0) return;
    let pageIndex = latestRef.current.currentPage;
    let ratio = 0;
    const marker = scroller.scrollTop + 24;
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    if (atEnd) {
      pageIndex = latestRef.current.pageCount - 1;
    } else {
      for (let index = 0; index < latestRef.current.pageCount; index++) {
        const element = pageElementsRef.current.get(index);
        if (!element) continue;
        if (marker < element.offsetTop + element.offsetHeight) {
          pageIndex = index;
          break;
        }
      }
    }
    const element = pageElementsRef.current.get(pageIndex);
    if (element) ratio = Math.max(0, Math.min(1, (scroller.scrollTop - element.offsetTop) / Math.max(1, element.offsetHeight)));
    if (pageIndex !== latestRef.current.currentPage) {
      latestRef.current.currentPage = pageIndex;
      setCurrentPage(pageIndex);
    }
    if (progressTimerRef.current !== null) window.clearTimeout(progressTimerRef.current);
    progressTimerRef.current = window.setTimeout(() => emitProgress(pageIndex, ratio), 700);
  }, [emitProgress]);

  const commitPageDraft = () => {
    const target = Number(pageDraft);
    if (!Number.isInteger(target) || target < 1 || target > pageCount) {
      setPageError(`请输入 1–${pageCount} 的页码`);
      return;
    }
    goToPage(target - 1);
  };

  const calculateFit = useCallback(async (mode: "width" | "page") => {
    if (!doc) return;
    const scroller = scrollerRef.current;
    if (!scroller || scroller.clientWidth <= 0 || scroller.clientHeight <= 0) return;
    const request = ++fitRequestRef.current;
    latestRef.current.scaleMode = mode;
    const page = await doc.getPage(latestRef.current.currentPage + 1);
    if (request !== fitRequestRef.current) return;
    const viewport = page.getViewport({ scale: 1, rotation: 0 });
    const widthScale = Math.max(0.25, (scroller.clientWidth - 32) / viewport.width);
    const nextScale = Math.min(5, mode === "width"
      ? widthScale
      : Math.max(0.25, Math.min(widthScale, (scroller.clientHeight - 32) / viewport.height)));
    const latest = latestRef.current;
    if (Math.abs(nextScale - latest.scale) <= 0.001) {
      setScaleMode(mode);
      return;
    }
    if (pendingScrollRef.current) {
      pendingScrollRef.current = { ...pendingScrollRef.current, scale: nextScale };
    } else if (!pendingZoomAnchorRef.current) {
      pendingZoomAnchorRef.current = capturePdfViewportCenter(
        scroller,
        pageElementsRef.current,
        latest.pageCount,
        latest.currentPage,
      );
    }
    latest.scale = nextScale;
    setScale(nextScale);
    setScaleMode(mode);
  }, [doc]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !doc) return;
    const observer = new ResizeObserver(() => {
      if (latestRef.current.scaleMode !== "custom") void calculateFit(latestRef.current.scaleMode);
      requestAnimationFrame(() => flushPendingScroll());
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [doc, calculateFit, flushPendingScroll]);

  useEffect(() => {
    emitProgress(currentPage);
  }, [currentPage, scale, scaleMode, emitProgress]);

  useEffect(() => () => {
    if (progressTimerRef.current !== null) window.clearTimeout(progressTimerRef.current);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
  }, []);

  const changeScale = useCallback((next: number) => {
    const value = clampPdfScale(next);
    const latest = latestRef.current;
    fitRequestRef.current++;
    latest.scaleMode = "custom";
    if (Math.abs(value - latest.scale) > 0.001) {
      const scroller = scrollerRef.current;
      pendingScrollRef.current = null;
      if (scroller && !pendingZoomAnchorRef.current) {
        pendingZoomAnchorRef.current = capturePdfViewportCenter(
          scroller,
          pageElementsRef.current,
          latest.pageCount,
          latest.currentPage,
        );
      }
      latest.scale = value;
      setScale(value);
    }
    setScaleMode("custom");
  }, []);

  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    const scroller = scrollerRef.current;
    if (!anchor || !scroller) return;
    if (restorePdfViewportCenter(scroller, pageElementsRef.current, anchor)) {
      lastScrollTopRef.current = scroller.scrollTop;
      pendingZoomAnchorRef.current = null;
    }
  }, [scale]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !doc) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      changeScale(nextScaleFromWheel(latestRef.current.scale, event.deltaY, event.deltaMode));
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [changeScale, doc]);

  const createPageAnchor = (pageIndex: number) => {
    if (!meta.pdfHash || !doc || readOnly) return;
    onCreateAnchor({
      anchorId: `paper-${crypto.randomUUID()}`,
      label: `定位到论文第 ${pageIndex + 1} 页`,
      kind: "page",
      pageIndex,
      pdfHash: meta.pdfHash,
      rects: [],
    });
    setSelectionPopup(null);
  };

  const handleTextSelection = (pageIndex: number) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionPopup(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const pageElement = pageElementsRef.current.get(pageIndex);
    const commonElement = range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
    if (!pageElement || commonElement?.closest(".pdf-page") !== pageElement) {
      setSelectionPopup(null);
      onToastRef.current("暂不支持跨页选区，请在一页内选择文字", "info");
      return;
    }
    const rendered = pageViewportsRef.current.get(pageIndex);
    const quote = selection.toString().trim();
    if (!rendered || !quote) {
      setSelectionPopup(null);
      return;
    }
    const pageRect = pageElement.getBoundingClientRect();
    const clientRects = Array.from(range.getClientRects());
    const rects = clientRects
      .map((rect) => clientRectToPdfRect(rect, pageRect, rendered.viewport))
      .filter((rect): rect is NonNullable<typeof rect> => Boolean(rect));
    if (!rects.length) {
      setSelectionPopup(null);
      onToastRef.current("无法读取选区位置，请在页面渲染完成后重试", "danger");
      return;
    }
    const shortQuote = quote.replace(/\s+/g, " ");
    const bounds = range.getBoundingClientRect();
    const startText = range.startContainer.textContent || "";
    const endText = range.endContainer.textContent || "";
    setSelectionPopup({
      anchor: {
        anchorId: `paper-${crypto.randomUUID()}`,
        label: `第 ${pageIndex + 1} 页 · ${shortQuote.slice(0, 20)}${shortQuote.length > 20 ? "…" : ""}`,
        kind: "text",
        pageIndex,
        pdfHash: meta.pdfHash,
        rects,
        quote,
        prefix: startText.slice(0, range.startOffset).slice(-80),
        suffix: endText.slice(range.endOffset).slice(0, 80),
      },
      left: Math.max(8, Math.min(window.innerWidth - 280, bounds.left)),
      top: bounds.top > 54 ? bounds.top - 44 : Math.min(window.innerHeight - 50, bounds.bottom + 8),
    });
  };

  const copySelection = async () => {
    if (!selectionPopup) return;
    try {
      await navigator.clipboard.writeText(selectionPopup.anchor.quote || "");
      onToastRef.current("已复制原文", "success");
    } catch (copyError) {
      onToastRef.current(`复制失败：${(copyError as Error).message}`, "danger");
    }
  };

  const uploadFile = async (file: File | undefined) => {
    if (!file || readOnly || uploading) return;
    setUploading(true);
    try {
      await onUpload(file);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const jumpToAnchor = useCallback(async (anchor: PaperRefAnchor) => {
    if (!meta.pdfUrl || !meta.pdfHash) {
      onToastRef.current("当前论文尚未关联 PDF，无法定位该引用", "danger");
      return false;
    }
    if (anchor.pdfHash !== meta.pdfHash) {
      pendingAnchorRef.current = null;
      onToastRef.current("该引用属于旧版 PDF，已失效；不会跳转到新 PDF 的错误位置。", "danger");
      return false;
    }
    if (!doc) {
      if (error) {
        pendingAnchorRef.current = null;
        onToastRef.current("PDF 加载失败，无法定位；请重试加载后再点击引用。", "danger");
      } else {
        pendingAnchorRef.current = anchor;
        onToastRef.current(`PDF 加载完成后将定位到第 ${anchor.pageIndex + 1} 页`, "info");
      }
      return false;
    }
    pendingAnchorRef.current = null;
    if (anchor.pageIndex >= doc.numPages || anchor.pageIndex < 0) {
      onToastRef.current("引用目标页不存在，可能已损坏或 PDF 页数发生变化。", "danger");
      return false;
    }
    onToastRef.current(`正在定位到第 ${anchor.pageIndex + 1} 页…`, "info");
    try {
      goToPage(anchor.pageIndex);
      await waitForPage(anchor.pageIndex);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const pageElement = pageElementsRef.current.get(anchor.pageIndex);
      const rendered = pageViewportsRef.current.get(anchor.pageIndex);
      const scroller = scrollerRef.current;
      if (!pageElement || !rendered || !scroller) throw new Error("目标页面渲染超时或 Anchor 不存在");
      const overlay = anchor.rects[0] ? pdfRectToOverlay(anchor.rects[0], rendered.viewport) : null;
      scroller.scrollTop = anchorScrollTop({
        pageTop: pageElement.offsetTop,
        pageHeight: pageElement.offsetHeight,
        overlay,
        viewportHeight: scroller.clientHeight,
      });
      setHighlight({ pageIndex: anchor.pageIndex, rects: anchor.rects, nonce: Date.now() });
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => setHighlight(null), 2400);
      emitProgress(anchor.pageIndex, 0);
      onToastRef.current(anchor.rects.length
        ? `已定位到第 ${anchor.pageIndex + 1} 页，目标区域已高亮`
        : `已定位到第 ${anchor.pageIndex + 1} 页`, "success");
      return true;
    } catch (jumpError) {
      onToastRef.current(`定位失败：${(jumpError as Error).message}`, "danger");
      return false;
    }
  }, [doc, emitProgress, error, goToPage, meta.pdfHash, meta.pdfUrl, waitForPage]);

  useEffect(() => {
    if (!error || !pendingAnchorRef.current) return;
    pendingAnchorRef.current = null;
    onToastRef.current("PDF 加载失败，无法定位；请重试加载后再点击引用。", "danger");
  }, [error]);

  useEffect(() => {
    const pending = pendingAnchorRef.current;
    if (!doc || !pending) return;
    void jumpToAnchor(pending);
  }, [doc, jumpToAnchor]);

  useImperativeHandle(ref, () => ({
    jumpToAnchor,
    getScrollTop: () => scrollerRef.current?.scrollTop || 0,
    restoreScrollTop: (top) => {
      pendingScrollRef.current = null;
      scrollerRef.current?.scrollTo({ top, behavior: "instant" });
    },
  }), [jumpToAnchor]);

  if (!meta.pdfUrl) {
    const externalPdf = meta.eprintId
      ? { label: "前往 IACR ePrint 手动下载 PDF", url: `https://eprint.iacr.org/${meta.eprintId}.pdf` }
      : meta.arxivId
        ? { label: "前往 arXiv 手动下载 PDF", url: `https://arxiv.org/pdf/${meta.arxivId}.pdf` }
        : null;
    return (
      <div className="pdf-empty" onPointerDown={onBeforeInteract}>
        <FileUp className="w-8 h-8" />
        <h3>添加论文 PDF</h3>
        <p>PDF 独立保存到 Assets，论文信息和定位数据仍保存在当前 .tydora 中。</p>
        {!readOnly && (
          <button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
            {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            选择 PDF
          </button>
        )}
        {externalPdf && (
          <a
            className="pdf-empty-source-link"
            href={externalPdf.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>{externalPdf.label}</span>
          </a>
        )}
        {readOnly && <span>此文档为只读，无法添加 PDF。</span>}
        <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" hidden onChange={(event) => void uploadFile(event.target.files?.[0])} />
      </div>
    );
  }

  const resolvedPdfUrl = resolveAssetUrl(meta.pdfUrl);

  return (
    <section className="pdf-viewer" aria-label="论文 PDF 阅读器" onPointerDown={onBeforeInteract}>
      <div className="pdf-toolbar" aria-label="PDF 阅读工具">
        <div className="pdf-toolbar-group pdf-navigation-tools" role="group" aria-label="页面导航">
          <button type="button" onClick={() => goToPage(currentPage - 1)} disabled={!doc || currentPage <= 0} title="上一页" aria-label="上一页"><ChevronLeft /></button>
          <div className="pdf-page-input">
            <input
              aria-label="PDF 页码"
              aria-invalid={Boolean(pageError)}
              value={pageDraft}
              inputMode="numeric"
              disabled={!doc}
              onChange={(event) => { setPageDraft(event.target.value.replace(/\D/g, "")); setPageError(""); }}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitPageDraft();
              }}
              onBlur={() => { setPageDraft(String(currentPage + 1)); setPageError(""); }}
            />
            <span>/ {pageCount || "–"}</span>
          </div>
          <button type="button" onClick={() => goToPage(currentPage + 1)} disabled={!doc || currentPage >= pageCount - 1} title="下一页" aria-label="下一页"><ChevronRight /></button>
        </div>
        <div className="pdf-toolbar-group pdf-zoom-tools" role="group" aria-label="缩放与页面适配">
          <button type="button" onClick={() => changeScale(scale - 0.1)} disabled={!doc || scale <= 0.25} title="缩小" aria-label="缩小"><ZoomOut /></button>
          <span className="pdf-zoom-label" role="status" aria-label="当前缩放比例">{Math.round(scale * 100)}%</span>
          <button type="button" onClick={() => changeScale(scale + 0.1)} disabled={!doc || scale >= 5} title="放大" aria-label="放大"><ZoomIn /></button>
          <button type="button" className={scaleMode === "width" ? "active" : ""} onClick={() => void calculateFit("width")} disabled={!doc} title="适应宽度" aria-label="适应宽度" aria-pressed={scaleMode === "width"}><Maximize2 /></button>
          <button type="button" className={scaleMode === "page" ? "active" : ""} onClick={() => void calculateFit("page")} disabled={!doc} title="适应页面" aria-label="适应页面" aria-pressed={scaleMode === "page"}><Square /></button>
        </div>
        <div className="pdf-toolbar-group pdf-primary-tools" role="group" aria-label="外部打开">
          <a
            className="pdf-download"
            href={resolvedPdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="在新标签页打开 PDF"
            aria-label="在新标签页打开 PDF"
          >
            <ExternalLink />
          </a>
        </div>
      </div>
      {pageError && <div className="pdf-page-feedback" role="alert">{pageError}</div>}

      {loading && (
        <div className="pdf-loading" role="status">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>正在加载 PDF{loadProgress.total ? ` · ${Math.round(loadProgress.loaded / loadProgress.total * 100)}%` : ""}</span>
        </div>
      )}
      {error && <div className="pdf-error" role="alert"><AlertCircle className="w-4 h-4" /><span>PDF 加载失败：{error}</span><button type="button" onClick={retry}>重试加载</button><a href={resolvedPdfUrl} target="_blank" rel="noopener noreferrer">打开原始 PDF</a></div>}

      <div className="pdf-body">
        <div
          ref={scrollerRef}
          className="pdf-scroller continuous"
          onScroll={onScroll}
        >
          {doc && Array.from({ length: pageCount }, (_, pageIndex) => (
            <PdfPageView
              key={pageIndex}
              doc={doc}
              pageNumber={pageIndex + 1}
              scale={scale}
              rotation={0}
              visible={visiblePages.has(pageIndex)}
              searchQuery=""
              highlight={highlight?.pageIndex === pageIndex ? highlight : null}
              registerPage={registerPage}
              onRendered={onRendered}
              onRelease={onPageReleased}
              onSelectText={() => handleTextSelection(pageIndex)}
            />
          ))}
        </div>
      </div>
      {selectionPopup && (
        <div className="pdf-selection-toolbar" style={{ left: selectionPopup.left, top: selectionPopup.top }} onPointerDown={(event) => event.preventDefault()}>
          {!readOnly && <button type="button" onClick={() => { onCreateAnchor(selectionPopup.anchor); setSelectionPopup(null); }}>添加到笔记</button>}
          {!readOnly && meta.pdfHash && <button type="button" onClick={() => createPageAnchor(selectionPopup.anchor.pageIndex)}><MapPin />页引用</button>}
          <button type="button" onClick={() => void copySelection()}><Copy />复制原文</button>
        </div>
      )}
    </section>
  );
});

export default PdfViewer;
