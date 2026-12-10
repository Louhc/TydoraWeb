import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BROWSER_PATHS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePdf(pageCount = 48) {
  const fontObject = pageCount + 3;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(" ")}] /Count ${pageCount} >>`,
  ];
  for (let index = 0; index < pageCount; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObject} 0 R >> >> /Contents ${fontObject + index + 1} 0 R >>`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let index = 0; index < pageCount; index++) {
    const lines = [
      `Phase 6 Reader - Page ${index + 1}`,
      "Top middle and bottom anchor regression",
      ...Array.from({ length: 38 }, (_, line) => `Page ${index + 1} line ${line + 4} ${"canvas-release-".repeat(12)}`),
    ];
    const stream = `BT /F1 12 Tf 40 760 Td ${lines.map((line) => `(${line}) Tj 0 -19 Td`).join(" ")} ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  let pdf = `%PDF-1.4\n%${"x".repeat(4 * 1024 * 1024)}\n`;
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.readerRequests = [];
    this.workerRequests = [];
    this.pdfResponses = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } else if (message.method === "Runtime.exceptionThrown") {
        this.errors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || "unknown exception");
      } else if (message.method === "Network.requestWillBeSent") {
        const url = message.params?.request?.url || "";
        if (url.includes("/static/paper-reader/")) this.readerRequests.push(url);
        if (url.includes("pdf.worker")) this.workerRequests.push(url);
      } else if (message.method === "Network.responseReceived" && message.params?.response?.url?.includes("/assets/papers/")) {
        this.pdfResponses.push({ url: message.params.response.url, status: message.params.response.status });
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }

  async waitFor(expression, label, timeout = 25000) {
    const deadline = Date.now() + timeout;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(120);
    }
    const diagnostic = await this.eval(`({ url: location.href, ready: document.readyState, scroll: { y: window.scrollY, doc: document.documentElement.scrollTop, max: document.documentElement.scrollHeight - document.documentElement.clientHeight }, progress: document.getElementById('reading-progress-bar')?.style.width, activeToc: Array.from(document.querySelectorAll('.toc-link.active')).map((node) => node.textContent), text: document.body?.innerText?.slice(0, 800), page: document.querySelector('.pdf-page-input input')?.value, message: document.querySelector('.paper-reader-anchor-message')?.textContent, error: document.querySelector('.pdf-error')?.textContent, pages: Array.from(document.querySelectorAll('.pdf-page')).map((page) => ({ index: page.dataset.pageIndex, canvas: page.querySelector('canvas')?.width, highlights: page.querySelectorAll('.pdf-anchor-highlight').length })).filter((page) => page.canvas || page.highlights), exceptions: ${JSON.stringify(this.errors)} })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}`);
  }

  async click(selector) {
    const point = await this.eval(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw new Error('missing click target');
      element.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }

  async setInput(selector, value, enter = false) {
    await this.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error('input not found');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (${enter}) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-public-phase6-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

let server;
let browser;
let cdp;
let pdfDelay = null;
let releasePdfDelay = null;
let browserErrors = "";
let probeError = null;

try {
  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  const paperId = "00000000-0000-4000-8000-000000000006";
  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, pdf);
  const imagePath = path.join(staticDir, "assets", "phase6-pixel.png");
  fs.mkdirSync(path.dirname(imagePath), { recursive: true });
  fs.writeFileSync(imagePath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));

  const anchors = [
    { anchorId: "phase6-top", label: "首页页首", kind: "text", pageIndex: 0, pdfHash, rects: [[72, 710, 400, 735]], quote: "top" },
    { anchorId: "phase6-middle", label: "第二页中部多行", kind: "text", pageIndex: 1, pdfHash, rects: [[72, 390, 400, 420], [72, 350, 360, 380]], quote: "middle" },
    { anchorId: "phase6-bottom", label: "第三页页底", kind: "region", pageIndex: 2, pdfHash, rects: [[72, 20, 400, 45]] },
    { anchorId: "phase6-end", label: "末页页首", kind: "page", pageIndex: 47, pdfHash, rects: [] },
  ];
  const meta = { ...shared.createPaperMeta("Phase 6 Final Reader"), authors: ["Alice"], pdfUrl, pdfHash, pageCount: 48 };
  const paperBody = shared.setPaperMeta([
    "# 最终验收笔记",
    ...anchors.map((anchor) => shared.serializePaperRef(anchor)),
    ...Array.from({ length: 8 }, (_, index) => `论文正文段落 ${index + 1}`),
  ].join("\n\n"), meta);
  const missingHash = "ef".repeat(32);
  const missingUrl = `/assets/papers/${paperId}/${missingHash}.pdf`;
  const missingAnchor = { ...anchors[0], anchorId: "phase6-missing-anchor", pdfHash: missingHash };
  const missingBody = shared.setPaperMeta(shared.serializePaperRef(missingAnchor), { ...meta, pdfUrl: missingUrl, pdfHash: missingHash, pageCount: 1 });
  const ordinaryBody = [
    "# 普通文章第一章",
    ...Array.from({ length: 14 }, (_, index) => `普通博客回归段落 ${index + 1}，保持原有文档滚动。`),
    "![单像素图片](/assets/phase6-pixel.png)",
    "## 数学与代码",
    "行内公式 $x^2+y^2=z^2$ 与块级公式：",
    "$$\\int_0^1 x^2\\,dx=\\frac13$$",
    "```js\nconst ordinaryPhase6 = true;\n```",
    "## 最后一章",
    ...Array.from({ length: 14 }, (_, index) => `普通博客结尾段落 ${index + 1}。`),
  ].join("\n\n");

  server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    buildId: "dev",
    vaultFsOps: {
      stat: async (target, ...args) => {
        if (pdfDelay && String(target).endsWith(`${pdfHash}.pdf`)) await pdfDelay;
        return fs.promises.stat(target, ...args);
      },
    },
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [slug, title, md] of [
    ["papers/phase6", "Phase 6 Final Reader", paperBody],
    ["papers/phase6-missing", "Phase 6 Missing PDF", missingBody],
    ["ordinary-phase6", "Ordinary Phase 6 Regression", ordinaryBody],
  ]) {
    const created = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, title, md }),
    });
    assert.equal(created.status, 201, await created.text());
    const published = await fetch(`${base}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug }),
    });
    assert.equal(published.status, 200, await published.text());
  }

  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  browser.stderr.on("data", (chunk) => { browserErrors = (browserErrors + chunk).slice(-4000); });

  let cdpPort;
  for (let attempt = 0; attempt < 100; attempt++) {
    const activePort = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(activePort)) {
      cdpPort = Number(fs.readFileSync(activePort, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, `CDP 未启动：${browserErrors}`);
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  cdp = new CDP(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Network.enable");
  await cdp.send("Browser.grantPermissions", { origin: base, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }).catch(() => {});

  await cdp.send("Page.navigate", { url: `${base}/ordinary-phase6.html` });
  await cdp.waitFor(`document.querySelector('.article-shell') && document.querySelector('.katex') && document.querySelector('.article-shell img')?.complete`, "普通文章富内容");
  const ordinary = await cdp.eval(`({ math: document.querySelectorAll('.article-shell .katex').length, code: document.querySelectorAll('.article-shell pre').length, image: document.querySelector('.article-shell img')?.naturalWidth, toc: document.querySelectorAll('.toc-link').length, reader: document.querySelectorAll('#paper-reader-root, .paper-workspace').length })`);
  assert(ordinary.math > 0 && ordinary.code > 0 && ordinary.image === 1 && ordinary.toc >= 3, JSON.stringify(ordinary));
  assert.equal(ordinary.reader, 0);
  await cdp.eval(`window.scrollTo(0, document.documentElement.scrollHeight)`);
  await cdp.waitFor(`parseFloat(document.getElementById('reading-progress-bar').style.width) > 95 && document.querySelectorAll('.toc-link.active').length > 0 && Array.from(document.querySelectorAll('.toc-link.active')).every((node) => node.textContent === '最后一章')`, "普通文章阅读进度与 ScrollSpy");
  await cdp.click('[data-copy-code]');
  await cdp.waitFor(`document.querySelector('[data-copy-code]')?.classList.contains('copied')`, "普通文章代码复制");
  await cdp.eval(`document.getElementById('theme-toggle').click()`);
  await cdp.waitFor(`document.documentElement.dataset.theme === 'white'`, "普通文章主题切换");
  await cdp.eval(`document.getElementById('theme-toggle').click()`);
  await cdp.waitFor(`document.documentElement.dataset.theme === 'black-yellow'`, "恢复深色主题");

  await cdp.send("Page.navigate", { url: `${base}/` });
  await cdp.waitFor(`document.getElementById('blog-index')`, "首页搜索索引");
  await cdp.click('[data-open-search]');
  await cdp.setInput('#search-input', 'Ordinary Phase 6 Regression');
  await cdp.waitFor(`document.querySelectorAll('#search-results .search-item').length === 1 && document.querySelector('#search-results .search-item-title')?.textContent === 'Ordinary Phase 6 Regression'`, "普通博客文章搜索");
  assert.equal(cdp.readerRequests.length, 0, "普通博客不得请求 Reader 资源");
  assert.equal(cdp.workerRequests.length, 0, "普通博客不得请求 PDF Worker");
  console.log("[PASS] 普通博客布局、目录、主题、图片、数学、代码、复制、文章搜索和阅读进度；React/PDF.js 请求为 0");

  const pageUrl = `${base}/papers/phase6.html`;
  await cdp.send("Page.navigate", { url: pageUrl });
  await cdp.waitFor(`document.querySelector('.paper-reader-app .pdf-page[data-page-index="0"] .textLayer span')`, "大型 PDF 首页");
  const initial = await cdp.eval(`({ hosts: document.querySelectorAll('.pdf-page').length, active: Array.from(document.querySelectorAll('.pdf-page canvas')).filter((canvas) => canvas.width > 0).length })`);
  assert.equal(initial.hosts, 48);
  assert(initial.active <= 5, JSON.stringify(initial));
  assert.equal(cdp.readerRequests.filter((url) => /paper-reader-[^/]+\.js/.test(url)).length, 1);
  assert.equal(cdp.workerRequests.length, 1);
  console.log(`[PASS] 48 页大型 PDF 仅挂载一次 Reader/Worker，初始活动 Canvas ${initial.active}/48`);

  const locate = async (anchorId, pageNumber, highlightCount) => {
    await cdp.eval(`document.querySelector('[data-paper-anchor="${anchorId}"]').click()`);
    await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '${pageNumber}' && document.querySelectorAll('.pdf-page[data-page-index="${pageNumber - 1}"] .pdf-anchor-highlight').length === ${highlightCount}`, `${anchorId} 定位`);
  };
  await locate("phase6-top", 1, 1);
  const top = await cdp.eval(`(() => { const page = document.querySelector('.pdf-page[data-page-index="0"]'); const rect = page.querySelector('.pdf-anchor-highlight'); const scale = page.querySelector('canvas').getBoundingClientRect().width / 612; return { left: parseFloat(rect.style.left), top: parseFloat(rect.style.top), height: parseFloat(rect.style.height), expected: [72 * scale, (792 - 735) * scale, 25 * scale] }; })()`);
  [top.left, top.top, top.height].forEach((value, index) => assert(Math.abs(value - top.expected[index]) < 0.2, JSON.stringify(top)));
  await locate("phase6-middle", 2, 2);
  assert(await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop > document.querySelector('.pdf-page[data-page-index="1"]').offsetTop`));
  await locate("phase6-bottom", 3, 1);
  assert(await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop > document.querySelector('.pdf-page[data-page-index="2"]').offsetTop`));
  console.log("[PASS] 页首、页中多行多矩形、页底 Anchor 均精确滚动并高亮");

  await locate("phase6-middle", 2, 2);
  const beforeZoom = await cdp.eval(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width`);
  await cdp.click('button[title="放大"]');
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width > ${beforeZoom + 5}`, "缩放后目标页重渲染");
  await locate("phase6-middle", 2, 2);
  const zoomed = await cdp.eval(`(() => { const page = document.querySelector('.pdf-page[data-page-index="1"]'); const rect = page.querySelector('.pdf-anchor-highlight'); return { width: parseFloat(rect.style.width), expected: 328 * page.querySelector('canvas').getBoundingClientRect().width / 612 }; })()`);
  assert(Math.abs(zoomed.width - zoomed.expected) < 0.2);

  await cdp.click('button[title="顺时针旋转"]');
  await cdp.waitFor(`(() => { const canvas = document.querySelector('.pdf-page[data-page-index="1"] canvas'); const rect = canvas.getBoundingClientRect(); return rect.width > rect.height && document.querySelector('.pdf-page[data-page-index="1"] .textLayer span'); })()`, "顺时针旋转 90 度");
  await locate("phase6-middle", 2, 2);
  const rotated = await cdp.eval(`(() => { const page = document.querySelector('.pdf-page[data-page-index="1"]'); const rect = page.querySelector('.pdf-anchor-highlight'); const scale = page.getBoundingClientRect().width / 792; return { actual: [parseFloat(rect.style.left), parseFloat(rect.style.top), parseFloat(rect.style.width), parseFloat(rect.style.height)], expected: [390 * scale, 72 * scale, 30 * scale, 328 * scale] }; })()`);
  rotated.actual.forEach((value, index) => assert(Math.abs(value - rotated.expected[index]) < 0.25, JSON.stringify(rotated)));
  console.log("[PASS] 不同缩放与顺时针 90 度旋转后，Anchor 仍按 PDF 原始坐标换算");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  const beforeFit = await cdp.eval(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width`);
  await cdp.click('button[title="适应宽度"]');
  await cdp.waitFor(`Math.abs(document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width - ${beforeFit}) > 5`, "窗口变化后重新适应宽度");
  await locate("phase6-bottom", 3, 1);
  assert(await cdp.eval(`document.querySelectorAll('.pdf-page[data-page-index="2"] .pdf-anchor-highlight').length === 1`));
  console.log("[PASS] 桌面窗口尺寸变化与重新适配后 Anchor 定位稳定");

  for (const page of [9, 17, 33, 48, 12, 40]) {
    await cdp.setInput('.pdf-page-input input', String(page), true);
    await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '${page}' && document.querySelector('.pdf-page[data-page-index="${page - 1}"] .textLayer span')`, `跳转到第 ${page} 页`);
    const active = await cdp.eval(`Array.from(document.querySelectorAll('.pdf-page canvas')).filter((canvas) => canvas.width > 0).length`);
    assert(active <= 8, `第 ${page} 页活动 Canvas 累积：${active}`);
  }
  assert.equal(await cdp.eval(`document.querySelector('.pdf-page[data-page-index="0"] canvas').width`), 0);
  assert(cdp.pdfResponses.some((response) => response.status === 206), "大型 PDF 应产生真实 206 Range 响应");
  console.log("[PASS] 大型 PDF 连续跨页不积累无用 Canvas，首页位图释放且使用 HTTP Range");

  await cdp.send("Network.clearBrowserCache");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  pdfDelay = new Promise((resolve) => { releasePdfDelay = resolve; });
  await cdp.send("Page.navigate", { url: `${pageUrl}?delayed=1#paperref=phase6-middle` });
  await cdp.waitFor(`document.querySelector('.paper-reader-anchor-message.status')?.textContent.includes('PDF 加载完成后') && document.querySelectorAll('.paper-reader-app .textLayer span').length === 0`, "PDF 延迟期间保留 Anchor 请求");
  releasePdfDelay();
  releasePdfDelay = null;
  pdfDelay = null;
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '2' && document.querySelectorAll('.pdf-page[data-page-index="1"] .pdf-anchor-highlight').length === 2`, "延迟加载完成后 Anchor 直达");
  console.log("[PASS] PDF 延迟加载时保留 URL Anchor，加载后等待渲染并精确直达");

  await cdp.send("Page.navigate", { url: `${base}/papers/phase6-missing.html#paperref=phase6-missing-anchor` });
  await cdp.waitFor(`document.querySelector('.pdf-error a') && document.querySelector('.paper-reader-anchor-message.status')?.textContent.includes('PDF 加载完成后')`, "PDF 加载失败与 Anchor 降级");
  assert.equal(await cdp.eval(`document.querySelectorAll('.pdf-anchor-highlight').length`), 0);
  assert.equal(await cdp.eval(`document.querySelector('.pdf-error a')?.getAttribute('href')`), missingUrl);
  console.log("[PASS] Anchor 初始化遇到 PDF 加载失败时显示错误与原始 PDF 降级，不执行错误定位");

  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log("[PASS] Phase 6 新增综合场景 Runtime 异常为 0");
  console.log("Phase 6 final browser regression and performance probe passed.");
} catch (error) {
  probeError = error;
} finally {
  if (releasePdfDelay) releasePdfDelay();
  if (cdp) {
    await cdp.send("Browser.close").catch(() => {});
    cdp.close();
  }
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise((resolve) => browser.once("exit", resolve)), sleep(2000)]);
    if (browser.exitCode === null) browser.kill();
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      break;
    } catch (error) {
      if (attempt === 19) console.error(`临时目录清理失败：${error.message}`);
      else await sleep(250);
    }
  }
}

if (probeError) {
  console.error(probeError);
  if (browserErrors) console.error(browserErrors);
  process.exitCode = 1;
}
