import { readFile, stat } from "node:fs/promises";
import { launchBrowser } from "./browser.mjs";
import { allowedAttr, bodyTags, frames, inlineStyles, isValidSlideBackground,
  SLIDE_LAYOUTS, SLIDE_CLASS_NAMES } from "../dist/shared.mjs";

const dist = new URL("../../web/dist/", import.meta.url);
const active = new Set();
export const activePrints = () => active.size;

function failure(status, code, page) {
  return Object.assign(new Error(code), { status, code, page });
}

function requireValid(ok) {
  if (!ok) throw failure(400, "INVALID_PRINT_JOB");
}
function fields(obj, keys) {
  requireValid(obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).every(k => keys.includes(k)));
}

export function validatePrintJob(job) {
  fields(job, ["theme", "slides", "images"]);
  requireValid(["light", "dark"].includes(job.theme) && Array.isArray(job.slides) && job.slides.length && Array.isArray(job.images));
  const tooLarge = () => { throw failure(413, "PRINT_TOO_LARGE"); };
  if (job.slides.length > 200 || job.images.length > 200) tooLarge();
  let pixels = 0, nodes = 0, expanded = 0;
  const used = new Set();
  const dimensions = job.images.map((image, i) => {
    fields(image, ["id", "bytes", "mime"]);
    requireValid(image.id === i && image.mime === "image/png" && typeof image.bytes === "string");
    const bytes = Buffer.from(image.bytes, "base64");
    requireValid(bytes.length >= 33 && bytes.toString("base64") === image.bytes
      && bytes.subarray(0, 16).toString("hex") === "89504e470d0a1a0a0000000d49484452");
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    requireValid(width && height);
    if (width > 16384 || height > 16384 || width * height > 16000000 || (pixels += width * height) > 40000000) tooLarge();
    return [width, height];
  });
  function reference(id) {
    requireValid(Number.isInteger(id) && id >= 0 && id < dimensions.length);
    used.add(id);
    if ((expanded += job.images[id].bytes.length) > 48000000) tooLarge();
  }
  function visit(node, depth, math) {
    if (++nodes > 60000 || depth > 64) tooLarge();
    if (typeof node === "string") return;
    fields(node, ["tag", "attrs", "children", "image"]);
    requireValid(bodyTags.has(node.tag) && Array.isArray(node.children) && node.attrs && typeof node.attrs === "object" && !Array.isArray(node.attrs));
    const inMath = math || node.attrs.class === "katex";
    for (const [name, value] of Object.entries(node.attrs))
      requireValid(typeof value === "string" && allowedAttr(name, value, inMath));
    if (["svg", "path", "line"].includes(node.tag)) requireValid(inMath);
    if (["img", "hr", "br"].includes(node.tag)) requireValid(!node.children.length);
    if (node.tag === "img") reference(node.image);
    else requireValid(node.image === undefined);
    for (const child of node.children) visit(child, depth + 1, inMath);
  }
  for (const [i, slide] of job.slides.entries()) {
    fields(slide, ["index", "layout", "className", "background", "nodes"]);
    requireValid(slide.index === i && SLIDE_LAYOUTS.includes(slide.layout) && Array.isArray(slide.nodes)
      && (slide.className === undefined || SLIDE_CLASS_NAMES.includes(slide.className)));
    if (typeof slide.background === "number") reference(slide.background);
    else if (slide.background !== undefined) requireValid(typeof slide.background === "string"
      && !/^(\/|https?:)/i.test(slide.background) && isValidSlideBackground(slide.background));
    for (const child of slide.nodes) visit(child, 0, false);
  }
  requireValid(used.size === dimensions.length);
  return dimensions;
}

const manifestUrl = new URL("slides-export-manifest.json", dist);
const overridesUrl = new URL("../../web/features/slides/export/export.css", import.meta.url);

