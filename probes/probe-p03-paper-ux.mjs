import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "archive", "shots", "p03-2026-12-11");
const BROWSER_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makePdf() {
  const pageCount = 5;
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
      `Tydora P03 Reader - Page ${index + 1}`,
      index === 3 ? "Needle page four unique searchable phrase" : "Common research text for search regression",
      "Anchor coordinates remain in the original PDF version",
      ...Array.from({ length: 26 }, (_, line) => `Page ${index + 1}, reading line ${line + 4}`),
    ];
    const stream = `BT /F1 14 Tf 72 730 Td ${lines.map((line) => `(${line}) Tj 0 -25 Td`).join(" ")} ET`;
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

  async waitFor(expression, label, timeout = 25000) {
    const deadline = Date.now() + timeout;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(`!!(${expression})`)) return;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(120);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 1800), page: document.querySelector('.pdf-page-input input')?.value, anchor: document.querySelector('.paper-reader-anchor-message')?.textContent, error: document.querySelector('.pdf-error')?.textContent })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async click(selector) {
    await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing click target'); el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); })()`);
    await sleep(100);
    const point = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const r = el.getBoundingClientRect(); const x = r.x + r.width / 2; const y = r.y + r.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, matches: !!(hit && hit.closest(${JSON.stringify(selector)}) === el), hit: hit?.outerHTML?.slice(0, 200) }; })()`);
    assert(point.matches, `点击目标未命中 ${selector}: ${JSON.stringify(point)}`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
  }

  async setInput(selector, value, enter = false) {
    await this.eval(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!input) throw new Error('input not found'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)}); input.dispatchEvent(new Event('input', { bubbles: true })); if (${enter}) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  }

  async key(key, code, virtualKey) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey, text: key === "Enter" ? "\r" : undefined });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey });
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-p03-paper-ux-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

let server;
let browser;
let cdp;
let pdfDelay = null;
let releasePdfDelay = null;
let browserErrors = "";
let probeError = null;
const results = { generatedAt: new Date().toISOString(), screenshots: [], measurements: {}, interactions: {} };

try {
  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  const paperId = "00000000-0000-4000-8000-000000000003";
  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, pdf);

  server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    siteOrigin: "http://127.0.0.1",
    buildId: "dev",
    vaultFsOps: {
      stat: async (target, ...args) => {
        if (pdfDelay && String(target).endsWith(`${pdfHash}.pdf`)) await pdfDelay;
        return fs.promises.stat(target, ...args);
      },
    },
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const anchors = [
    { anchorId: "p03-page", label: "第二页页锚", kind: "page", pageIndex: 1, pdfHash, rects: [] },
    { anchorId: "p03-text", label: "第三页文本区域", kind: "text", pageIndex: 2, pdfHash, rects: [[70, 650, 400, 680], [70, 625, 350, 645]], quote: "Anchor coordinates" },
    { anchorId: "p03-bottom", label: "第四页页底区域", kind: "region", pageIndex: 3, pdfHash, rects: [[72, 20, 400, 45]] },
    { anchorId: "p03-old", label: "旧版 PDF 引用", kind: "page", pageIndex: 1, pdfHash: "cd".repeat(32), rects: [] },
    { anchorId: "p03-out-of-range", label: "不存在页引用", kind: "page", pageIndex: 30, pdfHash, rects: [] },
  ];
  const meta = { ...shared.createPaperMeta("P03 Paper Reading Experience"), authors: ["Alice Example"], year: 2026, pdfUrl, pdfHash, pageCount: 5 };
  assert.equal(meta.readingProgress.scaleMode, "width");
  const paperBody = shared.setPaperMeta([
    "# P03 阅读体验验证",
    "这份临时论文笔记用于验证双栏、工具栏、搜索、定位和移动阅读。",
    ...anchors.map((anchor) => shared.serializePaperRef(anchor)),
    "## 阅读记录",
    ...Array.from({ length: 24 }, (_, index) => `第 ${index + 1} 条阅读记录：笔记与 PDF 各自保持滚动位置，引用跳转后能够清楚返回。`),
  ].join("\n\n"), meta);
  const created = await fetch(`${base}/api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "papers/p03", title: meta.title, md: paperBody }) });
  assert.equal(created.status, 201, await created.text());
  const published = await fetch(`${base}/api/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "papers/p03" }) });
  assert.equal(published.status, 200, await published.text());
  const rebuilt = await fetch(`${base}/api/rebuild`, { method: "POST" });
  assert.equal(rebuilt.status, 200, await rebuilt.text());

  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--window-size=1440,900", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-component-extensions-with-background-pages", "--disable-sync", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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
  const target = targets.find((item) => item.type === "page" && (item.url === "about:blank" || item.url.startsWith(base)));
  assert(target, `未找到本地测试页 CDP target：${JSON.stringify(targets.map((item) => item.url))}`);
  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Network.enable");

  const viewport = async (width, height = 900, mobile = width < 600) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await sleep(350);
  };
  const navigate = async (url, ready = "document.readyState === 'complete'") => {
    await cdp.send("Page.navigate", { url: `${base}${url}` });
    await cdp.waitFor(ready, url);
    await cdp.eval("document.fonts?.ready.then(() => true)");
    await sleep(350);
  };
  const shot = async (name) => {
    const result = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(result.data, "base64"));
    results.screenshots.push(`${name}.png`);
  };
  const setBlogTheme = async (theme) => {
    await cdp.eval(`localStorage.setItem('blog-theme', ${JSON.stringify(theme)})`);
    await cdp.send("Page.reload");
    await cdp.waitFor("document.readyState === 'complete' && !!document.querySelector('.paper-reader-app .textLayer span')", `公开论文主题 ${theme}`);
  };
  const measure = async (name) => {
    const value = await cdp.eval(`(() => {
      const visible = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
      const rect = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
      const toolbar = document.querySelector('.pdf-toolbar');
      const scroller = document.querySelector('.pdf-scroller');
      const pageInput = document.querySelector('.pdf-page-input input');
      const activePage = Math.max(0, Number(pageInput?.value || 1) - 1);
      return {
        activePage,
        path: location.pathname,
        viewport: { width: innerWidth, height: innerHeight },
        documentWidth: document.documentElement.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
        panel: document.querySelector('.paper-workspace')?.getAttribute('data-mobile-panel') || (document.querySelector('.paper-pdf-pane.mobile-active') ? 'pdf' : 'notes'),
        notes: rect('.paper-notes, .paper-note-pane'),
        pdf: rect('.paper-reader, .paper-pdf-pane'),
        toolbar: rect('.pdf-toolbar'),
        toolbarClient: toolbar?.clientWidth,
        toolbarScroll: toolbar?.scrollWidth,
        toolbarOverflow: toolbar ? toolbar.scrollWidth > toolbar.clientWidth + 1 : null,
        smallControls: Array.from(document.querySelectorAll('.pdf-toolbar button, .pdf-toolbar a, .paper-mobile-tabs button, .paper-back-notes')).filter(visible).map((el) => { const r = el.getBoundingClientRect(); return { label: el.getAttribute('aria-label') || el.textContent.trim(), width: Math.round(r.width), height: Math.round(r.height) }; }).filter((r) => r.width < 32 || r.height < 32),
        touchControls: Array.from(document.querySelectorAll('.pdf-toolbar button, .pdf-toolbar a, .paper-mobile-tabs button, .paper-back-notes')).filter(visible).map((el) => { const r = el.getBoundingClientRect(); return { label: el.getAttribute('aria-label') || el.textContent.trim(), width: Math.round(r.width), height: Math.round(r.height) }; }).filter((r) => r.width < 44 || r.height < 44),
        canvas: rect('.pdf-page[data-page-index="' + activePage + '"] canvas'),
        scrollerClient: scroller?.clientWidth,
        scrollerScroll: scroller?.scrollWidth,
        pdfHorizontalOverflow: scroller ? scroller.scrollWidth > scroller.clientWidth + 1 : null,
        offscreenControls: Array.from(document.querySelectorAll('.pdf-toolbar button, .pdf-toolbar a, .paper-mobile-tabs button, .paper-back-notes')).filter(visible).map((el) => { const r = el.getBoundingClientRect(); return { label: el.getAttribute('aria-label') || el.textContent.trim(), left: Math.round(r.left), right: Math.round(r.right) }; }).filter((r) => r.left < -1 || r.right > innerWidth + 1),
        moreDisplay: document.querySelector('.pdf-more-toggle') ? getComputedStyle(document.querySelector('.pdf-more-toggle')).display : null,
        secondaryDisplay: document.querySelector('.pdf-toolbar-secondary') ? getComputedStyle(document.querySelector('.pdf-toolbar-secondary')).display : null,
      };
    })()`);
    results.measurements[name] = value;
    assert.equal(value.horizontalOverflow, false, `${name} 页面横向溢出：${JSON.stringify(value)}`);
    assert.equal(value.toolbarOverflow, false, `${name} 工具栏横向溢出：${JSON.stringify(value)}`);
    assert.equal(value.offscreenControls.length, 0, `${name} 控件超出视口：${JSON.stringify(value.offscreenControls)}`);
    if (value.viewport.width < 900) assert.equal(value.touchControls.length, 0, `${name} 触控目标不足：${JSON.stringify(value.touchControls)}`);
    return value;
  };
  const locatePublic = async (anchorId, pageNumber, highlights) => {
    await cdp.eval(`document.querySelector('[data-paper-anchor="${anchorId}"]').click()`);
    await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '${pageNumber}' && document.querySelectorAll('.pdf-page[data-page-index="${pageNumber - 1}"] .pdf-anchor-highlight').length === ${highlights} && document.querySelector('.paper-reader-anchor-message.status')?.textContent.includes('已定位')`, `${anchorId} 成功定位`);
  };
  const verifyRestoredPdf = async (name, pageNumber) => {
    const pageIndex = pageNumber - 1;
    await cdp.waitFor(`(() => {
      const scroller = document.querySelector('.pdf-scroller');
      const target = document.querySelector('.pdf-page[data-page-index="${pageIndex}"]');
      return document.querySelector('.pdf-page-input input')?.value === '${pageNumber}'
        && target?.querySelectorAll('.textLayer span').length > 0
        && target?.querySelector('canvas')?.width > 0
        && Math.abs(target.offsetTop - scroller.scrollTop) <= 48;
    })()`, name);
    const detail = await cdp.eval(`(() => {
      const scroller = document.querySelector('.pdf-scroller');
      const target = document.querySelector('.pdf-page[data-page-index="${pageIndex}"]');
      return {
        page: document.querySelector('.pdf-page-input input')?.value,
        panelActive: document.querySelector('.paper-workspace')?.dataset.mobilePanel === 'pdf' || !!document.querySelector('.paper-pdf-pane.mobile-active'),
        scrollTop: scroller.scrollTop,
        targetTop: target.offsetTop,
        targetTextSpans: target.querySelectorAll('.textLayer span').length,
        targetCanvasWidth: target.querySelector('canvas').width,
      };
    })()`);
    results.measurements[name] = detail;
    return detail;
  };
  const persistWorkspacePage = async (pageNumber) => {
    await cdp.setInput('.pdf-page-input input', String(pageNumber), true);
    await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="${pageNumber - 1}"] .textLayer span')`, `工作台第 ${pageNumber} 页文本层`);
    let persistedPage = -1;
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      const response = await fetch(`${base}/api/notes/papers/p03`);
      assert.equal(response.status, 200);
      const current = await response.json();
      persistedPage = shared.parsePaperMeta(current.md)?.readingProgress?.pageIndex ?? -1;
      if (persistedPage === pageNumber - 1 && await cdp.eval(`document.querySelector('[data-save-status="saved"]')?.textContent.includes('已保存')`)) break;
      await sleep(180);
    }
    assert.equal(persistedPage, pageNumber - 1, `重载前第 ${pageNumber} 页阅读进度必须真实保存`);
  };

  await viewport(1440);
  await navigate("/papers/p03.html", `document.querySelector('.paper-reader-app .pdf-page[data-page-index="0"] .textLayer span')`);
  await setBlogTheme("white");
  const desktop = await measure("public-1440-light");
  assert(desktop.notes.width >= 360 && desktop.pdf.width >= 480, JSON.stringify(desktop));
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.paper-notes')).overflowY`), "auto");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.pdf-scroller')).overflowY`), "auto");
  assert.equal(await cdp.eval(`document.querySelectorAll('.pdf-toolbar [role="group"]').length`), 4);
  assert(await cdp.eval(`Array.from(document.querySelectorAll('.pdf-toolbar button, .pdf-toolbar a')).every((el) => el.getAttribute('aria-label') && el.title)`));
  await shot("01-public-desktop-light");

  await locatePublic("p03-text", 3, 2);
  assert.equal(await cdp.eval(`document.querySelector('.paper-ref[data-paper-anchor="p03-text"]').getAttribute('aria-current')`), "location");
  await locatePublic("p03-page", 2, 0);
  assert.equal(await cdp.eval(`document.querySelector('.pdf-page[data-page-index="1"]').dataset.anchorTarget`), "true");
  await locatePublic("p03-bottom", 4, 1);
  assert(await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop > document.querySelector('.pdf-page[data-page-index="3"]').offsetTop`));
  results.interactions.publicAnchors = "页锚、双矩形文本、页底区域均定位成功并显示明确反馈";
  await cdp.eval(`document.querySelector('[data-paper-anchor="p03-old"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-reader-anchor-message.error')?.textContent.includes('旧版 PDF')`, "旧版 PDF Anchor 拒绝");
  assert.equal(await cdp.eval(`document.querySelectorAll('.pdf-anchor-highlight').length`), 0);
  await cdp.eval(`document.querySelector('[data-paper-anchor="p03-out-of-range"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-reader-anchor-message.error')?.textContent.includes('目标页不存在')`, "越界 Anchor 拒绝");
  results.interactions.anchorValidation = "旧版哈希和不存在页均阻止定位并说明原因";

  await cdp.click('button[title="全文搜索"]');
  await cdp.setInput('.pdf-search-bar input', 'Needle page four', true);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '4' && document.querySelector('.pdf-search-status')?.textContent.includes('1/1')`, "PDF 全文搜索");
  await cdp.waitFor(`document.querySelectorAll('.pdf-page[data-page-index="3"] .pdf-search-hit').length > 0`, "搜索结果文本高亮");
  results.interactions.publicSearch = await cdp.eval(`document.querySelector('.pdf-search-status').textContent`);
  await cdp.click('button[title="下一处命中"]');
  await cdp.waitFor(`document.querySelector('.pdf-search-status')?.textContent.includes('1/1')`, "单结果循环");
  await cdp.click('button[title="关闭搜索"]');
  await cdp.click('button[title="下一页"]');
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '5'`, "下一页");
  await cdp.click('button[title="上一页"]');
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '4'`, "上一页");
  await cdp.setInput('.pdf-page-input input', '999', true);
  await cdp.waitFor(`document.querySelector('.pdf-page-feedback')?.textContent.includes('1–5')`, "非法页码反馈");
  await cdp.setInput('.pdf-page-input input', '2', true);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '2'`, "页码输入");

  const beforeZoom = await cdp.eval(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width`);
  await cdp.click('button[title="放大"]');
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width > ${beforeZoom + 5}`, "放大");
  assert.equal(await cdp.eval(`document.querySelector('button[title="适应宽度"]').getAttribute('aria-pressed')`), "false");
  await cdp.click('button[title="适应页面"]');
  await cdp.waitFor(`document.querySelector('button[title="适应页面"]').getAttribute('aria-pressed') === 'true'`, "适应页面状态");
  await cdp.click('button[title="适应宽度"]');
  await cdp.waitFor(`document.querySelector('button[title="适应宽度"]').getAttribute('aria-pressed') === 'true'`, "适应宽度状态");
  await cdp.click('button[title="顺时针旋转"]');
  await cdp.waitFor(`(() => { const r = document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect(); return r.width > r.height; })()`, "旋转 90 度");
  await cdp.click('button[title="缩略图导航"]');
  await cdp.waitFor(`document.querySelectorAll('.pdf-thumbnails .pdf-thumbnail').length === 5`, "缩略图");
  await cdp.eval(`document.querySelector('.pdf-thumbnails .pdf-thumbnail:nth-child(5)').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '5'`, "缩略图跳页");
  await cdp.click('button[title="缩略图导航"]');
  assert.equal(await cdp.eval(`document.querySelector('.pdf-download').getAttribute('href')`), pdfUrl);
  results.interactions.desktopTools = "搜索、翻页、非法页码、缩放、适配、旋转、缩略图和下载入口均正常";

  await cdp.click('button[title="全屏阅读"]');
  await cdp.waitFor(`!!(document.fullscreenElement || document.querySelector('.paper-reader-expanded'))`, "进入全屏");
  assert(await cdp.eval(`!!document.querySelector('button[title="退出全屏"]')`));
  await cdp.click('button[title="退出全屏"]');
  await cdp.waitFor(`!document.fullscreenElement && !document.querySelector('.paper-reader-expanded') && !!document.querySelector('button[title="全屏阅读"]')`, "退出全屏");
  results.interactions.fullscreen = "进入与退出均更新按钮和全屏状态";

  await cdp.send("Page.navigate", { url: `${base}/papers/p03.html` });
  await cdp.waitFor(`document.querySelector('.paper-reader-app .textLayer span')`, "分栏测试重置页面");
  const splitPoint = await cdp.eval(`(() => { const r = document.querySelector('.paper-splitter').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: splitPoint.x, y: splitPoint.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: splitPoint.x + 100, y: splitPoint.y, button: "left", buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: splitPoint.x + 100, y: splitPoint.y, button: "left", clickCount: 1 });
  await cdp.waitFor(`parseFloat(document.querySelector('.paper-splitter').getAttribute('aria-valuenow')) > 44`, "拖动分栏");
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: splitPoint.x + 100, y: splitPoint.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: splitPoint.y, button: "left", buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 0, y: splitPoint.y, button: "left", clickCount: 1 });
  assert(await cdp.eval(`document.querySelector('.paper-notes').getBoundingClientRect().width >= 359`));
  await cdp.eval(`document.querySelector('.paper-splitter').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await cdp.waitFor(`document.querySelector('.paper-splitter').getAttribute('aria-valuenow') === '44'`, "双击恢复默认分栏");
  await cdp.eval(`document.querySelector('.paper-splitter').focus()`);
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await cdp.waitFor(`document.querySelector('.paper-splitter').getAttribute('aria-valuenow') === '46'`, "键盘调整分栏");
  await cdp.setInput('.pdf-page-input input', '3', true);
  await cdp.click('button[title="放大"]');
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelector('button[title="适应宽度"]').getAttribute('aria-pressed') === 'false'`, "自定义阅读状态");
  await cdp.send("Page.reload");
  await cdp.waitFor(`document.querySelector('.paper-reader-app .textLayer span') && document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelector('.paper-splitter').getAttribute('aria-valuenow') === '46' && document.querySelector('button[title="适应宽度"]').getAttribute('aria-pressed') === 'false'`, "刷新恢复页码、缩放和分栏");
  results.interactions.persistence = "页码 3、自定义缩放和笔记 46% 分栏刷新后恢复";
  await cdp.eval(`document.querySelector('.paper-splitter').focus()`);
  await cdp.key("Home", "Home", 36);
  await cdp.click('button[title="适应宽度"]');
  await cdp.setInput('.pdf-page-input input', '1', true);
  await setBlogTheme("black-yellow");
  await shot("02-public-desktop-dark");

  await setBlogTheme("white");
  await viewport(1024, 800, false);
  const tabletDesktop = await measure("public-1024-dual");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.paper-mobile-tabs')).display`), "none");
  assert(tabletDesktop.notes.width >= 320 && tabletDesktop.pdf.width >= 420, JSON.stringify(tabletDesktop));
  assert(Math.abs(tabletDesktop.notes.y - tabletDesktop.pdf.y) <= 1, "1024px 仍应并排");
  assert.equal(tabletDesktop.pdfHorizontalOverflow, false, `1024px 适应宽度不应产生横向滚动：${JSON.stringify(tabletDesktop)}`);
  await shot("03-public-1024-dual");

  await viewport(768, 900, false);
  await measure("public-768-notes");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.paper-mobile-tabs')).display`), "flex");
  await cdp.eval(`document.querySelector('[data-paper-panel="pdf"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'pdf'`, "768 切换 PDF");
  await measure("public-768-pdf");

  await viewport(390, 844, true);
  await navigate("/papers/p03.html", "document.querySelector('.paper-reader-app')");
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'notes' && document.querySelector('.paper-reader-app .textLayer span')`, "390 默认笔记");
  await measure("public-390-notes");
  await shot("04-public-mobile-notes");
  await cdp.eval(`document.querySelector('.paper-notes').scrollTop = 260`);
  await cdp.eval(`document.querySelector('[data-paper-panel="pdf"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'pdf' && document.querySelector('.pdf-page[data-page-index="0"] canvas').width > 0`, "390 PDF 面板");
  const mobilePdf = await measure("public-390-pdf");
  assert(mobilePdf.canvas.width <= mobilePdf.scrollerClient && mobilePdf.pdfHorizontalOverflow === false, `手机 PDF 未适应宽度：${JSON.stringify(mobilePdf)}`);
  assert(["inline-flex", "flex"].includes(mobilePdf.moreDisplay));
  assert.equal(mobilePdf.secondaryDisplay, "none");
  await shot("05-public-mobile-pdf");
  await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop = 340`);
  await cdp.click('[data-paper-back-notes]');
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'notes' && Math.abs(document.querySelector('.paper-notes').scrollTop - 260) <= 2`, "返回笔记恢复滚动");
  await cdp.eval(`document.querySelector('[data-paper-panel="pdf"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'pdf' && Math.abs(document.querySelector('.pdf-scroller').scrollTop - 340) <= 2`, "返回 PDF 恢复滚动");
  results.interactions.mobileScroll = "笔记 260px、PDF 340px 切换后分别恢复";

  await cdp.click('button[title="更多 PDF 工具"]');
  await cdp.waitFor(`getComputedStyle(document.querySelector('.pdf-toolbar-secondary')).display === 'flex'`, "展开更多工具");
  const mobileMore = await measure("public-390-more");
  assert.equal(mobileMore.secondaryDisplay, "flex");
  assert(await cdp.eval(`(() => { const r = document.querySelector('.pdf-download').getBoundingClientRect(); return r.width >= 44 && r.height >= 44 && r.right <= innerWidth; })()`));
  await shot("06-public-mobile-more");
  await cdp.click('button[title="顺时针旋转"]');
  await cdp.waitFor(`(() => { const r = document.querySelector('.pdf-page[data-page-index="0"] canvas').getBoundingClientRect(); return r.width > r.height; })()`, "手机旋转");
  await cdp.click('button[title="顺时针旋转"]');
  await cdp.click('button[title="顺时针旋转"]');
  await cdp.click('button[title="顺时针旋转"]');
  await cdp.click('button[title="收起更多工具"]');
  await cdp.click('button[title="全文搜索"]');
  await cdp.setInput('.pdf-search-bar input', 'Needle page four', true);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '4' && document.querySelector('.pdf-search-status')?.textContent.includes('1/1')`, "手机 PDF 搜索");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.pdf-search-status')).display !== 'none' && document.querySelector('.pdf-search-bar input').getBoundingClientRect().height >= 44`), true);
  await shot("07-public-mobile-search");
  await viewport(390, 500, true);
  await measure("public-390-short-search");
  const shortSearch = await cdp.eval(`(() => { const input = document.querySelector('.pdf-search-bar input').getBoundingClientRect(); const bar = document.querySelector('.pdf-search-bar').getBoundingClientRect(); return { input: { top: input.top, bottom: input.bottom }, bar: { top: bar.top, bottom: bar.bottom }, height: innerHeight, scrollY }; })()`);
  results.interactions.shortSearch = shortSearch;
  await cdp.waitFor(`(() => { const r = document.querySelector('.pdf-search-bar').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`, "小视口完整搜索区可见");
  const revealedSearch = await cdp.eval(`(() => { const r = document.querySelector('.pdf-search-bar').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: innerHeight, scrollY }; })()`);
  results.interactions.shortSearchAfterReveal = revealedSearch;
  assert(revealedSearch.top >= 0 && revealedSearch.bottom <= revealedSearch.height, JSON.stringify({ shortSearch, revealedSearch }));
  await shot("07b-public-mobile-short-search");
  await viewport(390, 844, true);
  await cdp.click('button[title="关闭搜索"]');
  await cdp.click('[data-paper-back-notes]');
  await cdp.eval(`document.querySelector('[data-paper-anchor="p03-text"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'pdf' && document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelectorAll('.pdf-page[data-page-index="2"] .pdf-anchor-highlight').length === 2`, "手机引用自动切换并定位");
  await shot("08-public-mobile-anchor");
  assert(await cdp.eval(`getComputedStyle(document.querySelector('[data-paper-back-notes]')).display !== 'none'`));
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
  await sleep(100);
  const controlStyles = await cdp.eval(`(() => {
    const read = (selector) => {
      const element = document.querySelector(selector);
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return { border: style.borderTopWidth, borderColor: style.borderTopColor, background: style.backgroundColor, height: rect.height, fontSize: style.fontSize, iconWidth: element.querySelector('svg') ? getComputedStyle(element.querySelector('svg')).width : null };
    };
    return {
      back: read('[data-paper-back-notes]'),
      inactiveTab: read('.paper-mobile-tabs button[aria-selected="false"]'),
      close: read('.paper-reader-anchor-message button'),
      page: read('.pdf-page-input input'),
      total: read('.pdf-page-input span'),
      zoom: read('.pdf-zoom-label'),
      fullscreen: read('button[title="全屏阅读"]'),
    };
  })()`);
  results.measurements["public-390-control-styles"] = controlStyles;
  for (const control of [controlStyles.back, controlStyles.close]) {
    assert.equal(control.border, "0px");
    assert.equal(control.background, "rgba(0, 0, 0, 0)");
  }
  assert.equal(controlStyles.inactiveTab.background, "rgba(0, 0, 0, 0)");
  assert.equal(controlStyles.inactiveTab.borderColor, "rgba(0, 0, 0, 0)");
  assert(controlStyles.back.height >= 44 && controlStyles.close.height >= 44);
  assert.equal(controlStyles.page.fontSize, "16px");
  assert.equal(controlStyles.total.fontSize, "14px");
  assert.equal(controlStyles.zoom.fontSize, "14px");
  assert.equal(controlStyles.fullscreen.iconWidth, "18px");
  results.interactions.mobileControlStyles = "返回、非活动标签和关闭按钮无浏览器默认边框/灰底；页码、总页数、缩放和 18px 图标层级一致";
  results.interactions.mobileAnchor = "引用自动切换 PDF、显示成功反馈与高亮，并保留返回笔记入口";
  await setBlogTheme("black-yellow");
  await cdp.click('[data-paper-panel="pdf"]');
  await verifyRestoredPdf("public-390-dark-reload", 3);
  await shot("09-public-mobile-dark");
  await setBlogTheme("white");
  await cdp.click('[data-paper-panel="pdf"]');
  await verifyRestoredPdf("public-390-light-reload", 3);
  results.interactions.publicMobileReload = "手机深浅主题重载后首次打开 PDF 均恢复第 3 页滚动、文本层和 Canvas";
  await cdp.setInput('.pdf-page-input input', '1', true);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '1' && document.querySelector('.pdf-scroller').scrollTop <= 20`, "手机恢复测试后回到第一页");
  await viewport(320, 700, true);
  await measure("public-320-pdf");

  await viewport(1024, 800, false);
  await cdp.send("Network.clearBrowserCache");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  pdfDelay = new Promise((resolve) => { releasePdfDelay = resolve; });
  await cdp.send("Page.navigate", { url: `${base}/papers/p03.html?delayed=1#paperref=p03-text` });
  await cdp.waitFor(`document.querySelector('.paper-reader-anchor-message.status')?.textContent.includes('PDF 加载完成后') && document.querySelectorAll('.paper-reader-app .textLayer span').length === 0`, "PDF 延迟期间 Anchor 等待反馈");
  releasePdfDelay();
  releasePdfDelay = null;
  pdfDelay = null;
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelectorAll('.pdf-page[data-page-index="2"] .pdf-anchor-highlight').length === 2 && document.querySelector('.paper-reader-anchor-message.status')?.textContent.includes('已定位')`, "延迟加载完成后 Anchor 定位");
  results.interactions.delayedAnchor = "加载期间明确等待，加载完成后自动精准定位";
  await cdp.eval(`(() => { const manifest = JSON.parse(document.getElementById('paper-manifest').textContent); localStorage.setItem('tydora:paper-reader:' + manifest.paperId + ':' + manifest.pdfHash, '{broken'); history.replaceState(null, '', location.pathname); })()`);
  await cdp.send("Page.reload");
  await cdp.waitFor(`document.querySelector('.paper-reader-app .textLayer span') && document.querySelector('.pdf-page-input input')?.value === '1' && document.querySelector('.paper-splitter').getAttribute('aria-valuenow') === '44' && document.querySelector('button[title="适应宽度"]').getAttribute('aria-pressed') === 'true'`, "损坏本地状态回退默认");
  results.interactions.corruptStorage = "损坏 JSON 回退第 1 页、适应宽度和 44% 分栏";

  await viewport(1440, 900, false);
  await cdp.eval(`localStorage.setItem('tydora-web-theme', 'white')`);
  await navigate("/edit/?file=papers/p03", "document.querySelector('.paper-workspace .pdf-viewer .textLayer span')");
  const workspaceDesktop = await measure("workspace-1440-light");
  assert.equal(await cdp.eval(`document.querySelector('.paper-splitter').tabIndex`), 0);
  assert.equal(await cdp.eval(`document.querySelectorAll('.pdf-toolbar [role="group"]').length`), 4);
  await cdp.eval(`document.querySelector('.paper-splitter').focus()`);
  await cdp.key("ArrowRight", "ArrowRight", 39);
  assert(await cdp.eval(`document.querySelector('.paper-splitter').getAttribute('aria-valuenow') >= 44`));
  await cdp.key("Home", "Home", 36);
  await shot("10-workspace-desktop-light");

  const initialRefs = await cdp.eval(`document.querySelectorAll('.paper-note-pane .paper-ref').length`);
  await cdp.click('button[title="将当前页作为定位按钮插入笔记"]');
  await cdp.waitFor(`document.querySelectorAll('.paper-note-pane .paper-ref').length === ${initialRefs + 1}`, "插入页 Anchor");
  await cdp.setInput('.pdf-page-input input', '3', true);
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="2"] .textLayer span')`, "工作台第三页文本层");
  await cdp.eval(`(() => { const span = document.querySelector('.pdf-page[data-page-index="2"] .textLayer span'); const range = document.createRange(); range.selectNodeContents(span); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
  await cdp.waitFor(`document.querySelector('.pdf-selection-toolbar')`, "文本选区工具");
  await cdp.eval(`Array.from(document.querySelectorAll('.pdf-selection-toolbar button')).find((button) => button.textContent.includes('添加到笔记')).click()`);
  await cdp.waitFor(`document.querySelectorAll('.paper-note-pane .paper-ref').length === ${initialRefs + 2}`, "插入文本 Anchor");
  results.interactions.anchorCreation = "工作台页引用与真实文本选区引用均插入成功";

  await cdp.eval(`window.dispatchEvent(new CustomEvent('paper-ref-click', { detail: { anchor: ${JSON.stringify(anchors[1])} } }))`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelectorAll('.pdf-page[data-page-index="2"] .pdf-anchor-highlight').length === 2`, "工作台 Anchor 定位");
  await cdp.waitFor(`document.body.innerText.includes('已定位到第 3 页')`, "工作台 Anchor 成功反馈");
  await cdp.eval(`window.dispatchEvent(new CustomEvent('paper-ref-click', { detail: { anchor: ${JSON.stringify(anchors[3])} } }))`);
  await cdp.waitFor(`document.body.innerText.includes('该引用属于旧版 PDF')`, "工作台旧版哈希拒绝");
  results.interactions.workspaceAnchor = "工作台有效 Anchor 成功、高亮并提示；旧版哈希阻止定位";

  await cdp.send("Network.clearBrowserCache");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  pdfDelay = new Promise((resolve) => { releasePdfDelay = resolve; });
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=papers/p03&delayed=1` });
  await cdp.waitFor(`document.querySelector('.paper-workspace .pdf-loading')`, "工作台延迟 PDF");
  await cdp.eval(`window.dispatchEvent(new CustomEvent('paper-ref-click', { detail: { anchor: ${JSON.stringify(anchors[0])} } }))`);
  await cdp.waitFor(`document.body.innerText.includes('PDF 加载完成后将定位到第 2 页')`, "工作台 Anchor 等待反馈");
  releasePdfDelay();
  releasePdfDelay = null;
  pdfDelay = null;
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
  await cdp.waitFor(`document.querySelector('.paper-workspace .pdf-page-input input')?.value === '2' && document.querySelector('.pdf-page[data-page-index="1"]').dataset.anchorTarget === 'true'`, "工作台延迟 Anchor 自动定位");
  results.interactions.workspaceDelayedAnchor = "工作台加载中暂存 Anchor，加载后自动定位页锚";
  await persistWorkspacePage(2);

  await viewport(390, 844, true);
  await navigate("/edit/?file=papers/p03", "document.querySelector('.paper-workspace .pdf-viewer') && document.querySelector('.paper-note-pane .tiptap-editor')");
  await cdp.eval(`document.querySelector('.paper-note-pane .tiptap-editor').scrollTop = 280`);
  await cdp.eval(`Array.from(document.querySelectorAll('.paper-mobile-tabs button')).find((button) => button.textContent.includes('PDF')).click()`);
  await verifyRestoredPdf("workspace-390-light-reload", 2);
  const workspaceMobile = await measure("workspace-390-pdf");
  assert(workspaceMobile.canvas.width <= workspaceMobile.scrollerClient && workspaceMobile.pdfHorizontalOverflow === false, `工作台手机 PDF 未适应宽度：${JSON.stringify(workspaceMobile)}`);
  await shot("11-workspace-mobile-pdf");
  await cdp.eval(`document.querySelector('.pdf-scroller').scrollTo({ top: 360, behavior: 'instant' })`);
  await cdp.eval(`Array.from(document.querySelectorAll('.paper-mobile-tabs button')).find((button) => button.textContent.includes('笔记')).click()`);
  await cdp.waitFor(`document.querySelector('.paper-note-pane.mobile-active') && Math.abs(document.querySelector('.paper-note-pane .tiptap-editor').scrollTop - 280) <= 2`, "工作台笔记滚动恢复");
  await cdp.eval(`Array.from(document.querySelectorAll('.paper-mobile-tabs button')).find((button) => button.textContent.includes('PDF')).click()`);
  await cdp.waitFor(`document.querySelector('.paper-pdf-pane.mobile-active') && Math.abs(document.querySelector('.pdf-scroller').scrollTop - 360) <= 2`, "工作台 PDF 滚动恢复");
  await cdp.click('button[title="更多 PDF 工具"]');
  await cdp.waitFor(`getComputedStyle(document.querySelector('.pdf-toolbar-secondary')).display === 'flex'`, "工作台更多工具");
  assert(await cdp.eval(`Array.from(document.querySelectorAll('.pdf-toolbar-secondary button')).some((button) => button.title === '替换 PDF') && Array.from(document.querySelectorAll('.pdf-toolbar-secondary button')).some((button) => button.title === '在 PDF 上拖选区域并插入笔记')`));
  await measure("workspace-390-more");
  await shot("12-workspace-mobile-more");
  results.interactions.workspaceMobile = "手机默认适应宽度、44px 触控目标、滚动恢复及引用/替换入口均正常";
  await persistWorkspacePage(3);
  results.interactions.progressPersistedBeforeReload = "手机重载前已通过临时 API 确认第 2 页和第 3 页进度落盘，并显示已保存";
  const workspacePageBeforeDark = await cdp.eval(`Number(document.querySelector('.pdf-page-input input').value)`);
  assert.equal(workspacePageBeforeDark, 3);
  await cdp.eval(`localStorage.setItem('tydora-web-theme', 'black-yellow')`);
  await navigate("/edit/?file=papers/p03", "document.querySelector('.paper-workspace .pdf-viewer') && document.querySelector('.paper-note-pane .tiptap-editor')");
  await cdp.eval(`Array.from(document.querySelectorAll('.paper-mobile-tabs button')).find((button) => button.textContent.includes('PDF')).click()`);
  await verifyRestoredPdf("workspace-390-dark-reload", workspacePageBeforeDark);
  await measure("workspace-390-dark");
  await shot("13-workspace-mobile-dark");
  results.interactions.workspaceDark = "工作台 390px 深色主题下工具、面板与 PDF 渲染正常";

  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  results.browserErrors = cdp.errors;
  fs.writeFileSync(path.join(OUT, "verification-results.json"), JSON.stringify(results, null, 2));
  console.log(`P03 screenshots: ${results.screenshots.length}`);
  console.log(`Measurements: ${Object.keys(results.measurements).length}`);
  console.log(`Interactions: ${Object.keys(results.interactions).length}`);
  console.log("Browser exceptions: 0");
  console.log(`Output: ${OUT}`);
  console.log("P03 paper reader browser verification passed.");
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
