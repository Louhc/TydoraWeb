import { useCallback, useEffect, useRef, useState } from "react";
import {
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import PdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

interface UsePdfDocumentOptions {
  url: string;
  onPageCount?: (pageCount: number) => void;
}

export default function usePdfDocument({ url, onPageCount }: UsePdfDocumentOptions) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadProgress, setLoadProgress] = useState({ loaded: 0, total: 0 });
  const [error, setError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const onPageCountRef = useRef(onPageCount);
  onPageCountRef.current = onPageCount;

  useEffect(() => {
    if (!url) {
      setDoc(null);
      setLoading(false);
      setError("");
      setLoadProgress({ loaded: 0, total: 0 });
      return;
    }
    let disposed = false;
    setLoading(true);
    setError("");
    setDoc(null);
    setLoadProgress({ loaded: 0, total: 0 });
    GlobalWorkerOptions.workerSrc = reloadNonce === 0
      ? PdfWorkerUrl
      : `${PdfWorkerUrl}?retry=${reloadNonce}`;
    const task = getDocument({
      url,
      rangeChunkSize: 64 * 1024,
      isEvalSupported: false,
      disableAutoFetch: true,
      disableStream: true,
    });
    task.onProgress = (progress: { loaded: number; total: number }) => {
      if (!disposed) setLoadProgress({ loaded: progress.loaded, total: progress.total });
    };
    task.promise.then((loadedDoc) => {
      if (disposed) {
        void loadedDoc.destroy();
        return;
      }
      setDoc(loadedDoc);
      onPageCountRef.current?.(loadedDoc.numPages);
    }).catch((loadError) => {
      if (!disposed) setError((loadError as Error).message || "PDF 加载失败");
    }).finally(() => {
      if (!disposed) setLoading(false);
    });
    return () => {
      disposed = true;
      void task.destroy();
    };
  }, [url, reloadNonce]);

  const retry = useCallback(() => setReloadNonce((value) => value + 1), []);

  return { doc, loading, loadProgress, error, retry };
}
