import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Maximize,
  Maximize2,
  Minimize,
  PanelLeft,
  RotateCw,
  Search,
  Square,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PageViewport } from "pdfjs-dist";
import type { PaperRefAnchor } from "@shared/paper-format";
import PdfPageView from "../PdfPageView";
import PdfThumbnail from "../PdfThumbnail";
import { anchorScrollTop, pdfRectToOverlay } from "../pdfCoordinates";
import usePdfDocument from "../shared/usePdfDocument";
import {
  PAPER_READER_NAVIGATE_EVENT,
  paperAnchorHash,
  paperAnchorIdFromHash,
  type PaperReaderNavigateDetail,
} from "./PaperAnchorNavigator";
import type { PaperReaderManifest } from "./paperManifest";
import { readPaperReaderState, updatePaperReaderState, type PaperReaderScaleMode } from "./paperReaderState";
import { setPaperMobilePanel } from "./paperWorkspace";
import "../pdf-viewer.css";
import "./paper-reader.css";

interface SearchPageMatch {
  pageIndex: number;
  count: number;
}

type ScaleMode = PaperReaderScaleMode;

interface PaperReaderAppProps {
  manifest: PaperReaderManifest;
  mountElement: HTMLElement;
}

interface AnchorMessage {
  type: "status" | "error";
  text: string;
}

