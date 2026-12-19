import { useLayoutEffect, useRef, useState } from "react";
import { ApiError, renderSlides } from "../../../api/notesApi";
import { snapshot, fileName, type Draft, type Format, type ExportSnapshot } from "./snapshot";
import type { mountStage } from "./stage";


interface ExportFile { format: Format; name: string; mime: string; pageCount: number; blob: Blob }
export type Adapter = (job: ExportSnapshot, stage: Awaited<ReturnType<typeof mountStage>>, signal: AbortSignal) => Promise<ExportFile>;

type Preview = { lines: number[]; count: number; theme: ExportSnapshot["resolvedTheme"] } & (
  | { stage: Parameters<Adapter>[1]; pdf?: never }
  | { pdf: ExportFile; stage?: never }
);

export function useSlideExport(store: Draft, format: Format, onSuccess: (message: string) => void) {
  const [job] = useState(() => snapshot(store, format));
  const [preview, setPreview] = useState<Preview>();
  const [total, setTotal] = useState(0);
  const rendered = useRef<Awaited<ReturnType<typeof renderSlides>> | null>(null);
  const prepared = useRef<Preview | undefined>(undefined);
  const current = useRef<AbortController | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    void run();

    return () => {
      current.current?.abort();
      current.current = null;
      prepared.current?.stage?.dispose();
      prepared.current = undefined;
    };
  }, [job]);

  async function run(downloadName?: string, pages?: number[], theme?: ExportSnapshot["resolvedTheme"]) {
    if (current.current) return;
    const controller = current.current = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
    setBusy(true);
    let phase = "读取稿件";
    function progress(next: string) {
      signal.throwIfAborted();
      phase = next;
      setStatus(format.toUpperCase() + " 正在" + phase + "…");
    }
    try {
      if (!downloadName) {
        prepared.current?.stage?.dispose();
        prepared.current = undefined;
        setPreview(undefined);
        progress("渲染幻灯片");
        const start = performance.now();
        const [deck, resources] = await Promise.all([
          rendered.current ?? renderSlides(job.markdown, job.resolvedTheme, signal), import("./resources"),
        ]);
        signal.throwIfAborted();
        rendered.current = deck;
        const ready = performance.now();
        const lines = [...new Set(deck.warnings.flatMap(w => w.line ? [w.line] : []))].sort((a, b) => a - b);
        progress(format === "pdf" ? "准备图片" : "加载图片和字体");
        setTotal(deck.slides.length);
        const slides = pages ? pages.map((n, index) => ({
          ...deck.slides[n - 1], index, id: "slide-" + (index + 1),
        })) : deck.slides;
        const selected = { ...deck, slides, theme: theme ?? deck.theme };
        const info = { count: slides.length, theme: selected.theme, lines };
        let result: Preview;
        if (format === "pdf") {
          const [content, { pdf }] = await Promise.all([resources.preparePdf(selected, signal), import("./pdf")]);
          progress("打印并校验文本");
          const printing = performance.now();
          result = { ...info, pdf: await pdf(job, content, signal) };
          signal.throwIfAborted();
          const end = performance.now();
          console.debug("[slides/pdf] ms", { render: Math.round(ready - start), prepare: Math.round(printing - ready),
            request: Math.round(end - printing), total: Math.round(end - start) });
        } else {
          const [content, { mountStage }] = await Promise.all([resources.prepare(selected, signal), import("./stage")]);
          progress("检查排版");
          const stage = await mountStage(content, signal);
          if (signal.aborted) {
            stage.dispose();
            signal.throwIfAborted();
          }
          result = { ...info, stage };
        }
        prepared.current = result;
        setPreview(result);
        setStatus("");
        return;
      }
      if (!preview) throw Error();
      const { lines } = preview;
      if (format === "html") progress("生成离线文件");
      const file = preview.pdf ?? await (await import("./html")).html(job, preview.stage, signal);
      progress("准备下载");
      if (file.format !== job.format || file.name !== fileName(job) || file.pageCount !== preview.count
        || !file.blob.size || file.blob.type !== file.mime) throw Error();
      const link = document.createElement("a");
      const url = URL.createObjectURL(file.blob);
      try {
        link.download = downloadName;
        link.href = url;
        link.click();
      } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
      }
      // Allow the browser to take ownership even if the editor unmounts.
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      onSuccess("已生成 " + downloadName + (lines.length ? "，已忽略空页，源行 " + lines.join("、") : ""));
    } catch (error) {
      if (current.current !== controller) return;
      if (!downloadName) prepared.current?.stage?.dispose();
      const known = error instanceof ApiError ||
        (error instanceof Error && "code" in error && error.code === "RESOURCE_FAILED");
      const staleChunk = error instanceof Error && /dynamically imported module|module script failed|Loading chunk/i.test(error.message);
      const reason = signal.aborted
        ? "操作超时，请重试"
        : known
          ? error.message
          : staleChunk
            ? "后台已更新，请刷新页面后重试"
            : "请检查网络与资源后重试";
      setStatus(phase + "失败。" + reason);
    } finally {
      controller.abort();
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  }
  return { busy, status, run, preview, job, total };
}