// Owned by the local API or the shared print worker. Never retain a page, request, rendered CSS or document.
export function createPrintRuntime(launch = launchBrowser, idleMs = 120_000) {
  let browser, idle, assets;
  async function close() {
    clearTimeout(idle);
    const previous = browser;
    browser = undefined;
    if (previous) await previous.close().catch(() => previous.process()?.kill());
  }
  async function withBrowser(signal, timeout, work) {
    clearTimeout(idle);
    const stop = () => browser?.process()?.kill();
    signal.addEventListener("abort", stop, { once: true });
    let reusable = false;
    try {
      signal.throwIfAborted();
      if (browser && !browser.connected) await close();
      const warm = !!browser;
      if (!browser) {
        // Puppeteer retains launch signals until browser exit. Detach the request after launch.
        const startup = new AbortController();
        const abort = () => startup.abort();
        signal.throwIfAborted();
        signal.addEventListener("abort", abort, { once: true });
        try {
          browser = await launch({ timeout, signal: startup.signal, args: [
            "--disable-background-networking", "--disable-extensions", "--disable-sync",
            "--disk-cache-size=1", "--js-flags=--max-old-space-size=256", "--host-resolver-rules=MAP * ~NOTFOUND",
          ] });
        } finally { signal.removeEventListener("abort", abort); }
      }
      signal.throwIfAborted();
      const context = await browser.createBrowserContext();
      try {
        const result = await work(context, browser, warm);
        reusable = true;
        return result;
      } catch (error) {
        reusable = error.status === 422;
        throw error;
      } finally {
        try { await context.close(); } catch { reusable = false; }
      }
    } finally {
      signal.removeEventListener("abort", stop);
      if (!reusable || signal.aborted || !browser?.connected || !idleMs) await close();
      else if (Number.isFinite(idleMs)) idle = setTimeout(close, idleMs).unref();
    }
  }

  async function stylesFor(slides, buildId) {
    const files = [manifestUrl, overridesUrl];
    const stats = await Promise.all(files.map(file => stat(file)));
    const key = stats.map(meta => [meta.ino, meta.size, meta.mtimeMs, meta.ctimeMs].join(":")).join("/");
    if (assets?.key !== key || (buildId === "dev" && assets.baseTime !== (await stat(assets.baseUrl)).mtimeMs)) {
      const manifest = JSON.parse(await readFile(manifestUrl, "utf8"));
      const baseUrl = new URL(manifest.style, dist);
      const [base, overrides, baseMeta] = await Promise.all([
        readFile(baseUrl, "utf8"), readFile(overridesUrl, "utf8"), stat(baseUrl),
      ]);
      assets = { key, baseUrl, baseTime: baseMeta.mtimeMs, manifest, css: base + "\n" + overrides, fonts: new Map(), size: 0 };
    }
    const cache = assets;
    if (buildId && buildId !== "dev" && cache.manifest.version !== buildId) throw failure(503, "PRINT_VERSION");
    const missing = pages => { throw failure(422, "PDF_FONT", pages[0]); };
    return inlineStyles(cache.manifest, slides, cache.css, async (src, pages) => {
      if (cache.fonts.has(src)) return cache.fonts.get(src);
      const data = await readFile(new URL(src, dist)).catch(() => missing(pages));
      if (data.toString("ascii", 0, 4) !== "wOF2") missing(pages);
      const encoded = data.toString("base64");
      if (cache.size + encoded.length <= 32 * 1024 * 1024) {
        cache.fonts.set(src, encoded);
        cache.size += encoded.length;
      }
      return encoded;
    }, missing);
  }
  async function healthy() {
    if (!browser?.connected) return false;
    try {
      await browser.version();
      return true;
    } catch {
      return false;
    }
  }
  return { withBrowser, stylesFor, close, healthy };
}

