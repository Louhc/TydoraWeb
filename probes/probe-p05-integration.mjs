import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "archive", "shots", "p05-2026-12-11");
const BROWSER_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makePdf() {
  const pageCount = 3;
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
      `Tydora P05 Reader - Page ${index + 1}`,
      "Published snapshot and PDF range regression",
      "Anchor coordinates remain in the original PDF version",
      ...Array.from({ length: 24 }, (_, line) => `Page ${index + 1}, reading line ${line + 4}`),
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
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 1800), page: document.querySelector('.pdf-page-input input')?.value, error: document.querySelector('.pdf-error')?.textContent })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async click(selector) {
    await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('missing click target'); el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); })()`);
    await sleep(100);
    const point = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const r = el.getBoundingClientRect(); const x = r.x + r.width / 2; const y = r.y + r.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, matches: !!(hit && hit.closest(${JSON.stringify(selector)}) === el), hit: hit?.outerHTML?.slice(0, 200) }; })()`);
    assert(point.matches, `点击目标未命中 ${selector}: ${JSON.stringify(point)}`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
  }

  async setInput(selector, value, enter = false) {
    await this.eval(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!input) throw new Error('input not found'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)}); input.dispatchEvent(new Event('input', { bubbles: true })); if (${enter}) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-p05-integration-"));
const profileDir = path.join(tmp, "browser-profile");
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

let prod;
let demo;
let browser;
let cdp;
let browserErrors = "";
let probeError = null;
const regressions = [];
const results = {
  generatedAt: new Date().toISOString(),
  screenshots: [],
  measurements: {},
  interactions: {},
  publishBoundary: {},
  errors: [],
};

