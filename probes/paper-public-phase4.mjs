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

function makePdf(pageCount = 8) {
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
    const lines = [`Phase 4 Reader - Page ${index + 1}`, ...Array.from({ length: 34 }, (_, line) => `Page ${index + 1} line ${line + 2} responsive reader`)];
    const stream = `BT /F1 14 Tf 60 750 Td ${lines.map((line) => `(${line}) Tj 0 -22 Td`).join(" ")} ET`;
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
      await sleep(120);
    }
    const diagnostic = await this.eval(`({ url: location.href, width: innerWidth, text: document.body?.innerText?.slice(0, 800), panel: document.querySelector('.paper-workspace')?.dataset.mobilePanel, page: document.querySelector('.pdf-page-input input')?.value, zoom: document.querySelector('.pdf-zoom-label')?.textContent, fullscreen: !!document.fullscreenElement, fullscreenEnabled: document.fullscreenEnabled, message: document.querySelector('.paper-reader-anchor-message')?.textContent, exceptions: ${JSON.stringify(this.errors)} })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}`);
  }

  async click(selector) {
    const point = await this.eval(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw new Error('missing click target');
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-public-phase4-"));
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
  const paperId = "00000000-0000-4000-8000-000000000004";
  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, pdf);

  const anchor = {
    anchorId: "phase4-text-anchor",
    label: "第三页 · 定位引用",
    kind: "text",
    pageIndex: 2,
    pdfHash,
    rects: [[60, 500, 400, 530]],
    quote: "Phase 4 Reader",
  };
  const meta = { ...shared.createPaperMeta("Phase 4 Responsive Reader"), authors: ["Alice", "张三"], pdfUrl, pdfHash, pageCount: 8 };
  const body = shared.setPaperMeta([
    "# 阅读笔记",
    ...Array.from({ length: 18 }, (_, index) => `第一段笔记 ${index + 1}，用于验证左栏独立滚动与目录定位。`),
    shared.serializePaperRef(anchor),
    "## 第二阶段",
    ...Array.from({ length: 18 }, (_, index) => `第二段笔记 ${index + 1}，包含数学 $x^2 + y^2$ 与论文阅读记录。`),
    "| 项目 | 状态 |\n| --- | --- |\n| 表格 | 保留 |",
    "```js\nconst phase = 4;\n```",
    "### 结论",
    ...Array.from({ length: 8 }, (_, index) => `结尾笔记 ${index + 1}。`),
  ].join("\n\n"), meta);

  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: true, buildId: "dev" });
  const base = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${base}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "papers/public-phase4", title: "Phase 4 Responsive Reader", md: body }),
  });
  assert.equal(created.status, 201, await created.text());
  const published = await fetch(`${base}/api/publish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "papers/public-phase4" }),
  });
  assert.equal(published.status, 200, await published.text());
  const pageUrl = `${base}/papers/public-phase4.html`;

  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, [
    "--headless=new",
    "--auto-accept-fullscreen",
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

  await cdp.send("Page.navigate", { url: pageUrl });
  await cdp.waitFor(`document.querySelector('.paper-reader-app .pdf-page[data-page-index="0"] .textLayer span')`, "桌面公开 Reader");
  const desktop = await cdp.eval(`(() => {
    const workspace = document.querySelector('.paper-workspace');
    const notes = document.querySelector('.paper-notes');
    const reader = document.querySelector('.paper-reader');
    const toolbar = document.querySelector('.pdf-toolbar');
    return {
      workspaceWidth: workspace.clientWidth,
      workspaceHeight: workspace.clientHeight,
      viewportHeight: innerHeight,
      notesWidth: notes.clientWidth,
      readerWidth: reader.clientWidth,
      notesScrollable: notes.scrollHeight > notes.clientHeight,
      notesOverflow: getComputedStyle(notes).overflowY,
      toolbarPosition: getComputedStyle(toolbar).position,
      thumbnails: document.querySelectorAll('.pdf-thumbnails').length,
      tocInside: !!document.querySelector('.paper-notes .paper-notes-toc'),
      richContent: { math: document.querySelectorAll('.paper-prose .katex').length, table: document.querySelectorAll('.paper-prose table').length, code: document.querySelectorAll('.paper-prose pre').length },
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  })()`);
  assert(desktop.notesWidth >= 440 && desktop.readerWidth >= 560, JSON.stringify(desktop));
  assert(Math.abs(desktop.notesWidth / desktop.workspaceWidth - 0.44) < 0.025, JSON.stringify(desktop));
  assert(Math.abs(desktop.workspaceHeight / desktop.viewportHeight - 0.78) < 0.02, JSON.stringify(desktop));
  assert(desktop.notesScrollable && desktop.notesOverflow === "auto");
  assert.equal(desktop.toolbarPosition, "sticky");
  assert.equal(desktop.thumbnails, 0, "缩略图必须默认折叠");
  assert(desktop.tocInside);
  assert(desktop.richContent.math > 0 && desktop.richContent.table > 0 && desktop.richContent.code > 0);
  assert(desktop.overflow <= 1, `桌面横向溢出 ${desktop.overflow}`);
  console.log("[PASS] 桌面 44%/56% 双栏、78vh、独立滚动、sticky 工具栏、紧凑目录与富文本");

  const notesWheelPoint = await cdp.eval(`(() => {
    const notes = document.querySelector('.paper-notes');
    const rect = notes.getBoundingClientRect();
    const x = rect.left + Math.min(160, rect.width / 2);
    const y = rect.top + Math.min(160, rect.height / 2);
    return { x, y, hit: document.elementFromPoint(x, y)?.outerHTML.slice(0, 300) };
  })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: notesWheelPoint.x, y: notesWheelPoint.y, deltaX: 0, deltaY: 240 });
  await cdp.waitFor(`document.querySelector('.paper-notes').scrollTop > 100`, "左栏真实鼠标滚轮滚动");
  const notesWheel = await cdp.eval(`({ notes: document.querySelector('.paper-notes').scrollTop, pdf: document.querySelector('.pdf-scroller').scrollTop, window: window.scrollY })`);
  assert.equal(notesWheel.pdf, 0);
  assert.equal(notesWheel.window, 0);
  await cdp.eval(`document.querySelector('.paper-notes').scrollTop = 0`);
  console.log("[PASS] 左栏响应真实鼠标滚轮，PDF 与页面不联动");

  const selectionAndToolbar = await cdp.eval(`(() => {
    const span = document.querySelector('.pdf-page[data-page-index="0"] .textLayer span');
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const button = document.querySelector('.pdf-toolbar button[title="放大"]');
    const buttonStyle = getComputedStyle(button);
    return {
      selectedText: selection.toString(),
      selectionColor: getComputedStyle(span, '::selection').color,
      selectionBackground: getComputedStyle(span, '::selection').backgroundColor,
      buttonBackground: buttonStyle.backgroundColor,
      buttonBorder: buttonStyle.borderTopWidth,
    };
  })()`);
  assert(selectionAndToolbar.selectedText.includes("Phase 4 Reader"), JSON.stringify(selectionAndToolbar));
  assert(["transparent", "rgba(0, 0, 0, 0)"].includes(selectionAndToolbar.selectionColor), JSON.stringify(selectionAndToolbar));
  assert.notEqual(selectionAndToolbar.selectionBackground, "rgba(0, 0, 0, 0)", JSON.stringify(selectionAndToolbar));
  assert(["transparent", "rgba(0, 0, 0, 0)"].includes(selectionAndToolbar.buttonBackground), JSON.stringify(selectionAndToolbar));
  assert.equal(selectionAndToolbar.buttonBorder, "0px", JSON.stringify(selectionAndToolbar));
  console.log("[PASS] PDF 选区仅显示高亮底色的透明文字层，工具栏按钮无原生灰底与边框");

  await cdp.eval(`document.querySelectorAll('.paper-toc-link')[1].click()`);
  await cdp.waitFor(`document.querySelector('.paper-notes').scrollTop > 100`, "目录只滚动笔记左栏");
  await sleep(800);
  const tocPosition = await cdp.eval(`({ notes: document.querySelector('.paper-notes').scrollTop, pdf: document.querySelector('.pdf-scroller').scrollTop, window: window.scrollY, hash: location.hash })`);
  assert.equal(tocPosition.pdf, 0);
  assert.equal(tocPosition.window, 0);
  assert(tocPosition.hash.includes("toc-"));
  await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop = 250`);
  await sleep(200);
  assert(Math.abs(await cdp.eval(`document.querySelector('.paper-notes').scrollTop`) - tocPosition.notes) < 5);
  console.log("[PASS] 目录只影响左栏，笔记与 PDF 滚动位置互不影响");

  const beforeDrag = await cdp.eval(`({ width: document.querySelector('.paper-notes').clientWidth, x: document.querySelector('.paper-splitter').getBoundingClientRect().left + 7, y: document.querySelector('.paper-splitter').getBoundingClientRect().top + 180 })`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: beforeDrag.x, y: beforeDrag.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: beforeDrag.x + 80, y: beforeDrag.y, button: "left", buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: beforeDrag.x + 80, y: beforeDrag.y, button: "left", clickCount: 1 });
  await cdp.waitFor(`document.querySelector('.paper-notes').clientWidth > ${beforeDrag.width + 50}`, "拖动扩大笔记栏");
  const draggedPercent = await cdp.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(`tydora:paper-reader:${paperId}:${pdfHash}`)})).notesPercent`);
  assert(draggedPercent > 44);
  await cdp.eval(`document.querySelector('.paper-splitter').focus()`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 });
  await cdp.waitFor(`Number(document.querySelector('.paper-splitter').getAttribute('aria-valuenow')) < ${Math.round(draggedPercent)}`, "键盘调整分栏");
  console.log("[PASS] 分隔条真实拖动、键盘调整与本地比例持久化");

  await cdp.click('button[title="缩略图导航"]');
  await cdp.waitFor(`document.querySelector('.pdf-thumbnails .pdf-thumbnail canvas')?.width > 0`, "展开并渲染缩略图");
  await cdp.eval(`document.querySelector('.pdf-thumbnail[title="跳转到第 3 页"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input').value === '3'`, "缩略图跳页");
  await cdp.click('button[title="放大"]');
  await cdp.waitFor(`document.querySelector('.pdf-zoom-label').textContent !== '100%'`, "自定义缩放");
  const saved = await cdp.eval(`({ page: document.querySelector('.pdf-page-input input').value, zoom: document.querySelector('.pdf-zoom-label').textContent, split: document.querySelector('.paper-splitter').getAttribute('aria-valuenow'), state: JSON.parse(localStorage.getItem(${JSON.stringify(`tydora:paper-reader:${paperId}:${pdfHash}`)})) })`);
  assert.equal(saved.state.pageIndex, 2);
  assert.equal(saved.state.scaleMode, "custom");
  console.log("[PASS] 默认折叠缩略图、缩略图跳页与阅读状态写入");

  await cdp.send("Runtime.evaluate", { expression: `document.querySelector('button[title="全屏阅读"]').click()`, userGesture: true });
  await cdp.waitFor(`document.fullscreenElement?.classList.contains('paper-reader-app') || !!document.querySelector('.paper-reader-app.paper-reader-expanded')`, "进入全屏或沉浸式全屏");
  const fullscreenMode = await cdp.eval(`({ native: !!document.fullscreenElement, fallback: !!document.querySelector('.paper-reader-expanded'), width: document.querySelector('.paper-reader-app').clientWidth, height: document.querySelector('.paper-reader-app').clientHeight, viewportWidth: innerWidth, viewportHeight: innerHeight })`);
  assert(fullscreenMode.width >= fullscreenMode.viewportWidth - 1 && fullscreenMode.height >= fullscreenMode.viewportHeight - 1, JSON.stringify(fullscreenMode));
  await cdp.send("Runtime.evaluate", { expression: `document.querySelector('button[title="退出全屏"]').click()`, userGesture: true });
  await cdp.waitFor(`!document.fullscreenElement && !document.querySelector('.paper-reader-expanded')`, "退出全屏");
  console.log(`[PASS] PDF 阅读器进入与退出全屏（${fullscreenMode.native ? "原生 Fullscreen API" : "视口沉浸式降级"}）`);

  await cdp.send("Page.navigate", { url: pageUrl });
  await cdp.waitFor(`document.querySelector('.paper-reader-app .pdf-page[data-page-index="2"] .textLayer span') && document.querySelector('.pdf-page-input input')?.value === '3'`, "刷新恢复页码");
  const restored = await cdp.eval(`({ zoom: document.querySelector('.pdf-zoom-label').textContent, split: document.querySelector('.paper-splitter').getAttribute('aria-valuenow') })`);
  assert.equal(restored.zoom, saved.zoom);
  assert.equal(restored.split, saved.split);
  console.log("[PASS] 刷新后恢复当前页、缩放比例与分栏宽度");

  const darkBackground = await cdp.eval(`getComputedStyle(document.querySelector('.paper-reader-head')).backgroundColor`);
  await cdp.eval(`document.getElementById('theme-toggle').click()`);
  await cdp.waitFor(`document.documentElement.dataset.theme === 'white'`, "切换 Light");
  const lightBackground = await cdp.eval(`getComputedStyle(document.querySelector('.paper-reader-head')).backgroundColor`);
  assert.notEqual(darkBackground, lightBackground);
  await cdp.eval(`document.getElementById('theme-toggle').click()`);
  await cdp.waitFor(`document.documentElement.dataset.theme === 'black-yellow'`, "恢复 Dark");
  console.log("[PASS] Light/Dark 工具栏与工作区主题切换");

  await cdp.eval(`document.querySelector('.paper-prose').textContent = '短笔记'; window.scrollTo(0, 0)`);
  const shortNotesWheelPoint = await cdp.eval(`(() => {
    const notes = document.querySelector('.paper-notes');
    const rect = notes.getBoundingClientRect();
    return { x: rect.left + 160, y: rect.top + 160, scrollable: notes.scrollHeight > notes.clientHeight };
  })()`);
  assert.equal(shortNotesWheelPoint.scrollable, false);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: shortNotesWheelPoint.x, y: shortNotesWheelPoint.y, deltaX: 0, deltaY: 240 });
  await cdp.waitFor(`window.scrollY > 100`, "短笔记左栏滚轮传递给页面");
  assert.equal(await cdp.eval(`document.querySelector('.paper-notes').scrollTop`), 0);
  console.log("[PASS] 短笔记左栏无内部滚动时，鼠标滚轮继续滚动页面");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  await cdp.send("Page.navigate", { url: pageUrl });
  await cdp.waitFor(`document.querySelector('.paper-workspace')?.dataset.paperReady === 'true' && getComputedStyle(document.querySelector('.paper-mobile-tabs')).display === 'flex' && getComputedStyle(document.querySelector('.paper-reader')).display === 'none'`, "手机默认笔记标签");
  await cdp.eval(`document.querySelector('.paper-notes').scrollTop = 420`);
  const mobileNotesTop = await cdp.eval(`document.querySelector('.paper-notes').scrollTop`);
  await cdp.eval(`document.querySelector('[data-paper-anchor="phase4-text-anchor"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'pdf' && getComputedStyle(document.querySelector('.paper-reader')).display !== 'none' && document.querySelectorAll('.pdf-anchor-highlight').length === 1`, "PaperRef 自动切换 PDF 并定位");
  const pdfTop = await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop`);
  await cdp.click('[data-paper-back-notes]');
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'notes' && getComputedStyle(document.querySelector('.paper-notes')).display !== 'none' && Math.abs(document.querySelector('.paper-notes').scrollTop - ${mobileNotesTop}) < 2`, "返回笔记并恢复滚动");
  await cdp.click('[data-paper-panel="pdf"]');
  await cdp.waitFor(`getComputedStyle(document.querySelector('.paper-reader')).display !== 'none' && Math.abs(document.querySelector('.pdf-scroller').scrollTop - ${pdfTop}) < 2`, "重新打开 PDF 并恢复滚动");
  assert(await cdp.eval(`document.documentElement.scrollWidth <= innerWidth + 1`), "390px 不允许页面横向溢出");
  console.log("[PASS] 390px 笔记/PDF 标签、PaperRef 自动切换、返回入口与双侧滚动保留");

  const zoomBeforeTouch = await cdp.eval(`parseInt(document.querySelector('.pdf-zoom-label').textContent)`);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 120, y: 430, id: 1 }, { x: 220, y: 430, id: 2 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 75, y: 430, id: 1 }, { x: 265, y: 430, id: 2 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.waitFor(`parseInt(document.querySelector('.pdf-zoom-label').textContent) > ${zoomBeforeTouch}`, "双指放大 PDF");
  console.log("[PASS] 手机双指缩放");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
  await cdp.waitFor(`getComputedStyle(document.querySelector('.paper-mobile-tabs')).display === 'flex'`, "手机横屏保留标签");
  assert(await cdp.eval(`document.documentElement.scrollWidth <= innerWidth + 1`), "844px 横屏不允许页面横向溢出");
  console.log("[PASS] 手机横屏标签与无横向溢出");

  await cdp.send("Emulation.setScriptExecutionDisabled", { value: true });
  await cdp.send("Page.navigate", { url: pageUrl });
  await cdp.waitFor(`document.querySelector('.paper-prose')?.textContent.includes('第一段笔记')`, "无 JS 静态正文");
  const noJs = await cdp.eval(`({ ready: document.querySelector('.paper-workspace').hasAttribute('data-paper-ready'), tabs: getComputedStyle(document.querySelector('.paper-mobile-tabs')).display, fallback: getComputedStyle(document.querySelector('[data-paper-reader-fallback]')).display, link: document.querySelector('.paper-pdf-link')?.href, overflow: document.documentElement.scrollWidth - innerWidth })`);
  assert.equal(noJs.ready, false);
  assert.equal(noJs.tabs, "none");
  assert.notEqual(noJs.fallback, "none");
  assert(noJs.link.includes("/assets/papers/"));
  assert(noJs.overflow <= 1);
  console.log("[PASS] 无 JS 时不启用标签隐藏，完整笔记和原始 PDF 仍可用");

  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log("[PASS] Phase 4 全部场景 Runtime 异常为 0");
  console.log("Phase 4 public UI/UX browser probe passed.");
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