// Executed by CDP only. Reader-supplied scripts and external requests remain disabled.
async function measure(dimensions) {
  const pages = [...document.querySelectorAll(".slide-frame")];
  const sources = new Set([...document.images].map(img => img.src));
  for (const el of document.querySelectorAll(".slide-has-image"))
    sources.add(el.style.backgroundImage.slice(5, -2));
  await Promise.all([...sources].map(async src => {
    const image = new Image();
    image.src = src;
    try { await image.decode(); } catch { throw Error("INVALID_PIXEL"); }
    if (!dimensions.some(([w,h]) => image.naturalWidth === w && image.naturalHeight === h)) throw Error("INVALID_PIXEL");
  }));
  void document.body.offsetHeight;
  await document.fonts.ready;
  if ([...document.fonts].some(f => f.status === "error")) throw Error();

  // PDF.js can paint Chromium's translucent gradient shading pink. Rasterize
  // only the decorative overlay, leaving the original image and text separate.
  const overlays = document.querySelectorAll(".slide-has-image .slide-content");
  if (overlays.length) {
    const css = getComputedStyle(overlays[0]).backgroundImage;
    const stops = [...css.matchAll(/(rgba?\([^)]+\))(?: ([\d.]+)%)?/g)];
    const canvas = document.createElement("canvas");
    const w = canvas.width = 1120, h = canvas.height = 630;
    const ctx = canvas.getContext("2d");
    const angle = (Number(css.match(/([\d.]+)deg/)?.[1]) - 90) * Math.PI / 180;
    const x = Math.cos(angle), y = Math.sin(angle);
    const radius = (w*x + h*y)/2;
    const gradient = ctx.createLinearGradient(w/2-radius*x, h/2-radius*y, w/2+radius*x, h/2+radius*y);
    stops.forEach(([, color, percent], i) =>
      gradient.addColorStop(percent ? Number(percent)/100 : i/(stops.length-1), color));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    const overlay = new Image();
    overlay.src = canvas.toDataURL();
    await overlay.decode();
    for (const content of overlays) content.style.backgroundImage = "url(" + overlay.src + ")";
  }

  // Trace the loaded glyph mask at 8x into SVG contours. Only rt loses its text object.
  for (const rt of document.querySelectorAll("ruby > rt")) {
    const style = getComputedStyle(rt);
    const { width, height } = rt.getBoundingClientRect();
    if (!rt.textContent || !width || !height) continue;
    const canvas = document.createElement("canvas");
    const w = canvas.width = Math.ceil(width * 8), h = canvas.height = Math.ceil(height * 8);
    if (w * h > 4000000) throw Error();
    const ctx = canvas.getContext("2d");
    ctx.scale(8, 8);
    ctx.font = style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
    ctx.textAlign = "center";
    const m = ctx.measureText(rt.textContent);
    ctx.fillText(rt.textContent, width / 2, (height + m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2, width);
    const mask = ctx.getImageData(0, 0, w, h).data;
    const filled = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[(y * w + x) * 4 + 3] > 127;
    const edges = new Map();
    function edge(a, b) {
      if (!edges.has(a)) edges.set(a, []);
      edges.get(a).push(b);
    }
    const stride = w + 1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (filled(x,y)) {
      const a = y * stride + x, b = a + stride;
      if (!filled(x,y-1)) edge(a,a+1);
      if (!filled(x+1,y)) edge(a+1,b+1);
      if (!filled(x,y+1)) edge(b+1,b);
      if (!filled(x-1,y)) edge(b,a);
    }
    let d = "";
    for (const start of edges.keys()) {
      while (edges.has(start)) {
        let p = start;
        d += "M" + p % stride + " " + Math.floor(p / stride);
        do {
          const next = edges.get(p);
          const q = next.pop();
          if (!next.length) edges.delete(p);
          if (q !== start && edges.get(q)?.[0] - q !== q - p) d += "L" + q % stride + " " + Math.floor(q / stride);
          p = q;
        } while (p !== start);
        d += "Z";
      }
    }
    if (!d) throw Error();
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    svg.style.cssText = "display:block;width:" + width + "px;height:" + height + "px";
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "currentColor");
    svg.append(path);
    rt.replaceChildren(svg);
  }

  // Fit content images within remaining slide height before enforcing strict overflow checks.
  for (const frame of pages) {
    const content = frame.querySelector(".slide-content");
    const imgs = content ? [...content.querySelectorAll("img")] : [];
    if (!content || !imgs.length) continue;
    const box = frame.getBoundingClientRect();
    for (let step = 0; step < 6; step++) {
      const overflowY = Math.max(
        content.scrollHeight - content.clientHeight,
        ...[...content.children].map(el => el.getBoundingClientRect().bottom - box.bottom),
      );
      if (overflowY <= 1) break;
      const totalImgHeight = imgs.reduce((sum, img) => sum + img.getBoundingClientRect().height, 0);
      if (totalImgHeight <= imgs.length * 80) break;
      const ratio = Math.max(0.25, (totalImgHeight - overflowY - 4) / totalImgHeight);
      for (const img of imgs) {
        const current = img.getBoundingClientRect().height;
        if (current > 80) {
          img.style.maxHeight = Math.max(80, Math.floor(current * ratio)) + "px";
        }
      }
      void content.offsetHeight;
    }
  }

  for (const [i, frame] of pages.entries()) {
    const box = frame.getBoundingClientRect();
    const outside = r => r.width && r.height && (r.left < box.left - .6 || r.top < box.top - .6
      || r.right > box.right + .6 || r.bottom > box.bottom + .6);
    for (const el of frame.querySelectorAll("*")) {
      if (el.closest("svg,.katex-html") && !el.matches(".katex-html")) continue;
      const scrollOverflow = el.matches(".katex-display")
        ? el.scrollWidth > el.clientWidth + 1
        : el.matches(".slide,.slide-content,pre,table,.table-scroll,.code-block")
          && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
      if ([...el.getClientRects()].some(outside) || scrollOverflow) return i + 1;
    }
  }
  return 0;
}

