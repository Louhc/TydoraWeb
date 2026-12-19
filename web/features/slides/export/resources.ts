import { allowedAttr, bodyTags, frames, inlineStyles, type BodyNode, type ExportManifest, type PrintSlide } from "@shared/slides-export";
import { ASSETS_BASE, BLOG_FRONTEND_URL, CLIENT_BUILD_ID, resolveAssetUrl, type RenderedDeck } from "../../../api/notesApi";

interface Resource {
  kind: "image" | "background" | "font";
  canonicalKey: string;
  uses: { page: number; element: string }[];
  state: "pending" | "checking" | "ready" | "failed";
  mime: string;
  bytes: string;
  id: number;
}

export class ResourceError extends Error {
  code = "RESOURCE_FAILED";
  constructor(pages: number[], type = "图片") {
    super("第 " + [...new Set(pages)].join("、") + " 页" + type + "无法读取，" +
      (type === "图片" ? "请重新上传后重试" : "请刷新后重试"));
  }
}

export function imageURL(raw: string) {
  if (!raw || /[\x00-\x1f\\]|%(?:25|2f|5c|00)/i.test(raw)
    || /(?:^|\/)\.{1,2}(?:\/|$)/.test(decodeURIComponent(raw.split(/[?#]/)[0]))) throw Error();
  const url = new URL(resolveAssetUrl(raw), location.origin);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password
    || (url.origin === location.origin && !url.pathname.startsWith(ASSETS_BASE + "/"))) throw Error();
  url.hash = "";
  return url;
}

export function collect(deck: RenderedDeck) {
  const byUrl = new Map<string, Resource>();
  const links = new Map<BodyNode, string>();
  const formulas: number[] = [];
  const rejected = new Set<number>();
  const slides: PrintSlide[] = deck.slides.map(({ index, layout, className, background, html }) => {
    const page = index + 1;
    function register(raw: string, kind: "image" | "background") {
      try {
        const key = imageURL(raw).href;
        if (!byUrl.has(key)) byUrl.set(key, { canonicalKey: key, kind, uses: [], id: byUrl.size,
          mime: "", bytes: "", state: "pending" });
        const resource = byUrl.get(key)!;
        resource.uses.push({ page, element: kind });
        return resource.id;
      } catch { rejected.add(page); return -1; }
    }
    const template = document.createElement("template");
    template.innerHTML = html;
    formulas.push(template.content.querySelectorAll(".katex").length);
    function rebuild(parent: Node, math = false): BodyNode[] {
      const result: BodyNode[] = [];
      for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) { result.push(child.textContent || ""); continue; }
        if (!(child instanceof Element)) continue;
        const tag = child.localName;
        if (child.matches("button,.heading-anchor,.code-block-head,script,style,iframe,object,embed,template,form,math,.katex-mathml,rp,[hidden],noscript,head,base,meta,link")
          || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(child.getAttribute("style") || "")) continue;
        const inMath = math || child.classList.contains("katex");
        if (tag === "svg" && !inMath) { rejected.add(page); continue; }
        const children = rebuild(child, inMath);
        if (!bodyTags.has(tag)) { result.push(...children); continue; }
        const attrs: Record<string, string> = {};
        for (const { name, value } of child.attributes) {
          const clean = name === "style" ? value.replace(/:\s+/g, ":").replace(/;\s+/g, ";") : value;
          if (allowedAttr(name, clean, inMath)) attrs[name] = clean;
        }
        const node: BodyNode = { tag, attrs, children };
        if (tag === "img") node.image = register(child.getAttribute("src") || "", "image");
        if (tag === "a" && child.hasAttribute("href")) {
          try {
            const url = new URL(child.getAttribute("href")!, location.origin);
            if (/^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash)
              links.set(node, url.href);
          } catch { /* Keep link text only. */ }
        }
        result.push(node);
      }
      return result;
    }
    return { index, layout, className, nodes: rebuild(template.content),
      background: background && /^(?:\/|https?:)/i.test(background) ? register(background, "background") : background };
  });
  if (rejected.size) throw new ResourceError([...rejected]);
  return { formulas, slides, images: [...byUrl.values()], links };
}

async function local(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal, credentials: "same-origin", mode: "same-origin",
    referrerPolicy: "no-referrer", redirect: "error", cache: "no-store" });
  if (!response.ok || response.redirected) throw Error();
  return response;
}

async function external(url: URL, signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./external.worker.ts", import.meta.url), { type: "module" });
  let abort: () => void;
  try {
    return await new Promise<Blob>((resolve, reject) => {
      abort = () => reject(Error());
      signal.addEventListener("abort", abort);
      worker.onerror = abort;
      worker.onmessage = e => e.data instanceof Blob ? resolve(e.data) : abort();
      worker.postMessage(url.href);
    });
  } finally {
    signal.removeEventListener("abort", abort!);
    worker.terminate();
  }
}

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function safeSvg(blob: Blob) {
  const text = await blob.text();
  if (/<!DOCTYPE/i.test(text)) throw Error();
  const root = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
  if (root.localName !== "svg" || root.namespaceURI !== "http://www.w3.org/2000/svg") throw Error();
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (!/^(svg|g|path|line|rect|circle|ellipse|polyline|polygon|text|tspan)$/.test(el.localName)
      || el.namespaceURI !== root.namespaceURI) { el.remove(); continue; }
    for (const attr of [...el.attributes]) {
      if (attr.name === "xmlns" && el === root) continue;
      if (!/^(x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|width|height|viewBox|d|fill|stroke|stroke-width|opacity|points|transform|font-size)$/.test(attr.name)
        || !/^[\w\s.,#%()+-]+$/.test(attr.value) || /url/i.test(attr.value)) el.removeAttributeNode(attr);
    }
  }
  if (!root.querySelector("path,line,rect,circle,ellipse,polyline,polygon,text")) throw Error();
  return new Blob([new XMLSerializer().serializeToString(root)], { type: "image/svg+xml" });
}

const MAX_EXPORT_IMAGE_EDGE = 2240;

function loadExternalImageElement(url: URL, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    const fail = () => {
      cleanup();
      reject(Error());
    };
    const cleanup = () => {
      signal.removeEventListener("abort", fail);
      img.onload = null;
      img.onerror = null;
    };
    signal.addEventListener("abort", fail, { once: true });
    img.crossOrigin = "anonymous";
    img.referrerPolicy = "no-referrer";
    img.onload = () => {
      cleanup();
      resolve(img);
    };
    img.onerror = fail;
    img.src = url.href;
  });
}

