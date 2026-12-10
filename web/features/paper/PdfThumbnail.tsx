import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";

interface PdfThumbnailProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  active: boolean;
  onSelect: () => void;
}

export default function PdfThumbnail({ doc, pageNumber, active, onSelect }: PdfThumbnailProps) {
  const hostRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [nearby, setNearby] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNearby(true);
    }, { rootMargin: "200px" });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!nearby) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    void doc.getPage(pageNumber).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 112 / base.width });
      const canvas = canvasRef.current;
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) return;
      const render = page.render({ canvasContext: context, viewport });
      task = render;
      void render.promise.catch(() => {});
    }).catch(() => {});
    return () => {
      cancelled = true;
      task?.cancel();
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    };
  }, [doc, nearby, pageNumber]);

  return (
    <button
      ref={hostRef}
      type="button"
      className={`pdf-thumbnail ${active ? "active" : ""}`}
      onClick={onSelect}
      title={`跳转到第 ${pageNumber} 页`}
      aria-label={`跳转到第 ${pageNumber} 页缩略图`}
      aria-current={active ? "page" : undefined}
    >
      <canvas ref={canvasRef} />
      <span>{pageNumber}</span>
    </button>
  );
}
