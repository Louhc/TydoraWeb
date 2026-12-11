import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createPaperMeta, setPaperMeta } from "../server/dist/shared.mjs";
import { startBlogServer } from "../server/index.mjs";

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

  async waitFor(expression, label, timeout = 12000) {
    const deadline = Date.now() + timeout;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(100);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 500), status: document.getElementById('slides-page-status')?.textContent, container: (() => { const c = document.querySelector('.slides-scroll'); return c ? { className: c.className, clientHeight: c.clientHeight, scrollHeight: c.scrollHeight, scrollTop: c.scrollTop, rect: c.getBoundingClientRect().toJSON() } : null; })(), frames: Array.from(document.querySelectorAll('.slide-frame')).map((frame) => ({ id: frame.id, className: frame.className, offsetHeight: frame.offsetHeight, scrollHeight: frame.scrollHeight, rect: frame.getBoundingClientRect().toJSON(), slideHeight: frame.querySelector('.slide')?.getBoundingClientRect().height, contentHeight: frame.querySelector('.slide-content')?.getBoundingClientRect().height })) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async navigate(url, selector) {
    await this.send("Page.navigate", { url });
    await this.waitFor(`document.readyState === 'complete' && !!document.querySelector(${JSON.stringify(selector)})`, `打开 ${url}`);
    await sleep(200);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const longParagraphs = Array.from({ length: 22 }, (_, index) => `长页第 ${index + 1} 段，内容必须可以自然向下阅读，不能被固定高度裁切。`).join("\n\n");
const deck = [
  "---",
  "type: slides",
  "theme: auto",
  'aspectRatio: "16:9"',
  "tags: [browser]",
  "---",
  "",
  "# Browser Deck",
  "",
  "首屏 browser-slide-search-marker。",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Rich Content",
  "",
  "公式 $a^2+b^2=c^2$，代码与表格共用共享渲染器。",
  "",
  "```js",
  "const divider = '---';",
  "```",
  "",
  "| A | B |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Long Content",
  "",
  longParagraphs,
  "",
  "LONG-SLIDE-END-MARKER",
  "",
  "---",
  "layout: center",
  'background: "#101827"',
  "---",
  "",
  "## Final Slide",
  "",
  "最后一页。",
].join("\n");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-slides-scroll-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
let server;
let browser;
let cdp;
let browserErrors = "";
let probeError = null;

try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    assetsDir: path.join(staticDir, "assets"),
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });
  const { vault, ssg } = server._services;
  await vault.createDoc("slides/browser", { title: "Browser Deck", body: deck });
  await vault.createDoc("ordinary", { title: "Ordinary", body: "# Ordinary\n\nNormal body" });
  await vault.createDoc("paper", { title: "Paper", body: setPaperMeta("# Paper\n\nPaper body", createPaperMeta("Original")) });
  for (const slug of ["slides/browser", "ordinary", "paper"]) {
    await vault.setMetaEntry(slug, { published: true, publishedAt: Date.now() });
  }
  await ssg.rebuildAll();

  const base = `http://127.0.0.1:${server.address().port}/demo`;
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
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.navigate(`${base}/slides/browser.html`, ".slides-scroll");
  await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '1 / 4'`, "初始页码");

  const initial = await cdp.eval(`(() => {
    const container = document.querySelector('.slides-scroll');
    const frame = document.getElementById('slide-1');
    const slide = frame.querySelector('.slide');
    const content = frame.querySelector('.slide-content');
    return {
      count: document.querySelectorAll('.slide-frame').length,
      snap: getComputedStyle(container).scrollSnapType,
      ratio: slide.getBoundingClientRect().width / slide.getBoundingClientRect().height,
      frameHeight: frame.getBoundingClientRect().height,
      viewportHeight: container.clientHeight,
      slideOverflow: getComputedStyle(slide).overflow,
      contentOverflow: getComputedStyle(content).overflow,
      staticText: container.innerText.includes('browser-slide-search-marker') && container.innerText.includes('LONG-SLIDE-END-MARKER'),
      scripts: Array.from(document.scripts).map((node) => node.src).filter(Boolean),
    };
  })()`);
  assert.equal(initial.count, 4);
  assert.equal(initial.snap, "y mandatory");
  assert(Math.abs(initial.ratio - 16 / 9) < 0.03, JSON.stringify(initial));
  assert(Math.abs(initial.frameHeight - initial.viewportHeight) <= 2);
  assert.notEqual(initial.slideOverflow, "hidden");
  assert.notEqual(initial.contentOverflow, "hidden");
  assert.equal(initial.staticText, true);
  assert(initial.scripts.some((src) => src.includes("/demo/static/slides.js?v=")));
  console.log("[PASS] 桌面独立静态 DOM、16:9 画布、mandatory Scroll Snap 与无裁切容器");

  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const frames = document.querySelectorAll('.slide-frame');
    c.scrollTop = frames[1].offsetTop - frames[0].offsetTop;
  })()`);
  await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '2 / 4' && document.getElementById('slide-2')?.getAttribute('aria-current') === 'true'`, "第二页页码与进度");
  assert.equal(await cdp.eval(`document.getElementById('slides-progress').getAttribute('aria-valuenow')`), "2");
  console.log("[PASS] 滚动后当前页、aria-current 与进度同步");

  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const frames = document.querySelectorAll('.slide-frame');
    c.scrollTop = frames[2].offsetTop - frames[0].offsetTop;
  })()`);
  await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '3 / 4' && document.querySelector('.slides-scroll').classList.contains('is-near-long')`, "长页滚动降级");
  const longState = await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const frames = document.querySelectorAll('.slide-frame');
    const longFrame = frames[2];
    const before = c.scrollTop;
    c.scrollTop = longFrame.offsetTop - frames[0].offsetTop + longFrame.offsetHeight - c.clientHeight;
    return { before, after: c.scrollTop, long: longFrame.classList.contains('is-long'), snap: getComputedStyle(c).scrollSnapType };
  })()`);
  assert.equal(longState.long, true);
  assert(["y", "y proximity"].includes(longState.snap), JSON.stringify(longState));
  assert(longState.after > longState.before, JSON.stringify(longState));
  await cdp.waitFor(`(() => {
    const marker = Array.from(document.querySelectorAll('#slide-3 p')).find((node) => node.textContent.includes('LONG-SLIDE-END-MARKER'));
    if (!marker) return false;
    const rect = marker.getBoundingClientRect();
    const viewport = document.querySelector('.slides-scroll').getBoundingClientRect();
    return rect.top >= viewport.top && rect.bottom <= viewport.bottom + 2;
  })()`, "长页末尾可见且滚动未锁死");
  console.log("[PASS] 长内容自然增高、proximity 降级、末尾完整可读且未锁死滚动");

  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const frames = document.querySelectorAll('.slide-frame');
    c.scrollTop = frames[3].offsetTop - frames[0].offsetTop;
  })()`);
  await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '4 / 4' && document.getElementById('slides-progress').getAttribute('aria-valuenow') === '4'`, "最后一页");
  assert.equal(await cdp.eval(`document.getElementById('slides-progress-bar').style.transform`), "scaleX(1)");

  const darkCanvas = await cdp.eval(`getComputedStyle(document.querySelector('.slides-shell')).getPropertyValue('--bg-secondary').trim()`);
  await cdp.eval(`document.getElementById('theme-toggle').click()`);
  await cdp.waitFor(`document.documentElement.dataset.theme === 'white'`, "切换浅色主题");
  const lightCanvas = await cdp.eval(`getComputedStyle(document.querySelector('.slides-shell')).getPropertyValue('--bg-secondary').trim()`);
  assert.notEqual(lightCanvas, darkCanvas);
  assert.equal(await cdp.eval(`document.querySelector('.slides-shell').dataset.slidesTheme`), "auto");
  console.log("[PASS] 最后一页进度与 theme: auto 深浅色联动");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const frames = document.querySelectorAll('.slide-frame');
    c.scrollTop = frames[0].offsetTop;
  })()`);
  await cdp.waitFor(`innerWidth === 390 && getComputedStyle(document.querySelector('.slide')).aspectRatio === 'auto'`, "移动端布局");
  const mobile = await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const slide = document.querySelector('.slide');
    return {
      horizontalOverflow: c.scrollWidth > c.clientWidth + 1,
      fontSize: parseFloat(getComputedStyle(slide.querySelector('.slide-content')).fontSize),
      aspect: getComputedStyle(slide).aspectRatio,
      slideWidth: slide.getBoundingClientRect().width,
      viewportWidth: innerWidth,
    };
  })()`);
  assert.equal(mobile.horizontalOverflow, false);
  assert(mobile.fontSize >= 15, JSON.stringify(mobile));
  assert.equal(mobile.aspect, "auto");
  assert(mobile.slideWidth <= mobile.viewportWidth);
  console.log("[PASS] 390px 小屏取消机械 16:9、字体可读且无横向溢出");

  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.waitFor(`getComputedStyle(document.getElementById('slides-progress-bar')).transitionDuration === '0s'`, "reduced-motion");
  console.log("[PASS] prefers-reduced-motion 禁用进度转场");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.navigate(`${base}/`, ".post-item[data-doc-type='slides']");
  assert.equal(await cdp.eval(`document.querySelector(".post-item[data-doc-type='slides'] .post-type-slides")?.textContent`), "Slides · 4 页");
  await cdp.eval(`document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor(`!document.getElementById('search-overlay').hidden`, "打开搜索");
  await cdp.eval(`(() => {
    const input = document.getElementById('search-input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'browser-slide-search-marker');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await cdp.waitFor(`document.querySelectorAll('.search-item').length === 1 && document.querySelector('.search-item-type')?.textContent === 'Slides · 4 页'`, "搜索类型与摘要");
  console.log("[PASS] 首页、首屏摘要搜索与结果 Slides 标识");

  await cdp.navigate(`${base}/archive.html`, ".archive-badges .post-type-slides");
  assert.equal(await cdp.eval(`document.querySelector('.archive-badges .post-type-slides')?.textContent`), "Slides · 4 页");
  for (const slug of ["ordinary", "paper"]) {
    await cdp.navigate(`${base}/${slug}.html`, slug === "paper" ? ".paper-workspace" : ".article-shell");
    const resources = await cdp.eval(`({ links: Array.from(document.querySelectorAll('link[href]')).map((node) => node.href), scripts: Array.from(document.scripts).map((node) => node.src).filter(Boolean) })`);
    assert([...resources.links, ...resources.scripts].every((url) => !url.includes("slides.css") && !url.includes("slides.js")), JSON.stringify(resources));
  }
  console.log("[PASS] 归档标识、普通博客与 Paper 不加载 Slides 专用资源");

  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log("[PASS] 全部场景浏览器 Runtime 异常为 0");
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
