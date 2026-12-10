import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "archive", "shots", "p01-2026-12-11");
const BROWSER_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makePdf() {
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
      `Tydora UX Audit - Page ${index + 1}`,
      "A sample paper for navigation and anchor checks",
      "Searchable text for the PDF toolbar",
      ...Array.from({ length: 22 }, (_, line) => `Page ${index + 1}, research note line ${line + 4}`),
    ];
    const stream = `BT /F1 15 Tf 72 730 Td ${lines.map((line) => `(${line.replace(/[()\\]/g, "\\$&")}) Tj 0 -28 Td`).join(" ")} ET`;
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
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch {}
      await sleep(120);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 1600) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async key(key, code, virtualKey, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-p01-ux-audit-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

let server;
let browser;
let cdp;
let browserErrors = "";
let probeError = null;
const results = { generatedAt: new Date().toISOString(), screenshots: [], measurements: {}, interactions: {} };

try {
  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  const pdf = makePdf();
  const paperId = "00000000-0000-4000-8000-00000000p001".replace(/p/g, "a");
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, pdf);

  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: true, siteOrigin: "http://127.0.0.1", buildId: "dev" });
  const base = `http://127.0.0.1:${server.address().port}`;
  const articleBody = `---
tags: [UX, 设计, 技术]
---

这是一篇用于体验审计的文章摘要，介绍导航、阅读和搜索之间的关系。正文包含足够的段落与复杂内容，用来检查真实排版。

## 信息层级

**清晰的层级**应当帮助读者快速定位内容，而不是依赖装饰。这里是一段较长的中文正文，用于观察正文栏宽、行高、段落间距以及中英文混排时的实际效果。TydoraWeb renders Markdown with a consistent reading rhythm.

### 小节与目录

目录需要清楚地指出当前章节，并且在移动端容易展开和收起。

> 引用应当与正文有区别，但不应抢夺注意力。

- 列表项目与操作入口保持适当间距
- 深色和浅色主题都应维持对比度
- 键盘用户可以完成主要任务

## 复杂内容

\`inline code\` 与代码块都需要在窄屏下保持页面宽度稳定。

\`\`\`ts
const aVeryLongIdentifierForOverflowChecking = "long code should scroll inside its own container rather than widening the whole article";
console.log(aVeryLongIdentifierForOverflowChecking);
\`\`\`

| 维度 | 当前表现 | 后续建议 |
| --- | --- | --- |
| 阅读 | 正文、目录与进度 | 检查不同视口 |
| 交互 | 搜索、筛选与复制 | 保留键盘能力 |

$$E = mc^2$$

## 文末导航

上一篇与下一篇入口需要在长标题下保持稳定。
`;
  const documents = [
    ["ux-reading", "从阅读到写作：TydoraWeb 的体验基线", articleBody],
    ["notes/architecture", "静态站点与动态应用的架构边界", "---\ntags: [架构, 技术]\n---\n\n静态生成与 React Islands 如何协作，是本篇摘要关注的主题。\n\n## 发布边界\n\n保存草稿与正式发布是两个不同操作。\n"],
    ["notes/short", "无摘要短文章", "---\ntags: [UX]\n---\n"],
  ];
  for (const [slug, title, md] of documents) {
    const response = await fetch(`${base}/api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug, title, md }) });
    assert.equal(response.status, 201, await response.text());
    const published = await fetch(`${base}/api/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug }) });
    assert.equal(published.status, 200, await published.text());
  }
  const pin = await fetch(`${base}/api/notes/pin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "ux-reading", pinned: true }) });
  assert.equal(pin.status, 200, await pin.text());

  const anchor = { anchorId: "p01-page-anchor", label: "定位到论文第 2 页", kind: "page", pageIndex: 1, pdfHash, rects: [] };
  const meta = { ...shared.createPaperMeta("A Sample Paper for UX Audit"), authors: ["Alice Example", "张三"], year: 2026, venue: "UX Journal", doi: "10.1000/ux-audit", pdfUrl, pdfHash, pageCount: 3 };
  const paperBody = shared.setPaperMeta(`## 研究摘要\n\n这份论文笔记用于检查双栏布局、PDF 工具栏、主题和移动端切换。\n\n${shared.serializePaperRef(anchor)}\n\n## 阅读记录\n\n${Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 条阅读记录：笔记与原文需要保持清晰对应，并且引用跳转后要容易返回。`).join("\n\n")}\n`, meta);
  const paperCreate = await fetch(`${base}/api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "papers/ux-audit", title: "A Sample Paper for UX Audit", md: paperBody }) });
  assert.equal(paperCreate.status, 201, await paperCreate.text());
  const paperPublish = await fetch(`${base}/api/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "papers/ux-audit" }) });
  assert.equal(paperPublish.status, 200, await paperPublish.text());
  const rebuild = await fetch(`${base}/api/rebuild`, { method: "POST" });
  assert.equal(rebuild.status, 200, await rebuild.text());

  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--window-size=1440,900", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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

  const viewport = async (width, height = 900, mobile = width < 600) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await sleep(180);
  };
  const navigate = async (url, ready = "document.readyState === 'complete'") => {
    await cdp.send("Page.navigate", { url: `${base}${url}` });
    await cdp.waitFor(ready, url);
    await cdp.eval("document.fonts?.ready.then(() => true)");
    await sleep(500);
  };
  const shot = async (name) => {
    const result = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(result.data, "base64"));
    results.screenshots.push(`${name}.png`);
  };
  const measure = async (name, extra = "") => {
    results.measurements[name] = await cdp.eval(`(() => {
      const rect = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right) }; };
      const visible = (el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
      return {
        url: location.pathname,
        viewport: { width: innerWidth, height: innerHeight },
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
        pdfPages: document.querySelectorAll('.pdf-page').length,
        pdfCanvases: document.querySelectorAll('.pdf-page canvas').length,
        pdfTextSpans: document.querySelectorAll('.pdf-page .textLayer span').length,
        header: rect('.site-header-inner'),
        brand: rect('.site-brand'),
        nav: rect('.site-header-right'),
        prose: rect('.prose'),
        paperWorkspace: rect('.paper-workspace'),
        paperNotes: rect('.paper-notes, .paper-note-pane'),
        paperPdf: rect('.paper-reader, .paper-pdf-pane'),
        toolbar: rect('.pdf-toolbar, .format-toolbar'),
        smallVisibleButtons: Array.from(document.querySelectorAll('button, a.header-btn, a.header-edit-link')).filter(visible).map((el) => { const r = el.getBoundingClientRect(); return { label: el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent.trim().slice(0, 30), width: Math.round(r.width), height: Math.round(r.height) }; }).filter((r) => r.width < 44 || r.height < 44).slice(0, 40),
        ${extra}
      };
    })()`);
  };
  const blogTheme = async (theme) => {
    await cdp.eval(`localStorage.setItem('blog-theme', ${JSON.stringify(theme)}); history.replaceState(null, '', location.pathname + location.search)`);
    await cdp.send("Page.reload");
    await cdp.waitFor("document.readyState === 'complete' && !!document.querySelector('.site-header')", `博客主题 ${theme}`);
    await sleep(400);
  };

  await viewport(1440);
  await navigate("/", "document.querySelectorAll('.post-item').length >= 3");
  await blogTheme("white");
  for (const width of [320, 360, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
    await viewport(width, width < 600 ? 844 : 900);
    await navigate("/", "document.querySelectorAll('.post-item').length >= 3");
    await measure(`home-${width}`);
    if (width === 320) await shot("04-home-mobile-320-light");
    if (width === 390) await shot("03-home-mobile-390-light");
    if (width === 1440) await shot("01-home-desktop-light");
  }
  await viewport(1440);
  await blogTheme("black-yellow");
  await shot("02-home-desktop-dark");
  await blogTheme("white");
  await cdp.eval(`document.querySelector('[data-open-search]').focus(); document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor("!document.getElementById('search-overlay').hidden && document.activeElement.id === 'search-input'", "搜索打开与聚焦");
  await shot("08-search-desktop-light");
  results.interactions.searchOpen = await cdp.eval(`({ active: document.activeElement.id, results: document.querySelectorAll('.search-item').length, role: document.getElementById('search-overlay').getAttribute('role') })`);
  await cdp.key("Tab", "Tab", 9);
  results.interactions.searchAfterTab = await cdp.eval(`({ activeId: document.activeElement.id, activeClass: document.activeElement.className, insideDialog: document.getElementById('search-overlay').contains(document.activeElement) })`);
  await cdp.key("Escape", "Escape", 27);
  results.interactions.searchAfterEscape = await cdp.eval(`({ hidden: document.getElementById('search-overlay').hidden, activeId: document.activeElement.id, activeClass: document.activeElement.className })`);
  await cdp.eval(`document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor("document.activeElement.id === 'search-input'", "检查搜索焦点圈定");
  await cdp.key("Tab", "Tab", 9, 8);
  results.interactions.searchAfterShiftTab = await cdp.eval(`({ activeId: document.activeElement.id, activeClass: document.activeElement.className, insideDialog: document.getElementById('search-overlay').contains(document.activeElement) })`);
  await cdp.key("Escape", "Escape", 27);
  await cdp.eval(`document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor("document.activeElement.id === 'search-input'", "再次打开搜索");
  await cdp.eval(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(document.getElementById('search-input'), '不存在的文章'); document.getElementById('search-input').dispatchEvent(new Event('input', { bubbles: true }))`);
  results.interactions.searchEmpty = await cdp.eval(`document.querySelector('.search-empty')?.textContent`);
  await cdp.key("Escape", "Escape", 27);
  await viewport(390, 844);
  await blogTheme("white");
  await cdp.eval(`document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor("document.activeElement.id === 'search-input'", "移动搜索");
  await shot("09-search-mobile-390-light");
  await cdp.key("Escape", "Escape", 27);
  await viewport(1440);
  await navigate("/?tag=UX", "document.querySelectorAll('.post-item:not([hidden])').length === 2");
  results.interactions.tagFilter = await cdp.eval(`({ count: document.getElementById('post-count-badge').textContent, active: document.querySelector('.tag-pill.active').textContent, visible: document.querySelectorAll('.post-item:not([hidden])').length })`);
  await navigate("/?tag=not-a-tag", "!document.getElementById('filter-empty').hidden");
  results.interactions.tagEmpty = await cdp.eval(`document.getElementById('filter-empty').textContent`);

  for (const width of [320, 390, 768, 1280, 1920]) {
    await viewport(width, width < 600 ? 844 : 900);
    await navigate("/ux-reading.html", "document.querySelector('.article-shell') && document.querySelectorAll('.toc-link').length > 0");
    await measure(`article-${width}`, `codeOverflow: Array.from(document.querySelectorAll('.code-block')).map((el) => ({ client: el.clientWidth, scroll: el.scrollWidth })), tableOverflow: Array.from(document.querySelectorAll('table')).map((el) => ({ client: el.clientWidth, scroll: el.scrollWidth })), mobileToc: getComputedStyle(document.querySelector('.mobile-toc')).display`);
    if (width === 390) await shot("07-article-mobile-390-light");
    if (width === 1280) await shot("05-article-desktop-light");
  }
  await viewport(1280);
  await blogTheme("black-yellow");
  await shot("06-article-desktop-dark");
  await blogTheme("white");
  await navigate("/archive.html", "document.querySelector('.page-wrap')");
  await shot("10-archive-desktop-light");
  await navigate("/about.html", "document.querySelector('.page-wrap')");
  await shot("11-about-desktop-light");

  await viewport(1440);
  await navigate("/papers/ux-audit.html", "!!document.querySelector('.pdf-viewer') && !!document.querySelector('.paper-ref')");
  await measure("paper-public-1440", `toolbarClient: document.querySelector('.pdf-toolbar').clientWidth, toolbarScroll: document.querySelector('.pdf-toolbar').scrollWidth, splitterTabIndex: document.querySelector('.paper-splitter').tabIndex`);
  await shot("12-paper-public-desktop-light");
  await cdp.eval(`document.querySelector('.paper-ref').click()`);
  await sleep(800);
  results.interactions.publicAnchor = await cdp.eval(`({ page: document.querySelector('.pdf-page-input input')?.value, message: document.querySelector('.paper-reader-anchor-message')?.textContent, activeRef: document.querySelector('.paper-ref')?.className })`);
  await blogTheme("black-yellow");
  await cdp.waitFor("!!document.querySelector('.pdf-viewer')", "深色 PDF");
  await shot("13-paper-public-desktop-dark");
  for (const width of [390, 768, 1024]) {
    await viewport(width, width < 600 ? 844 : 900);
    await navigate("/papers/ux-audit.html", "!!document.querySelector('.pdf-viewer') && !!document.querySelector('.paper-mobile-tabs')");
    await measure(`paper-public-${width}`, `panel: document.querySelector('.paper-workspace').dataset.mobilePanel, toolbarClient: document.querySelector('.pdf-toolbar').clientWidth, toolbarScroll: document.querySelector('.pdf-toolbar').scrollWidth, notesDisplay: getComputedStyle(document.querySelector('.paper-notes')).display, pdfDisplay: getComputedStyle(document.querySelector('.paper-reader')).display`);
    if (width === 390) {
      await shot("14-paper-public-mobile-notes");
      await cdp.eval(`Array.from(document.querySelectorAll('.paper-mobile-tabs button')).find((button) => button.textContent.includes('PDF')).click()`);
      await sleep(400);
      await measure("paper-public-390-pdf", `toolbarClient: document.querySelector('.pdf-toolbar').clientWidth, toolbarScroll: document.querySelector('.pdf-toolbar').scrollWidth`);
      await shot("15-paper-public-mobile-pdf");
      results.interactions.mobilePaperSwitch = await cdp.eval(`({ panel: document.querySelector('.paper-workspace').dataset.mobilePanel, pdfDisplay: getComputedStyle(document.querySelector('.paper-reader')).display, backVisible: getComputedStyle(document.querySelector('.paper-back-notes')).display })`);
    }
  }

  await viewport(1440);
  await navigate("/edit/?file=ux-reading", "!!document.querySelector('.tiptap-editor') && !!document.querySelector('input[aria-label=\"文档标题\"]')");
  await cdp.eval(`localStorage.setItem('tydora-web-theme', 'white')`);
  await cdp.send("Page.reload");
  await cdp.waitFor("!!document.querySelector('.tiptap-editor') && document.documentElement.dataset.theme === 'white'", "工作台浅色");
  await sleep(800);
  await measure("editor-1440", `saveLabelVisible: !!Array.from(document.querySelectorAll('header span')).find((el) => el.textContent.trim() === '已保存' && getComputedStyle(el).display !== 'none'), toolbarButtons: document.querySelectorAll('main button').length`);
  await shot("16-editor-desktop-light");
  await cdp.eval(`localStorage.setItem('tydora-web-theme', 'black-yellow')`);
  await cdp.send("Page.reload");
  await cdp.waitFor("!!document.querySelector('.tiptap-editor') && document.documentElement.dataset.theme === 'black-yellow'", "工作台深色");
  await sleep(600);
  await shot("17-editor-desktop-dark");
  await cdp.eval(`document.querySelector('button[title="新建文章"]').click()`);
  await cdp.waitFor("document.body.innerText.includes('新建文章') && document.body.innerText.includes('创建并开始写作')", "新建文章页");
  await shot("19-composer-desktop");
  results.interactions.composerDefault = await cdp.eval(`({ text: document.querySelector('main')?.innerText.slice(0, 1800), blankChecked: !!document.querySelector('input[type="radio"]:checked') })`);
  await viewport(390, 844);
  await measure("composer-390");
  await shot("20-composer-mobile-390");

  await viewport(390, 844);
  await navigate("/edit/?file=ux-reading", "!!document.querySelector('.tiptap-editor')");
  await sleep(600);
  await measure("editor-390", `saveText: Array.from(document.querySelectorAll('header span')).filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.textContent.trim()).filter(Boolean).slice(0, 10)`);
  await shot("18-editor-mobile-390");
  await viewport(1440);
  await navigate("/edit/?file=papers/ux-audit", "!!document.querySelector('.pdf-viewer') && !!document.querySelector('.paper-note-pane')");
  await measure("editor-paper-1440", `toolbarClient: document.querySelector('.pdf-toolbar').clientWidth, toolbarScroll: document.querySelector('.pdf-toolbar').scrollWidth, splitterTabIndex: document.querySelector('.paper-splitter').tabIndex`);
  await shot("21-editor-paper-desktop");
  await viewport(390, 844);
  await navigate("/edit/?file=papers/ux-audit", "!!document.querySelector('.pdf-viewer') && !!document.querySelector('.paper-mobile-tabs')");
  await measure("editor-paper-390", `toolbarClient: document.querySelector('.pdf-toolbar').clientWidth, toolbarScroll: document.querySelector('.pdf-toolbar').scrollWidth`);
  await shot("22-editor-paper-mobile");
  await cdp.eval(`Array.from(document.querySelectorAll('.paper-mobile-tabs button')).find((button) => button.textContent.includes('PDF')).click()`);
  await sleep(400);
  await measure("editor-paper-390-pdf", `toolbarClient: document.querySelector('.pdf-toolbar').clientWidth, toolbarScroll: document.querySelector('.pdf-toolbar').scrollWidth`);
  await shot("23-editor-paper-mobile-pdf");

  results.browserErrors = cdp.errors;
  fs.writeFileSync(path.join(OUT, "audit-results.json"), JSON.stringify(results, null, 2));
  console.log(`P01 audit screenshots: ${results.screenshots.length}`);
  console.log(`Output: ${OUT}`);
  console.log(`Browser exceptions: ${cdp.errors.length}`);
} catch (error) {
  probeError = error;
} finally {
  if (cdp) cdp.close();
  if (browser && !browser.killed) {
    const exited = new Promise((resolve) => browser.once("exit", resolve));
    browser.kill();
    await Promise.race([exited, sleep(2000)]);
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

if (probeError) {
  console.error(probeError);
  if (browserErrors) console.error(browserErrors);
  process.exitCode = 1;
}