function encodeImageToPng(image: HTMLImageElement) {
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 16000000) {
    throw Error();
  }
  const maxEdge = Math.max(image.naturalWidth, image.naturalHeight);
  const scale = maxEdge > MAX_EXPORT_IMAGE_EDGE ? MAX_EXPORT_IMAGE_EDGE / maxEdge : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png").split(",")[1];
}

export async function readImage(resource: Resource, signal: AbortSignal) {
  resource.state = "checking";
  try {
    const url = new URL(resource.canonicalKey);
    let image: HTMLImageElement;
    if (url.origin === location.origin) {
      let blob = await (await local(url.href, signal)).blob();
      if (blob.size > 12 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif|avif|svg\+xml)$/.test(blob.type)) throw Error();
      if (blob.type === "image/svg+xml") blob = await safeSvg(blob);
      image = new Image();
      image.src = "data:" + blob.type + ";base64," + await base64(blob);
      await image.decode();
    } else {
      try {
        let blob = await external(url, signal);
        if (blob.size > 12 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif|avif|svg\+xml)$/.test(blob.type)) throw Error();
        if (blob.type === "image/svg+xml") blob = await safeSvg(blob);
        image = new Image();
        image.src = "data:" + blob.type + ";base64," + await base64(blob);
        await image.decode();
      } catch {
        // Fallback through <img> (governed by img-src rather than worker connect-src 'self')
        // while still enforcing anonymous CORS & no-referrer before canvas readback.
        image = await loadExternalImageElement(url, signal);
        if (typeof image.decode === "function") await image.decode();
      }
    }
    resource.mime = "image/png";
    resource.bytes = encodeImageToPng(image);
    resource.state = "ready";
  } catch {
    resource.state = "failed";
    throw new ResourceError(resource.uses.map(use => use.page));
  }
}

export async function fontData(src: string, pages: number[], signal: AbortSignal) {
  try {
    if (!/^assets\/fonts\/[\w.-]+\.woff2$/.test(src)) throw Error();
    const blob = await (await local(BLOG_FRONTEND_URL + "edit/" + src, signal)).blob();
    // Nginx without a woff2 mapping serves these same-origin assets as binary.
    if (blob.type !== "font/woff2" && blob.type !== "application/octet-stream") throw Error();
    if (await blob.slice(0, 4).text() !== "wOF2") throw Error();
    return await base64(blob);
  } catch { throw new ResourceError(pages, "字体"); }
}

export function checkFormulas(root: ParentNode, formulas: number[]) {
  for (const [i, frame] of [...root.children].entries()) {
    if (frame.querySelectorAll(".katex").length !== formulas[i]
      || frame.querySelector(".katex:not(:has(.katex-html)), .tydora-math-inline:not(:has(.katex)), .tydora-math-block:not(:has(.katex))"))
      throw new ResourceError([i + 1], "公式");
  }
}

export async function preparePdf(deck: RenderedDeck, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(20000)]);
  const { slides, images, formulas } = collect(deck);
  // Validate the sanitized markup before inserting any image bytes. Only Chrome lays out the PDF.
  if (formulas.some(Boolean) || deck.slides.some(s => s.html.includes("tydora-math-"))) {
    const template = document.createElement("template");
    template.innerHTML = frames(slides, images);
    checkFormulas(template.content, formulas);
  }
  await Promise.all(images.map(resource => readImage(resource, signal)));
  signal.throwIfAborted();
  return { slides, images, theme: deck.theme };
}

export async function prepare(deck: RenderedDeck, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(20000)]);
  const content = collect(deck);
  const root = BLOG_FRONTEND_URL + "edit/";
  const manifest: ExportManifest = await (await local(root + "slides-export-manifest.json", signal)).json();
  if (manifest.version !== CLIENT_BUILD_ID || !/^assets\/slides-export-[\w-]+\.css$/.test(manifest.style))
    throw new ResourceError(deck.slides.map(s => s.index + 1), "样式");
  const css = await (await local(root + manifest.style, signal)).text();
  // Include navigation glyphs even when the slides contain only images.
  const fontSlides = content.slides.map((slide, i) =>
    i === 0 ? { ...slide, nodes: [...slide.nodes, "上一页下一页0123456789 /"] } : slide);
  const [styles] = await Promise.all([
    inlineStyles(manifest, fontSlides, css, (src, pages) => fontData(src, pages, signal),
      pages => { throw new ResourceError(pages, "字形"); }),
    ...content.images.map(resource => readImage(resource, signal)),
  ]);
  signal.throwIfAborted();
  return { ...content, theme: deck.theme, styles, licenses: manifest.licenses };
}