try {
  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  const paperId = "00000000-0000-4000-8000-000000000005";
  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  const initialArticle = "# P05 发布边界\n\n公开初版摘要，用于验证保存草稿不会改变公开页面。\n\n## 公开章节\n\n初版正文与公开搜索保持一致。\n";
  const updatedArticle = "# P05 发布边界\n\n未发布修改不应出现在公开页，重新发布后才可见。\n\n## 公开章节\n\n第二版正文已经显式发布。\n";
  const anchor = { anchorId: "p05-page", label: "第二页页锚", kind: "page", pageIndex: 1, pdfHash, rects: [] };
  const initialPaperMeta = { ...shared.createPaperMeta("P05 Paper Integration"), authors: ["P05 Example"], year: 2026, pdfUrl, pdfHash, pageCount: 3 };
  const initialPaper = shared.setPaperMeta([
    "# P05 论文集成",
    "公开论文初版，静态笔记与 React Reader 同时工作。",
    shared.serializePaperRef(anchor),
    "## 阅读记录",
    ...Array.from({ length: 18 }, (_, index) => `第 ${index + 1} 条临时阅读记录，用于最终视觉与滚动验证。`),
  ].join("\n\n"), initialPaperMeta);
  const updatedPaper = initialPaper.replace("公开论文初版，静态笔记与 React Reader 同时工作。", "论文草稿修改尚未发布；显式发布后这句话才允许公开。");

  async function startInstance(name, noAuth, basePath) {
    const rootDir = path.join(tmp, name, "root");
    const staticDir = path.join(tmp, name, "static");
    fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
    const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
    fs.mkdirSync(path.dirname(assetPath), { recursive: true });
    fs.writeFileSync(assetPath, pdf);
    const server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth, basePath, siteOrigin: "http://127.0.0.1", buildId: "dev" });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const token = noAuth ? "" : fs.readFileSync(path.join(rootDir, "token"), "utf8").trim();
    const api = async (method, apiPath, body) => {
      const response = await fetch(`${origin}${basePath}/api${apiPath}`, {
        method,
        headers: {
          "content-type": "application/json",
          "x-client-version": "dev",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await response.json();
      return { status: response.status, data };
    };
    for (const [slug, title, md] of [
      ["p05-release", "P05 发布边界", initialArticle],
      ["p05-paper", "P05 论文集成", initialPaper],
      ["p05-draft", "P05 未发布草稿", "# P05 未发布草稿\n\ndraft-only-secret-marker\n"],
    ]) {
      assert.equal((await api("POST", "/notes", { slug, title, md })).status, 201, `${name} 创建 ${slug}`);
    }
    for (const slug of ["p05-release", "p05-paper"]) {
      assert.equal((await api("POST", "/publish", { slug })).status, 200, `${name} 发布 ${slug}`);
    }
    return { name, server, rootDir, staticDir, origin, base: `${origin}${basePath}`, basePath, api };
  }

  prod = await startInstance("prod", false, "");
  demo = await startInstance("demo", true, "/demo");

  async function readStatic(instance, pathname) {
    return fetch(`${instance.base}${pathname}`);
  }

  for (const instance of [prod, demo]) {
    const article = await readStatic(instance, "/p05-release.html");
    assert.equal(article.status, 200);
    const articleHtml = await article.text();
    assert(articleHtml.includes("公开初版摘要"));
    assert.equal((await readStatic(instance, "/p05-draft.html")).status, 404);
    const homeHtml = await (await readStatic(instance, "/")).text();
    assert(homeHtml.includes("p05-release"));
    assert(!homeHtml.includes("draft-only-secret-marker"));
    assert(!homeHtml.includes('p05-draft'));
    const range = await fetch(`${instance.base}${pdfUrl}`, { headers: { range: "bytes=0-4" } });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), "%PDF-");
    assert.match(range.headers.get("cache-control") || "", /immutable/);
    results.publishBoundary[`${instance.name}Initial`] = "草稿 404；首页/公开索引无草稿；PDF Range 与 immutable 正常";
  }

  async function saveDoc(instance, slug, md) {
    const current = await instance.api("GET", `/notes/${slug}`);
    assert.equal(current.status, 200);
    const saved = await instance.api("PUT", `/notes/${slug}`, {
      title: current.data.title,
      md,
      expectedRevision: current.data.revision,
      expectedDocId: current.data.docId,
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    return saved.data;
  }

  for (const instance of [prod, demo]) {
    await saveDoc(instance, "p05-release", updatedArticle);
    await saveDoc(instance, "p05-paper", updatedPaper);
    const articleHtml = await (await readStatic(instance, "/p05-release.html")).text();
    const paperHtml = await (await readStatic(instance, "/p05-paper.html")).text();
    const homeHtml = await (await readStatic(instance, "/")).text();
    assert(articleHtml.includes("公开初版摘要"));
    assert(!articleHtml.includes("未发布修改"));
    assert(paperHtml.includes("公开论文初版"));
    assert(!paperHtml.includes("论文草稿修改尚未发布"));
    assert(!homeHtml.includes("未发布修改不应出现在公开页"));
    results.publishBoundary[`${instance.name}SavedDraft`] = "普通文章和论文保存后，公开 HTML、摘要及索引保持上一发布版本";

    assert.equal((await instance.api("POST", "/publish", { slug: "p05-release" })).status, 200);
    assert.equal((await instance.api("POST", "/publish", { slug: "p05-paper" })).status, 200);
    assert((await (await readStatic(instance, "/p05-release.html")).text()).includes("第二版正文已经显式发布"));
    assert((await (await readStatic(instance, "/p05-paper.html")).text()).includes("论文草稿修改尚未发布"));
    assert((await (await readStatic(instance, "/")).text()).includes("未发布修改不应出现在公开页"));
    results.publishBoundary[`${instance.name}Republished`] = "仅显式重新发布后，新正文、论文笔记和首页摘要更新";
  }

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
  const target = targets.find((item) => item.type === "page" && item.url === "about:blank");
  assert(target, "未找到 about:blank CDP target");
  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  const viewport = async (width, height = 900, mobile = width < 600) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await sleep(300);
  };
  const navigate = async (instance, pathname, ready = "document.readyState === 'complete'") => {
    await cdp.send("Page.navigate", { url: `${instance.base}${pathname}` });
    await cdp.waitFor(ready, `${instance.name}${pathname}`);
    await cdp.eval("document.fonts?.ready.then(() => true)");
    await sleep(350);
  };
  const shot = async (name) => {
    const result = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(result.data, "base64"));
    results.screenshots.push(`${name}.png`);
  };
  const setBlogTheme = async (instance, pathname, theme, ready) => {
    await cdp.eval(`localStorage.setItem('blog-theme', ${JSON.stringify(theme)})`);
    await navigate(instance, pathname, ready);
  };
  const measure = async (name) => {
    const value = await cdp.eval(`(() => {
      const rect = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
      const toolbar = document.querySelector('.pdf-toolbar');
      return {
        path: location.pathname,
        viewport: { width: innerWidth, height: innerHeight },
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth + 1,
        nav: rect('.site-nav'),
        brand: rect('.site-brand'),
        notes: rect('.paper-notes'),
        pdf: rect('.paper-reader'),
        toolbarOverflow: toolbar ? toolbar.scrollWidth > toolbar.clientWidth + 1 : null,
        saveText: document.querySelector('[data-save-status]')?.textContent?.trim() || null,
      };
    })()`);
    results.measurements[name] = value;
    assert.equal(value.horizontalOverflow, false, `${name} 页面横向溢出`);
    assert.notEqual(value.toolbarOverflow, true, `${name} PDF 工具栏横向溢出`);
    return value;
  };

  await viewport(1440, 900);
  await navigate(prod, "/", "document.querySelectorAll('.post-item').length === 2");
  await cdp.eval(`localStorage.setItem('blog-theme', 'white')`);
  await navigate(prod, "/", "document.querySelectorAll('.post-item').length === 2");
  await measure("home-desktop-light");
  await shot("01-home-desktop-light");
  await setBlogTheme(prod, "/", "black-yellow", "document.querySelectorAll('.post-item').length === 2");
  await shot("02-home-desktop-dark");
  await setBlogTheme(prod, "/", "white", "document.querySelectorAll('.post-item').length === 2");
  await viewport(390, 844, true);
  await measure("home-mobile-light");
  await shot("03-home-mobile-390-light");
  await viewport(768, 900, false);
  await measure("home-tablet-light");
  await shot("04-home-tablet-768-light");

  await viewport(1440, 900);
  await navigate(prod, "/p05-release.html", "document.querySelector('.article-title')?.textContent === 'P05 发布边界'");
  assert(await cdp.eval(`document.querySelector('.prose').textContent.includes('第二版正文已经显式发布')`));
  await measure("article-desktop-light");
  await shot("05-article-desktop-light");
  await setBlogTheme(prod, "/p05-release.html", "black-yellow", "document.querySelector('.article-title')");
  await shot("06-article-desktop-dark");
  await setBlogTheme(prod, "/p05-release.html", "white", "document.querySelector('.article-title')");
  await viewport(390, 844, true);
  await measure("article-mobile-light");
  await shot("07-article-mobile-390-light");

  await viewport(1440, 900);
  await navigate(prod, "/p05-paper.html", "document.querySelector('.paper-reader-app .textLayer span')");
  await measure("paper-desktop-light");
  await shot("08-paper-desktop-light");
  await cdp.eval(`document.querySelector('[data-paper-anchor="p05-page"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '2' && document.querySelector('.paper-reader-anchor-message.status')?.textContent.includes('已定位')`, "公开论文 Anchor 精准定位");
  results.interactions.publicAnchor = "笔记页锚跳到 PDF 第 2 页并显示成功反馈";
  await setBlogTheme(prod, "/p05-paper.html", "black-yellow", "document.querySelector('.paper-reader-app .textLayer span')");
  await shot("09-paper-desktop-dark");
  await setBlogTheme(prod, "/p05-paper.html", "white", "document.querySelector('.paper-reader-app .textLayer span')");
  await viewport(1024, 900, false);
  const tabletPaper = await measure("paper-1024-dual");
  assert(Math.abs(tabletPaper.notes.y - tabletPaper.pdf.y) <= 1, "1024px 论文应保持双栏");
  await shot("10-paper-tablet-1024-light");
  await viewport(390, 844, true);
  await navigate(prod, "/p05-paper.html", "document.querySelector('.paper-reader-app .textLayer span')");
  await measure("paper-mobile-notes");
  await shot("11-paper-mobile-notes-light");
  await cdp.eval(`document.querySelector('[data-paper-anchor="p05-page"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'pdf' && document.querySelector('.pdf-page-input input')?.value === '2'`, "移动 Anchor 切换 PDF");
  await measure("paper-mobile-pdf");
  await shot("12-paper-mobile-pdf-light");
  await setBlogTheme(prod, "/p05-paper.html", "black-yellow", "document.querySelector('.paper-reader-app .textLayer span')");
  await cdp.click('[data-paper-panel="pdf"]');
  await cdp.waitFor(`document.querySelector('.paper-workspace').dataset.mobilePanel === 'pdf' && document.querySelector('.pdf-page-input input')?.value === '2'`, "公开深色重载页码恢复");
  await sleep(1500);
  results.measurements["paper-mobile-dark-restore"] = await cdp.eval(`(() => {
    const scroller = document.querySelector('.pdf-scroller');
    const target = document.querySelector('.pdf-page[data-page-index="1"]');
    const scrollTop = scroller?.scrollTop ?? -1;
    return {
      page: document.querySelector('.pdf-page-input input')?.value,
      scrollTop,
      clientHeight: scroller?.clientHeight ?? 0,
      targetTop: target?.offsetTop ?? -1,
      targetTextSpans: target?.querySelectorAll('.textLayer span').length ?? 0,
      targetCanvasWidth: target?.querySelector('canvas')?.width ?? 0,
      targetVisible: target ? target.offsetTop < scrollTop + (scroller?.clientHeight ?? 0) && target.offsetTop + target.offsetHeight > scrollTop : false,
      targetAligned: target ? Math.abs(target.offsetTop - scrollTop) <= 48 : false,
    };
  })()`);
  const publicDarkRestore = results.measurements["paper-mobile-dark-restore"];
  if (!(publicDarkRestore.targetAligned && publicDarkRestore.targetTextSpans > 0 && publicDarkRestore.targetCanvasWidth > 0)) {
    regressions.push(`paper-mobile-dark-restore: 页码=${publicDarkRestore.page}, targetAligned=${publicDarkRestore.targetAligned}, targetTextSpans=${publicDarkRestore.targetTextSpans}, scrollTop=${publicDarkRestore.scrollTop}, targetTop=${publicDarkRestore.targetTop}`);
  }
  await shot("13-paper-mobile-pdf-dark");

  await viewport(390, 844, true);
  await navigate(demo, "/", "document.querySelectorAll('.post-item').length === 2");
  await cdp.eval(`localStorage.setItem('blog-theme', 'white')`);
  await navigate(demo, "/", "document.querySelectorAll('.post-item').length === 2");
  await measure("demo-home-mobile");
  assert.deepEqual(await cdp.eval(`Array.from(document.querySelectorAll('.post-item-title')).map((el) => el.textContent).sort()`), ["P05 发布边界", "P05 论文集成"]);
  await shot("14-demo-home-mobile-light");
  await navigate(demo, "/p05-paper.html", "document.querySelector('.paper-reader-app .textLayer span')");
  assert.equal(await cdp.eval(`document.querySelector('.article-title')?.textContent`), "P05 论文集成");
  assert.equal(await cdp.eval(`document.querySelector('.paper-workspace').dataset.mobilePanel`), "notes");
  results.interactions.prodDemoPublic = "本地 Prod 根路径与 Demo /demo 的标题、文章数、论文 Island 和布局一致";

  await viewport(1440, 900, false);
  await cdp.eval(`localStorage.setItem('tydora-web-theme', 'white')`);
  await navigate(demo, "/edit/?file=p05-paper", "document.querySelector('.paper-workspace .pdf-viewer .textLayer span')");
  await measure("workspace-desktop-light");
  await shot("15-workspace-desktop-light");
  await cdp.setInput('.pdf-page-input input', '3', true);
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="2"] .textLayer span')`, "工作台第三页文本层");

  let persistedPage = -1;
  const persistenceDeadline = Date.now() + 25000;
  while (Date.now() < persistenceDeadline) {
    const current = await demo.api("GET", "/notes/p05-paper");
    const currentMeta = shared.parsePaperMeta(current.data.md);
    persistedPage = currentMeta?.readingProgress?.pageIndex ?? -1;
    if (persistedPage === 2 && await cdp.eval(`document.querySelector('[data-save-status="saved"]')?.textContent.includes('已保存')`)) break;
    await sleep(180);
  }
  assert.equal(persistedPage, 2, "重载前第三页阅读进度必须真实保存到 .tydora");
  results.interactions.progressPersistedBeforeReload = "PDF 第 3 页已写入临时 .tydora，且工作台显示已保存";

  const verifyWorkspaceRestore = async (name, screenshot) => {
    await cdp.click('.paper-mobile-tabs button[aria-selected="false"]');
    await cdp.waitFor(`document.querySelector('.paper-pdf-pane.mobile-active') && document.querySelector('.pdf-page-input input')?.value === '3'`, `${name} 页码恢复`);
    await sleep(1500);
    const detail = await cdp.eval(`(() => {
      const scroller = document.querySelector('.pdf-scroller');
      const target = document.querySelector('.pdf-page[data-page-index="2"]');
      const targetTop = target?.offsetTop ?? -1;
      const scrollTop = scroller?.scrollTop ?? -1;
      const viewportBottom = scrollTop + (scroller?.clientHeight ?? 0);
      return {
        page: document.querySelector('.pdf-page-input input')?.value,
        panelActive: !!document.querySelector('.paper-pdf-pane.mobile-active'),
        scrollTop,
        clientHeight: scroller?.clientHeight ?? 0,
        targetTop,
        targetTextSpans: target?.querySelectorAll('.textLayer span').length ?? 0,
        targetCanvasWidth: target?.querySelector('canvas')?.width ?? 0,
        targetVisible: targetTop >= 0 && targetTop < viewportBottom && (target?.offsetHeight ?? 0) + targetTop > scrollTop,
        pages: Array.from(document.querySelectorAll('.pdf-page')).map((page) => ({ index: page.dataset.pageIndex, top: page.offsetTop, height: page.offsetHeight, spans: page.querySelectorAll('.textLayer span').length })),
      };
    })()`);
    results.measurements[name] = detail;
    await shot(screenshot);
    if (!(detail.page === "3" && detail.targetVisible && detail.targetTextSpans > 0 && detail.targetCanvasWidth > 0)) {
      regressions.push(`${name}: 页码=${detail.page}, targetVisible=${detail.targetVisible}, targetTextSpans=${detail.targetTextSpans}, scrollTop=${detail.scrollTop}, targetTop=${detail.targetTop}`);
    }
  };

  await viewport(390, 844, true);
  await navigate(demo, "/edit/?file=p05-paper", "document.querySelector('.paper-workspace .pdf-viewer')");
  await verifyWorkspaceRestore("workspace-mobile-light", "16-workspace-mobile-light");

  await cdp.eval(`localStorage.setItem('tydora-web-theme', 'black-yellow')`);
  await navigate(demo, "/edit/?file=p05-paper", "document.querySelector('.paper-workspace .pdf-viewer')");
  await verifyWorkspaceRestore("workspace-mobile-dark", "17-workspace-mobile-dark");
  results.interactions.workspaceThemePersistence = regressions.length
    ? "页码已恢复，但至少一个主题下目标页可见性/渲染恢复失败；详见 measurements 与 errors"
    : "在服务端确认页码落盘后，手机浅色/深色重载均恢复并显示第 3 页";

  for (const instance of [prod, demo]) {
    assert.equal((await instance.api("POST", "/unpublish/p05-release")).status, 200);
    assert.equal((await readStatic(instance, "/p05-release.html")).status, 404);
    const homeHtml = await (await readStatic(instance, "/")).text();
    assert(!homeHtml.includes('p05-release.html'));
    const indexMatch = homeHtml.match(/<script id="blog-index" type="application\/json">([\s\S]*?)<\/script>/);
    assert(indexMatch, `${instance.name} 公开索引存在`);
    const publicIndex = JSON.parse(indexMatch[1]);
    assert(!publicIndex.some((entry) => entry.slug === "p05-release"));
    assert(publicIndex.some((entry) => entry.slug === "p05-paper"));
    results.publishBoundary[`${instance.name}Unpublished`] = "取消发布后目标页 404，首页和公开搜索索引移除目标，其他论文保留";
  }

  results.regressions = regressions;
  if (regressions.length) throw new Error(`阅读进度恢复回归：${regressions.join("；")}`);
  assert.deepEqual(cdp.errors, [], "浏览器运行时不应有异常");
  results.errors = [];
  console.log(`PASS P05 integration: ${results.screenshots.length} screenshots, ${Object.keys(results.measurements).length} measurements`);
  console.log(`Browser exceptions: ${cdp.errors.length}`);
  console.log(`Output: ${OUT}`);
} catch (error) {
  probeError = error;
  results.errors.push(String(error?.stack || error));
  console.error(error);
  process.exitCode = 1;
} finally {
  results.browserErrors = cdp?.errors || [];
  fs.writeFileSync(path.join(OUT, "verification-results.json"), JSON.stringify(results, null, 2));
  if (cdp) {
    await cdp.send("Browser.close").catch(() => {});
    cdp.close();
  }
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise((resolve) => browser.once("exit", resolve)), sleep(2000)]);
    if (browser.exitCode === null) browser.kill();
  }
  for (const server of [prod?.server, demo?.server]) {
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