function expectedBlocks(slide) {
  const blocks = [];
  const readings = new Set();
  let text = "";
  function flush(code = false) {
    if (text.trim()) blocks.push({ text: code ? text.replace(/\n$/, "") : text.trim().replace(/\s+/g, " "), code });
    text = "";
  }
  function visit(node, code = false) {
    if (typeof node === "string") { text += node; return; }
    if (node.tag === "rt") {
      const reading = node.children.filter(child => typeof child === "string").join("").trim();
      if (reading) readings.add(reading);
      return;
    }
    const block = /^(p|div|h[1-6]|pre|li|th|td|br|hr)$/.test(node.tag);
    if (block || node.attrs.class === "katex") flush(code);
    if (node.attrs.class === "katex") return;
    for (const child of node.children) visit(child, code || node.tag === "pre");
    if (block) flush(code || node.tag === "pre");
  }
  for (const node of slide.nodes) visit(node);
  flush();
  return { blocks, readings };
}

function matchesBlocks(text, blocks, normalize) {
  const content = normalize(text);
  let cursor = 0;
  for (const block of blocks) {
    const needle = normalize(block.text);
    const offset = content.indexOf(needle, cursor);
    if (offset < 0) return false;
    cursor = offset + needle.length;
  }
  return true;
}

// PDF.js may report wraps and wide indentation as EOL, and inline padding
// or font switches around punctuation / CJK glyphs as spaces. Keep word boundaries intact.
function layoutText(text) {
  return text
    .replace(/\s+/g, " ")
    .replace(/ ([,.;:!?，。、；：！？）】》”’])/g, "$1")
    .replace(/([（【《“‘：；，。、！？]) /g, "$1")
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]) (?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu, "$1")
    .trim();
}

export async function verifyPdf(bytes, expected) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: Uint8Array.from(bytes), isEvalSupported: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    if (pdf.numPages !== expected.length) throw failure(422, "PDF_TEXT_MISMATCH", Math.min(pdf.numPages, expected.length) || 1);
    for (const [i, { blocks, readings }] of expected.entries()) {
      const page = await pdf.getPage(i + 1);
      const mismatch = () => { throw failure(422, "PDF_TEXT_MISMATCH", i + 1); };
      if (Math.abs(page.view[2] - 840) > 1 || Math.abs(page.view[3] - 472.5) > 1) mismatch();
      const { items } = await page.getTextContent();
      const raw = items.map(item => item.str || "").join("");
      const body = blocks.map(b => b.text).join("");
      for (const reading of readings) {
        if (raw.split(reading).length > body.split(reading).length) mismatch();
      }
      if (!matchesBlocks(raw, blocks, text => text.replace(/\n/g, ""))) {
        const lines = items.map(item => (item.str || "") + (item.hasEOL ? "\n" : "")).join("");
        if (!matchesBlocks(lines, blocks, layoutText)) mismatch();
      }
    }
  } finally { await task.destroy(); }
}

