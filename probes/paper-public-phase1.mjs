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

  async waitFor(expression, label, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch {
        // Navigation may temporarily destroy the execution context.
      }
      await sleep(100);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 800) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-public-phase1-"));
const prodRoot = path.join(tmp, "blog-prod");
const demoRoot = path.join(tmp, "blog-demo");
const prodStatic = path.join(tmp, "static-prod");
const demoStatic = path.join(tmp, "static-demo");
const profileDir = path.join(tmp, "browser-profile");
for (const rootDir of [prodRoot, demoRoot]) {
  fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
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
  const pdf = Buffer.from("%PDF-1.4\n%%EOF\n");
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  for (const staticDir of [prodStatic, demoStatic]) {
    const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
    fs.mkdirSync(path.dirname(assetPath), { recursive: true });
    fs.writeFileSync(assetPath, pdf);
  }

  const anchor = {
    anchorId: "phase1-anchor",
    label: "定位到论文第 8 页",
    kind: "page",
    pageIndex: 7,
    pdfHash,
    rects: [],
  };
  const paperMeta = {
    ...shared.createPaperMeta("Phase 1 Static Paper"),
    authors: ["Alice", "张三"],
    year: 2026,
    venue: "CRYPTO",
    doi: "10.1000/phase1",
    arxivId: "2601.00001",
    pdfUrl,
    pdfHash,
    pageCount: 12,
  };
  const paperBody = shared.setPaperMeta(`## 核心结论\n\n完整静态笔记正文。\n\n${shared.serializePaperRef(anchor)}\n\n## 后续问题\n\n无需 JavaScript 也能阅读。`, paperMeta);
  const documents = [
    ["papers/phase1", "Phase 1 Paper Note", paperBody],
    ["ordinary", "Ordinary Article", "## 普通章节\n\n普通文章正文与 {{Ruby|東京|とうきょう}}。"],
  ];

  prodServer = await startBlogServer({ rootDir: prodRoot, staticDir: prodStatic, port: 0, noAuth: true, siteOrigin: "https://blog.example.test", buildId: "dev" });
  demoServer = await startBlogServer({ rootDir: demoRoot, staticDir: demoStatic, port: 0, noAuth: true, basePath: "/demo", siteOrigin: "https://blog.example.test", buildId: "dev" });
  const prodBase = `http://127.0.0.1:${prodServer.address().port}`;
  const demoBase = `http://127.0.0.1:${demoServer.address().port}/demo`;
  for (const base of [prodBase, demoBase]) {
    for (const [slug, title, body] of documents) {
      const created = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug, title, md: body }),
      });
      const createText = await created.text();
      assert.equal(created.status, 201, createText);
      const published = await fetch(`${base}/api/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug }),
      });
      const publishText = await published.text();
      assert.equal(published.status, 200, publishText);
    }
  }
  for (const base of [prodBase, demoBase]) {
    const response = await fetch(`${base}/api/rebuild`, { method: "POST" });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    const result = JSON.parse(text);
    assert.equal(result.rebuilt, 2);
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

  await cdp.send("Page.navigate", { url: `${prodBase}/papers/phase1.html` });
  await cdp.waitFor(`document.querySelector('.paper-workspace') && document.querySelector('.paper-ref')`, "Prod 论文静态页");
  const prod = await cdp.eval(`(() => {
    const manifest = JSON.parse(document.getElementById('paper-manifest').textContent);
    const columns = getComputedStyle(document.querySelector('.paper-workspace')).gridTemplateColumns.split(' ').map(parseFloat);
    return {
      title: document.querySelector('h1').textContent,
      body: document.querySelector('.paper-prose').textContent,
      authors: document.querySelector('.paper-metadata').textContent,
      href: document.querySelector('.paper-ref').getAttribute('href'),
      anchorId: document.querySelector('.paper-ref').dataset.paperAnchor,
      manifest,
      rootEmpty: document.getElementById('paper-reader-root').childNodes.length === 0,
      canonical: document.querySelector('link[rel="canonical"]').href,
      columns,
      overflow: document.documentElement.scrollWidth > innerWidth,
      readerScripts: Array.from(document.scripts).map((script) => script.src).filter((src) => /paper-reader|pdf(?:\.worker|js)/.test(src)),
    };
  })()`);
  assert.equal(prod.title, "Phase 1 Static Paper");
  assert(prod.body.includes("完整静态笔记正文") && prod.body.includes("无需 JavaScript 也能阅读"));
  assert(prod.authors.includes("Alice") && prod.authors.includes("张三"));
  assert.equal(prod.href, `${pdfUrl}#page=8`);
  assert.equal(prod.anchorId, anchor.anchorId);
  assert.equal(prod.manifest.paperId, paperId);
  assert.equal(prod.manifest.pdfUrl, pdfUrl);
  assert.deepEqual(prod.manifest.anchors, [anchor]);
  assert(prod.rootEmpty);
  assert.equal(prod.canonical, "https://blog.example.test/papers/phase1.html");
  assert.equal(prod.columns.length, 2);
  assert(prod.columns.every((value) => value > 0));
  assert.equal(prod.overflow, false);
  assert.deepEqual(prod.readerScripts, []);
  console.log("[PASS] Prod 论文页完整 SSG 正文、元数据、Manifest、双栏与 PaperRef 降级链接");

  await cdp.send("Emulation.setScriptExecutionDisabled", { value: true });
  await cdp.send("Page.navigate", { url: `${prodBase}/papers/phase1.html` });
  await cdp.waitFor(`document.querySelector('.paper-ref') && document.querySelector('.paper-prose')`, "禁用 JavaScript 的论文页");
  const noJs = await cdp.eval(`({ text: document.querySelector('.paper-prose').textContent, href: document.querySelector('.paper-ref').getAttribute('href'), pdf: document.querySelector('.paper-pdf-link').getAttribute('href') })`);
  assert(noJs.text.includes("完整静态笔记正文"));
  assert.equal(noJs.href, `${pdfUrl}#page=8`);
  assert.equal(noJs.pdf, pdfUrl);
  await cdp.send("Emulation.setScriptExecutionDisabled", { value: false });
  console.log("[PASS] 禁用 JavaScript 后正文、原始 PDF 与指定页链接仍可用");

  await cdp.send("Page.navigate", { url: `${demoBase}/papers/phase1.html` });
  await cdp.waitFor(`document.querySelector('.paper-ref')`, "Demo 论文静态页");
  const demo = await cdp.eval(`({ manifest: JSON.parse(document.getElementById('paper-manifest').textContent), href: document.querySelector('.paper-ref').getAttribute('href'), canonical: document.querySelector('link[rel="canonical"]').href, css: document.querySelector('link[href*="paper.css"]').getAttribute('href') })`);
  assert.equal(demo.manifest.pdfUrl, `/demo${pdfUrl}`);
  assert.equal(demo.href, `/demo${pdfUrl}#page=8`);
  assert.equal(demo.canonical, "https://blog.example.test/demo/papers/phase1.html");
  assert(demo.css.startsWith("/demo/static/paper.css"));
  console.log("[PASS] Demo 路径前缀、Canonical 与静态资源 URL");

  await cdp.send("Page.navigate", { url: `${prodBase}/ordinary.html` });
  await cdp.waitFor(`document.querySelector('.article-shell')`, "普通文章回归");
  const ordinary = await cdp.eval(`({ paper: !!document.querySelector('.paper-workspace, #paper-manifest'), paperCss: !!document.querySelector('link[href*="paper.css"]'), toc: !!document.querySelector('.mobile-toc'), ruby: document.querySelector('ruby')?.textContent, before: document.documentElement.dataset.theme })`);
  assert.equal(ordinary.paper, false);
  assert.equal(ordinary.paperCss, false);
  assert.equal(ordinary.toc, true);
  assert(ordinary.ruby.includes("東京"));
  await cdp.eval(`document.getElementById('theme-toggle').click()`);
  const theme = await cdp.eval(`document.documentElement.dataset.theme`);
  assert.notEqual(theme, ordinary.before);
  console.log("[PASS] 普通文章模板、目录、Ruby、主题切换不变且不加载论文资源");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.send("Page.navigate", { url: `${prodBase}/papers/phase1.html` });
  await cdp.waitFor(`document.querySelector('.paper-workspace')`, "手机尺寸论文页");
  const mobile = await cdp.eval(`({ columns: getComputedStyle(document.querySelector('.paper-workspace')).gridTemplateColumns.split(' ').length, overflow: document.documentElement.scrollWidth > innerWidth })`);
  assert.equal(mobile.columns, 1);
  assert.equal(mobile.overflow, false);
  assert.deepEqual(cdp.errors, []);
  console.log("[PASS] 390px 手机视口单栏回退、无横向溢出且无浏览器异常");
} catch (error) {
  probeError = error;
} finally {
  cdp?.close();
  if (browser && !browser.killed) browser.kill();
  for (const server of [prodServer, demoServer]) {
    if (server) await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (probeError) {
  console.error(probeError);
  if (browserErrors) console.error(browserErrors);
  process.exitCode = 1;
} else {
  console.log("Phase 1 public SSG browser probe passed.");
}
