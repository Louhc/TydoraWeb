import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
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

  async waitFor(expression, label, timeout = 10000) {
    const deadline = Date.now() + timeout;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(60);
    }
    const status = await this.eval(`document.getElementById('slides-page-status')?.textContent`).catch(() => null);
    throw new Error(`等待超时：${label}; status=${status}; ${lastError}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async clickPoint(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  async key(key, code, virtualKey) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey });
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const deck = [
  "---",
  "type: slides",
  "theme: light",
  'aspectRatio: "16:9"',
  "---",
  "",
  "# Slide 1",
  "",
  "Cover page.",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Slide 2: Table, Math and Code",
  "",
  "Inline math $a^2 + b^2 = c^2$ here.",
  "",
  "| Left Column | Middle Column | Right Column |",
  "| --- | --- | --- |",
  "| Left Cell Value | Middle Cell Value | Right Cell Value |",
  "",
  "$$",
  "\\int_{-\\infty}^{\\infty} e^{-x^2} \\, dx = \\sqrt{\\pi} \\quad \\text{and} \\quad \\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}",
  "$$",
  "",
  "```js",
  "const sample = 'click inside code block should navigate slides';",
  "```",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Slide 3",
  "",
  "Final page.",
].join("\n");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-slides-click-nav-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "profile");
let server;
let browser;
let cdp;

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
  await vault.createDoc("slides/click-nav", { title: "Click Nav Deck", body: deck });
  await vault.setMetaEntry("slides/click-nav", { published: true, publishedAt: Date.now() });
  await ssg.rebuildAll();

  const base = `http://127.0.0.1:${server.address().port}/demo`;
  const browserPath = process.env.TYDORA_SLIDES_BROWSER || BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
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

  let cdpPort;
  for (let i = 0; i < 100; i++) {
    const activePort = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(activePort)) {
      cdpPort = Number(fs.readFileSync(activePort, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, "CDP 未启动");
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  cdp = new CDP(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await cdp.send("Page.bringToFront");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: `${base}/slides/click-nav.html` });
  await cdp.waitFor(`document.readyState === 'complete' && document.getElementById('slides-page-status')?.textContent === '1 / 3'`, "页面加载完成");

  // Verify Scroll Mode bottom bar does not clip or occlude slides outside the floating status pill
  const bottomLayout = await cdp.eval(`(() => {
    const shell = document.querySelector('.slides-shell');
    const scroll = document.getElementById('slides-scroll');
    const status = document.querySelector('.slides-status');
    const slide1 = document.querySelector('#slide-1 .slide');
    const scrollRect = scroll.getBoundingClientRect();
    const statusRect = status.getBoundingClientRect();
    const slide1Rect = slide1.getBoundingClientRect();
    // Scroll partially so slide 2 enters the bottom strip
    scroll.scrollTop = Math.round(scroll.clientHeight * 0.4);
    const probeY = window.innerHeight - 24;
    const leftHit = document.elementFromPoint(statusRect.left - 80, probeY);
    const rightHit = document.elementFromPoint(statusRect.right + 80, probeY);
    scroll.scrollTop = 0;
    return {
      shellPaddingBottom: getComputedStyle(shell).paddingBottom,
      scrollReachesBottom: Math.abs(scrollRect.bottom - window.innerHeight) <= 1,
      slideAboveStatusAtRest: slide1Rect.bottom <= statusRect.top + 1,
      leftSideUnobstructed: !!leftHit && !!leftHit.closest('.slides-scroll'),
      rightSideUnobstructed: !!rightHit && !!rightHit.closest('.slides-scroll'),
      noRootScrollbarGutter: document.documentElement.clientWidth === window.innerWidth,
      noScrollContainerScrollbar: scroll.offsetWidth === scroll.clientWidth && getComputedStyle(scroll).scrollbarWidth === "none",
      stillScrollable: scroll.scrollHeight > scroll.clientHeight,
    };
  })()`);
  assert.equal(bottomLayout.shellPaddingBottom, "0px", JSON.stringify(bottomLayout));
  assert.equal(bottomLayout.scrollReachesBottom, true, JSON.stringify(bottomLayout));
  assert.equal(bottomLayout.slideAboveStatusAtRest, true, JSON.stringify(bottomLayout));
  assert.equal(bottomLayout.leftSideUnobstructed, true, JSON.stringify(bottomLayout));
  assert.equal(bottomLayout.rightSideUnobstructed, true, JSON.stringify(bottomLayout));
  assert.equal(bottomLayout.noRootScrollbarGutter, true, JSON.stringify(bottomLayout));
  assert.equal(bottomLayout.noScrollContainerScrollbar, true, JSON.stringify(bottomLayout));
  assert.equal(bottomLayout.stillScrollable, true, JSON.stringify(bottomLayout));
  console.log("[PASS] 底栏区域除悬浮状态胶囊外透明无遮挡，滚动区域直达视口底部且右侧无滚动条");

  // Enter presentation mode and go to slide 2
  await cdp.eval(`document.querySelector('[data-slides-play]').click()`);
  await cdp.waitFor(`document.querySelector('.slides-shell').classList.contains('is-presenting')`, "进入播放模式");
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '2 / 3'`, "切到第 2 页");

  async function goBackToSlide2() {
    await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
    const status = await cdp.eval(`document.getElementById('slides-page-status')?.textContent`);
    if (status === "3 / 3") await cdp.key("ArrowLeft", "ArrowLeft", 37);
    else if (status === "1 / 3") await cdp.key("ArrowRight", "ArrowRight", 39);
    await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '2 / 3'`, "回到第 2 页");
  }

  for (const [selector, label] of [
    ["#slide-2 .table-scroll table", "表格"],
    ["#slide-2 .tydora-math-block .katex", "块级 LaTeX"],
    ["#slide-2 .code-block pre", "代码块"],
  ]) {
    const info = await cdp.eval(`(() => {
      const containerRect = document.getElementById('slides-scroll').getBoundingClientRect();
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const midX = containerRect.left + containerRect.width / 2;
      const y = rect.top + rect.height / 2;
      const leftX = rect.left + Math.min(24, rect.width * 0.2);
      const rightX = rect.right - Math.min(24, rect.width * 0.2);
      return {
        midX,
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        left: { x: leftX, y, hit: el.contains(document.elementFromPoint(leftX, y)) },
        right: { x: rightX, y, hit: el.contains(document.elementFromPoint(rightX, y)) },
      };
    })()`);
    assert(info, `未找到 ${label}: ${selector}`);
    assert(info.left.hit && info.left.x < info.midX, `${label} 左半区点击点不在目标内或不在左半区: ${JSON.stringify(info)}`);
    assert(info.right.hit && info.right.x > info.midX, `${label} 右半区点击点不在目标内或不在右半区: ${JSON.stringify(info)}`);

    await cdp.clickPoint(info.right.x, info.right.y);
    await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '3 / 3'`, `点击${label}右半区 -> 下一页`);
    await goBackToSlide2();

    await cdp.clickPoint(info.left.x, info.left.y);
    await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '1 / 3'`, `点击${label}左半区 -> 上一页`);
    await goBackToSlide2();
    console.log(`[PASS] 点击${label}左/右半区分别触发上一页/下一页`);
  }

  // Test inline LaTeX click
  const inlineMath = await cdp.eval(`(() => {
    const containerRect = document.getElementById('slides-scroll').getBoundingClientRect();
    const el = document.querySelector('#slide-2 .tydora-math-inline .katex');
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const midX = containerRect.left + containerRect.width / 2;
    return { x, y, expected: x < midX ? '1 / 3' : '3 / 3', hit: el.contains(document.elementFromPoint(x, y)) };
  })()`);
  assert(inlineMath && inlineMath.hit, `未找到行内 LaTeX: ${JSON.stringify(inlineMath)}`);
  await cdp.clickPoint(inlineMath.x, inlineMath.y);
  await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === ${JSON.stringify(inlineMath.expected)}`, "点击行内 LaTeX 翻页");
  await goBackToSlide2();
  console.log("[PASS] 点击行内 LaTeX 触发翻页");

  // Test interactive controls (button / link / input) still do NOT flip slides
  await cdp.eval(`(() => {
    const host = document.querySelector('#slide-2 .slide-content');
    host.insertAdjacentHTML('beforeend', '<div id="probe-controls"><button id="probe-btn" type="button">Btn</button><a id="probe-link" href="#probe-link">Link</a><input id="probe-input" value="x"></div>');
  })()`);
  for (const id of ["probe-btn", "probe-input"]) {
    const pt = await cdp.eval(`(() => {
      const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp.clickPoint(pt.x, pt.y);
    await sleep(120);
    assert.equal(await cdp.eval(`document.getElementById('slides-page-status')?.textContent`), "2 / 3", `${id} 点击不应翻页`);
  }
  console.log("[PASS] 按钮与输入框点击仍不误触发翻页");

  // Test wheel over table does NOT hijack wheel scrolling
  const tablePt = await cdp.eval(`(() => {
    const r = document.querySelector('#slide-2 .table-scroll').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: tablePt.x, y: tablePt.y, deltaX: 0, deltaY: 400 });
  await sleep(120);
  assert.equal(await cdp.eval(`document.getElementById('slides-page-status')?.textContent`), "2 / 3", "表格内滚轮仍不翻页");
  console.log("[PASS] 表格内滚轮仍保留内部滚动，不误翻页");

  assert.deepEqual(cdp.errors, [], `存在未捕获异常: ${JSON.stringify(cdp.errors)}`);
  console.log("ALL CHECKS PASSED");
} finally {
  if (cdp) cdp.close();
  if (browser) { browser.kill(); await sleep(300); }
  if (server) await new Promise((resolve) => server.close(resolve));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