export async function printPdf(job, { signal, instance = "default", timeout = 30000, buildId, requiredVersion, runtime = createPrintRuntime(launchBrowser, 0), timings = {} } = {}) {
  const dimensions = validatePrintJob(job);
  if (active.has(instance) || process.getuid?.() === 0) throw failure(503, "PRINT_UNAVAILABLE");
  active.add(instance);
  const deadline = AbortSignal.timeout(timeout);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const start = performance.now();
  try {
    cancel.throwIfAborted();
    const styles = await runtime.stylesFor(job.slides, buildId);
    const styled = performance.now();
    timings.styles = styled - start;
    const bytes = await runtime.withBrowser(cancel, timeout, async (context, browser, warm) => {
      timings[warm ? "warm" : "cold"] = performance.now() - styled;
      if (requiredVersion && (await browser.version()).split("/")[1] !== requiredVersion) throw failure(503, "PRINT_VERSION");
      const layout = performance.now();
      const page = await context.newPage();
      await page.setViewport({ width: 1120, height: 630 });
      await page.setJavaScriptEnabled(false);
      await page.setOfflineMode(true);
      await page.setRequestInterception(true);
      page.on("request", req => void (req.url().startsWith("data:") ? req.continue() : req.abort()).catch(() => {}));
      await page.emulateMediaType("print");
      await page.setContent('<!doctype html><html data-theme="' + (job.theme === "light" ? "white" : "dark")
        + '"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; base-uri \'none\'"><style>'
        + styles + '</style></head><body class="slides-export-root"><main class="slides-shell" data-slides-theme="'
        + job.theme + '">' + frames(job.slides, job.images) + "</main></body></html>");
      const overflow = await page.evaluate(measure, dimensions);
      if (overflow) throw failure(422, "PDF_OVERFLOW", overflow);
      const printing = performance.now();
      timings.layout = printing - layout;
      const bytes = await page.pdf({ preferCSSPageSize: true, printBackground: true, scale: 1,
        displayHeaderFooter: false, tagged: false, timeout });
      const verifying = performance.now();
      timings.print = verifying - printing;
      await verifyPdf(bytes, job.slides.map(expectedBlocks));
      cancel.throwIfAborted();
      timings.verify = performance.now() - verifying;
      return bytes;
    });
    cancel.throwIfAborted();
    return bytes;
  } catch (err) {
    if (deadline.aborted || err.name === "TimeoutError") throw failure(504, "PRINT_TIMEOUT");
    if (err.message?.includes("INVALID_PIXEL")) throw failure(400, "INVALID_PIXEL");
    if (err.status) throw err;
    throw failure(503, "PRINT_UNAVAILABLE");
  } finally {
    timings.total = performance.now() - start;
    active.delete(instance);
  }
}

