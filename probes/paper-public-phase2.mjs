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
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePdf(pageCount = 24) {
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
      `Public Reader - Page ${index + 1}`,
      "Alpha line for text selection",
      ...([10, 19].includes(index) ? [`NEEDLE target on page ${index + 1}`] : ["Ordinary searchable text"]),
      ...Array.from({ length: 36 }, (_, line) => `Page ${index + 1} line ${line + 4} ${"range-data-".repeat(20)}`),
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
    this.pdfResponses = [];
    this.workerRequests = [];
    this.readerRequests = [];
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
        if (url.includes("pdf.worker")) this.workerRequests.push(url);
        if (url.includes("/static/paper-reader/")) this.readerRequests.push(url);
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

  async waitFor(expression, label, timeout = 20000) {
    const deadline = Date.now() + timeout;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(150);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 1000), input: document.querySelector('.pdf-page-input input')?.value, pages: Array.from(document.querySelectorAll('.pdf-page')).map((page) => ({ index: page.dataset.pageIndex, canvas: page.querySelector('canvas')?.width, spans: page.querySelectorAll('.textLayer span').length, error: page.querySelector('.pdf-page-error')?.textContent })).filter((page) => page.canvas || page.error) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async setInput(selector, value) {
    await this.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("input not found");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(80);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-public-phase2-"));
const prodRoot = path.join(tmp, "blog-prod");
const demoRoot = path.join(tmp, "blog-demo");
const prodStatic = path.join(tmp, "static-prod");
const demoStatic = path.join(tmp, "static-demo");
const profileDir = path.join(tmp, "browser-profile");
const downloadDir = path.join(tmp, "downloads");
for (const directory of [path.join(prodRoot, "vault"), path.join(demoRoot, "vault"), downloadDir]) {
  fs.mkdirSync(directory, { recursive: true });
}

let prodServer;
let demoServer;
let browser;
let cdp;
let browserErrors = "";
let probeError = null;

try {
  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  const paperId = "00000000-0000-4000-8000-000000000001";
  const pdf = makePdf();
  assert(pdf.length > 4 * 1024 * 1024, "探针 PDF 应足够大以确保首请求可中止并切换 Range");
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  for (const staticDir of [prodStatic, demoStatic]) {
    const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
    fs.mkdirSync(path.dirname(assetPath), { recursive: true });
    fs.writeFileSync(assetPath, pdf);
  }

  const paperMeta = {
    ...shared.createPaperMeta("Phase 2 Public Reader"),
    authors: ["Alice", "张三"],
    pdfUrl,
    pdfHash,
    pageCount: 24,
  };
  const wrongHash = "ab".repeat(32);
  const missingHash = "ef".repeat(32);
  const documents = [
    ["papers/phase2", "Phase 2 Public Reader", shared.setPaperMeta("# 阅读笔记\n\n完整静态正文，React 只增强右侧 PDF。\n\n## 结论\n\n公开阅读器验收。", paperMeta)],
    ["ordinary", "Ordinary Article", "## 普通章节\n\n普通文章正文与 {{Ruby|東京|とうきょう}}。"],
    ["papers/bad-version", "Bad Version", shared.setPaperMeta("版本不匹配探针", { ...paperMeta, pdfHash: wrongHash })],
    ["papers/missing", "Missing PDF", shared.setPaperMeta("加载失败探针", { ...paperMeta, pdfUrl: `/assets/papers/${paperId}/${missingHash}.pdf`, pdfHash: missingHash })],
  ];

  prodServer = await startBlogServer({ rootDir: prodRoot, staticDir: prodStatic, port: 0, noAuth: true, buildId: "dev" });
  demoServer = await startBlogServer({ rootDir: demoRoot, staticDir: demoStatic, port: 0, noAuth: true, basePath: "/demo", buildId: "dev" });
  const prodBase = `http://127.0.0.1:${prodServer.address().port}`;
  const demoBase = `http://127.0.0.1:${demoServer.address().port}/demo`;
  const prodPdfRequests = [];
  const demoPdfRequests = [];
  const recordPdfRequests = (server, target) => server.prependListener("request", (req, res) => {
    if (!req.url?.includes("/assets/papers/")) return;
    const entry = { url: req.url, range: req.headers.range || "", status: 0 };
    target.push(entry);
    res.on("finish", () => { entry.status = res.statusCode; });
  });
  recordPdfRequests(prodServer, prodPdfRequests);
  recordPdfRequests(demoServer, demoPdfRequests);
  for (const base of [prodBase, demoBase]) {
    for (const [slug, title, body] of documents) {
      const created = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, title, md: body }),
      });
      assert.equal(created.status, 201, await created.text());
      const published = await fetch(`${base}/api/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      assert.equal(published.status, 200, await published.text());
    }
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
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir, eventsEnabled: true });

  await cdp.send("Page.navigate", { url: `${prodBase}/papers/phase2.html` });
  await cdp.waitFor(`document.querySelector('.paper-reader-app .pdf-page[data-page-index="0"] .textLayer span')`, "公开 Reader 首页");
  const initial = await cdp.eval(`(() => ({
    pageHosts: document.querySelectorAll('.pdf-page').length,
    rendered: Array.from(document.querySelectorAll('.pdf-page canvas')).filter((canvas) => canvas.width > 0).length,
    pageCount: document.querySelector('.pdf-page-input span').textContent,
    staticText: document.querySelector('.paper-prose').textContent,
    fallback: !!document.querySelector('[data-paper-reader-fallback]'),
    scripts: Array.from(document.scripts).map((script) => script.src).filter(Boolean),
    styles: Array.from(document.querySelectorAll('link[rel=stylesheet]')).map((link) => link.href),
  }))()`);
  assert.equal(initial.pageHosts, 24);
  assert(initial.rendered > 0 && initial.rendered < 8, `初始不应全量渲染：${initial.rendered}/24`);
  assert(initial.pageCount.includes("24"));
  assert(initial.staticText.includes("完整静态正文"));
  assert.equal(initial.fallback, false);
  assert(initial.scripts.some((src) => src.includes("/static/paper-reader/assets/paper-reader-")));
  assert(initial.styles.some((href) => href.includes("/static/paper-reader/assets/paper-reader-")));
  assert(cdp.workerRequests.length > 0, "PDF Worker 未加载");
  console.log(`[PASS] 独立 React Reader、Worker、24 页占位与按需渲染（初始 ${initial.rendered}/24）`);

  await cdp.setInput(".pdf-page-input input", "12");
  await cdp.eval(`document.querySelector('.pdf-page-input input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '12' && document.querySelector('.pdf-page[data-page-index="11"] .textLayer span')`, "跳转第 12 页");
  await cdp.eval(`document.querySelector('button[title="上一页"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '11'`, "上一页");
  await cdp.eval(`document.querySelector('button[title="下一页"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '12'`, "下一页");
  console.log("[PASS] 连续滚动中的指定页、上一页与下一页");

  const beforeZoom = await cdp.eval(`document.querySelector('.pdf-page[data-page-index="11"] canvas').getBoundingClientRect().width`);
  await cdp.eval(`document.querySelector('button[title="放大"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="11"] canvas').getBoundingClientRect().width > ${beforeZoom + 5}`, "放大重渲染");
  await cdp.eval(`document.querySelector('button[title="缩小"]').click()`);
  await cdp.eval(`document.querySelector('button[title="适应宽度"]').click()`);
  await cdp.waitFor(`document.querySelector('button[title="适应宽度"]').classList.contains('active')`, "适应宽度");
  await cdp.eval(`document.querySelector('button[title="适应页面"]').click()`);
  await cdp.waitFor(`document.querySelector('button[title="适应页面"]').classList.contains('active')`, "适应页面");
  console.log("[PASS] 放大、缩小、适应宽度与适应页面");

  await cdp.eval(`document.querySelector('button[title="全文搜索"]').click()`);
  await cdp.setInput(".pdf-search-bar input", "NEEDLE");
  await cdp.eval(`Array.from(document.querySelectorAll('.pdf-search-bar button')).find((button) => button.textContent === '搜索').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-search-bar [role=status]')?.textContent.includes('1/2')`, "全文搜索两处命中");
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="10"] .pdf-search-hit')`, "搜索命中高亮");
  await cdp.eval(`document.querySelector('button[title="下一处命中"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-search-bar [role=status]')?.textContent.includes('2/2') && document.querySelector('.pdf-page-input input')?.value === '20'`, "下一处搜索命中");
  console.log("[PASS] 全文搜索、命中高亮、结果计数与跳转");

  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="0"] canvas')?.width === 0`, "首页离屏释放");
  const released = await cdp.eval(`({ first: document.querySelector('.pdf-page[data-page-index="0"] canvas').width, rendered: Array.from(document.querySelectorAll('.pdf-page canvas')).filter((canvas) => canvas.width > 0).length })`);
  assert.equal(released.first, 0);
  assert(released.rendered < 8, `翻页后不应累积 Canvas：${released.rendered}`);
  console.log(`[PASS] 离屏 Canvas 位图与文本层释放（当前 ${released.rendered}/24）`);

  await cdp.eval(`document.querySelector('a[title="下载原始 PDF"]').click()`);
  let downloaded = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (fs.readdirSync(downloadDir).some((name) => name.endsWith(".pdf"))) {
      downloaded = true;
      break;
    }
    await sleep(100);
  }
  assert(downloaded, "原始 PDF 下载未产生文件");
  const downloadedName = fs.readdirSync(downloadDir).find((name) => name.endsWith(".pdf"));
  assert.deepEqual(fs.readFileSync(path.join(downloadDir, downloadedName)), pdf);
  assert(prodPdfRequests.some((request) => request.range?.startsWith("bytes=") && request.status === 206), `Worker 未使用 HTTP Range：${JSON.stringify(prodPdfRequests)}`);
  console.log("[PASS] 原始 PDF 逐字节下载与真实 HTTP 206 Range 响应");

  const ordinaryReaderRequests = cdp.readerRequests.length;
  await cdp.send("Page.navigate", { url: `${prodBase}/ordinary.html` });
  await cdp.waitFor(`document.querySelector('.article-shell')`, "普通文章回归");
  const ordinary = await cdp.eval(`({ paper: !!document.querySelector('.paper-reader-app, #paper-manifest'), reader: Array.from(document.scripts).some((script) => script.src.includes('paper-reader')), ruby: document.querySelector('ruby')?.textContent })`);
  assert.equal(ordinary.paper, false);
  assert.equal(ordinary.reader, false);
  assert(ordinary.ruby.includes("東京"));
  assert.equal(cdp.readerRequests.length, ordinaryReaderRequests);
  console.log("[PASS] 普通文章不加载 React Reader/PDF.js，Ruby 正文保持正常");

  await cdp.send("Emulation.setScriptExecutionDisabled", { value: true });
  await cdp.send("Page.navigate", { url: `${prodBase}/papers/phase2.html` });
  await cdp.waitFor(`document.querySelector('[data-paper-reader-fallback] .paper-pdf-link')`, "无 JS 原始 PDF 降级");
  assert(await cdp.eval(`document.querySelector('.paper-prose').textContent.includes('完整静态正文')`));
  await cdp.send("Emulation.setScriptExecutionDisabled", { value: false });
  console.log("[PASS] JavaScript 禁用时静态正文与原始 PDF 入口保留");

  await cdp.send("Page.navigate", { url: `${demoBase}/papers/phase2.html` });
  await cdp.waitFor(`document.querySelector('.paper-reader-app .pdf-page[data-page-index="0"] .textLayer span')`, "Demo Reader");
  const demo = await cdp.eval(`({ manifest: JSON.parse(document.getElementById('paper-manifest').textContent), script: Array.from(document.scripts).map((script) => script.src).find((src) => src.includes('paper-reader-')) })`);
  assert.equal(demo.manifest.pdfUrl, `/demo${pdfUrl}`);
  assert(demo.script.includes("/demo/static/paper-reader/"));
  assert(demoPdfRequests.some((request) => request.url.includes(`/demo/assets/papers/${paperId}/`) && request.status === 206));
  console.log("[PASS] Demo PDF、Reader 入口与静态资源路径前缀");

  await cdp.send("Page.navigate", { url: `${prodBase}/papers/bad-version.html` });
  await cdp.waitFor(`document.querySelector('.paper-reader-config-error')?.textContent.includes('版本哈希不一致')`, "PDF 版本校验");
  assert(await cdp.eval(`!!document.querySelector('[data-paper-reader-fallback]') && !document.querySelector('.paper-reader-app')`));
  console.log("[PASS] Manifest 路径与 SHA-256 不匹配时拒绝加载并保留降级入口");

  await cdp.send("Page.navigate", { url: `${prodBase}/papers/missing.html` });
  await cdp.waitFor(`document.querySelector('.pdf-error button')?.textContent === '重试加载'`, "PDF 加载错误");
  const failedBefore = prodPdfRequests.filter((request) => request.url.includes(`${missingHash}.pdf`) && request.status === 404).length;
  await cdp.eval(`document.querySelector('.pdf-error button').click()`);
  await cdp.waitFor(`!!document.querySelector('.pdf-loading, .pdf-error')`, "重试状态");
  await sleep(700);
  const failedAfter = prodPdfRequests.filter((request) => request.url.includes(`${missingHash}.pdf`) && request.status === 404).length;
  assert(failedAfter > failedBefore, "重试未发起新 PDF 请求");
  assert(await cdp.eval(`document.querySelector('.pdf-error a')?.getAttribute('href') === ${JSON.stringify(`/assets/papers/${paperId}/${missingHash}.pdf`)}`));
  console.log("[PASS] 加载失败提示、真实重试与原始 PDF 降级链接");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.send("Page.navigate", { url: `${prodBase}/papers/phase2.html` });
  await cdp.waitFor(`document.querySelector('.paper-workspace')?.dataset.paperReady === 'true'`, "手机工作区");
  await cdp.eval(`document.querySelector('[data-paper-panel="pdf"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-reader-app .textLayer span')`, "手机公开 Reader");
  assert(await cdp.eval(`document.documentElement.scrollWidth <= innerWidth`), "手机页面不应横向溢出");
  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log("[PASS] 390px 手机视口可用、无页面级横向溢出、Runtime 异常为 0");
  console.log("Phase 2 public React Reader browser probe passed.");
} catch (error) {
  probeError = error;
} finally {
  if (cdp) {
    await cdp.send("Browser.close").catch(() => {});
    cdp.close();
  }
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise((resolve) => browser.once("exit", resolve)), sleep(2000)]);
    if (browser.exitCode === null) browser.kill();
  }
  for (const server of [prodServer, demoServer]) {
    if (server) await new Promise((resolve) => server.close(resolve));
  }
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
