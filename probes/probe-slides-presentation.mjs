import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createPaperMeta, setPaperMeta } from "../server/dist/shared.mjs";
import { startBlogServer } from "../server/index.mjs";

const SHOT_DIR = process.env.TYDORA_SLIDES_SHOT_DIR || "";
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
    this.consoleErrors = [];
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
      } else if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
        this.consoleErrors.push(message.params.args?.map((arg) => arg.value ?? arg.description ?? arg.type).join(" ") || "unknown console error");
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
      await sleep(80);
    }
    const diagnostic = await this.eval(`({ url: location.href, active: document.activeElement?.outerHTML?.slice(0, 300), status: document.getElementById('slides-page-status')?.textContent, shell: document.querySelector('.slides-shell')?.outerHTML?.slice(0, 300), scroll: (() => { const c = document.querySelector('.slides-scroll'); return c ? { top: c.scrollTop, height: c.clientHeight, scrollHeight: c.scrollHeight } : null; })(), frames: Array.from(document.querySelectorAll('.slide-frame')).map((frame) => ({ id: frame.id, hidden: frame.hidden, current: frame.getAttribute('aria-current'), rect: frame.getBoundingClientRect().toJSON() })) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async navigate(url, selector) {
    await this.send("Page.navigate", { url });
    await this.waitFor(`document.readyState === 'complete' && !!document.querySelector(${JSON.stringify(selector)})`, `打开 ${url}`);
    await sleep(180);
  }

  async key(key, code, virtualKey, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
  }

  async click(selector) {
    const point = await this.eval(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    assert(point, `点击目标不存在：${selector}`);
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }

  async capture(name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const { data } = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(SHOT_DIR, `${name}.png`), Buffer.from(data, "base64"));
  }

  async swipe(x, y, dx, dy) {
    await this.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await this.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx * 0.45, y: y + dy * 0.45, id: 1 }] });
    await this.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx, y: y + dy, id: 1 }] });
    await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const deck = [
  "---",
  "type: slides",
  "theme: auto",
  'aspectRatio: "16:9"',
  "---",
  "",
  "# Presentation Cover",
  "",
  "第一页。",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Visible Second Slide",
  "",
  "从当前可见页开始播放。",
  "",
  "---",
  "layout: center",
  'background: "#101827"',
  "---",
  "",
  "## Third Slide",
  "",
  "第三页。",
  "",
  "---",
  "layout: section",
  "---",
  "",
  "## Final Slide",
  "",
  "最后一页。",
].join("\n");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-slides-presentation-"));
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
  await vault.createDoc("slides/presentation", { title: "Presentation Deck", body: deck });
  await vault.createDoc("ordinary", { title: "Ordinary", body: "# Ordinary\n\nNormal body" });
  await vault.createDoc("paper", { title: "Paper", body: setPaperMeta("# Paper\n\nPaper body", createPaperMeta("Original")) });
  for (const slug of ["slides/presentation", "ordinary", "paper"]) {
    await vault.setMetaEntry(slug, { published: true, publishedAt: Date.now() });
  }
  await ssg.rebuildAll();

  const base = `http://127.0.0.1:${server.address().port}/demo`;
  const browserPath = process.env.TYDORA_SLIDES_BROWSER || BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, [
    ...(process.env.TYDORA_SLIDES_HEADED === "1" ? [] : ["--headless=new"]),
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
  await cdp.send("Page.bringToFront");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.navigate(`${base}/slides/presentation.html`, "[data-slides-play]");
  await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '1 / 4'`, "初始页码");

  const initial = await cdp.eval(`(() => {
    window.__p04Frames = Array.from(document.querySelectorAll('.slide-frame'));
    window.__p04Url = location.href;
    return {
      frames: window.__p04Frames.length,
      dialog: document.querySelector('.slides-shell').getAttribute('role'),
      visibleFrames: window.__p04Frames.filter((frame) => !frame.hidden).length,
      playLabel: document.querySelector('[data-slides-play]').getAttribute('aria-label'),
      controlsHidden: document.querySelector('[data-slides-exit]').hidden,
    };
  })()`);
  assert.deepEqual(initial, { frames: 4, dialog: null, visibleFrames: 4, playLabel: "播放幻灯片", controlsHidden: true });
  assert.deepEqual(await cdp.eval(`['previous', 'next'].map((name) => document.querySelector('[data-slides-' + name + ']').textContent.trim())`), ["", ""]);
  assert.deepEqual(await cdp.eval(`['previous', 'next'].map((name) => getComputedStyle(document.querySelector('[data-slides-' + name + ']')).borderTopWidth)`), ["0px", "0px"]);
  console.log("[PASS] 初始 Scroll Mode、Play 按钮、纯图标无边框翻页按钮与唯一 Slide DOM");

  async function expectScrollPage(page, label, align = true) {
    await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '${page} / 4' && document.getElementById('slide-${page}')?.getAttribute('aria-current') === 'true' && !document.querySelector('.slides-shell').classList.contains('is-presenting')`, label);
    assert.equal(await cdp.eval(`document.querySelectorAll('.slide-frame:not([hidden])').length`), 4);
    assert.equal(await cdp.eval(`document.getElementById('slides-progress').getAttribute('aria-valuenow')`), String(Math.round((page - 1) / 3 * 100)));
    if (align) {
      await cdp.waitFor(`(() => {
        const container = document.querySelector('.slides-scroll');
        const frame = document.getElementById('slide-${page}');
        return Math.abs(frame.getBoundingClientRect().top - container.getBoundingClientRect().top) <= 3;
      })()`, `${label} 滚动定位`);
    }
  }

  async function scrollKey(key, code, virtualKey, page, modifiers = 0, align = true) {
    await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
    await cdp.key(key, code, virtualKey, modifiers);
    await expectScrollPage(page, `Scroll ${key} -> ${page}`, align);
  }

  await scrollKey("ArrowRight", "ArrowRight", 39, 2);
  await scrollKey("ArrowLeft", "ArrowLeft", 37, 1);
  await scrollKey("ArrowDown", "ArrowDown", 40, 2);
  await scrollKey("ArrowUp", "ArrowUp", 38, 1);
  await scrollKey("PageDown", "PageDown", 34, 2);
  await scrollKey("PageUp", "PageUp", 33, 1);
  await scrollKey(" ", "Space", 32, 2);
  await scrollKey(" ", "Space", 32, 1, 8);
  await scrollKey("n", "KeyN", 78, 2);
  await scrollKey("p", "KeyP", 80, 1);
  await scrollKey("End", "End", 35, 4);
  await scrollKey("Home", "Home", 36, 1);
  console.log("[PASS] Scroll 四向 Arrow、PageUp / PageDown、Space / Shift+Space、N / P、Home / End");

  await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
  await cdp.key("n", "KeyN", 78);
  await cdp.key("n", "KeyN", 78);
  await cdp.key("n", "KeyN", 78);
  await expectScrollPage(4, "快速连续 N 到末页", false);
  await cdp.key("p", "KeyP", 80);
  await cdp.key("p", "KeyP", 80);
  await expectScrollPage(2, "快速连续 P 回第二页", false);
  await scrollKey("Home", "Home", 36, 1);
  console.log("[PASS] Scroll 快速连续导航共用当前页状态，无跳页或页码回退");

  await cdp.click("[data-slides-next]");
  await expectScrollPage(2, "Scroll 真实点击下一页");
  assert.equal(await cdp.eval(`document.activeElement === document.querySelector('[data-slides-next]')`), true);
  await cdp.key("ArrowDown", "ArrowDown", 40);
  await expectScrollPage(3, "点击下一页后 ArrowDown");
  await cdp.key("ArrowUp", "ArrowUp", 38);
  await expectScrollPage(2, "点击按钮后 ArrowUp");
  await scrollKey("Home", "Home", 36, 1);
  await cdp.eval(`document.querySelector('[data-slides-next]').focus({ preventScroll: true })`);
  await cdp.key(" ", "Space", 32);
  await expectScrollPage(2, "Space 原生激活下一页按钮");
  await cdp.eval(`document.querySelector('[data-slides-previous]').focus({ preventScroll: true })`);
  await cdp.key(" ", "Space", 32);
  await expectScrollPage(1, "Space 原生激活上一页按钮");
  console.log("[PASS] Scroll 点击翻页按钮后键盘连续可用，Space 保留按钮原生激活");

  await cdp.eval(`(() => {
    const host = document.querySelector('#slide-1 .slide-content');
    host.insertAdjacentHTML('beforeend', '<input id="p03-scroll-input" aria-label="滚动测试输入"><div id="p03-scroll-edit" contenteditable="true" tabindex="0">编辑文本</div><div id="p03-scroll-code" class="code-block" tabindex="0"><pre>code</pre></div><div id="p03-scroll-table" class="table-scroll" tabindex="0"><table><tbody><tr><td>table</td></tr></tbody></table></div><button id="p03-scroll-button" type="button">普通按钮</button><a id="p03-scroll-link" href="#p03-scroll-link">普通链接</a>');
  })()`);
  for (const id of ["p03-scroll-input", "p03-scroll-edit"]) {
    await cdp.eval(`document.getElementById('${id}').focus({ preventScroll: true })`);
    for (const [key, code, virtualKey, modifiers] of [["n", "KeyN", 78, 0], ["p", "KeyP", 80, 0], ["f", "KeyF", 70, 0], ["?", "Slash", 191, 8], ["ArrowDown", "ArrowDown", 40, 0], [" ", "Space", 32, 0], ["Home", "Home", 36, 0], ["End", "End", 35, 0]]) {
      await cdp.key(key, code, virtualKey, modifiers);
    }
    await expectScrollPage(1, `${id} 保留文本输入快捷键`, false);
    assert.equal(await cdp.eval(`document.querySelector('.slides-shell').classList.contains('is-presenting') || !document.querySelector('[data-slides-help]').hidden || !!document.fullscreenElement`), false);
  }
  for (const id of ["p03-scroll-code", "p03-scroll-table", "p03-scroll-button", "p03-scroll-link"]) {
    await cdp.eval(`document.getElementById('${id}').focus({ preventScroll: true })`);
    for (const [key, code, virtualKey] of [["ArrowRight", "ArrowRight", 39], ["ArrowLeft", "ArrowLeft", 37], ["ArrowDown", "ArrowDown", 40], ["PageDown", "PageDown", 34], [" ", "Space", 32], ["n", "KeyN", 78], ["Home", "Home", 36], ["End", "End", 35]]) {
      await cdp.key(key, code, virtualKey);
    }
    await expectScrollPage(1, `${id} 保留原生交互`, false);
  }
  await cdp.eval(`['p03-scroll-input', 'p03-scroll-edit', 'p03-scroll-code', 'p03-scroll-table', 'p03-scroll-button', 'p03-scroll-link'].forEach((id) => document.getElementById(id).remove())`);
  console.log("[PASS] Scroll 输入、ContentEditable、代码、表格及其他嵌入控件不被导航快捷键抢占");

  await cdp.eval(`window.__p04HelpScrollRect = document.getElementById('slides-scroll').getBoundingClientRect().toJSON(); document.getElementById('slides-scroll').focus({ preventScroll: true })`);
  await cdp.key("?", "Slash", 191, 8);
  await cdp.waitFor(`!document.querySelector('[data-slides-help]').hidden && !document.querySelector('[data-slides-help-scroll]').hidden && document.querySelector('[data-slides-help-presentation]').hidden`, "Scroll ? 打开帮助");
  const desktopHelp = await cdp.eval(`(() => {
    const button = document.querySelector('[data-slides-help-button]');
    const rect = button.getBoundingClientRect();
    const panel = document.querySelector('[data-slides-help]').getBoundingClientRect();
    const scroll = document.getElementById('slides-scroll').getBoundingClientRect();
    const closeStyle = getComputedStyle(document.querySelector('[data-slides-help-close]'));
    return { text: button.textContent.trim(), closeText: document.querySelector('[data-slides-help-close]').textContent.trim(), closeBorder: closeStyle.borderWidth, closeOutline: closeStyle.outlineStyle, right: getComputedStyle(button).right, rightGap: innerWidth - rect.right, bottomGap: innerHeight - rect.bottom, panelRightGap: innerWidth - panel.right, scrollRect: scroll.toJSON(), panelOverlaysScroll: panel.left < scroll.right && panel.right > scroll.left && panel.top < scroll.bottom && panel.bottom > scroll.top };
  })()`);
  assert.equal(desktopHelp.text, "");
  assert.equal(desktopHelp.closeText, "");
  assert.equal(desktopHelp.closeBorder, "0px");
  assert.equal(desktopHelp.closeOutline, "none");
  assert.deepEqual(desktopHelp.scrollRect, await cdp.eval(`window.__p04HelpScrollRect`));
  assert.equal(desktopHelp.panelOverlaysScroll, true);
  assert.equal(parseFloat(desktopHelp.right), 16);
  assert(desktopHelp.rightGap >= 15 && desktopHelp.rightGap <= 32 && Math.abs(desktopHelp.bottomGap - 16) <= 1, JSON.stringify(desktopHelp));
  assert(desktopHelp.panelRightGap >= 15 && desktopHelp.panelRightGap <= 32, JSON.stringify(desktopHelp));
  assert.equal(await cdp.eval(`document.activeElement === document.querySelector('[data-slides-help-close]')`), true);
  await cdp.key("ArrowDown", "ArrowDown", 40);
  await cdp.key("n", "KeyN", 78);
  await cdp.key("End", "End", 35);
  assert.equal(await cdp.eval(`document.getElementById('slides-page-status').textContent`), "1 / 4");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-help]').hidden`), false);
  await cdp.key("Tab", "Tab", 9);
  assert.equal(await cdp.eval(`document.activeElement === document.querySelector('[data-slides-help-close]')`), true);
  await cdp.click("#slides-shortcuts-title");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-help]').hidden`), false);
  await cdp.click("#slide-1 .slide-content");
  await cdp.waitFor(`document.querySelector('[data-slides-help]').hidden && document.activeElement === document.getElementById('slides-scroll')`, "点击指南外正文关闭并恢复焦点");
  await cdp.key("?", "Slash", 191, 8);
  await cdp.waitFor(`!document.querySelector('[data-slides-help]').hidden`, "外部点击后重新打开帮助");
  await cdp.key("?", "Slash", 191, 8);
  await cdp.waitFor(`document.querySelector('[data-slides-help]').hidden && document.activeElement === document.getElementById('slides-scroll')`, "Scroll ? 关闭帮助并恢复焦点");
  await cdp.click("[data-slides-help-button]");
  await cdp.waitFor(`!document.querySelector('[data-slides-help]').hidden`, "Scroll 帮助按钮打开");
  await cdp.key(" ", "Space", 32);
  await cdp.waitFor(`document.querySelector('[data-slides-help]').hidden && document.activeElement === document.querySelector('[data-slides-help-button]')`, "Space 原生关闭帮助按钮");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('[data-slides-help-button]')).outlineStyle`), "none");
  await expectScrollPage(1, "帮助开关不切页", false);
  console.log("[PASS] Scroll ? / 按钮帮助、当前模式内容、导航暂停、焦点圈定与 Space 按钮语义");

  await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`document.querySelector('.slides-shell').classList.contains('is-presenting') && document.fullscreenElement === document.querySelector('.slides-shell')`, "Scroll F 打开播放并进入原生全屏");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-fullscreen]').getAttribute('aria-pressed')`), "true");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-fullscreen]').getAttribute('aria-label')`), "退出原生全屏");
  await cdp.capture("p03-native-fullscreen");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.fullscreenElement && document.querySelector('.slides-shell').classList.contains('is-presenting')`, "第一次 Escape 仅退出原生全屏");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-fullscreen]').getAttribute('aria-pressed')`), "false");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting') && document.activeElement === document.querySelector('[data-slides-play]')`, "第二次 Escape 退出播放");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('[data-slides-play]')).outlineStyle`), "none");
  await expectScrollPage(1, "全屏退出后恢复 Scroll");
  await sleep(100);
  console.log("[PASS] Scroll F 原生全屏、ARIA 同步及 Escape 全屏 / Overlay 顺序");

  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const frame = document.getElementById('slide-2');
    c.scrollTo({ top: frame.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop, behavior: 'auto' });
  })()`);
  await cdp.waitFor(`document.getElementById('slide-2')?.getAttribute('aria-current') === 'true'`, "滚动到第二页");
  const savedTop = await cdp.eval(`document.querySelector('.slides-scroll').scrollTop`);
  const pageTargetsBefore = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).filter((target) => target.type === "page").length;
  await cdp.eval(`document.querySelector('[data-slides-play]').click()`);
  await cdp.waitFor(`document.querySelector('.slides-shell')?.getAttribute('aria-modal') === 'true' && document.getElementById('slide-2')?.getAttribute('aria-current') === 'true'`, "从第二页打开播放");

  const opened = await cdp.eval(`(() => {
    const shell = document.querySelector('.slides-shell');
    const rect = shell.getBoundingClientRect();
    const exitRect = document.querySelector('[data-slides-exit]').getBoundingClientRect();
    const progressRect = document.getElementById('slides-progress').getBoundingClientRect();
    const frameRect = document.getElementById('slide-2').getBoundingClientRect();
    const slideRect = document.querySelector('#slide-2 .slide').getBoundingClientRect();
    return {
      sameDom: window.__p04Frames.every((frame, index) => frame === document.querySelectorAll('.slide-frame')[index]),
      frameCount: document.querySelectorAll('.slide-frame').length,
      visibleFrames: window.__p04Frames.filter((frame) => !frame.hidden).map((frame) => frame.id),
      role: shell.getAttribute('role'),
      modal: shell.getAttribute('aria-modal'),
      labelledby: shell.getAttribute('aria-labelledby'),
      focus: document.activeElement.id,
      coversViewport: rect.top === 0 && rect.left === 0 && Math.abs(rect.width - document.documentElement.clientWidth) <= 1 && Math.abs(rect.height - innerHeight) <= 1,
      slideFillsViewport: [frameRect, slideRect].every((slideRect) => Math.abs(slideRect.left - rect.left) <= 1 && Math.abs(slideRect.top - rect.top) <= 1 && Math.abs(slideRect.width - rect.width) <= 1 && Math.abs(slideRect.height - rect.height) <= 1),
      focusOutline: getComputedStyle(document.getElementById('slides-scroll')).outlineStyle,
      rect: rect.toJSON(),
      viewport: { width: innerWidth, layoutWidth: document.documentElement.clientWidth, height: innerHeight },
      bodyOverflow: getComputedStyle(document.body).overflow,
      headerInert: document.querySelector('.site-header').inert,
      exitVisible: exitRect.width > 0 && exitRect.height > 0,
      progressAtTop: progressRect.top === 0 && progressRect.left === 0 && Math.abs(progressRect.width - innerWidth) <= 1 && progressRect.height <= 4,
      url: location.href,
    };
  })()`);
  assert.equal(opened.sameDom, true);
  assert.equal(opened.frameCount, 4);
  assert.deepEqual(opened.visibleFrames, ["slide-2"]);
  assert.equal(opened.role, "dialog");
  assert.equal(opened.modal, "true");
  assert.equal(opened.labelledby, "slides-title");
  assert.equal(opened.focus, "slides-scroll");
  assert.equal(opened.coversViewport, true, JSON.stringify(opened));
  assert.equal(opened.slideFillsViewport, true, JSON.stringify(opened));
  assert.equal(opened.focusOutline, "none");
  assert.equal(opened.bodyOverflow, "hidden");
  assert.equal(opened.headerInert, true);
  assert.equal(opened.exitVisible, false);
  assert.equal(opened.progressAtTop, true, JSON.stringify(opened));
  assert.equal(opened.url, await cdp.eval(`window.__p04Url`));
  const pageTargetsAfter = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).filter((target) => target.type === "page").length;
  assert.equal(pageTargetsAfter, pageTargetsBefore);
  console.log("[PASS] 当前页画布铺满视口、无快捷键焦点描边、DOM 复用、背景 inert，路由与标签页不变");
  const baseScale = await cdp.eval(`(() => {
    const content = document.querySelector('#slide-2 .slide-content');
    return { width: content.getBoundingClientRect().width, body: parseFloat(getComputedStyle(content).fontSize), title: parseFloat(getComputedStyle(content.querySelector('h2')).fontSize), padding: parseFloat(getComputedStyle(content).paddingLeft) };
  })()`);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await cdp.waitFor(`Math.abs(parseFloat(getComputedStyle(document.querySelector('#slide-2 .slide-content')).fontSize) - ${baseScale.body * 4 / 3}) < 0.2`, "画布扩大后正文等比放大");
  const enlargedScale = await cdp.eval(`(() => {
    const content = document.querySelector('#slide-2 .slide-content');
    return { width: content.getBoundingClientRect().width, body: parseFloat(getComputedStyle(content).fontSize), title: parseFloat(getComputedStyle(content.querySelector('h2')).fontSize), padding: parseFloat(getComputedStyle(content).paddingLeft) };
  })()`);
  for (const key of ["width", "body", "title", "padding"]) {
    assert(Math.abs(enlargedScale[key] / baseScale[key] - 4 / 3) < 0.01, JSON.stringify({ key, baseScale, enlargedScale }));
  }
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.waitFor(`Math.abs(parseFloat(getComputedStyle(document.querySelector('#slide-2 .slide-content')).fontSize) - ${baseScale.body}) < 0.2`, "恢复视口后内容等比缩小");
  console.log("[PASS] 1440→1920px 画布、正文、标题与内边距同比例缩放");
  await cdp.capture("p03-desktop-controls");

  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: 500 });
  await cdp.waitFor(`document.getElementById('slides-page-status').textContent === '3 / 4'`, "滚轮向下一页");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: 500 });
  await sleep(100);
  assert.equal(await cdp.eval(`document.getElementById('slides-page-status').textContent`), "3 / 4");
  await sleep(300);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: -500 });
  await cdp.waitFor(`document.getElementById('slides-page-status').textContent === '2 / 4'`, "滚轮向上一页");
  await cdp.click("#slide-2 .slide-content");
  await cdp.waitFor(`document.getElementById('slides-page-status').textContent === '3 / 4'`, "单击右半区下一页");
  const leftPoint = await cdp.eval(`(() => { const rect = document.getElementById('slide-3').getBoundingClientRect(); return { x: rect.left + 40, y: rect.top + 40 }; })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...leftPoint, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...leftPoint, button: "left", clickCount: 1 });
  await cdp.waitFor(`document.getElementById('slides-page-status').textContent === '2 / 4'`, "单击左半区上一页");
  await cdp.click("#slide-2 .slide-content");
  await cdp.waitFor(`document.getElementById('slides-page-status').textContent === '3 / 4'`, "再次单击右半区下一页");
  await cdp.click("#slide-3 .slide-content");
  await cdp.waitFor(`document.getElementById('slides-page-status').textContent === '4 / 4'`, "连续单击下一页");
  await cdp.key("Home", "Home", 36);
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await cdp.waitFor(`document.getElementById('slides-page-status').textContent === '2 / 4'`, "鼠标测试后恢复第二页");
  assert.equal(await cdp.eval(`document.querySelector('.slides-scroll').scrollTop`), 0);
  assert.equal(await cdp.eval(`window.scrollY`), 0);
  console.log("[PASS] 播放滚轮翻页与节流、单击正文翻页、页面无滚动偏移");

  async function expectPage(page, label) {
    await cdp.waitFor(`document.querySelector('.slides-shell').classList.contains('is-presenting') && document.getElementById('slides-page-status')?.textContent === '${page} / 4' && document.getElementById('slide-${page}')?.getAttribute('aria-current') === 'true' && !document.getElementById('slide-${page}')?.hidden`, label);
    assert.equal(await cdp.eval(`document.getElementById('slides-progress').getAttribute('aria-valuenow')`), String(Math.round((page - 1) / 3 * 100)));
    assert.equal(await cdp.eval(`document.querySelectorAll('.slide-frame:not([hidden])').length`), 1);
  }

  async function navigationKey(key, code, virtualKey, page) {
    await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
    await cdp.key(key, code, virtualKey);
    await expectPage(page, `${key} -> ${page}`);
  }

  await navigationKey("ArrowRight", "ArrowRight", 39, 3);
  await navigationKey("ArrowDown", "ArrowDown", 40, 4);
  await navigationKey("ArrowUp", "ArrowUp", 38, 3);
  await navigationKey(" ", "Space", 32, 4);
  await navigationKey("PageDown", "PageDown", 34, 4);
  await navigationKey("Home", "Home", 36, 1);
  await navigationKey("PageUp", "PageUp", 33, 1);
  await navigationKey("ArrowRight", "ArrowRight", 39, 2);
  await navigationKey("ArrowLeft", "ArrowLeft", 37, 1);
  await navigationKey("PageDown", "PageDown", 34, 2);
  await navigationKey("PageUp", "PageUp", 33, 1);
  await navigationKey("n", "KeyN", 78, 2);
  await navigationKey("p", "KeyP", 80, 1);
  await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
  await cdp.key(" ", "Space", 32, 8);
  await expectPage(1, "Presentation Shift+Space 边界");
  await navigationKey("n", "KeyN", 78, 2);
  await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
  await cdp.key(" ", "Space", 32, 8);
  await expectPage(1, "Presentation Shift+Space 上一页");
  await navigationKey("End", "End", 35, 4);
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-next]').disabled`), true);
  await navigationKey("Home", "Home", 36, 1);
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-previous]').disabled`), true);
  assert.equal(await cdp.eval(`document.getElementById('slides-progress').getAttribute('aria-valuetext')`), "第 1 页，共 4 页");
  console.log("[PASS] Presentation 四向 Arrow / Space / Shift+Space / PageUp / PageDown / N / P / Home / End、边界与页码进度");

  assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('[data-slides-controls] button')).some((button) => button.getClientRects().length > 0)`), false);
  await cdp.click("#slide-1 .slide-content");
  await expectPage(2, "正文单击翻页");
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await expectPage(3, "点击后 ArrowRight");
  await cdp.key("ArrowLeft", "ArrowLeft", 37);
  await expectPage(2, "点击后 ArrowLeft");
  await cdp.key("Home", "Home", 36);
  await expectPage(1, "鼠标测试后回首页");
  console.log("[PASS] Presentation 底部控制按钮全部隐藏，点击后方向键连续可用");

  await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
  await cdp.key("?", "Slash", 191, 8);
  await cdp.waitFor(`!document.querySelector('[data-slides-help]').hidden && document.querySelector('[data-slides-help-scroll]').hidden && !document.querySelector('[data-slides-help-presentation]').hidden`, "Presentation ? 打开帮助");
  assert.equal(await cdp.eval(`document.activeElement === document.querySelector('[data-slides-help-close]')`), true);
  await cdp.capture("p03-desktop-help");
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await cdp.key("n", "KeyN", 78);
  await cdp.key("End", "End", 35);
  await expectPage(1, "帮助打开时冻结 Slide 导航");
  await cdp.key("Tab", "Tab", 9);
  assert.equal(await cdp.eval(`document.activeElement === document.querySelector('[data-slides-help-close]')`), true);
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`document.querySelector('[data-slides-help]').hidden && document.activeElement === document.getElementById('slides-scroll') && document.querySelector('.slides-shell').classList.contains('is-presenting')`, "帮助 Escape 只关闭帮助并恢复焦点");
  await cdp.click("[data-slides-help-button]");
  await cdp.waitFor(`!document.querySelector('[data-slides-help]').hidden`, "播放帮助按钮打开");
  await cdp.click("[data-slides-help-close]");
  await cdp.waitFor(`document.querySelector('[data-slides-help]').hidden && document.activeElement === document.querySelector('[data-slides-help-button]')`, "帮助关闭按钮恢复入口焦点");
  await cdp.key(" ", "Space", 32);
  await cdp.waitFor(`!document.querySelector('[data-slides-help]').hidden`, "Space 原生激活帮助入口");
  await cdp.key(" ", "Space", 32);
  await cdp.waitFor(`document.querySelector('[data-slides-help]').hidden`, "Space 原生激活帮助关闭");
  await expectPage(1, "帮助按钮 Space 不触发翻页");
  console.log("[PASS] Presentation ? / 按钮帮助、模式列表、导航暂停、Escape 与焦点管理");

  await cdp.eval(`(() => {
    const shell = document.querySelector('.slides-shell');
    window.__p03RequestFullscreen = shell.requestFullscreen;
    shell.requestFullscreen = () => Promise.reject(new Error('P03 intentional fullscreen rejection'));
    document.getElementById('slides-scroll').focus({ preventScroll: true });
  })()`);
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`document.getElementById('slides-fullscreen-status').textContent.includes('失败') && document.querySelector('.slides-shell').classList.contains('is-presenting') && !document.fullscreenElement`, "Fullscreen API 拒绝后保留 Overlay");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-fullscreen]').getAttribute('aria-pressed')`), "false");
  await expectPage(1, "全屏失败后仍可导航前状态");
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await expectPage(2, "全屏失败后 Overlay 继续导航");
  await cdp.eval(`document.querySelector('.slides-shell').requestFullscreen = window.__p03RequestFullscreen`);
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`document.fullscreenElement === document.querySelector('.slides-shell')`, "全屏失败后 F 重试成功");
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`!document.fullscreenElement && document.querySelector('.slides-shell').classList.contains('is-presenting')`, "Presentation F 退出原生全屏");
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`document.fullscreenElement === document.querySelector('.slides-shell')`, "隐藏全屏按钮后 F 进入");
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`!document.fullscreenElement && document.querySelector('.slides-shell').classList.contains('is-presenting')`, "隐藏全屏按钮后 F 退出");
  await expectPage(2, "隐藏控制条后 F 不翻页");
  console.log("[PASS] Fullscreen API 失败降级与 F 重试、切换均不依赖底部按钮");

  await cdp.eval(`(() => {
    const host = document.querySelector('#slide-2 .slide-content');
    host.insertAdjacentHTML('beforeend', '<input id="p04-input" aria-label="测试输入"><div id="p04-edit" contenteditable="true" tabindex="0">编辑文本</div><a id="p04-link" href="#p04-no-navigation">测试链接</a><button id="p04-button" type="button">测试按钮</button><div id="p04-code" class="code-block" tabindex="0"><pre>code</pre></div><div id="p04-table" class="table-scroll" tabindex="0"><table><tbody><tr><td>table</td></tr></tbody></table></div><div id="p04-math" class="tydora-math-block" tabindex="0"><div class="tydora-math-scroll">E = mc^2</div></div>');
  })()`);
  for (const id of ["p04-input", "p04-edit", "p04-link", "p04-button", "p04-code", "p04-table", "p04-math"]) {
    await cdp.eval(`document.getElementById('${id}').focus()`);
    await cdp.key("ArrowRight", "ArrowRight", 39);
    await cdp.key("ArrowDown", "ArrowDown", 40);
    await cdp.key(" ", "Space", 32);
    await cdp.key("PageDown", "PageDown", 34);
    await cdp.key("n", "KeyN", 78);
    await cdp.key("p", "KeyP", 80);
    await cdp.key("Home", "Home", 36);
    await cdp.key("End", "End", 35);
    await expectPage(2, `${id} 快捷键不抢占`);
  }
  await cdp.click("#p04-button");
  await expectPage(2, "p04-button 点击不翻页");
  for (const [id, label] of [["p04-table", "表格"], ["p04-math", "LaTeX"], ["p04-code", "代码块"]]) {
    const clickTargets = await cdp.eval(`(() => {
      const containerRect = document.getElementById('slides-scroll').getBoundingClientRect();
      const element = document.getElementById(${JSON.stringify(id)});
      const rect = element.getBoundingClientRect();
      const midX = containerRect.left + containerRect.width / 2;
      const y = rect.top + rect.height / 2;
      return {
        left: { x: Math.min(rect.left + Math.min(20, rect.width / 4), midX - 10), y },
        right: { x: Math.max(rect.right - Math.min(20, rect.width / 4), midX + 10), y },
      };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...clickTargets.right, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...clickTargets.right, button: "left", clickCount: 1 });
    await expectPage(3, `点击${label}右半区翻到下一页`);
    await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
    await cdp.key("ArrowLeft", "ArrowLeft", 37);
    await expectPage(2, `${label}右半区测试后回到第二页`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...clickTargets.left, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...clickTargets.left, button: "left", clickCount: 1 });
    await expectPage(1, `点击${label}左半区翻到上一页`);
    await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
    await cdp.key("ArrowRight", "ArrowRight", 39);
    await expectPage(2, `${label}左半区测试后回到第二页`);
  }
  for (const id of ["p04-input", "p04-edit"]) {
    await cdp.eval(`document.getElementById('${id}').focus()`);
    await cdp.key("f", "KeyF", 70);
    await cdp.key("?", "Slash", 191, 8);
    await expectPage(2, `${id} F / ? 不抢占`);
    assert.equal(await cdp.eval(`!!document.fullscreenElement || !document.querySelector('[data-slides-help]').hidden`), false);
  }
  assert.equal(await cdp.eval(`location.hash`), "");
  await cdp.eval(`document.getElementById('p04-input').focus()`);
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "输入控件内 Escape 退出");
  console.log("[PASS] 播放内点击表格、LaTeX、代码块可按左右半区翻页；输入、链接与按钮点击不误翻页；键盘与 Escape 行为保持不变");

  await cdp.waitFor(`document.activeElement === document.querySelector('[data-slides-play]') && Math.abs(document.querySelector('.slides-scroll').scrollTop - ${savedTop}) <= 2`, "关闭后焦点和滚动恢复");
  const closed = await cdp.eval(`(() => ({
    role: document.querySelector('.slides-shell').getAttribute('role'),
    modal: document.querySelector('.slides-shell').getAttribute('aria-modal'),
    controlsHidden: document.querySelector('[data-slides-exit]').hidden,
    headerInert: document.querySelector('.site-header').inert,
    visibleFrames: Array.from(document.querySelectorAll('.slide-frame')).filter((frame) => !frame.hidden).length,
    sameDom: window.__p04Frames.every((frame, index) => frame === document.querySelectorAll('.slide-frame')[index]),
  }))()`);
  assert.deepEqual(closed, { role: null, modal: null, controlsHidden: true, headerInert: false, visibleFrames: 4, sameDom: true });
  await cdp.eval(`['p04-input', 'p04-edit', 'p04-link', 'p04-button', 'p04-code', 'p04-table', 'p04-math'].forEach((id) => document.getElementById(id).remove())`);
  console.log("[PASS] 退出恢复第二页滚动位置、Play 焦点、背景与全部静态 Slide");

  await cdp.eval(`(() => {
    const shell = document.querySelector('.slides-shell');
    window.__p03RequestFullscreen = shell.requestFullscreen;
    shell.requestFullscreen = undefined;
    document.getElementById('slides-scroll').focus({ preventScroll: true });
  })()`);
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`document.querySelector('.slides-shell').classList.contains('is-presenting') && !document.fullscreenElement && document.getElementById('slides-fullscreen-status').textContent.includes('不支持')`, "不支持 Fullscreen API 时 F 仍打开 Overlay");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-fullscreen]').disabled`), true);
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await expectPage(3, "不支持 Fullscreen API 时继续导航");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "不支持 Fullscreen API 时退出 Overlay");
  await cdp.eval(`document.querySelector('.slides-shell').requestFullscreen = window.__p03RequestFullscreen`);
  console.log("[PASS] 不支持 Fullscreen API 的移动浏览器降级为视口 Overlay，导航与退出不受影响");

  for (let cycle = 0; cycle < 8; cycle++) {
    await cdp.eval(`document.querySelector('[data-slides-play]').click()`);
    await expectPage(2, `重复打开 ${cycle + 1}`);
    assert.equal(await cdp.eval(`document.querySelectorAll('.slides-shell[role="dialog"]').length`), 1);
    await cdp.key("Escape", "Escape", 27);
    await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting') && document.activeElement === document.querySelector('[data-slides-play]')`, `重复关闭 ${cycle + 1}`);
    assert(Math.abs(await cdp.eval(`document.querySelector('.slides-scroll').scrollTop`) - savedTop) <= 2);
  }
  await cdp.eval(`document.querySelector('[data-slides-play]').click(); document.getElementById('slides-scroll').focus()`);
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await expectPage(3, "重复开关后单次导航不重复触发");
  await cdp.key("End", "End", 35);
  await expectPage(4, "快速切到末页");
  await cdp.key("Home", "Home", 36);
  await expectPage(1, "快速切到首页");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "快速操作后退出");
  console.log("[PASS] 反复打开关闭、快速切页无重复监听、状态残留或滚动偏移");

  await cdp.eval(`document.querySelector('[data-slides-play]').click()`);
  await cdp.waitFor(`document.querySelector('.slides-shell').classList.contains('is-presenting')`, "焦点圈定测试打开");
  await cdp.eval(`document.getElementById('slides-scroll').focus()`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
  assert.equal(await cdp.eval(`document.activeElement === document.querySelector('[data-slides-help-button]')`), true);
  await cdp.key("Tab", "Tab", 9);
  assert.equal(await cdp.eval(`document.activeElement.id`), "slides-scroll");
  const outline = await cdp.eval(`getComputedStyle(document.getElementById('slides-scroll')).outlineStyle`);
  assert.equal(outline, "none");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "焦点圈定测试关闭");
  console.log("[PASS] Dialog Tab / Shift+Tab 焦点圈定且播放容器无焦点描边");

  await cdp.eval(`document.querySelector('[data-slides-play]').click(); document.getElementById('slides-scroll').focus({ preventScroll: true })`);
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`document.fullscreenElement === document.querySelector('.slides-shell')`, "全屏中直接退出测试进入全屏");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.fullscreenElement && document.querySelector('.slides-shell').classList.contains('is-presenting')`, "隐藏退出按钮后第一次 Escape 退出全屏");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting') && !document.fullscreenElement && document.activeElement === document.querySelector('[data-slides-play]')`, "第二次 Escape 退出 Overlay 完成清理");
  const fullscreenClosed = await cdp.eval(`({ body: document.body.style.overflow, root: document.documentElement.style.overflow, headerInert: document.querySelector('.site-header').inert, helpHidden: document.querySelector('[data-slides-help]').hidden, scrollTop: document.querySelector('.slides-scroll').scrollTop })`);
  assert.notEqual(fullscreenClosed.body, "hidden");
  assert.notEqual(fullscreenClosed.root, "hidden");
  assert.equal(fullscreenClosed.headerInert, false);
  assert.equal(fullscreenClosed.helpHidden, true);
  assert(Math.abs(fullscreenClosed.scrollTop - savedTop) <= 2, JSON.stringify(fullscreenClosed));
  console.log("[PASS] 原生全屏中退出 Overlay 后无全屏、滚动锁、inert 或帮助状态残留");

  await cdp.eval(`(() => {
    window.__p03ExitFullscreen = document.exitFullscreen;
    document.exitFullscreen = function () {
      return new Promise((resolve, reject) => {
        setTimeout(() => window.__p03ExitFullscreen.call(document).then(resolve, reject), 180);
      });
    };
    document.querySelector('[data-slides-play]').click();
    document.getElementById('slides-scroll').focus({ preventScroll: true });
  })()`);
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`document.fullscreenElement === document.querySelector('.slides-shell')`, "延迟退出测试进入全屏");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.fullscreenElement && document.querySelector('.slides-shell').classList.contains('is-presenting')`, "延迟退出 Promise 完成后保留 Overlay");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "延迟退出后第二次 Escape 关闭 Overlay");
  await cdp.eval(`document.querySelector('[data-slides-play]').click(); document.getElementById('slides-scroll').focus({ preventScroll: true })`);
  await cdp.key("f", "KeyF", 70);
  await cdp.waitFor(`document.querySelector('.slides-shell').classList.contains('is-presenting') && document.fullscreenElement === document.querySelector('.slides-shell')`, "延迟退出后重新打开并恢复全屏");
  await expectPage(2, "延迟退出后重开保持当前页");
  await cdp.eval(`document.exitFullscreen = window.__p03ExitFullscreen`);
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.fullscreenElement && document.querySelector('.slides-shell').classList.contains('is-presenting')`, "快速重开后 Escape 退出全屏");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "快速重开后退出 Overlay");
  console.log("[PASS] 全屏异步退出后可通过 Escape 与 F 正常关闭、重开且页码稳定");

  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.eval(`document.querySelector('[data-slides-play]').click()`);
  await cdp.waitFor(`document.querySelector('.slides-shell').classList.contains('is-presenting')`, "reduced-motion 打开");
  const reduced = await cdp.eval(`({ progress: getComputedStyle(document.getElementById('slides-progress-bar')).transitionDuration, slide: getComputedStyle(document.querySelector('.slide-frame:not([hidden])')).animationName })`);
  assert.equal(reduced.progress, "0s");
  assert.equal(reduced.slide, "none");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "reduced-motion 关闭");
  await sleep(150);
  console.log("[PASS] reduced-motion 下无转场或非必要动画");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    c.scrollTop = 0;
  })()`);
  await cdp.waitFor(`innerWidth === 390 && document.getElementById('slides-page-status')?.textContent === '1 / 4'`, "移动端第一页");
  await cdp.eval(`document.querySelector('[data-slides-play]').click()`);
  await expectPage(1, "移动端打开");
  await cdp.waitFor(`(() => {
    const controls = document.querySelector('[data-slides-controls]').getBoundingClientRect();
    const c = document.querySelector('.slides-scroll');
    const frame = document.getElementById('slide-1').getBoundingClientRect();
    const slide = document.querySelector('#slide-1 .slide').getBoundingClientRect();
    return document.querySelector('[data-slides-controls]').getClientRects().length === 0 && c.scrollWidth <= c.clientWidth + 1 && Math.abs(frame.width - innerWidth) <= 1 && Math.abs(frame.height - innerHeight) <= 1 && Math.abs(slide.width - innerWidth) <= 1 && Math.abs(slide.height - innerHeight) <= 1;
  })()`, "移动端控制栏与全视口画布尺寸稳定");
  const mobile = await cdp.eval(`(() => {
    const controls = document.querySelector('[data-slides-controls]').getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll('[data-slides-controls] button:not([hidden])')).map((button) => {
      const rect = button.getBoundingClientRect();
      return { width: rect.width, height: rect.height, visible: button.getClientRects().length > 0 };
    });
    const c = document.querySelector('.slides-scroll');
    const controlStyle = getComputedStyle(document.querySelector('[data-slides-controls]'));
    return { presenting: document.querySelector('.slides-shell').classList.contains('is-presenting'), shellRect: document.querySelector('.slides-shell').getBoundingClientRect().toJSON(), controlsVisible: Array.from(document.querySelectorAll('[data-slides-controls] button')).some((button) => button.getClientRects().length > 0), controlsRect: controls.toJSON(), controlStyle: { left: controlStyle.left, right: controlStyle.right, transform: controlStyle.transform, position: controlStyle.position, width: controlStyle.width }, viewport: { width: innerWidth, height: innerHeight }, buttons, horizontalOverflow: c.scrollWidth > c.clientWidth + 1, scrollWidth: c.scrollWidth, clientWidth: c.clientWidth, frameRect: document.getElementById('slide-1').getBoundingClientRect().toJSON(), slideRect: document.querySelector('#slide-1 .slide').getBoundingClientRect().toJSON() };
  })()`);
  assert.equal(mobile.presenting, true, JSON.stringify(mobile));
  assert.equal(mobile.controlsVisible, false, JSON.stringify(mobile));
  assert.equal(mobile.horizontalOverflow, false, JSON.stringify(mobile));
  for (const rect of [mobile.frameRect, mobile.slideRect]) {
    assert(Math.abs(rect.left) <= 1 && Math.abs(rect.top) <= 1 && Math.abs(rect.width - mobile.viewport.width) <= 1 && Math.abs(rect.height - mobile.viewport.height) <= 1, JSON.stringify(mobile));
  }
  assert(mobile.buttons.every((button) => !button.visible), JSON.stringify(mobile));
  console.log("[PASS] 390×844 画布铺满视口、底部控制条隐藏与无横向溢出");
  await cdp.capture("p03-mobile-390-controls");
  await cdp.eval(`window.__p04MobileHelpScrollRect = document.querySelector('.slides-scroll').getBoundingClientRect().toJSON()`);
  await cdp.click("[data-slides-help-button]");
  await cdp.waitFor(`!document.querySelector('[data-slides-help]').hidden`, "390px 打开帮助");
  const mobileHelp = await cdp.eval(`(() => {
    const panel = document.querySelector('[data-slides-help]').getBoundingClientRect();
    const close = document.querySelector('[data-slides-help-close]').getBoundingClientRect();
    const viewport = document.querySelector('.slides-scroll').getBoundingClientRect();
    return { panel: panel.toJSON(), close: close.toJSON(), slideViewport: viewport.toJSON(), viewport: { width: innerWidth, height: innerHeight } };
  })()`);
  assert(mobileHelp.panel.left >= 0 && mobileHelp.panel.right <= 390 && mobileHelp.panel.top >= 0 && mobileHelp.panel.bottom <= 844, JSON.stringify(mobileHelp));
  assert(mobileHelp.close.width >= 44 && mobileHelp.close.height >= 44, JSON.stringify(mobileHelp));
  assert.deepEqual(mobileHelp.slideViewport, await cdp.eval(`window.__p04MobileHelpScrollRect`));
  assert(mobileHelp.panel.top < mobileHelp.slideViewport.bottom && mobileHelp.panel.bottom > mobileHelp.slideViewport.top, JSON.stringify(mobileHelp));
  await cdp.capture("p03-mobile-390-help");
  await cdp.click("[data-slides-help-close]");
  await cdp.waitFor(`document.querySelector('[data-slides-help]').hidden`, "390px 关闭帮助");
  console.log("[PASS] 390px 帮助面板悬浮、正文尺寸不变、44px 关闭热区");

  const touchOrigin = await cdp.eval(`(() => {
    const host = document.querySelector('#slide-1 .slide-content');
    host.insertAdjacentHTML('beforeend', '<a id="p04-touch-link" href="#touch-should-not-navigate" style="display:block;padding:24px">滑动链接</a>');
    const rect = document.getElementById('p04-touch-link').getBoundingClientRect();
    return { x: rect.left + Math.min(100, rect.width / 2), y: rect.top + rect.height / 2 };
  })()`);
  await cdp.swipe(touchOrigin.x, touchOrigin.y, -120, 3);
  await expectPage(2, "链接上左滑下一页");
  assert.equal(await cdp.eval(`location.hash`), "");
  const secondCenter = await cdp.eval(`(() => { const rect = document.getElementById('slide-2').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + Math.min(220, rect.height / 2) }; })()`);
  await cdp.swipe(secondCenter.x, secondCenter.y, 120, 2);
  await expectPage(1, "右滑上一页");
  await cdp.swipe(secondCenter.x, secondCenter.y, 2, 100);
  await expectPage(1, "纵向手势不切页");
  await cdp.key("Escape", "Escape", 27);
  await cdp.eval(`document.getElementById('p04-touch-link').remove()`);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "移动端退出");
  console.log("[PASS] 左滑下一页、右滑上一页、纵向手势不切页且链接不误触");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
  await cdp.waitFor(`innerWidth === 320 && document.getElementById('slides-page-status')?.textContent === '1 / 4'`, "320px Scroll 第一页");
  await cdp.eval(`document.querySelector('[data-slides-play]').click()`);
  await expectPage(1, "320px 打开播放");
  const narrow = await cdp.eval(`(() => {
    const controls = document.querySelector('[data-slides-controls]').getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll('[data-slides-controls] button:not([hidden])')).map((button) => {
      const rect = button.getBoundingClientRect();
      return { width: rect.width, height: rect.height, left: rect.left, right: rect.right, visible: button.getClientRects().length > 0 };
    });
    const c = document.querySelector('.slides-scroll');
    return { controls: controls.toJSON(), controlsPresent: document.querySelector('[data-slides-controls]').getClientRects().length > 0, buttons, overflow: c.scrollWidth > c.clientWidth + 1 };
  })()`);
  assert.equal(narrow.controlsPresent, false, JSON.stringify(narrow));
  assert.equal(narrow.overflow, false, JSON.stringify(narrow));
  assert(narrow.buttons.every((button) => !button.visible), JSON.stringify(narrow));
  await cdp.capture("p03-mobile-320-controls");
  await cdp.eval(`window.__p04NarrowHelpScrollRect = document.querySelector('.slides-scroll').getBoundingClientRect().toJSON()`);
  await cdp.click("[data-slides-help-button]");
  await cdp.waitFor(`!document.querySelector('[data-slides-help]').hidden`, "320px 打开帮助");
  const narrowHelp = await cdp.eval(`(() => {
    const panel = document.querySelector('[data-slides-help]').getBoundingClientRect();
    const slideViewport = document.querySelector('.slides-scroll').getBoundingClientRect();
    return { panel: panel.toJSON(), slideViewport: slideViewport.toJSON(), overflow: document.querySelector('[data-slides-help]').scrollWidth > document.querySelector('[data-slides-help]').clientWidth + 1 };
  })()`);
  assert(narrowHelp.panel.left >= 0 && narrowHelp.panel.right <= 320 && narrowHelp.panel.top >= 0 && narrowHelp.panel.bottom <= 700, JSON.stringify(narrowHelp));
  assert.equal(narrowHelp.overflow, false, JSON.stringify(narrowHelp));
  assert.deepEqual(narrowHelp.slideViewport, await cdp.eval(`window.__p04NarrowHelpScrollRect`));
  assert(narrowHelp.panel.top < narrowHelp.slideViewport.bottom && narrowHelp.panel.bottom > narrowHelp.slideViewport.top, JSON.stringify(narrowHelp));
  await cdp.capture("p03-mobile-320-help");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`document.querySelector('[data-slides-help]').hidden && document.querySelector('.slides-shell').classList.contains('is-presenting')`, "320px Escape 仅关闭帮助");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('.slides-shell').classList.contains('is-presenting')`, "320px 退出播放");
  console.log("[PASS] 320×700 控制栏、帮助抽屉、44px 热区与无横向溢出");

  for (const slug of ["ordinary", "paper"]) {
    await cdp.navigate(`${base}/${slug}.html`, slug === "paper" ? ".paper-workspace" : ".article-shell");
    const resources = await cdp.eval(`({ links: Array.from(document.querySelectorAll('link[href]')).map((node) => node.href), scripts: Array.from(document.scripts).map((node) => node.src).filter(Boolean) })`);
    assert([...resources.links, ...resources.scripts].every((url) => !url.includes("slides.css") && !url.includes("slides.js")), JSON.stringify(resources));
    const focusStyle = await cdp.eval(`(() => {
      const target = document.querySelector('a[href], button');
      target.focus();
      const style = getComputedStyle(target);
      return { outline: style.outlineStyle, shadow: style.boxShadow };
    })()`);
    assert.deepEqual(focusStyle, { outline: "none", shadow: "none" }, slug);
  }
  console.log("[PASS] Normal 与 Paper 页面结构、Slides 资源隔离及全局无焦点描边");

  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  assert.deepEqual(cdp.consoleErrors, [], `浏览器 Console 错误：${cdp.consoleErrors.join("\n")}`);
  console.log("[PASS] 全部场景浏览器 Runtime 异常与 Console 错误均为 0");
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