// Executed via CDP only inside an offline, JS-disabled print page to optimize A4 page breaks.
async function paginateDocumentForPdf(marginMm) {
  await Promise.all([...document.images].map(async (img) => {
    try { await img.decode(); } catch { /* broken/missing image handled gracefully */ }
  }));
  void document.body.offsetHeight;
  await document.fonts.ready;

  const pxPerMm = 96 / 25.4;
  const printableWidth = (210 - 32) * pxPerMm;
  const pageHeight = Math.max(200, (297 - 2 * marginMm) * pxPerMm);

  // Scale down overly wide math display blocks or tables so nothing clips horizontally.
  for (const el of document.querySelectorAll(".prose .tydora-math-block .katex-display, .prose table")) {
    const rect = el.getBoundingClientRect();
    if (rect.width > printableWidth + 2) {
      const ratio = Math.max(0.55, printableWidth / rect.width);
      el.style.zoom = String(ratio);
    }
  }

  // Allow tall atomic blocks (>72% of one printable page) to break naturally instead of leaving huge gaps.
  const tallThreshold = pageHeight * 0.72;
  for (const el of document.querySelectorAll(".prose .code-block, .prose .table-scroll, .prose blockquote, .prose .callout, .prose .tydora-math-block")) {
    const rect = el.getBoundingClientRect();
    if (rect.height > tallThreshold) {
      el.classList.add("allow-break");
    }
  }

  // Keep headings together with their following content: if a heading sits near the bottom of a page
  // and its heading + first following block would split across the page boundary, push the heading cleanly.
  const headings = [...document.querySelectorAll(".prose h1, .prose h2, .prose h3, .prose h4, .prose h5, .prose h6")];
  for (const heading of headings) {
    const next = heading.nextElementSibling;
    if (!next) continue;
    const hRect = heading.getBoundingClientRect();
    const nRect = next.getBoundingClientRect();
    const offsetInPage = hRect.top % pageHeight;
    const followHeight = Math.min(nRect.height, 120);
    if (offsetInPage > pageHeight * 0.25 && offsetInPage + hRect.height + followHeight > pageHeight - 8) {
      heading.classList.add("force-page-break-before");
    }
  }
}

export async function printDocumentPdf(job, {
  runtime,
  signal,
  instance = "default",
  timings = {},
  timeout = 30_000,
  requiredVersion,
} = {}) {
  if (!job || typeof job !== "object" || typeof job.html !== "string" || !job.html.trim()) {
    throw failure(400, "INVALID_PRINT_JOB");
  }
  if (Buffer.byteLength(job.html, "utf8") > 24 * 1024 * 1024) {
    throw failure(413, "PRINT_TOO_LARGE");
  }
  const marginMm = Number.isFinite(job.marginMm) ? Math.min(36, Math.max(8, Number(job.marginMm))) : 18;
  if (active.has(instance)) throw failure(503, "PRINT_UNAVAILABLE");
  active.add(instance);
  const start = performance.now();
  const deadline = AbortSignal.timeout(timeout);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const bytes = await runtime.withBrowser(cancel, timeout, async (context, browser, warm) => {
      timings[warm ? "warm" : "cold"] = performance.now() - start;
      if (requiredVersion && (await browser.version()).split("/")[1] !== requiredVersion) {
        throw failure(503, "PRINT_VERSION");
      }
      const layout = performance.now();
      const page = await context.newPage();
      const contentWidth = Math.round((210 - 32) * 96 / 25.4);
      await page.setViewport({ width: contentWidth, height: 1122 });
      await page.setJavaScriptEnabled(false);
      await page.setOfflineMode(true);
      await page.setRequestInterception(true);
      page.on("request", (req) => void (req.url().startsWith("data:") ? req.continue() : req.abort()).catch(() => {}));
      await page.emulateMediaType("print");
      await page.setContent(job.html, { waitUntil: "load" });
      await page.evaluate(paginateDocumentForPdf, marginMm);
      const printing = performance.now();
      timings.layout = printing - layout;
      const pdfBytes = await page.pdf({
        format: "A4",
        preferCSSPageSize: true,
        printBackground: true,
        scale: 1,
        displayHeaderFooter: false,
        tagged: false,
        timeout,
      });
      timings.print = performance.now() - printing;
      cancel.throwIfAborted();
      return Buffer.from(pdfBytes);
    });
    cancel.throwIfAborted();
    return bytes;
  } catch (err) {
    if (deadline.aborted || err.name === "TimeoutError") throw failure(504, "PRINT_TIMEOUT");
    if (err.status) throw err;
    throw failure(503, "PRINT_UNAVAILABLE");
  } finally {
    timings.total = performance.now() - start;
    active.delete(instance);
  }
}
