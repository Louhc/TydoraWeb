import type { PaperRect } from "@shared/paper-format";

export interface ViewportConverter {
  convertToPdfPoint: (x: number, y: number) => number[];
  convertToViewportRectangle: (rect: number[]) => number[];
}

export interface ClientRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface OverlayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function clientRectToPdfRect(
  rect: ClientRectLike,
  pageElementRect: ClientRectLike,
  viewport: ViewportConverter,
): PaperRect | null {
  const width = rect.right - rect.left;
  const height = rect.bottom - rect.top;
  if (width < 0.5 || height < 0.5) return null;
  const first = viewport.convertToPdfPoint(rect.left - pageElementRect.left, rect.top - pageElementRect.top);
  const second = viewport.convertToPdfPoint(rect.right - pageElementRect.left, rect.bottom - pageElementRect.top);
  return [
    Math.min(first[0], second[0]),
    Math.min(first[1], second[1]),
    Math.max(first[0], second[0]),
    Math.max(first[1], second[1]),
  ];
}

export function pdfRectToOverlay(rect: PaperRect, viewport: ViewportConverter): OverlayRect {
  const converted = viewport.convertToViewportRectangle(rect);
  const left = Math.min(converted[0], converted[2]);
  const top = Math.min(converted[1], converted[3]);
  return {
    left,
    top,
    width: Math.abs(converted[2] - converted[0]),
    height: Math.abs(converted[3] - converted[1]),
  };
}

export function anchorScrollTop(input: {
  pageTop: number;
  pageHeight: number;
  overlay: OverlayRect | null;
  viewportHeight: number;
}): number {
  const { pageTop, pageHeight, overlay, viewportHeight } = input;
  if (!overlay) return pageTop;
  const target = overlay.top + overlay.height / 2;
  return pageTop + Math.max(0, Math.min(pageHeight, target - viewportHeight * 0.35));
}
