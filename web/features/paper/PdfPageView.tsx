import { useEffect, useRef, useState } from "react";
import { TextLayer, type PageViewport, type PDFDocumentProxy } from "pdfjs-dist";
import type { PaperRect } from "@shared/paper-format";
import { pdfRectToOverlay } from "./pdfCoordinates";

interface PdfPageViewProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
  visible: boolean;
  searchQuery: string;
  highlight: { rects: PaperRect[]; nonce: number } | null;
  registerPage: (pageIndex: number, element: HTMLDivElement | null) => void;
  onRendered: (pageIndex: number, viewport: PageViewport) => void;
  onSelectText: () => void;
}

export default function PdfPageView({
  doc,
  pageNumber,
  scale,
  rotation,
  visible,
  searchQuery,
  highlight,
  registerPage,
  onRendered,
  onSelectText,
}: PdfPageViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [textLayerVersion, setTextLayerVersion] = useState(0);
  const [renderError, setRenderError] = useState("");

  useEffect(() => {
    const host = hostRef.current;
    registerPage(pageNumber - 1, host);
    return () => registerPage(pageNumber - 1, null);
  }, [pageNumber, registerPage]);

  useEffect(() => {
    if (!visible) {
      setViewport(null);
      return;
    }
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;
    let textLayer: TextLayer | null = null;
    setRenderError("");

    const render = async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled || !canvasRef.current || !textRef.current) return;
        const nextViewport = page.getViewport({ scale, rotation });
        setViewport(nextViewport);
        const canvas = canvasRef.current;
        const outputScale = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(nextViewport.width * outputScale);
        canvas.height = Math.floor(nextViewport.height * outputScale);
        canvas.style.width = `${Math.floor(nextViewport.width)}px`;
        canvas.style.height = `${Math.floor(nextViewport.height)}px`;
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("浏览器无法创建 PDF 画布");
        const task = page.render({
          canvasContext: context,
          viewport: nextViewport,
          ...(outputScale !== 1 ? { transform: [outputScale, 0, 0, outputScale, 0, 0] } : {}),
        });
        renderTask = task;
        await task.promise;
        if (cancelled) return;

        const container = textRef.current;
        container.replaceChildren();
        container.style.setProperty("--scale-factor", String(nextViewport.scale));
        textLayer = new TextLayer({
          textContentSource: await page.getTextContent(),
          container,
          viewport: nextViewport,
        });
        await textLayer.render();
        if (!cancelled) {
          setTextLayerVersion((version) => version + 1);
          onRendered(pageNumber - 1, nextViewport);
        }
      } catch (error) {
        if (!cancelled && (error as Error)?.name !== "RenderingCancelledException") {
          setRenderError((error as Error).message || "页面渲染失败");
        }
      }
    };
    void render();
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [doc, pageNumber, scale, rotation, visible, onRendered]);

  useEffect(() => {
    const container = textRef.current;
    if (!container) return;
    const query = searchQuery.trim().toLocaleLowerCase();
    for (const span of Array.from(container.querySelectorAll("span"))) {
      const hit = query.length > 0 && (span.textContent || "").toLocaleLowerCase().includes(query);
      span.classList.toggle("pdf-search-hit", hit);
    }
  }, [searchQuery, viewport, textLayerVersion]);

  const highlights = viewport && highlight
    ? highlight.rects.map((rect) => pdfRectToOverlay(rect, viewport))
    : [];

  return (
    <div
      ref={hostRef}
      className="pdf-page"
      data-page-index={pageNumber - 1}
      style={{
        width: viewport ? `${viewport.width}px` : `${612 * scale}px`,
        height: viewport ? `${viewport.height}px` : `${792 * scale}px`,
      }}
      onMouseUp={onSelectText}
    >
      <canvas ref={canvasRef} className="pdf-page-canvas" />
      <div ref={textRef} className="textLayer" />
      {highlights.map((rect, index) => (
        <div
          key={`${highlight?.nonce}-${index}`}
          className="pdf-anchor-highlight"
          style={{
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
          }}
        />
      ))}
      {renderError && <div className="pdf-page-error">{renderError}</div>}
      <span className="pdf-page-number">{pageNumber}</span>
    </div>
  );
}
