import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useId,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileUp,
  Loader2,
  MapPin,
  Maximize2,
  MoreHorizontal,
  RotateCw,
  Scan,
  Search,
  Square,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PageViewport } from "pdfjs-dist";
import type { PaperMeta, PaperRefAnchor, PaperReadingProgress } from "@shared/paper-format";
import { resolveAssetUrl } from "../../api/notesApi";
import PdfPageView from "./PdfPageView";
import PdfThumbnail from "./PdfThumbnail";
import { anchorScrollTop, clientRectToPdfRect, pdfRectToOverlay } from "./pdfCoordinates";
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

interface SearchPageMatch {
  pageIndex: number;
  count: number;
}

interface SelectionPopup {
  anchor: PaperRefAnchor;
  left: number;
  top: number;
}

interface RegionDraft {
  pageIndex: number;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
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
  const [rotation, setRotation] = useState(meta.readingProgress.rotation);
  const [viewMode, setViewMode] = useState(meta.readingProgress.viewMode);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set());
  const [thumbnailsOpen, setThumbnailsOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const secondaryToolsId = useId();
  const [pageError, setPageError] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchMatches, setSearchMatches] = useState<SearchPageMatch[]>([]);
  const [searchIndex, setSearchIndex] = useState(-1);
  const [highlight, setHighlight] = useState<{ pageIndex: number; rects: PaperRefAnchor["rects"]; nonce: number } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [selectionPopup, setSelectionPopup] = useState<SelectionPopup | null>(null);
  const [regionMode, setRegionMode] = useState(false);
  const [regionDraft, setRegionDraft] = useState<RegionDraft | null>(null);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const searchBarRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pageElementsRef = useRef(new Map<number, HTMLDivElement>());
  const pageViewportsRef = useRef(new Map<number, { viewport: PageViewport; scale: number; rotation: number }>());
  const renderWaitersRef = useRef(new Map<number, Array<() => void>>());
  const progressTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const pendingScrollRef = useRef<{ pageIndex: number; offsetRatio: number; scale: number; rotation: number } | null>(null);
  const pendingAnchorRef = useRef<PaperRefAnchor | null>(null);
  const fitRequestRef = useRef(0);
  const restoredUrlRef = useRef("");
  const latestRef = useRef({ currentPage, scale, scaleMode, rotation, viewMode, pageCount });
  latestRef.current = { currentPage, scale, scaleMode, rotation, viewMode, pageCount };
  const onMetaChangeRef = useRef(onMetaChange);
  onMetaChangeRef.current = onMetaChange;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  useEffect(() => setPageDraft(String(currentPage + 1)), [currentPage]);

  useEffect(() => {
    if (!searchOpen) return;
    const revealSearch = () => requestAnimationFrame(() => {
      const bar = searchBarRef.current;
      if (!bar) return;
      const rect = bar.getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop || 0;
      const bottom = top + (viewport?.height || window.innerHeight);
      if (rect.top < top || rect.bottom > bottom) bar.scrollIntoView({ block: "center", behavior: "auto" });
    });
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", revealSearch);
    window.addEventListener("resize", revealSearch);
    revealSearch();
    return () => {
      viewport?.removeEventListener("resize", revealSearch);
      window.removeEventListener("resize", revealSearch);
    };
  }, [searchOpen]);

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
    setRegionDraft(null);
    pendingAnchorRef.current = null;
    pendingScrollRef.current = null;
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
        viewMode: latest.viewMode,
        scale: latest.scale,
        scaleMode: latest.scaleMode,
        rotation: latest.rotation,
      },
    });
  }, []);

  const flushPendingScroll = useCallback((pageIndex?: number) => {
    const pending = pendingScrollRef.current;
    const latest = latestRef.current;
    const scroller = scrollerRef.current;
    if (!pending || !scroller || (pageIndex !== undefined && pending.pageIndex !== pageIndex)) return;
    if (pending.scale !== latest.scale || pending.rotation !== latest.rotation) return;
    if (scroller.clientWidth <= 0 || scroller.clientHeight <= 0) return;
    if (latest.viewMode === "single") {
      scroller.scrollTop = 0;
    } else {
      const element = pageElementsRef.current.get(pending.pageIndex);
      if (!element) return;
      setVisiblePages((previous) => previous.has(pending.pageIndex) ? previous : new Set(previous).add(pending.pageIndex));
      scroller.scrollTop = element.offsetTop + Math.max(0, Math.min(1, pending.offsetRatio)) * Math.max(0, element.offsetHeight - scroller.clientHeight * 0.4);
    }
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
      rotation: latestRef.current.rotation,
    };
    if (latestRef.current.viewMode === "single") flushPendingScroll(target);
    else requestAnimationFrame(() => flushPendingScroll(target));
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
    pageViewportsRef.current.set(pageIndex, { viewport, scale: latest.scale, rotation: latest.rotation });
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
      rendered.rotation === latest.rotation &&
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
    if (viewMode === "single") {
      setVisiblePages(new Set([currentPage]));
      return;
    }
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
  }, [doc, viewMode, currentPage, pageCount, scale, rotation]);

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
    if (latestRef.current.viewMode === "continuous") {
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
    const viewport = page.getViewport({ scale: 1, rotation: latestRef.current.rotation });
    const widthScale = Math.max(0.25, (scroller.clientWidth - 32) / viewport.width);
    const nextScale = Math.min(5, mode === "width"
      ? widthScale
      : Math.max(0.25, Math.min(widthScale, (scroller.clientHeight - 32) / viewport.height)));
    const latest = latestRef.current;
    if (Math.abs(nextScale - latest.scale) <= 0.001) {
      setScaleMode(mode);
      return;
    }
    pendingScrollRef.current = {
      pageIndex: latest.currentPage,
      offsetRatio: 0,
      scale: nextScale,
      rotation: latest.rotation,
    };
    latest.scale = nextScale;
    setScale(nextScale);
    setScaleMode(mode);
  }, [doc, flushPendingScroll]);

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
  }, [currentPage, scale, scaleMode, rotation, viewMode, emitProgress]);

  useEffect(() => () => {
    if (progressTimerRef.current !== null) window.clearTimeout(progressTimerRef.current);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
  }, []);

  const changeScale = (next: number) => {
    const value = Math.max(0.25, Math.min(5, next));
    const latest = latestRef.current;
    fitRequestRef.current++;
    latest.scaleMode = "custom";
    if (Math.abs(value - latest.scale) > 0.001) {
      pendingScrollRef.current = { pageIndex: latest.currentPage, offsetRatio: 0, scale: value, rotation: latest.rotation };
      setScale(value);
    }
    setScaleMode("custom");
  };

  const changeRotation = () => {
    const latest = latestRef.current;
    const nextRotation = (latest.rotation + 90) % 360;
    pendingScrollRef.current = { pageIndex: latest.currentPage, offsetRatio: 0, scale: latest.scale, rotation: nextRotation };
    setRotation(nextRotation);
  };

  const runSearch = async () => {
    const query = searchQuery.trim().toLocaleLowerCase();
    if (!doc || !query) {
      setSearchMatches([]);
      setSearchIndex(-1);
      setSearchError(query ? "PDF 尚未加载完成" : "请输入要搜索的文字");
      return;
    }
    setSearching(true);
    setSearchError("");
    try {
      const matches: SearchPageMatch[] = [];
      for (let index = 0; index < doc.numPages; index++) {
        const page = await doc.getPage(index + 1);
        const text = await page.getTextContent();
        const content = text.items.map((item) => ("str" in item ? item.str : "")).join(" ").toLocaleLowerCase();
        let count = 0;
        let from = 0;
        while (from < content.length) {
          const found = content.indexOf(query, from);
          if (found < 0) break;
          count++;
          from = found + Math.max(1, query.length);
        }
        if (count) matches.push({ pageIndex: index, count });
      }
      setSearchMatches(matches);
      setSearchIndex(matches.length ? 0 : -1);
      if (matches[0]) goToPage(matches[0].pageIndex);
      if (!matches.length) onToastRef.current("PDF 中未找到匹配文字", "info");
    } catch (searchFailure) {
      setSearchError((searchFailure as Error).message || "搜索失败");
      onToastRef.current(`搜索失败：${(searchFailure as Error).message}`, "danger");
    } finally {
      setSearching(false);
    }
  };

  const changeSearchQuery = (value: string) => {
    setSearchQuery(value);
    setSearchMatches([]);
    setSearchIndex(-1);
    setSearchError("");
  };

  const stepSearch = (direction: number) => {
    if (!searchMatches.length) return;
    const next = (searchIndex + direction + searchMatches.length) % searchMatches.length;
    setSearchIndex(next);
    goToPage(searchMatches[next].pageIndex);
  };

  const createPageAnchor = () => {
    if (!meta.pdfHash || !doc || readOnly) return;
    onCreateAnchor({
      anchorId: `paper-${crypto.randomUUID()}`,
      label: `定位到论文第 ${currentPage + 1} 页`,
      kind: "page",
      pageIndex: currentPage,
      pdfHash: meta.pdfHash,
      rects: [],
    });
  };

  const handleTextSelection = (pageIndex: number) => {
    if (regionMode || regionDraft) return;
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
      left: Math.max(8, Math.min(window.innerWidth - 220, bounds.left)),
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

  const startRegion = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!regionMode || readOnly || event.button !== 0) return;
    const target = event.target as HTMLElement;
    const page = target.closest<HTMLElement>(".pdf-page");
    if (!page) return;
    const pageIndex = Number(page.dataset.pageIndex);
    if (!Number.isInteger(pageIndex)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setSelectionPopup(null);
    setRegionDraft({ pageIndex, startX: event.clientX, startY: event.clientY, currentX: event.clientX, currentY: event.clientY });
  };

  const moveRegion = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!regionDraft) return;
    event.preventDefault();
    setRegionDraft({ ...regionDraft, currentX: event.clientX, currentY: event.clientY });
  };

  const finishRegion = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!regionDraft) return;
    event.preventDefault();
    const pageElement = pageElementsRef.current.get(regionDraft.pageIndex);
    const rendered = pageViewportsRef.current.get(regionDraft.pageIndex);
    const rect = pageElement && rendered ? clientRectToPdfRect({
      left: Math.min(regionDraft.startX, event.clientX),
      top: Math.min(regionDraft.startY, event.clientY),
      right: Math.max(regionDraft.startX, event.clientX),
      bottom: Math.max(regionDraft.startY, event.clientY),
    }, pageElement.getBoundingClientRect(), rendered.viewport) : null;
    if (rect) {
      onCreateAnchor({
        anchorId: `paper-${crypto.randomUUID()}`,
        label: `定位到论文第 ${regionDraft.pageIndex + 1} 页 · 区域`,
        kind: "region",
        pageIndex: regionDraft.pageIndex,
        pdfHash: meta.pdfHash,
        rects: [rect],
      });
    } else {
      onToastRef.current("请在 PDF 页面内拖选一个有效区域", "info");
    }
    setRegionDraft(null);
    setRegionMode(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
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
        {readOnly && <span>此文档为只读，无法添加 PDF。</span>}
        <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" hidden onChange={(event) => void uploadFile(event.target.files?.[0])} />
      </div>
    );
  }

  return (
    <section className="pdf-viewer" data-tools-open={toolsOpen} aria-label="论文 PDF 阅读器" onPointerDown={onBeforeInteract}>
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
        <div className="pdf-toolbar-group pdf-primary-tools" role="group" aria-label="阅读辅助">
          <button type="button" className={searchOpen ? "active" : ""} onClick={() => setSearchOpen((value) => !value)} disabled={!doc} title="全文搜索" aria-label="全文搜索" aria-expanded={searchOpen}><Search /></button>
          <button type="button" className="pdf-more-toggle" onClick={() => setToolsOpen((value) => !value)} title={toolsOpen ? "收起更多工具" : "更多 PDF 工具"} aria-label={toolsOpen ? "收起更多工具" : "更多 PDF 工具"} aria-expanded={toolsOpen} aria-controls={secondaryToolsId}><MoreHorizontal /><span>更多</span></button>
        </div>
        <div id={secondaryToolsId} className="pdf-toolbar-group pdf-toolbar-secondary" role="group" aria-label="更多 PDF 工具">
          <button type="button" className={thumbnailsOpen ? "active" : ""} onClick={() => setThumbnailsOpen((value) => !value)} disabled={!doc} title="缩略图导航" aria-label="缩略图导航" aria-expanded={thumbnailsOpen} aria-pressed={thumbnailsOpen}><Square /><span>缩略图</span></button>
          <button type="button" onClick={changeRotation} disabled={!doc} title="顺时针旋转" aria-label="顺时针旋转"><RotateCw /><span>旋转</span></button>
          <button type="button" className={viewMode === "single" ? "active" : ""} onClick={() => setViewMode((value) => value === "continuous" ? "single" : "continuous")} disabled={!doc} title={viewMode === "continuous" ? "切换单页模式" : "切换连续滚动"} aria-label={viewMode === "continuous" ? "切换单页模式" : "切换连续滚动"} aria-pressed={viewMode === "single"}>
            {viewMode === "continuous" ? "连续" : "单页"}
          </button>
          {!readOnly && <button type="button" onClick={createPageAnchor} disabled={!doc || !meta.pdfHash} title="将当前页作为定位按钮插入笔记" aria-label="将当前页作为定位按钮插入笔记"><MapPin /><span>页引用</span></button>}
          {!readOnly && <button type="button" className={regionMode ? "active" : ""} onClick={() => { setRegionMode((value) => !value); setSelectionPopup(null); }} disabled={!doc || !meta.pdfHash} title="在 PDF 上拖选区域并插入笔记" aria-label="在 PDF 上拖选区域并插入笔记" aria-pressed={regionMode}><Scan /><span>区域引用</span></button>}
          {!readOnly && <button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploading} title="替换 PDF" aria-label="替换 PDF">{uploading ? <Loader2 className="animate-spin" /> : <Upload />}<span>替换 PDF</span></button>}
        </div>
      </div>
      {pageError && <div className="pdf-page-feedback" role="alert">{pageError}</div>}

      {searchOpen && (
        <div ref={searchBarRef} className="pdf-search-bar">
          <Search />
          <input
            autoFocus
            value={searchQuery}
            placeholder="搜索 PDF 全文"
            aria-label="搜索 PDF 全文"
            onChange={(event) => changeSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                if (event.shiftKey) stepSearch(-1);
                else if (searchMatches.length) stepSearch(1);
                else void runSearch();
              }
            }}
          />
          <button type="button" onClick={() => void runSearch()} disabled={searching} aria-label={searching ? "正在搜索 PDF" : "执行 PDF 搜索"}>{searching ? "搜索中" : "搜索"}</button>
          <span className="pdf-search-status" role="status">{searching ? "正在逐页搜索…" : searchError || (searchMatches.length ? `第 ${searchIndex + 1}/${searchMatches.length} 个命中页 · 共 ${searchMatches.reduce((total, match) => total + match.count, 0)} 处` : searchQuery.trim() ? "无结果" : "输入文字后按 Enter 搜索")}</span>
          <button type="button" onClick={() => stepSearch(-1)} disabled={!searchMatches.length} title="上一处命中" aria-label="上一处命中"><ChevronLeft /></button>
          <button type="button" onClick={() => stepSearch(1)} disabled={!searchMatches.length} title="下一处命中" aria-label="下一处命中"><ChevronRight /></button>
          <button type="button" onClick={() => { changeSearchQuery(""); setSearchOpen(false); }} title="关闭搜索" aria-label="关闭搜索"><X /></button>
        </div>
      )}

      {loading && (
        <div className="pdf-loading" role="status">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span>正在加载 PDF{loadProgress.total ? ` · ${Math.round(loadProgress.loaded / loadProgress.total * 100)}%` : ""}</span>
        </div>
      )}
      {error && <div className="pdf-error" role="alert"><AlertCircle className="w-4 h-4" /><span>PDF 加载失败：{error}</span><button type="button" onClick={retry}>重试加载</button><a href={resolveAssetUrl(meta.pdfUrl)} target="_blank" rel="noopener noreferrer">打开原始 PDF</a></div>}

      <div className="pdf-body">
        {thumbnailsOpen && doc && (
          <aside className="pdf-thumbnails" aria-label="PDF 缩略图">
            {Array.from({ length: pageCount }, (_, index) => (
              <PdfThumbnail key={index} doc={doc} pageNumber={index + 1} active={index === currentPage} onSelect={() => goToPage(index)} />
            ))}
          </aside>
        )}
        <div
          ref={scrollerRef}
          className={`pdf-scroller ${viewMode}${regionMode ? " region-mode" : ""}`}
          onScroll={onScroll}
          onPointerDown={startRegion}
          onPointerMove={moveRegion}
          onPointerUp={finishRegion}
          onPointerCancel={() => setRegionDraft(null)}
        >
          {doc && Array.from({ length: viewMode === "single" ? 1 : pageCount }, (_, offset) => {
            const pageIndex = viewMode === "single" ? currentPage : offset;
            return (
              <PdfPageView
                key={`${pageIndex}-${viewMode}`}
                doc={doc}
                pageNumber={pageIndex + 1}
                scale={scale}
                rotation={rotation}
                visible={viewMode === "single" || visiblePages.has(pageIndex)}
                searchQuery={searchQuery}
                highlight={highlight?.pageIndex === pageIndex ? highlight : null}
                registerPage={registerPage}
                onRendered={onRendered}
                onRelease={onPageReleased}
                onSelectText={() => handleTextSelection(pageIndex)}
              />
            );
          })}
        </div>
      </div>
      <input ref={fileInputRef} type="file" accept="application/pdf,.pdf" hidden onChange={(event) => void uploadFile(event.target.files?.[0])} />
      {selectionPopup && (
        <div className="pdf-selection-toolbar" style={{ left: selectionPopup.left, top: selectionPopup.top }} onPointerDown={(event) => event.preventDefault()}>
          {!readOnly && <button type="button" onClick={() => { onCreateAnchor(selectionPopup.anchor); setSelectionPopup(null); }}>添加到笔记</button>}
          <button type="button" onClick={() => void copySelection()}><Copy />复制原文</button>
        </div>
      )}
      {regionDraft && (
        <div className="pdf-region-draft" style={{
          left: Math.min(regionDraft.startX, regionDraft.currentX),
          top: Math.min(regionDraft.startY, regionDraft.currentY),
          width: Math.abs(regionDraft.currentX - regionDraft.startX),
          height: Math.abs(regionDraft.currentY - regionDraft.startY),
        }} />
      )}
    </section>
  );
});

export default PdfViewer;