export default function PaperReaderApp({ manifest, mountElement }: PaperReaderAppProps) {
  const { doc, loading, loadProgress, error, retry } = usePdfDocument({ url: manifest.pdfUrl });
  const anchorById = useMemo(() => new Map(manifest.anchors.map((anchor) => [anchor.anchorId, anchor])), [manifest.anchors]);
  const anchorConflicts = useMemo(() => new Set(manifest.anchorConflicts), [manifest.anchorConflicts]);
  const pageCount = doc?.numPages || 0;
  const [initialState] = useState(() => {
    try {
      return readPaperReaderState(window.localStorage, manifest.paperId, manifest.pdfHash);
    } catch {
      return readPaperReaderState(null, manifest.paperId, manifest.pdfHash);
    }
  });
  const [currentPage, setCurrentPage] = useState(initialState.pageIndex);
  const [pageDraft, setPageDraft] = useState(String(initialState.pageIndex + 1));
  const [scale, setScale] = useState(initialState.scale);
  const [scaleMode, setScaleMode] = useState<ScaleMode>(initialState.scaleMode);
  const [rotation, setRotation] = useState(0);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set([0, 1]));
  const [thumbnailsOpen, setThumbnailsOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenFallback, setFullscreenFallback] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchMatches, setSearchMatches] = useState<SearchPageMatch[]>([]);
  const [searchIndex, setSearchIndex] = useState(-1);
  const [searchError, setSearchError] = useState("");
  const [highlight, setHighlight] = useState<{ pageIndex: number; rects: PaperRefAnchor["rects"]; nonce: number } | null>(null);
  const [activeAnchorId, setActiveAnchorId] = useState("");
  const [anchorMessage, setAnchorMessage] = useState<AnchorMessage | null>(null);

  const viewerRef = useRef<HTMLElement | null>(null);
  const fullscreenFallbackRef = useRef(false);
  const bodyOverflowRef = useRef("");
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const pinchRef = useRef<{ distance: number; scale: number } | null>(null);
  const pageElementsRef = useRef(new Map<number, HTMLDivElement>());
  const pageViewportsRef = useRef(new Map<number, { viewport: PageViewport; scale: number; rotation: number }>());
  const renderWaitersRef = useRef(new Map<number, Array<() => void>>());
  const pendingScrollRef = useRef<{ pageIndex: number; scale: number; rotation: number } | null>(null);
  const pendingAnchorRef = useRef<{ anchor: PaperRefAnchor; updateUrl: boolean } | null>(null);
  const anchorGenerationRef = useRef(0);
  const highlightTimerRef = useRef<number | null>(null);
  const fitRequestRef = useRef(0);
  const searchGenerationRef = useRef(0);
  const latestRef = useRef({ currentPage, pageCount, scale, scaleMode, rotation });
  latestRef.current = { currentPage, pageCount, scale, scaleMode, rotation };

  useEffect(() => setPageDraft(String(currentPage + 1)), [currentPage]);

  useEffect(() => {
    try {
      updatePaperReaderState(window.localStorage, manifest.paperId, manifest.pdfHash, { pageIndex: currentPage, scale, scaleMode });
    } catch {
      return;
    }
  }, [currentPage, manifest.paperId, manifest.pdfHash, scale, scaleMode]);

  useEffect(() => {
    const target = doc ? Math.max(0, Math.min(initialState.pageIndex, doc.numPages - 1)) : initialState.pageIndex;
    latestRef.current.currentPage = target;
    setCurrentPage(target);
    setVisiblePages(new Set(Array.from({ length: Math.min(5, Math.max(1, pageCount)) }, (_, offset) => (
      Math.max(0, Math.min(Math.max(0, pageCount - 1), target + offset - 2))
    ))));
    pendingScrollRef.current = doc ? { pageIndex: target, scale: latestRef.current.scale, rotation: latestRef.current.rotation } : null;
    setSearchMatches([]);
    setSearchIndex(-1);
    setSearchError("");
    setHighlight(null);
    pageViewportsRef.current.clear();
    renderWaitersRef.current.forEach((waiters) => waiters.forEach((resolve) => resolve()));
    renderWaitersRef.current.clear();
  }, [doc]);

  const registerPage = useCallback((pageIndex: number, element: HTMLDivElement | null) => {
    if (element) pageElementsRef.current.set(pageIndex, element);
    else pageElementsRef.current.delete(pageIndex);
  }, []);

  const scrollToPage = useCallback((pageIndex: number) => {
    const scroller = scrollerRef.current;
    const element = pageElementsRef.current.get(pageIndex);
    if (!scroller || !element) return;
    scroller.scrollTop = Math.max(0, element.offsetTop - 16);
  }, []);

  const goToPage = useCallback((pageIndex: number) => {
    const latest = latestRef.current;
    if (latest.pageCount <= 0) return;
    const target = Math.max(0, Math.min(pageIndex, latest.pageCount - 1));
    latestRef.current.currentPage = target;
    setCurrentPage(target);
    setVisiblePages(new Set(Array.from({ length: Math.min(5, latest.pageCount) }, (_, offset) => (
      Math.max(0, Math.min(latest.pageCount - 1, target + offset - 2))
    ))));
    pendingScrollRef.current = { pageIndex: target, scale: latest.scale, rotation: latest.rotation };
    requestAnimationFrame(() => scrollToPage(target));
  }, [scrollToPage]);

  const onRendered = useCallback((pageIndex: number, viewport: PageViewport) => {
    pageViewportsRef.current.set(pageIndex, { viewport, scale: latestRef.current.scale, rotation: latestRef.current.rotation });
    const waiters = renderWaitersRef.current.get(pageIndex) || [];
    renderWaitersRef.current.delete(pageIndex);
    waiters.forEach((resolve) => resolve());
    const pending = pendingScrollRef.current;
    if (!pending || pending.pageIndex !== pageIndex || pending.scale !== latestRef.current.scale || pending.rotation !== latestRef.current.rotation) return;
    requestAnimationFrame(() => {
      if (pendingScrollRef.current !== pending) return;
      scrollToPage(pageIndex);
      pendingScrollRef.current = null;
    });
  }, [scrollToPage]);

  const waitForPage = useCallback((pageIndex: number) => {
    const rendered = pageViewportsRef.current.get(pageIndex);
    if (rendered?.scale === latestRef.current.scale && rendered.rotation === latestRef.current.rotation && pageElementsRef.current.has(pageIndex)) {
      return Promise.resolve();
    }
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
          if (entry.isIntersecting || pendingScrollRef.current?.pageIndex === pageIndex) next.add(pageIndex);
          else next.delete(pageIndex);
        }
        return next;
      });
    }, { root, rootMargin: "80% 0px", threshold: 0 });
    pageElementsRef.current.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [doc, pageCount, scale, rotation]);

  const onScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    const latest = latestRef.current;
    if (!scroller || pendingScrollRef.current || latest.pageCount <= 0) return;
    const marker = scroller.scrollTop + 24;
    let pageIndex = latest.currentPage;
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
      pageIndex = latest.pageCount - 1;
    } else {
      for (let index = 0; index < latest.pageCount; index++) {
        const element = pageElementsRef.current.get(index);
        if (element && marker < element.offsetTop + element.offsetHeight) {
          pageIndex = index;
          break;
        }
      }
    }
    if (pageIndex !== latest.currentPage) {
      latestRef.current.currentPage = pageIndex;
      setCurrentPage(pageIndex);
      setVisiblePages(new Set(Array.from({ length: Math.min(5, latest.pageCount) }, (_, offset) => (
        Math.max(0, Math.min(latest.pageCount - 1, pageIndex + offset - 2))
      ))));
    }
  }, []);

  const calculateFit = useCallback(async (mode: "width" | "page") => {
    const scroller = scrollerRef.current;
    if (!doc || !scroller) return;
    const request = ++fitRequestRef.current;
    latestRef.current.scaleMode = mode;
    setScaleMode(mode);
    const page = await doc.getPage(latestRef.current.currentPage + 1);
    if (request !== fitRequestRef.current) return;
    const viewport = page.getViewport({ scale: 1, rotation: latestRef.current.rotation });
    const widthScale = Math.max(0.25, (scroller.clientWidth - 48) / viewport.width);
    const nextScale = Math.min(5, mode === "width"
      ? widthScale
      : Math.max(0.25, Math.min(widthScale, (scroller.clientHeight - 48) / viewport.height)));
    if (Math.abs(nextScale - latestRef.current.scale) < 0.0001) return;
    pendingScrollRef.current = { pageIndex: latestRef.current.currentPage, scale: nextScale, rotation: latestRef.current.rotation };
    latestRef.current.scale = nextScale;
    setScale(nextScale);
    requestAnimationFrame(() => scrollToPage(latestRef.current.currentPage));
  }, [doc, scrollToPage]);

  useEffect(() => {
    const mode = latestRef.current.scaleMode;
    if (!doc || mode === "custom") return;
    const frame = requestAnimationFrame(() => void calculateFit(mode));
    return () => cancelAnimationFrame(frame);
  }, [doc, calculateFit]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !doc) return;
    const observer = new ResizeObserver(() => {
      if (latestRef.current.scaleMode !== "custom") void calculateFit(latestRef.current.scaleMode);
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [doc, calculateFit]);

  const changeScale = useCallback((next: number) => {
    const value = Math.max(0.25, Math.min(5, next));
    fitRequestRef.current++;
    latestRef.current.scaleMode = "custom";
    latestRef.current.scale = value;
    setScaleMode("custom");
    pendingScrollRef.current = { pageIndex: latestRef.current.currentPage, scale: value, rotation: latestRef.current.rotation };
    setScale(value);
  }, []);

  const changeRotation = useCallback(() => {
    const latest = latestRef.current;
    const nextRotation = (latest.rotation + 90) % 360;
    fitRequestRef.current++;
    latest.rotation = nextRotation;
    pendingScrollRef.current = { pageIndex: latest.currentPage, scale: latest.scale, rotation: nextRotation };
    setRotation(nextRotation);
  }, []);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const distance = (touches: TouchList) => Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY,
    );
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      pinchRef.current = { distance: distance(event.touches), scale: latestRef.current.scale };
    };
    const onTouchMove = (event: TouchEvent) => {
      const pinch = pinchRef.current;
      if (!pinch || event.touches.length !== 2 || pinch.distance <= 0) return;
      event.preventDefault();
      changeScale(pinch.scale * distance(event.touches) / pinch.distance);
    };
    const onTouchEnd = () => {
      pinchRef.current = null;
    };
    scroller.addEventListener("touchstart", onTouchStart, { passive: true });
    scroller.addEventListener("touchmove", onTouchMove, { passive: false });
    scroller.addEventListener("touchend", onTouchEnd);
    scroller.addEventListener("touchcancel", onTouchEnd);
    return () => {
      scroller.removeEventListener("touchstart", onTouchStart);
      scroller.removeEventListener("touchmove", onTouchMove);
      scroller.removeEventListener("touchend", onTouchEnd);
      scroller.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [changeScale, doc]);

  const setFallbackFullscreen = useCallback((active: boolean) => {
    if (fullscreenFallbackRef.current === active) return;
    fullscreenFallbackRef.current = active;
    setFullscreenFallback(active);
    setFullscreen(active);
    if (active) {
      bodyOverflowRef.current = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = bodyOverflowRef.current;
    }
  }, []);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!fullscreenFallbackRef.current) setFullscreen(document.fullscreenElement === viewerRef.current);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && fullscreenFallbackRef.current) setFallbackFullscreen(false);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("keydown", onKeyDown);
      if (fullscreenFallbackRef.current) document.body.style.overflow = bodyOverflowRef.current;
    };
  }, [setFallbackFullscreen]);

  const toggleFullscreen = async () => {
    if (fullscreenFallbackRef.current) {
      setFallbackFullscreen(false);
      return;
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (viewerRef.current?.requestFullscreen) await viewerRef.current.requestFullscreen();
      else setFallbackFullscreen(true);
    } catch {
      setFallbackFullscreen(true);
      setAnchorMessage({ type: "status", text: "浏览器未允许原生全屏，已切换为沉浸式全屏阅读。" });
    }
  };

  useEffect(() => () => {
    searchGenerationRef.current++;
    anchorGenerationRef.current++;
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    renderWaitersRef.current.forEach((waiters) => waiters.forEach((resolve) => resolve()));
    renderWaitersRef.current.clear();
  }, []);

  const runSearch = async () => {
    const query = searchQuery.trim().toLocaleLowerCase();
    const generation = ++searchGenerationRef.current;
    if (!doc || !query) {
      setSearchMatches([]);
      setSearchIndex(-1);
      return;
    }
    setSearching(true);
    setSearchError("");
    try {
      const matches: SearchPageMatch[] = [];
      for (let index = 0; index < doc.numPages; index++) {
        const page = await doc.getPage(index + 1);
        const text = await page.getTextContent();
        if (generation !== searchGenerationRef.current) return;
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
      if (generation !== searchGenerationRef.current) return;
      setSearchMatches(matches);
      setSearchIndex(matches.length ? 0 : -1);
      if (matches[0]) goToPage(matches[0].pageIndex);
    } catch (searchFailure) {
      if (generation === searchGenerationRef.current) {
        setSearchError((searchFailure as Error).message || "搜索失败");
      }
    } finally {
      if (generation === searchGenerationRef.current) setSearching(false);
    }
  };

  const changeSearchQuery = (value: string) => {
    searchGenerationRef.current++;
    setSearching(false);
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

  const navigateToAnchor = useCallback(async (anchorId: string, updateUrl: boolean) => {
    const generation = ++anchorGenerationRef.current;
    const workspace = mountElement.closest(".paper-workspace");
    if (workspace) setPaperMobilePanel(workspace, "pdf");
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    setHighlight(null);
    const anchor = anchorById.get(anchorId);
    if (!anchor) {
      pendingAnchorRef.current = null;
      setActiveAnchorId("");
      setAnchorMessage({ type: "error", text: "未找到该论文引用，Anchor 可能已删除或来自其他文章。" });
      return false;
    }
    if (anchor.pdfHash !== manifest.pdfHash) {
      pendingAnchorRef.current = null;
      setActiveAnchorId("");
      setAnchorMessage({ type: "error", text: "该引用属于旧版 PDF，版本哈希不一致，已阻止定位。" });
      return false;
    }
    if (doc && (anchor.pageIndex < 0 || anchor.pageIndex >= doc.numPages)) {
      pendingAnchorRef.current = null;
      setActiveAnchorId("");
      setAnchorMessage({ type: "error", text: `引用目标页不存在（第 ${anchor.pageIndex + 1} 页），未执行定位。` });
      return false;
    }

    setActiveAnchorId(anchorId);
    if (updateUrl) window.history.replaceState(null, "", paperAnchorHash(anchorId));
    if (!doc) {
      pendingAnchorRef.current = { anchor, updateUrl: false };
      setAnchorMessage({ type: "status", text: `PDF 加载完成后将定位到第 ${anchor.pageIndex + 1} 页。` });
      return false;
    }

    pendingAnchorRef.current = null;
    setAnchorMessage({ type: "status", text: `正在定位到第 ${anchor.pageIndex + 1} 页…` });
    goToPage(anchor.pageIndex);
    try {
      const deadline = Date.now() + 10000;
      let pageElement: HTMLDivElement | undefined;
      let rendered: { viewport: PageViewport; scale: number; rotation: number } | undefined;
      let scroller: HTMLDivElement | null = null;
      while (Date.now() < deadline) {
        await waitForPage(anchor.pageIndex);
        if (generation !== anchorGenerationRef.current) return false;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (generation !== anchorGenerationRef.current) return false;
        pageElement = pageElementsRef.current.get(anchor.pageIndex);
        rendered = pageViewportsRef.current.get(anchor.pageIndex);
        scroller = scrollerRef.current;
        if (pageElement && rendered?.scale === latestRef.current.scale && rendered.rotation === latestRef.current.rotation && scroller) break;
      }
      if (!pageElement || !rendered || rendered.scale !== latestRef.current.scale || rendered.rotation !== latestRef.current.rotation || !scroller) {
        throw new Error("目标页渲染超时或视口已变化");
      }
      pendingScrollRef.current = null;
      const overlay = anchor.rects[0] ? pdfRectToOverlay(anchor.rects[0], rendered.viewport) : null;
      const targetTop = anchorScrollTop({
        pageTop: pageElement.offsetTop,
        pageHeight: pageElement.offsetHeight,
        overlay,
        viewportHeight: scroller.clientHeight,
      });
      scroller.scrollTop = overlay ? targetTop : Math.max(0, targetTop - 16);
      setHighlight({ pageIndex: anchor.pageIndex, rects: anchor.rects, nonce: generation });
      if (anchor.rects.length) {
        highlightTimerRef.current = window.setTimeout(() => {
          if (generation === anchorGenerationRef.current) setHighlight(null);
        }, 1900);
      }
      setAnchorMessage(anchorConflicts.has(anchorId)
        ? { type: "status", text: "该 Anchor ID 存在冲突，已按正文中首次出现的引用定位。" }
        : null);
      return true;
    } catch (navigationError) {
      if (generation !== anchorGenerationRef.current) return false;
      setAnchorMessage({ type: "error", text: `定位失败：${(navigationError as Error).message}，请重试。` });
      return false;
    }
  }, [anchorById, anchorConflicts, doc, goToPage, manifest.pdfHash, mountElement, waitForPage]);

  const navigateToAnchorRef = useRef(navigateToAnchor);
  navigateToAnchorRef.current = navigateToAnchor;

  useEffect(() => {
    const pending = pendingAnchorRef.current;
    if (!doc || !pending) return;
    void navigateToAnchorRef.current(pending.anchor.anchorId, pending.updateUrl);
  }, [doc]);

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<PaperReaderNavigateDetail>).detail;
      if (!detail?.anchorId) return;
      void navigateToAnchorRef.current(detail.anchorId, detail.updateUrl);
    };
    const onHashChange = () => {
      const anchorId = paperAnchorIdFromHash(window.location.hash);
      if (anchorId) void navigateToAnchorRef.current(anchorId, false);
    };
    mountElement.addEventListener(PAPER_READER_NAVIGATE_EVENT, onNavigate);
    window.addEventListener("hashchange", onHashChange);
    onHashChange();
    return () => {
      mountElement.removeEventListener(PAPER_READER_NAVIGATE_EVENT, onNavigate);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [mountElement]);

  useEffect(() => {
    const workspace = mountElement.closest(".paper-workspace");
    if (!workspace) return;
    workspace.querySelectorAll(".paper-ref[data-paper-anchor]").forEach((element) => {
      const selected = element.getAttribute("data-paper-anchor") === activeAnchorId;
      element.classList.toggle("active", selected);
      if (selected) element.setAttribute("aria-current", "location");
      else element.removeAttribute("aria-current");
    });
  }, [activeAnchorId, mountElement]);

  return (
    <section ref={viewerRef} className={`pdf-viewer paper-reader-app${fullscreenFallback ? " paper-reader-expanded" : ""}`} aria-label="论文 PDF 阅读器">
      <div className="pdf-toolbar">
        <button type="button" className={thumbnailsOpen ? "active" : ""} onClick={() => setThumbnailsOpen((value) => !value)} disabled={!doc} title="缩略图导航" aria-label="缩略图导航" aria-expanded={thumbnailsOpen}><PanelLeft /></button>
        <button type="button" onClick={() => goToPage(currentPage - 1)} disabled={!doc || currentPage <= 0} title="上一页" aria-label="上一页"><ChevronLeft /></button>
        <div className="pdf-page-input">
          <input
            aria-label="PDF 页码"
            value={pageDraft}
            inputMode="numeric"
            disabled={!doc}
            onChange={(event) => setPageDraft(event.target.value.replace(/\D/g, ""))}
            onKeyDown={(event) => {
              if (event.key === "Enter") goToPage(Number(pageDraft) - 1);
            }}
            onBlur={() => setPageDraft(String(currentPage + 1))}
          />
          <span>/ {pageCount || "–"}</span>
        </div>
        <button type="button" onClick={() => goToPage(currentPage + 1)} disabled={!doc || currentPage >= pageCount - 1} title="下一页" aria-label="下一页"><ChevronRight /></button>
        <span className="pdf-toolbar-separator" />
        <button type="button" onClick={() => changeScale(scale - 0.1)} disabled={!doc} title="缩小" aria-label="缩小"><ZoomOut /></button>
        <span className="pdf-zoom-label">{Math.round(scale * 100)}%</span>
        <button type="button" onClick={() => changeScale(scale + 0.1)} disabled={!doc} title="放大" aria-label="放大"><ZoomIn /></button>
        <button type="button" className={scaleMode === "width" ? "active" : ""} onClick={() => void calculateFit("width")} disabled={!doc} title="适应宽度"><Maximize2 /></button>
        <button type="button" className={scaleMode === "page" ? "active" : ""} onClick={() => void calculateFit("page")} disabled={!doc} title="适应页面"><Square /></button>
        <button type="button" onClick={changeRotation} disabled={!doc} title="顺时针旋转" aria-label="顺时针旋转"><RotateCw /></button>
        <button type="button" className={searchOpen ? "active" : ""} onClick={() => setSearchOpen((value) => !value)} disabled={!doc} title="全文搜索"><Search /></button>
        <a className="pdf-download" href={manifest.pdfUrl} download={`${manifest.paperId}.pdf`} title="下载原始 PDF" aria-label="下载原始 PDF"><Download /></a>
        <button type="button" onClick={() => void toggleFullscreen()} disabled={!doc} title={fullscreen ? "退出全屏" : "全屏阅读"} aria-label={fullscreen ? "退出全屏" : "全屏阅读"}>{fullscreen ? <Minimize /> : <Maximize />}</button>
      </div>

      {searchOpen && (
        <div className="pdf-search-bar">
          <Search />
          <input
            autoFocus
            value={searchQuery}
            placeholder="搜索 PDF 全文"
            aria-label="搜索 PDF 全文"
            onChange={(event) => changeSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              if (event.shiftKey) stepSearch(-1);
              else if (searchMatches.length) stepSearch(1);
              else void runSearch();
            }}
          />
          <button type="button" onClick={() => void runSearch()} disabled={searching}>{searching ? "搜索中" : "搜索"}</button>
          <span role="status">{searchError || (searchMatches.length ? `${searchIndex + 1}/${searchMatches.length} 页命中` : "无结果")}</span>
          <button type="button" onClick={() => stepSearch(-1)} disabled={!searchMatches.length} title="上一处命中"><ChevronLeft /></button>
          <button type="button" onClick={() => stepSearch(1)} disabled={!searchMatches.length} title="下一处命中"><ChevronRight /></button>
          <button type="button" onClick={() => { changeSearchQuery(""); setSearchOpen(false); }} title="关闭搜索"><X /></button>
        </div>
      )}

      {loading && (
        <div className="pdf-loading" role="status">
          <Loader2 className="animate-spin" />
          <span>正在加载 PDF{loadProgress.total ? ` · ${Math.round(loadProgress.loaded / loadProgress.total * 100)}%` : ""}</span>
        </div>
      )}
      {error && (
        <div className="pdf-error" role="alert">
          <AlertCircle />
          <span>PDF 加载失败：{error}</span>
          <button type="button" onClick={retry}>重试加载</button>
          <a href={manifest.pdfUrl} target="_blank" rel="noopener noreferrer">打开原始 PDF</a>
        </div>
      )}
      {doc && manifest.pageCount !== null && manifest.pageCount !== doc.numPages && (
        <div className="paper-reader-version-note" role="status">发布清单页数与实际 PDF 不一致，已按实际文档显示 {doc.numPages} 页。</div>
      )}
      {anchorMessage && (
        <div
          className={`paper-reader-anchor-message ${anchorMessage.type}`}
          role={anchorMessage.type === "error" ? "alert" : "status"}
        >
          {anchorMessage.text}
        </div>
      )}

      <div className="pdf-body">
        {thumbnailsOpen && doc && (
          <aside className="pdf-thumbnails" aria-label="PDF 缩略图">
            {Array.from({ length: pageCount }, (_, pageIndex) => (
              <PdfThumbnail key={pageIndex} doc={doc} pageNumber={pageIndex + 1} active={pageIndex === currentPage} onSelect={() => goToPage(pageIndex)} />
            ))}
          </aside>
        )}
        <div ref={scrollerRef} className="pdf-scroller continuous" onScroll={onScroll}>
          {doc && Array.from({ length: pageCount }, (_, pageIndex) => (
            <PdfPageView
              key={pageIndex}
              doc={doc}
              pageNumber={pageIndex + 1}
              scale={scale}
              rotation={rotation}
              visible={visiblePages.has(pageIndex)}
              searchQuery={searchQuery}
              highlight={highlight?.pageIndex === pageIndex ? highlight : null}
              registerPage={registerPage}
              onRendered={onRendered}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
