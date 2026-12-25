export interface PdfZoomAnchor {
  pageIndex: number;
  ratio: number;
}

export function clampPdfScale(scale: number): number {
  return Math.max(0.25, Math.min(5, Math.round(scale * 1000) / 1000));
}

export function nextScaleFromWheel(currentScale: number, deltaY: number, deltaMode = 0): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return currentScale;
  const pixels = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 400 : deltaY;
  // Standard mouse wheel notch (~100px) steps ~10%; fine trackpad pinch scales proportionally.
  const factor = Math.abs(pixels) >= 50
    ? (pixels < 0 ? 1.1 : 1 / 1.1)
    : Math.exp(-pixels * 0.005);
  return clampPdfScale(currentScale * factor);
}

export function capturePdfViewportCenter(
  scroller: HTMLElement,
  pageElements: Map<number, HTMLDivElement>,
  pageCount: number,
  fallbackPageIndex: number,
): PdfZoomAnchor | null {
  if (pageCount <= 0 || scroller.clientHeight <= 0) return null;
  const centerY = scroller.scrollTop + scroller.clientHeight / 2;
  let bestPage = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < pageCount; i++) {
    const el = pageElements.get(i);
    if (!el || el.offsetHeight <= 0) continue;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (centerY >= top && centerY <= bottom) {
      return { pageIndex: i, ratio: (centerY - top) / el.offsetHeight };
    }
    const distance = centerY < top ? top - centerY : centerY - bottom;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestPage = i;
    }
  }
  const targetIndex = bestPage >= 0 ? bestPage : Math.max(0, Math.min(fallbackPageIndex, pageCount - 1));
  const el = pageElements.get(targetIndex);
  if (!el || el.offsetHeight <= 0) return null;
  return {
    pageIndex: targetIndex,
    ratio: (centerY - el.offsetTop) / el.offsetHeight,
  };
}

export function restorePdfViewportCenter(
  scroller: HTMLElement,
  pageElements: Map<number, HTMLDivElement>,
  anchor: PdfZoomAnchor,
): boolean {
  const el = pageElements.get(anchor.pageIndex);
  if (!el || el.offsetHeight <= 0 || scroller.clientHeight <= 0) return false;
  const targetTop = el.offsetTop + anchor.ratio * el.offsetHeight - scroller.clientHeight / 2;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  scroller.scrollTop = Math.max(0, Math.min(maxScroll, targetTop));
  return true;
}
