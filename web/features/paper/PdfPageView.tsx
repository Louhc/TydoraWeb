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
  onRelease?: (pageIndex: number) => void;
  onSelectText?: () => void;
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
  onRelease,
  onSelectText,
}: PdfPageViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [layoutViewport, setLayoutViewport] = useState<Pick<PageViewport, "width" | "height" | "scale" | "rotation"> | null>(null);
  const [textLayerVersion, setTextLayerVersion] = useState(0);
  const [renderError, setRenderError] = useState("");

  useEffect(() => {
    const host = hostRef.current;
    registerPage(pageNumber - 1, host);
    return () => registerPage(pageNumber - 1, null);
  }, [pageNumber, registerPage]);

  useEffect(() => {
    setLayoutViewport((previous) => {
      if (!previous || (previous.scale === scale && previous.rotation === rotation)) return previous;
      const quarterTurn = Math.abs(rotation - previous.rotation) % 180 !== 0;
      const baseWidth = (quarterTurn ? previous.height : previous.width) / previous.scale;
      const baseHeight = (quarterTurn ? previous.width : previous.height) / previous.scale;
      return { width: baseWidth * scale, height: baseHeight * scale, scale, rotation };
    });
  }, [scale, rotation]);

  useEffect(() => {
    if (!visible) {
      setViewport(null);
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      textRef.current?.replaceChildren();
      onRelease?.(pageNumber - 1);
      return;
    }
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;
    let textLayer: TextLayer | null = null;
    setViewport(null);
    setRenderError("");

    const render = async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled || !canvasRef.current || !textRef.current) return;
        const nextViewport = page.getViewport({ scale, rotation });
        setLayoutViewport(nextViewport);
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

        const textContentSource = await page.getTextContent();
        if (cancelled || !textRef.current) return;
        const container = textRef.current;
        container.replaceChildren();
        container.style.setProperty("--scale-factor", String(nextViewport.scale));
        textLayer = new TextLayer({
          textContentSource,
          container,
          viewport: nextViewport,
        });
        await textLayer.render();
        if (!cancelled) {
          setViewport(nextViewport);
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
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      textRef.current?.replaceChildren();
      onRelease?.(pageNumber - 1);
    };
  }, [doc, pageNumber, scale, rotation, visible, onRendered, onRelease]);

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
      className={`pdf-page${highlight ? " pdf-page-anchor-target" : ""}`}
      data-page-index={pageNumber - 1}
      data-anchor-target={highlight ? "true" : undefined}
      style={{
        width: layoutViewport ? `${layoutViewport.width}px` : `${612 * scale}px`,
        height: layoutViewport ? `${layoutViewport.height}px` : `${792 * scale}px`,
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
