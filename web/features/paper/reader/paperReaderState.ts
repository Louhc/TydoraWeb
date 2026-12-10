export type PaperReaderScaleMode = "custom" | "width" | "page";

export interface PaperReaderStoredState {
  pageIndex: number;
  scale: number;
  scaleMode: PaperReaderScaleMode;
  notesPercent: number;
}

export interface PaperReaderStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export const DEFAULT_PAPER_READER_STATE: PaperReaderStoredState = {
  pageIndex: 0,
  scale: 1,
  scaleMode: "width",
  notesPercent: 44,
};

export function paperReaderStorageKey(paperId: string, pdfHash: string): string {
  return `tydora:paper-reader:${paperId}:${pdfHash}`;
}

export function readPaperReaderState(
  storage: PaperReaderStorage | null,
  paperId: string,
  pdfHash: string,
): PaperReaderStoredState {
  if (!storage) return { ...DEFAULT_PAPER_READER_STATE };
  try {
    const value = JSON.parse(storage.getItem(paperReaderStorageKey(paperId, pdfHash)) || "null");
    if (!value || typeof value !== "object") return { ...DEFAULT_PAPER_READER_STATE };
    return {
      pageIndex: Number.isInteger(value.pageIndex) && value.pageIndex >= 0 ? value.pageIndex : 0,
      scale: Number.isFinite(value.scale) ? Math.max(0.25, Math.min(5, value.scale)) : 1,
      scaleMode: ["custom", "width", "page"].includes(value.scaleMode) ? value.scaleMode : "width",
      notesPercent: Number.isFinite(value.notesPercent) ? Math.max(20, Math.min(80, value.notesPercent)) : 44,
    };
  } catch {
    return { ...DEFAULT_PAPER_READER_STATE };
  }
}

export function updatePaperReaderState(
  storage: PaperReaderStorage | null,
  paperId: string,
  pdfHash: string,
  patch: Partial<PaperReaderStoredState>,
): void {
  if (!storage) return;
  try {
    const next = { ...readPaperReaderState(storage, paperId, pdfHash), ...patch };
    storage.setItem(paperReaderStorageKey(paperId, pdfHash), JSON.stringify(next));
  } catch {
    return;
  }
}
