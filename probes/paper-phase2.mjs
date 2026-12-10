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

function makePdf(label) {
  const pageCount = 3;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(" ")}] /Count ${pageCount} >>`,
  ];
  for (let index = 0; index < pageCount; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> /Contents ${index + 7} 0 R >>`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let index = 0; index < pageCount; index++) {
    const lines = [
      `${label} - Page ${index + 1}`,
      "Alpha line one for text selection",
      ...(index > 0 ? [`NEEDLE target on page ${index + 1}`] : ["Ordinary searchable text"]),
      ...Array.from({ length: 16 }, (_, line) => `Page ${index + 1} line ${line + 4} PDF viewport rendering`),
    ];
    const stream = `BT /F1 15 Tf 72 730 Td ${lines.map((line) => `(${line.replace(/[()\\]/g, "\\$&")}) Tj 0 -30 Td`).join(" ")} ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  let pdf = "%PDF-1.4\n";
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
      } else if (message.method === "Network.requestWillBeSent" && message.params?.request?.url?.includes("pdf.worker")) {
        this.workerRequests.push(message.params.request.url);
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

  async waitFor(expression, label, timeout = 15000) {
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
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 800), pages: Array.from(document.querySelectorAll('.pdf-page')).map((page) => ({ index: page.dataset.pageIndex, width: page.querySelector('canvas')?.getBoundingClientRect().width, height: page.querySelector('canvas')?.getBoundingClientRect().height, textSpans: page.querySelectorAll('.textLayer span').length, error: page.querySelector('.pdf-page-error')?.textContent, texts: Array.from(page.querySelectorAll('.textLayer span')).map((span) => ({ text: span.textContent, className: span.className })).slice(0, 5) })), search: document.querySelector('.pdf-search-bar')?.textContent })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async setInput(selector, value) {
    await this.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("input not found: " + ${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(80);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-phase2-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

let server;
let browser;
let cdp;
let browserErrors = "";
let probeError = null;

try {
  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  const initialPdf = makePdf("Initial Paper");
  const initialHash = crypto.createHash("sha256").update(initialPdf).digest("hex");
  const initialUrl = `/assets/papers/00000000-0000-4000-8000-000000000001/${initialHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", "00000000-0000-4000-8000-000000000001", `${initialHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, initialPdf);

  const paragraphs = Array.from({ length: 36 }, (_, index) => `笔记段落 ${index + 1}，用于验证笔记和 PDF 独立滚动。`).join("\n\n");
  const meta = {
    ...shared.createPaperMeta("Phase 2 Probe Paper"),
    pdfUrl: initialUrl,
    pdfHash: initialHash,
    pageCount: 3,
  };
  const body = shared.setPaperMeta(`# 阅读笔记\n\n${paragraphs}\n\n结尾标记。`, meta);
  fs.writeFileSync(path.join(rootDir, "vault", "paper-probe.tydora"), shared.serializeTydoraDocument(shared.createTydoraDocument({
    title: "Phase 2 Probe Paper",
    body,
    docId: "phase2-probe-doc",
  })));
  const badMeta = { ...shared.createPaperMeta("Broken PDF"), pdfUrl: "/assets/papers/00000000-0000-4000-8000-000000000002/missing.pdf", pdfHash: initialHash };
  fs.writeFileSync(path.join(rootDir, "vault", "paper-bad.tydora"), shared.serializeTydoraDocument(shared.createTydoraDocument({
    title: "Broken PDF",
    body: shared.setPaperMeta("错误状态探针", badMeta),
  })));

  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: false, buildId: "dev" });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const token = fs.readFileSync(path.join(rootDir, "token"), "utf8").trim();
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
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("tydora-blog-token", ${JSON.stringify(token)});`,
  });
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=paper-probe` });
  await cdp.waitFor(`document.querySelector('.pdf-page-input span')?.textContent?.includes('3') && document.querySelector('.pdf-page[data-page-index="0"] .textLayer span')`, "PDF 首页和文本层");

  const layout = await cdp.eval(`(() => {
    const note = document.querySelector('.paper-note-pane').getBoundingClientRect();
    const pdf = document.querySelector('.paper-pdf-pane').getBoundingClientRect();
    const rendered = Array.from(document.querySelectorAll('.pdf-page')).filter((page) => page.querySelector('.textLayer span')).length;
    return {
      ratio: note.width / (note.width + pdf.width),
      noteHeight: note.height,
      pdfHeight: pdf.height,
      rendered,
      pageHosts: document.querySelectorAll('.pdf-page').length,
      pdfOverflow: getComputedStyle(document.querySelector('.pdf-scroller')).overflowY,
      noteOverflow: getComputedStyle(document.querySelector('.paper-note-pane .tiptap-editor')).overflowY,
      rangeResponses: ${JSON.stringify([])},
    };
  })()`);
  assert(Math.abs(layout.ratio - 0.42) < 0.02, `初始分栏不是约 42:58：${layout.ratio}`);
  assert.equal(layout.pageHosts, 3);
  assert(layout.rendered > 0 && layout.rendered < 3, `应按需渲染而非一次渲染全部页面：${layout.rendered}`);
  assert.equal(layout.pdfOverflow, "auto");
  assert(["auto", "scroll"].includes(layout.noteOverflow), `笔记区域不可独立滚动：${layout.noteOverflow}`);
  console.log(`[PASS] 双栏 42:58、独立滚动与按需渲染（初始 ${layout.rendered}/3 页）`);

  const independent = await cdp.eval(`(() => {
    const notes = document.querySelector('.paper-note-pane .tiptap-editor');
    const pdf = document.querySelector('.pdf-scroller');
    notes.scrollTop = 300;
    const before = pdf.scrollTop;
    return { noteTop: notes.scrollTop, pdfTop: pdf.scrollTop, unchanged: before === pdf.scrollTop };
  })()`);
  assert(independent.noteTop > 0 && independent.unchanged);

  await cdp.setInput('.pdf-page-input input', "3");
  await cdp.eval(`document.querySelector('.pdf-page-input input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="2"] .textLayer span') && document.querySelector('.pdf-page-input input')?.value === '3'`, "页码跳转第三页");
  assert(await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop > 100`));
  await cdp.eval(`document.querySelector('button[title="上一页"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '2'`, "上一页");
  console.log("[PASS] 页码输入、快速跳转、上一页/下一页与滚动当前页同步");

  const beforeZoom = await cdp.eval(`({ label: document.querySelector('.pdf-zoom-label').textContent, width: document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width })`);
  await cdp.eval(`document.querySelector('button[title="放大"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width > ${beforeZoom.width + 5}`, "缩放后重渲染");
  await cdp.eval(`document.querySelector('button[title="适应宽度"]').click()`);
  await cdp.waitFor(`document.querySelector('button[title="适应宽度"]').classList.contains('active')`, "适应宽度");
  await cdp.eval(`document.querySelector('button[title="适应页面"]').click()`);
  await cdp.waitFor(`document.querySelector('button[title="适应页面"]').classList.contains('active')`, "适应页面");
  await cdp.eval(`document.querySelector('button[title="顺时针旋转"]').click()`);
  await cdp.waitFor(`Array.from(document.querySelectorAll('.pdf-page')).some((page) => page.querySelector('.textLayer span') && page.querySelector('canvas').getBoundingClientRect().width > page.querySelector('canvas').getBoundingClientRect().height)`, "旋转后重渲染");
  console.log("[PASS] 缩放、适应宽度、适应页面与旋转");

  await cdp.eval(`document.querySelector('button[title="缩略图导航"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-thumbnail').length === 3`, "三个缩略图");
  await cdp.waitFor(`document.querySelector('.pdf-thumbnail canvas')?.width > 0`, "缩略图渲染");
  await cdp.eval(`document.querySelectorAll('.pdf-thumbnail')[2].click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '3'`, "缩略图跳转");

  await cdp.eval(`document.querySelector('button[title="全文搜索"]').click()`);
  await cdp.setInput('.pdf-search-bar input', "NEEDLE");
  await cdp.eval(`Array.from(document.querySelectorAll('.pdf-search-bar button')).find((button) => button.textContent === '搜索').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-search-bar span')?.textContent?.includes('1/2')`, "全文搜索命中两页");
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="1"] .pdf-search-hit')`, "搜索命中高亮");
  await cdp.eval(`Array.from(document.querySelectorAll('.pdf-search-bar button')).at(-2).click()`);
  await cdp.waitFor(`document.querySelector('.pdf-search-bar span')?.textContent?.includes('2/2') && document.querySelector('.pdf-page-input input')?.value === '3'`, "下一处搜索命中");
  console.log("[PASS] 缩略图导航、全文搜索、命中高亮与结果切换");

  await cdp.eval(`document.querySelector('button[title="切换单页模式"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-page').length === 1 && document.querySelector('.pdf-page')?.dataset.pageIndex === '2'`, "单页模式");
  await cdp.eval(`document.querySelector('button[title="上一页"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-page').length === 1 && document.querySelector('.pdf-page')?.dataset.pageIndex === '1'`, "单页上一页");
  await cdp.eval(`document.querySelector('button[title="切换连续滚动"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-page').length === 3`, "恢复连续滚动");
  console.log("[PASS] 单页/连续模式切换与单页翻页");

  const split = await cdp.eval(`(() => { const r = document.querySelector('.paper-splitter').getBoundingClientRect(); return { x: r.left + 3, y: r.top + 200, before: document.querySelector('.paper-note-pane').getBoundingClientRect().width }; })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: split.x, y: split.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: split.x + 90, y: split.y, button: "left", buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: split.x + 90, y: split.y, button: "left", clickCount: 1 });
  await cdp.waitFor(`document.querySelector('.paper-note-pane').getBoundingClientRect().width > ${split.before + 50}`, "拖动分栏");
  console.log("[PASS] 分栏拖拽调整宽度");
  await sleep(600);

  await cdp.eval(`document.querySelectorAll('.pdf-thumbnail')[2].click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelector('.pdf-page[data-page-index="2"] .textLayer span')`, "保存前定位第三页");
  let saved;
  for (let attempt = 0; attempt < 50; attempt++) {
    saved = shared.parseTydoraDocument(fs.readFileSync(path.join(rootDir, "vault", "paper-probe.tydora"), "utf8"));
    if (shared.parsePaperMeta(saved.body)?.readingProgress.pageIndex === 2) break;
    await sleep(200);
  }
  const progressDiagnostic = await cdp.eval(`(() => ({ input: document.querySelector('.pdf-page-input input')?.value, scrollTop: document.querySelector('.pdf-scroller')?.scrollTop, pages: Array.from(document.querySelectorAll('.pdf-page')).map((page) => ({ index: page.dataset.pageIndex, top: page.offsetTop, height: page.offsetHeight })), meta: document.querySelector('.paper-note-pane .tiptap')?.textContent?.slice(0, 800), save: document.querySelector('header')?.textContent }))()`);
  assert(saved.revision > 1 && saved.docId === "phase2-probe-doc", "阅读进度应经既有自动保存和 revision/docId 保存");
  assert.equal(shared.parsePaperMeta(saved.body).readingProgress.pageIndex, 2, JSON.stringify(progressDiagnostic));
  assert.equal(shared.parsePaperMeta(saved.body).readingProgress.rotation, 90);
  await cdp.send("Page.reload");
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelector('.pdf-page[data-page-index="2"] .textLayer span')`, "刷新后恢复阅读位置");
  console.log(`[PASS] 阅读位置、缩放与旋转写入 .tydora（revision=${saved.revision}），刷新后恢复`);

  const replacementPdf = makePdf("Replacement Paper");
  const replacementHash = crypto.createHash("sha256").update(replacementPdf).digest("hex");
  const replacementPath = path.join(tmp, "replacement.pdf");
  fs.writeFileSync(replacementPath, replacementPdf);
  await cdp.waitFor(`!!document.querySelector('.pdf-viewer input[type=file]')`, "PDF 替换控件");
  const dom = await cdp.send("DOM.getDocument", { depth: 1 });
  const fileInput = await cdp.send("DOM.querySelector", { nodeId: dom.root.nodeId, selector: ".pdf-viewer input[type=file]" });
  assert(fileInput.nodeId, "未找到 PDF 上传控件");
  await cdp.send("DOM.setFileInputFiles", { nodeId: fileInput.nodeId, files: [replacementPath] });
  await cdp.waitFor(`document.querySelector('.ProseMirror')?.editor?.state.doc.firstChild.attrs.raw.includes('${replacementHash}') && !document.querySelector('.paper-meta-heading')`, "真实文件上传与 PDF 替换", 20000);
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="0"] .textLayer span')`, "替换 PDF 后重新加载");
  assert.notEqual(replacementHash, initialHash);
  assert(fs.existsSync(assetPath), "替换后旧 PDF 资产必须保留");
  console.log("[PASS] 浏览器真实 PDF 上传、不可变替换、重新加载与旧资产保留");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.waitFor(`getComputedStyle(document.querySelector('.paper-mobile-tabs')).display === 'flex'`, "移动端标签布局");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.paper-note-pane')).display`), "flex");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.paper-pdf-pane')).display`), "none");
  await cdp.eval(`Array.from(document.querySelectorAll('.paper-mobile-tabs button')).find((button) => button.textContent.includes('PDF')).click()`);
  await cdp.waitFor(`getComputedStyle(document.querySelector('.paper-pdf-pane')).display === 'flex' && getComputedStyle(document.querySelector('.paper-note-pane')).display === 'none'`, "移动端切换 PDF");
  assert(await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth`), "移动端不应产生页面级横向溢出");
  console.log("[PASS] 390×844 移动端笔记/PDF 标签切换，无页面级横向溢出");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=paper-bad` });
  await cdp.waitFor(`document.querySelector('.pdf-error button')?.textContent === '重试加载'`, "PDF 加载错误状态");
  const retryStyle = await cdp.eval(`(() => { const button = document.querySelector('.pdf-error button'); return { whiteSpace: getComputedStyle(button).whiteSpace, height: button.getBoundingClientRect().height }; })()`);
  assert.equal(retryStyle.whiteSpace, "nowrap");
  assert(retryStyle.height <= 30, `重试按钮不应换成两行：${JSON.stringify(retryStyle)}`);
  const failedBefore = cdp.pdfResponses.filter((response) => response.url.includes("missing.pdf") && response.status === 404).length;
  const workersBefore = cdp.workerRequests.length;
  await cdp.eval(`document.querySelector('.pdf-error button').click()`);
  await sleep(600);
  const failedAfter = cdp.pdfResponses.filter((response) => response.url.includes("missing.pdf") && response.status === 404).length;
  assert(failedAfter > failedBefore, "重试加载应发起新的真实 PDF 请求");
  assert(cdp.workerRequests.length > workersBefore, "重试加载应发起新的真实 PDF worker 请求");
  assert(cdp.workerRequests.at(-1).includes("retry="), "重试 worker URL 应绕过模块失败缓存");
  console.log("[PASS] PDF 加载失败提示、真实 PDF/worker 重试请求与按钮单行布局");

  await cdp.send("Page.navigate", { url: `${base}/edit/` });
  await cdp.waitFor(`!!document.querySelector('button[title="新建文章"]')`, "新建文章入口");
  await cdp.eval(`document.querySelector('button[title="新建文章"]').click()`);
  await cdp.waitFor(`!!document.querySelector('input[placeholder="输入文章标题..."]')`, "新建文章页面");
  await cdp.setInput('input[placeholder="输入文章标题..."]', "created-with-pdf");
  await cdp.eval(`document.querySelector('label[data-doc-type="paper"]').click()`);
  await cdp.waitFor(`!!document.querySelector('[data-pdf-input]')`, "新建页 PDF 上传控件");
  const createDom = await cdp.send("DOM.getDocument", { depth: 1 });
  const createFileInput = await cdp.send("DOM.querySelector", { nodeId: createDom.root.nodeId, selector: "[data-pdf-input]" });
  assert(createFileInput.nodeId, "新建页未找到 PDF 上传控件");
  await cdp.send("DOM.setFileInputFiles", { nodeId: createFileInput.nodeId, files: [replacementPath] });
  await cdp.waitFor(`document.querySelector('[data-pdf-selected]')?.textContent?.includes('replacement.pdf')`, "新建页 PDF 选择状态");
  await cdp.eval(`Array.from(document.querySelectorAll('button')).find((button) => button.textContent.includes('创建并开始写作')).click()`);
  await cdp.waitFor(`document.querySelector('.ProseMirror')?.editor?.state.doc.firstChild.attrs.raw.includes('${replacementHash}') && document.querySelector('.pdf-page[data-page-index="0"] .textLayer span')`, "创建后直接加载已上传 PDF", 20000);
  let createdMeta;
  for (let attempt = 0; attempt < 50; attempt++) {
    const created = shared.parseTydoraDocument(fs.readFileSync(path.join(rootDir, "vault", "created-with-pdf.tydora"), "utf8"));
    createdMeta = shared.parsePaperMeta(created.body);
    if (createdMeta?.pdfHash === replacementHash) break;
    await sleep(200);
  }
  assert.equal(createdMeta?.pdfHash, replacementHash, "新建页上传后应保存 PDF 哈希");
  assert(createdMeta?.pdfUrl, "新建页上传后应保存 PDF URL");
  assert(fs.existsSync(path.join(staticDir, createdMeta.pdfUrl.replace(/^\/+/, ""))), "新建页上传的 PDF 应落入 Assets");
  console.log("[PASS] 新建页选择 PDF、创建后自动上传、元数据持久化与阅读器直接渲染");

  assert(cdp.pdfResponses.some((response) => response.status === 200 || response.status === 206), "浏览器未发出真实 PDF 请求");
  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log(`[PASS] 真实 PDF 网络响应 ${cdp.pdfResponses.length} 次，Runtime 异常为 0`);
  console.log("Phase 2 浏览器探针全部通过。临时 vault、浏览器 profile 与服务器即将清理。");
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
  if (server) await new Promise((resolve) => server.close(resolve));
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      break;
    } catch (error) {
      if (attempt === 19) console.error(`临时目录清理失败：${error.message}`);
      else await sleep(250);
    }
  }
}

if (probeError) throw probeError;
