import { frames } from "@shared/slides-export";
import { ResourceError, type prepare } from "./resources";
import exportCss from "./export.css?raw";

export type Stage = Awaited<ReturnType<typeof prepare>>;

export async function mountStage(content: Stage, signal: AbortSignal) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.inert = true;
  frame.style.cssText = "position:fixed;left:-12000px;top:0;width:1120px;height:630px;border:none;pointer-events:none";
  const dispose = () => frame.remove();
  document.body.append(frame);
  try {
    const doc = frame.contentDocument!;
    doc.documentElement.dataset.theme = content.theme === "light" ? "white" : "dark";
    doc.body.className = "slides-export-root";
    const style = doc.createElement("style");
    style.textContent = content.styles + exportCss;
    doc.head.append(style);
    const main = doc.createElement("main");
    main.className = "slides-shell";
    main.dataset.slidesTheme = content.theme;
    main.innerHTML = frames(content.slides, content.images, content.links);
    doc.body.append(main);
    for (const [i, frame] of [...main.children].entries()) {
      if (frame.querySelectorAll(".katex").length !== content.formulas[i]
        || frame.querySelector(".katex:not(:has(.katex-html)), .tydora-math-inline:not(:has(.katex)), .tydora-math-block:not(:has(.katex))"))
        throw new ResourceError([i + 1], "公式");
    }
    const ready = async () => {
      await Promise.all(content.images.map(({ mime, bytes }) => {
        const image = doc.createElement("img");
        image.src = "data:" + mime + ";base64," + bytes;
        return image.decode();
      }));
      await Promise.all([...doc.images].map(image => image.decode()));
      void main.offsetHeight;
      await doc.fonts.ready;
      if ([...doc.fonts].some(font => font.status === "error")) throw Error();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    };
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      ready().then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
    return { content, doc, dispose };
  } catch (error) { dispose(); throw error; }
}
