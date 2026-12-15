import { useLayoutEffect, useRef, useState } from "react";
import { ApiError, renderSlides } from "../../../api/notesApi";
import { snapshot, fileName, type Draft, type Format, type ExportSnapshot } from "./snapshot";
import type { mountStage } from "./stage";


interface ExportFile { format: Format; name: string; mime: string; pageCount: number; blob: Blob }
export type Adapter = (job: ExportSnapshot, stage: Awaited<ReturnType<typeof mountStage>>, signal: AbortSignal) => Promise<ExportFile>;

export function useSlideExport(store: Draft) {
  const current = useRef<AbortController | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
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
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
    setBusy(true);
    let phase = "读取稿件";
    function progress(next: string) {
      signal.throwIfAborted();
      phase = next;
      setStatus(format.toUpperCase() + " 正在" + phase + "…");
    }
    let dispose: (() => void) | undefined;
    try {
      const job = snapshot(store, format);
      progress("渲染幻灯片");
      const [deck, { prepare }, { mountStage }] = await Promise.all([
        renderSlides(job.markdown, job.resolvedTheme, signal), import("./resources"), import("./stage"),
      ]);
      const lines = [...new Set(deck.warnings.flatMap(w => w.line ? [w.line] : []))].sort((a, b) => a - b);
      progress("加载图片和字体");
      const content = await prepare(deck, signal, format);
      progress("检查排版");
      const stage = await mountStage(content, signal);
      dispose = stage.dispose;
      progress(format === "html" ? "生成离线文件" : "打印并校验文字");
      const adapt = format === "html" ? (await import("./html")).html : (await import("./pdf")).pdf;
      signal.throwIfAborted();
      const file = await adapt(job, stage, signal);
      progress("准备下载");
      if (file.format !== job.format || file.name !== fileName(job) || file.pageCount !== deck.slides.length
        || !file.blob.size || file.blob.type !== file.mime) throw Error();
      const link = document.createElement("a");
      const url = URL.createObjectURL(file.blob);
      try {
        link.download = file.name;
        link.href = url;
        link.click();
      } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
      }
      // Allow the browser to take ownership even if the editor unmounts.
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setStatus("已生成 " + file.name + (deck.warnings.length ? "，已忽略空页，源行 " + lines.join("、") : ""));
    } catch (error) {
      if (current.current !== controller) return;
      const known = error instanceof ApiError ||
        (error instanceof Error && "code" in error && error.code === "RESOURCE_FAILED");
      const reason = signal.aborted ? "操作超时，请重试" : known ? error.message : "请检查网络与资源后重试";
      setStatus(phase + "失败。" + reason);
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
