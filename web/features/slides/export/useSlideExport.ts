import { useEffect, useRef, useState } from "react";
import { ApiError, renderSlides } from "../../../api/notesApi";
import { snapshot, fileName, type Draft, type Format, type ExportSnapshot } from "./snapshot";
import type { mountStage } from "./stage";


interface ExportFile { format: Format; name: string; mime: string; pageCount: number; blob: Blob }
export type Adapter = (job: ExportSnapshot, stage: Awaited<ReturnType<typeof mountStage>>, signal: AbortSignal) => Promise<ExportFile>;

export function useSlideExport(store: Draft) {
  const current = useRef<AbortController | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setBusy(false);
    setStatus("");
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [store.activeSlug]);

  async function start(format: Format) {
    if (current.current) return;
    const controller = current.current = new AbortController();
    const job = snapshot(store, format);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
    setBusy(true);
    setStatus("正在生成 " + format.toUpperCase() + "…");
    let dispose: (() => void) | undefined;
    try {
      const [deck, { prepare }, { mountStage }] = await Promise.all([
        renderSlides(job.markdown, job.resolvedTheme, signal), import("./resources"), import("./stage"),
      ]);
      const content = await prepare(deck, signal, format);
      const stage = await mountStage(content, signal);
      dispose = stage.dispose;
      signal.throwIfAborted();
      const adapt = format === "html" ? (await import("./html")).html : (await import("./pdf")).pdf;
      signal.throwIfAborted();
      const file = await adapt(job, stage, signal);
      signal.throwIfAborted();
      if (file.format !== job.format || file.name !== fileName(job) || file.pageCount !== deck.slides.length
        || !file.blob.size || file.blob.type !== file.mime) throw Error();
      const link = document.createElement("a");
      const url = URL.createObjectURL(file.blob);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      link.download = file.name;
      link.href = url;
      link.click();
      setStatus("已生成 " + file.name + (deck.warnings.length ? "，已忽略空页，源行 " + deck.warnings.map(w => w.line).join("、") : ""));
    } catch (error) {
      if (current.current === controller) setStatus(error instanceof ApiError || (error instanceof Error && "code" in error && error.code === "RESOURCE_FAILED")
        ? error.message : signal.aborted ? "生成超时，请重试" : "生成失败，请检查网络与资源后重试");
    } finally {
      dispose?.();
      controller.abort();
      if (current.current === controller) {
        current.current = null;
        setBusy(false);
      }
    }
  }
  return { busy, status, start };
}
