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
      await sleep(100);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 500), status: document.getElementById('slides-page-status')?.textContent, container: (() => { const c = document.querySelector('.slides-scroll'); return c ? { className: c.className, clientHeight: c.clientHeight, scrollHeight: c.scrollHeight, scrollTop: c.scrollTop, rect: c.getBoundingClientRect().toJSON() } : null; })(), frames: Array.from(document.querySelectorAll('.slide-frame')).map((frame) => ({ id: frame.id, className: frame.className, offsetHeight: frame.offsetHeight, scrollHeight: frame.scrollHeight, rect: frame.getBoundingClientRect().toJSON(), slideHeight: frame.querySelector('.slide')?.getBoundingClientRect().height, contentHeight: frame.querySelector('.slide-content')?.getBoundingClientRect().height })), images: Array.from(document.images).map((image) => ({ src: image.src, currentSrc: image.currentSrc, complete: image.complete, naturalWidth: image.naturalWidth })) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async navigate(url, selector) {
    await this.send("Page.navigate", { url });
    await this.waitFor(`document.readyState === 'complete' && !!document.querySelector(${JSON.stringify(selector)})`, `打开 ${url}`);
    await sleep(200);
  }

  async capture(name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const { data } = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(SHOT_DIR, `${name}.png`), Buffer.from(data, "base64"));
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const longParagraphs = Array.from({ length: 22 }, (_, index) => `长页第 ${index + 1} 段，内容必须可以自然向下阅读，不能被固定高度裁切。`).join("\n\n");
const deck = [
  "---",
  "type: slides",
  "title: Browser Deck with a Deliberately Long Presentation Title",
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
  "## Concise Content",
  "",
  "短内容页保持自然的阅读顺序，不为了填满画布而放大正文。",
  "",
  "- 清晰的第一条观点",
  "- 适量的第二条观点",
  "",
  "---",
  "layout: center",
  "---",
  "",
  "## Centered Thought",
  "",
  "一句话观点在画布中央保持清晰。",
  "",
  "---",
  "layout: section",
  "---",
  "",
  "## Chapter Break",
  "",
  "章节页用大标题和留白建立过渡。",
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
  "const longLine = 'wide-code-content-that-must-scroll-horizontally-without-moving-the-page';",
  "```",
  "",
  "| Alpha | Beta | Gamma | Delta | Epsilon |",
  "| --- | --- | --- | --- | --- |",
  "| wide-table-A | wide-table-B | wide-table-C | wide-table-D | wide-table-E |",
  "",
  "- 演示列表第一项",
  "- 演示列表第二项",
  "",
  "> 引用需要有独立层次，而不是普通文章段落。",
  "",
  "> [!NOTE] 演示提示",
  "> Callout 保留 Tydora 语义和配色。",
  "",
  "![排版测试图片](/assets/typography.svg)",
  "",
  "[[ordinary]]",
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

const acceptanceLongParagraphs = Array.from({ length: 18 }, (_, index) => `最终验收长页第 ${index + 1} 段，验证自然高度、滚动读取和末尾可达性。`).join("\n\n");
const acceptanceDeck = [
  "---",
  "type: slides",
  "title: P05 Acceptance Deck",
  "theme: auto",
  'aspectRatio: "16:9"',
  "---",
  "",
  "# Acceptance Cover",
  "",
  "封面页。",
  "",
  "---",
  "layout: default",
  'background: "#f8fafc"',
  "---",
  "",
  "## Heading And Paragraph",
  "",
  "普通标题和段落页，保持清晰的演示层级。",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## List Slide",
  "",
  "- 列表第一项",
  "- 列表第二项",
  "- 列表第三项",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Code Slide",
  "",
  "```ts",
  "const acceptance = 'code-slide';",
  "```",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Math Slide",
  "",
  "$$",
  "E = mc^2",
  "$$",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Table Slide",
  "",
  "| Column A | Column B | Column C |",
  "| --- | --- | --- |",
  "| Alpha | Beta | Gamma |",
  "",
  "---",
  "layout: default",
  "background: /assets/slide-background.svg",
  "---",
  "",
  "## Image Background",
  "",
  "图片背景页正文保持可读。",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "## Long Acceptance Slide",
  "",
  acceptanceLongParagraphs,
  "",
  "P05-LONG-SLIDE-END",
  "",
  "---",
  "layout: default",
  "---",
  "",
  "无标题页只有正文，仍应保留页码与完整导航。",
  "",
  "---",
  "layout: center",
  'background: "#101827"',
  "---",
  "",
  "## Acceptance Final Slide",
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
  fs.writeFileSync(path.join(staticDir, "assets", "typography.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="240" viewBox="0 0 640 240"><rect width="640" height="240" rx="24" fill="#2563eb"/><circle cx="160" cy="120" r="72" fill="#f6d679"/><text x="280" y="140" font-family="sans-serif" font-size="44" fill="white">Slides</text></svg>');
  fs.writeFileSync(path.join(staticDir, "assets", "slide-background.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#172554"/><stop offset="1" stop-color="#0f766e"/></linearGradient></defs><rect width="1280" height="720" fill="url(#g)"/><circle cx="1080" cy="120" r="220" fill="#38bdf8" opacity=".2"/></svg>');
  await vault.createDoc("slides/browser", { title: "Browser Deck with a Deliberately Long Presentation Title", body: deck });
  await vault.createDoc("slides/acceptance", { title: "P05 Acceptance Deck", body: acceptanceDeck });
  await vault.createDoc("ordinary", { title: "Ordinary", body: "# Ordinary\n\nNormal body" });
  await vault.createDoc("paper", { title: "Paper", body: setPaperMeta("# Paper\n\nPaper body", createPaperMeta("Original")) });
  for (const slug of ["slides/browser", "slides/acceptance", "ordinary", "paper"]) {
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
  await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '1 / 7'`, "初始页码");

  const initial = await cdp.eval(`(() => {
    const container = document.querySelector('.slides-scroll');
    const frame = document.getElementById('slide-1');
    const slide = frame.querySelector('.slide');
    const content = frame.querySelector('.slide-content');
    const toolbar = document.querySelector('.slides-toolbar');
    const heading = document.querySelector('.slides-heading').getBoundingClientRect();
    const actions = document.querySelector('.slides-toolbar-actions').getBoundingClientRect();
    const controls = document.querySelector('[data-slides-controls]');
    const controlRect = controls.getBoundingClientRect();
    const previous = document.querySelector('[data-slides-previous]');
    const next = document.querySelector('[data-slides-next]');
    return {
      count: document.querySelectorAll('.slide-frame').length,
      snap: getComputedStyle(container).scrollSnapType,
      ratio: slide.getBoundingClientRect().width / slide.getBoundingClientRect().height,
      frameHeight: frame.getBoundingClientRect().height,
      viewportHeight: container.clientHeight,
      slideOverflow: getComputedStyle(slide).overflow,
      contentOverflow: getComputedStyle(content).overflow,
      cover: slide.classList.contains('slide-layout-cover'),
      coverAlignment: getComputedStyle(content).justifyContent,
      coverTitleAlign: getComputedStyle(content.querySelector('h1')).textAlign,
      coverTitleBorder: getComputedStyle(content.querySelector('h1')).borderBottomStyle,
      independentScope: content.classList.contains('slides-prose') && !content.classList.contains('prose') && !document.querySelector('link[href*="prose.css"]'),
      staticText: container.innerText.includes('browser-slide-search-marker') && container.innerText.includes('LONG-SLIDE-END-MARKER'),
      toolbarHeight: toolbar.getBoundingClientRect().height,
      toolbarOverlap: heading.right > actions.left + 1,
      previousVisible: !previous.hidden && previous.getBoundingClientRect().width >= 44,
      nextVisible: !next.hidden && next.getBoundingClientRect().width >= 44,
      previousDisabled: previous.disabled,
      nextDisabled: next.disabled,
      progressWidth: document.getElementById('slides-progress').getBoundingClientRect().width,
      pageFontSize: parseFloat(getComputedStyle(document.getElementById('slides-page-status')).fontSize),
      controlsPointerEvents: getComputedStyle(controls).pointerEvents,
      controlsFit: controlRect.left >= 0 && controlRect.right <= innerWidth && controlRect.bottom <= innerHeight,
      controlsClearCanvas: slide.getBoundingClientRect().bottom <= controlRect.top + 1,
      scripts: Array.from(document.scripts).map((node) => node.src).filter(Boolean),
    };
  })()`);
  assert.equal(initial.count, 7);
  assert.equal(initial.snap, "y mandatory");
  assert(Math.abs(initial.ratio - 16 / 9) < 0.03, JSON.stringify(initial));
  assert(Math.abs(initial.frameHeight - initial.viewportHeight) <= 2);
  assert.notEqual(initial.slideOverflow, "hidden");
  assert.notEqual(initial.contentOverflow, "hidden");
  assert.equal(initial.cover, true);
  assert.equal(initial.coverAlignment, "center");
  assert.equal(initial.coverTitleAlign, "center");
  assert.equal(initial.coverTitleBorder, "none");
  assert.equal(initial.independentScope, true);
  assert.equal(initial.staticText, true);
  assert(initial.toolbarHeight <= 76, JSON.stringify(initial));
  assert.equal(initial.toolbarOverlap, false, JSON.stringify(initial));
  assert.equal(initial.previousVisible, true);
  assert.equal(initial.nextVisible, true);
  assert.equal(initial.previousDisabled, true);
  assert.equal(initial.nextDisabled, false);
  assert(initial.progressWidth >= 110, JSON.stringify(initial));
  assert(initial.pageFontSize >= 13, JSON.stringify(initial));
  assert.equal(initial.controlsPointerEvents, "auto");
  assert.equal(initial.controlsFit, true, JSON.stringify(initial));
  assert.equal(initial.controlsClearCanvas, true, JSON.stringify(initial));
  assert(initial.scripts.some((src) => src.includes("/demo/static/slides.js?v=")));
  console.log("[PASS] 1440px 紧凑工具栏、Cover 16:9、独立排版、可见导航与不遮挡画布");
  await cdp.capture("cover-dark-1440");

  async function expectPage(page, label, tolerance = 3) {
    await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '${page} / 7' && document.getElementById('slide-${page}')?.getAttribute('aria-current') === 'true' && document.getElementById('slides-progress').getAttribute('aria-valuenow') === '${Math.round((page - 1) / 6 * 100)}'`, label);
    await cdp.waitFor(`Math.abs(document.getElementById('slide-${page}').getBoundingClientRect().top - document.querySelector('.slides-scroll').getBoundingClientRect().top) <= ${tolerance}`, `${label} 页面定位`);
  }

  async function clickNavigation(direction, page, label) {
    await cdp.eval(`document.querySelector('[data-slides-${direction}]').click()`);
    await expectPage(page, label, 1);
    // The page label changes before smooth scrolling finishes. Let the final
    // scroll event and its animation-frame update run before a scripted jump.
    await cdp.eval("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  }

  async function jumpToFrame(index, page, label) {
    await cdp.eval(`(() => {
      const c = document.querySelector('.slides-scroll');
      const frames = document.querySelectorAll('.slide-frame');
      c.scrollTop = frames[${index}].getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop;
    })()`);
    await expectPage(page, label);
  }

  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const original = c.scrollTo.bind(c);
    window.__p02ScrollBehaviors = [];
    c.scrollTo = (options) => {
      window.__p02ScrollBehaviors.push(options.behavior);
      return original(options);
    };
  })()`);
  await clickNavigation("next", 2, "Scroll 下一页到短内容页");
  assert.equal(await cdp.eval(`window.__p02ScrollBehaviors.at(-1)`), "smooth");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-previous]').disabled`), false);
  const concise = await cdp.eval(`(() => {
    const frame = document.getElementById('slide-2');
    const content = frame.querySelector('.slide-content');
    const heading = content.querySelector('h2');
    return {
      layout: frame.querySelector('.slide').classList.contains('slide-layout-default'),
      long: frame.classList.contains('is-long'),
      snap: getComputedStyle(document.querySelector('.slides-scroll')).scrollSnapType,
      justify: getComputedStyle(content).justifyContent,
      headingBorder: getComputedStyle(heading).borderBottomStyle,
      headingMarker: getComputedStyle(heading, '::before').backgroundColor,
      bodySize: parseFloat(getComputedStyle(content).fontSize),
    };
  })()`);
  assert.equal(concise.layout, true);
  assert.equal(concise.long, false, JSON.stringify(concise));
  assert.equal(concise.snap, "y mandatory");
  assert.notEqual(concise.justify, "center");
  assert.equal(concise.headingBorder, "none");
  assert.notEqual(concise.headingMarker, "rgba(0, 0, 0, 0)");
  assert(concise.bodySize <= 21, JSON.stringify(concise));
  await cdp.capture("default-dark-1440");

  await clickNavigation("next", 3, "Scroll 下一页到 Center");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('#slide-3 .slide-content')).justifyContent`), "center");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('#slide-3 .slide-content')).textAlign`), "center");
  await cdp.capture("center-dark-1440");
  await clickNavigation("next", 4, "Scroll 下一页到 Section");
  const section = await cdp.eval(`(() => {
    const content = document.querySelector('#slide-4 .slide-content');
    return { layout: content.parentElement.classList.contains('slide-layout-section'), justify: getComputedStyle(content).justifyContent, headingSize: parseFloat(getComputedStyle(content.querySelector('h2')).fontSize), bodySize: parseFloat(getComputedStyle(content).fontSize) };
  })()`);
  assert.equal(section.layout, true);
  assert.equal(section.justify, "center");
  assert(section.headingSize > section.bodySize * 2, JSON.stringify(section));
  await cdp.capture("section-dark-1440");
  await clickNavigation("previous", 3, "Scroll 上一页返回 Center");
  console.log("[PASS] Scroll 上一页 / 下一页、平滑定位、Default / Center / Section 与页码进度同步");

  await jumpToFrame(4, 5, "富媒体第五页");
  await cdp.capture("rich-dark-1440");
  await cdp.eval(`document.querySelector('#slide-5 img').scrollIntoView({ block: 'center' })`);
  await cdp.waitFor(`document.querySelector('#slide-5 img')?.complete && document.querySelector('#slide-5 img')?.naturalWidth > 0`, "排版图片加载");
  const typography = await cdp.eval(`(() => {
    const content = document.querySelector('#slide-5 .slides-prose');
    const heading = content.querySelector('h2');
    const code = content.querySelector('.code-block pre');
    const table = content.querySelector('.table-scroll');
    const math = content.querySelector('.tydora-math-inline');
    const image = content.querySelector('img');
    const callout = content.querySelector('.callout');
    const quote = content.querySelector('blockquote:not(.callout)');
    return {
      headingBorder: getComputedStyle(heading).borderBottomStyle,
      headingSize: parseFloat(getComputedStyle(heading).fontSize),
      bodySize: parseFloat(getComputedStyle(content).fontSize),
      listStyle: getComputedStyle(content.querySelector('ul')).listStyleType,
      codeSize: parseFloat(getComputedStyle(code).fontSize),
      codeHighlight: !!content.querySelector('.hljs-keyword'),
      tableOverflow: getComputedStyle(table).overflowX,
      math: !!math.querySelector('.katex'),
      imageLoaded: image.complete && image.naturalWidth > 0,
      imageFit: getComputedStyle(image).objectFit,
      imageMaxWidth: getComputedStyle(image).maxWidth,
      calloutBackground: getComputedStyle(callout).backgroundColor,
      calloutRadius: parseFloat(getComputedStyle(callout).borderRadius),
      quoteBackground: getComputedStyle(quote).backgroundColor,
      wiki: !!content.querySelector('.wiki-link'),
    };
  })()`);
  assert.equal(typography.headingBorder, "none");
  assert(typography.headingSize > typography.bodySize, JSON.stringify(typography));
  assert.equal(typography.listStyle, "disc");
  assert(typography.codeSize >= 13, JSON.stringify(typography));
  assert.equal(typography.codeHighlight, true);
  assert.equal(typography.tableOverflow, "auto");
  assert.equal(typography.math, true);
  assert(typography.imageLoaded, JSON.stringify(typography));
  assert.equal(typography.imageFit, "contain");
  assert.equal(typography.imageMaxWidth, "100%");
  assert.notEqual(typography.calloutBackground, "rgba(0, 0, 0, 0)");
  assert(typography.calloutRadius >= 10, JSON.stringify(typography));
  assert.notEqual(typography.quoteBackground, "rgba(0, 0, 0, 0)");
  assert.equal(typography.wiki, true);
  console.log("[PASS] 滚动同步及标题、列表、代码、表格、公式、图片、引用、Callout、双链排版");
  await cdp.capture("content-dark");

  await jumpToFrame(5, 6, "长页第六页");
  await cdp.waitFor(`document.getElementById('slide-6').classList.contains('is-long') && document.querySelector('.slides-scroll').classList.contains('is-near-long')`, "长页滚动降级");
  for (const fraction of [0.25, 0.55]) {
    await cdp.eval(`(() => {
      const c = document.querySelector('.slides-scroll');
      const frames = document.querySelectorAll('.slide-frame');
      const longFrame = frames[5];
      const top = longFrame.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop;
      window.__p02LongTop = top + (longFrame.offsetHeight - c.clientHeight) * ${fraction};
      c.scrollTop = window.__p02LongTop;
    })()`);
    await cdp.waitFor(`Math.abs(document.querySelector('.slides-scroll').scrollTop - window.__p02LongTop) <= 3 && document.getElementById('slides-page-status')?.textContent === '6 / 7' && document.getElementById('slide-6')?.getAttribute('aria-current') === 'true'`, `长页内部 ${fraction} 页码稳定`);
  }
  const longState = await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const frames = document.querySelectorAll('.slide-frame');
    const longFrame = frames[5];
    const before = c.scrollTop;
    c.scrollTop = longFrame.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop + longFrame.offsetHeight - c.clientHeight;
    return { before, after: c.scrollTop, long: longFrame.classList.contains('is-long'), snap: getComputedStyle(c).scrollSnapType };
  })()`);
  assert.equal(longState.long, true);
  assert(["y", "y proximity"].includes(longState.snap), JSON.stringify(longState));
  assert(longState.after > longState.before, JSON.stringify(longState));
  await cdp.waitFor(`(() => {
    const marker = Array.from(document.querySelectorAll('#slide-6 p')).find((node) => node.textContent.includes('LONG-SLIDE-END-MARKER'));
    if (!marker) return false;
    const rect = marker.getBoundingClientRect();
    const viewport = document.querySelector('.slides-scroll').getBoundingClientRect();
    return rect.top >= viewport.top && rect.bottom <= viewport.bottom + 2;
  })()`, "长页末尾可见且滚动未锁死");
  console.log("[PASS] 长内容 proximity 降级、内部滚动页码稳定、末尾完整可读且未锁死");
  await cdp.capture("long-dark-1440");

  await clickNavigation("next", 7, "长页下一页到末页");
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-next]').disabled`), true);
  assert.equal(await cdp.eval(`document.querySelector('[data-slides-previous]').disabled`), false);
  await cdp.eval(`document.querySelector('[data-slides-next]').click()`);
  await expectPage(7, "末页禁用下一页不越界");
  assert.equal(await cdp.eval(`document.getElementById('slides-progress-bar').style.transform`), "scaleX(1)");
  await cdp.capture("final-dark-1440");

  const darkCanvas = await cdp.eval(`getComputedStyle(document.querySelector('.slides-shell')).getPropertyValue('--slides-canvas-bg').trim()`);
  await cdp.eval(`document.getElementById('theme-toggle').click()`);
  await cdp.waitFor(`document.documentElement.dataset.theme === 'white'`, "切换浅色主题");
  const lightCanvas = await cdp.eval(`getComputedStyle(document.querySelector('.slides-shell')).getPropertyValue('--slides-canvas-bg').trim()`);
  assert.notEqual(lightCanvas, darkCanvas);
  assert.equal(await cdp.eval(`document.querySelector('.slides-shell').dataset.slidesTheme`), "auto");
  await cdp.eval(`document.querySelector('.slides-scroll').scrollTop = 0`);
  await cdp.waitFor(`document.getElementById('slide-1')?.getAttribute('aria-current') === 'true'`, "浅色封面");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('#slide-1 h1')).borderBottomStyle`), "none");
  await cdp.capture("cover-light-1440");
  console.log("[PASS] 最后一页进度与 theme: auto 深浅色联动");

  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    document.getElementById('slide-1').style.minHeight = String(c.clientHeight + 4) + 'px';
  })()`);
  await cdp.waitFor(`document.getElementById('slide-1').classList.contains('is-long') && document.querySelector('.slides-scroll').classList.contains('is-near-long')`, "Scroll Snap 超出 4px 边界");
  assert(["y", "y proximity"].includes(await cdp.eval(`getComputedStyle(document.querySelector('.slides-scroll')).scrollSnapType`)));
  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    document.getElementById('slide-1').style.minHeight = String(c.clientHeight) + 'px';
  })()`);
  await cdp.waitFor(`!document.getElementById('slide-1').classList.contains('is-long') && !document.querySelector('.slides-scroll').classList.contains('is-near-long')`, "Scroll Snap 刚好等高边界");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.slides-scroll')).scrollSnapType`), "y mandatory");
  await cdp.eval(`document.getElementById('slide-1').style.minHeight = ''`);
  console.log("[PASS] Scroll Snap 等高 mandatory / 超出 4px proximity 边界");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
  await cdp.eval(`document.querySelector('.slides-scroll').scrollTop = 0`);
  await cdp.waitFor(`innerWidth === 1024 && document.getElementById('slides-page-status')?.textContent === '1 / 7'`, "1024px 平板布局");
  const tablet = await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const slide = document.querySelector('#slide-1 .slide');
    const heading = document.querySelector('.slides-heading').getBoundingClientRect();
    const actions = document.querySelector('.slides-toolbar-actions').getBoundingClientRect();
    const controls = document.querySelector('[data-slides-controls]').getBoundingClientRect();
    return {
      toolbarHeight: document.querySelector('.slides-toolbar').getBoundingClientRect().height,
      toolbarOverlap: heading.right > actions.left + 1,
      ratio: slide.getBoundingClientRect().width / slide.getBoundingClientRect().height,
      horizontalOverflow: c.scrollWidth > c.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      controlsFit: controls.left >= 0 && controls.right <= innerWidth && controls.bottom <= innerHeight,
      controlsOutsideScroll: c.getBoundingClientRect().bottom <= controls.top + 1,
    };
  })()`);
  assert(tablet.toolbarHeight <= 76, JSON.stringify(tablet));
  assert.equal(tablet.toolbarOverlap, false, JSON.stringify(tablet));
  assert(Math.abs(tablet.ratio - 16 / 9) < 0.03, JSON.stringify(tablet));
  assert.equal(tablet.horizontalOverflow, false, JSON.stringify(tablet));
  assert.equal(tablet.controlsFit, true, JSON.stringify(tablet));
  assert.equal(tablet.controlsOutsideScroll, true, JSON.stringify(tablet));
  await cdp.capture("cover-light-1024");
  console.log("[PASS] 1024px 平板工具栏、16:9 画布、独立控制栏区域与无横向溢出");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.eval(`document.querySelector('.slides-scroll').scrollTop = 0`);
  await cdp.waitFor(`innerWidth === 390 && getComputedStyle(document.querySelector('.slide')).aspectRatio === 'auto' && document.getElementById('slides-page-status')?.textContent === '1 / 7'`, "390px 移动端布局");
  const mobile = await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const slide = document.querySelector('#slide-1 .slide');
    const title = document.getElementById('slides-title');
    const controls = document.querySelector('[data-slides-controls]').getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll('[data-slides-controls] button:not([hidden])')).map((button) => {
      const rect = button.getBoundingClientRect();
      return { width: rect.width, height: rect.height, visible: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight };
    });
    const play = document.querySelector('[data-slides-play]').getBoundingClientRect();
    const edit = document.querySelector('.slides-edit-link').getBoundingClientRect();
    return {
      horizontalOverflow: c.scrollWidth > c.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      fontSize: parseFloat(getComputedStyle(slide.querySelector('.slide-content')).fontSize),
      aspect: getComputedStyle(slide).aspectRatio,
      slideWidth: slide.getBoundingClientRect().width,
      viewportWidth: innerWidth,
      toolbarHeight: document.querySelector('.slides-toolbar').getBoundingClientRect().height,
      titleTruncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
      controlsFit: controls.left >= 0 && controls.right <= innerWidth && controls.bottom <= innerHeight,
      controlsOutsideScroll: c.getBoundingClientRect().bottom <= controls.top + 1,
      buttons,
      primaryActionsVisible: play.width >= 44 && play.height >= 44 && edit.width >= 44 && edit.height >= 44,
    };
  })()`);
  assert.equal(mobile.horizontalOverflow, false, JSON.stringify(mobile));
  assert(mobile.fontSize >= 16, JSON.stringify(mobile));
  assert.equal(mobile.aspect, "auto");
  assert(mobile.slideWidth <= mobile.viewportWidth);
  assert(mobile.toolbarHeight <= 68, JSON.stringify(mobile));
  assert.equal(mobile.titleTruncated, true, JSON.stringify(mobile));
  assert.equal(mobile.controlsFit, true, JSON.stringify(mobile));
  assert.equal(mobile.controlsOutsideScroll, true, JSON.stringify(mobile));
  assert(mobile.buttons.every((button) => button.width >= 44 && button.height >= 44 && button.visible), JSON.stringify(mobile));
  assert.equal(mobile.primaryActionsVisible, true, JSON.stringify(mobile));
  await cdp.capture("cover-light-390");

  await jumpToFrame(4, 5, "390px 富媒体页");
  await cdp.waitFor(`document.querySelector('#slide-5 img')?.complete && document.querySelector('#slide-5 img')?.naturalWidth > 0`, "390px 图片加载");
  const richMobile = await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const code = document.querySelector('#slide-5 .code-block pre');
    const table = document.querySelector('#slide-5 .table-scroll');
    const image = document.querySelector('#slide-5 img');
    return {
      pageOverflow: c.scrollWidth > c.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      codeScrolls: code.scrollWidth > code.clientWidth + 1 && getComputedStyle(code).overflowX === 'auto',
      tableScrolls: table.scrollWidth > table.clientWidth + 1 && getComputedStyle(table).overflowX === 'auto',
      imageLoaded: image.complete && image.naturalWidth > 0 && image.getBoundingClientRect().width <= c.clientWidth,
      codeSize: parseFloat(getComputedStyle(code).fontSize),
      tableSize: parseFloat(getComputedStyle(table.querySelector('table')).fontSize),
    };
  })()`);
  assert.equal(richMobile.pageOverflow, false, JSON.stringify(richMobile));
  assert.equal(richMobile.codeScrolls, true, JSON.stringify(richMobile));
  assert.equal(richMobile.tableScrolls, true, JSON.stringify(richMobile));
  assert.equal(richMobile.imageLoaded, true, JSON.stringify(richMobile));
  assert(richMobile.codeSize >= 13 && richMobile.tableSize >= 12, JSON.stringify(richMobile));
  await cdp.capture("rich-light-390");

  await jumpToFrame(5, 6, "390px 长页");
  await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const frame = document.getElementById('slide-6');
    c.scrollTop = frame.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop + frame.offsetHeight - c.clientHeight;
  })()`);
  await cdp.waitFor(`(() => {
    const marker = Array.from(document.querySelectorAll('#slide-6 p')).find((node) => node.textContent.includes('LONG-SLIDE-END-MARKER'));
    if (!marker) return false;
    const rect = marker.getBoundingClientRect();
    const viewport = document.querySelector('.slides-scroll').getBoundingClientRect();
    const controls = document.querySelector('[data-slides-controls]').getBoundingClientRect();
    return rect.top >= viewport.top && rect.bottom <= viewport.bottom + 2 && rect.bottom <= controls.top;
  })()`, "390px 长页末尾与控制栏不重叠");
  await cdp.capture("long-light-390");
  console.log("[PASS] 390px 自然画布、长标题截断、44px 操作、内部代码 / 表格滚动与长页末尾可读");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
  await cdp.eval(`document.querySelector('.slides-scroll').scrollTop = 0`);
  await cdp.waitFor(`innerWidth === 320 && document.getElementById('slides-page-status')?.textContent === '1 / 7'`, "320px 窄屏布局");
  const narrow = await cdp.eval(`(() => {
    const c = document.querySelector('.slides-scroll');
    const back = document.querySelector('.slides-back-link').getBoundingClientRect();
    const heading = document.querySelector('.slides-heading').getBoundingClientRect();
    const actions = document.querySelector('.slides-toolbar-actions').getBoundingClientRect();
    const title = document.getElementById('slides-title');
    const controls = document.querySelector('[data-slides-controls]').getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll('[data-slides-controls] button:not([hidden])')).map((button) => button.getBoundingClientRect().width >= 40 && button.getBoundingClientRect().height >= 40);
    return {
      overflow: c.scrollWidth > c.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
      toolbarOverlap: back.right > heading.left + 1 || heading.right > actions.left + 1,
      titleTruncated: title.scrollWidth > title.clientWidth && getComputedStyle(title).textOverflow === 'ellipsis',
      controlsFit: controls.left >= 0 && controls.right <= innerWidth,
      buttons,
      slideWidth: document.querySelector('#slide-1 .slide').getBoundingClientRect().width,
    };
  })()`);
  assert.equal(narrow.overflow, false, JSON.stringify(narrow));
  assert.equal(narrow.toolbarOverlap, false, JSON.stringify(narrow));
  assert.equal(narrow.titleTruncated, true, JSON.stringify(narrow));
  assert.equal(narrow.controlsFit, true, JSON.stringify(narrow));
  assert(narrow.buttons.every(Boolean), JSON.stringify(narrow));
  assert(narrow.slideWidth <= 320, JSON.stringify(narrow));
  await cdp.capture("cover-light-320");
  await jumpToFrame(4, 5, "320px 富媒体页");
  assert.equal(await cdp.eval(`document.querySelector('.slides-scroll').scrollWidth > document.querySelector('.slides-scroll').clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1`), false);
  await cdp.capture("rich-light-320");
  console.log("[PASS] 320px 工具栏不挤压、控制按钮可点击、富媒体无页面级横向溢出");

  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.waitFor(`getComputedStyle(document.getElementById('slides-progress-bar')).transitionDuration === '0s'`, "reduced-motion");
  await cdp.eval(`document.querySelector('.slides-scroll').scrollTop = 0`);
  await expectPage(1, "reduced-motion 返回第一页");
  await clickNavigation("next", 2, "reduced-motion 下一页");
  assert.equal(await cdp.eval(`window.__p02ScrollBehaviors.at(-1)`), "auto");
  console.log("[PASS] prefers-reduced-motion 禁用进度转场并使用即时页面定位");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.navigate(`${base}/`, ".post-item[data-doc-type='slides']");
  assert.equal(await cdp.eval(`document.querySelector("a[href$='/slides/browser.html']")?.closest('.post-item')?.querySelector('.post-type-slides')?.textContent`), "Slides · 7 页");
  await cdp.eval(`document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor(`!document.getElementById('search-overlay').hidden`, "打开搜索");
  await cdp.eval(`(() => {
    const input = document.getElementById('search-input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'browser-slide-search-marker');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await cdp.waitFor(`document.querySelectorAll('.search-item').length === 1 && document.querySelector('.search-item-type')?.textContent === 'Slides · 7 页'`, "搜索类型与摘要");
  console.log("[PASS] 首页、首屏摘要搜索与结果 Slides 标识");

  await cdp.navigate(`${base}/archive.html`, "a[href$='/slides/browser.html']");
  assert.equal(await cdp.eval(`document.querySelector("a[href$='/slides/browser.html']")?.closest('.archive-item')?.querySelector('.post-type-slides')?.textContent`), "Slides · 7 页");
  for (const slug of ["ordinary", "paper"]) {
    await cdp.navigate(`${base}/${slug}.html`, slug === "paper" ? ".paper-workspace" : ".article-shell");
    const resources = await cdp.eval(`({ links: Array.from(document.querySelectorAll('link[href]')).map((node) => node.href), scripts: Array.from(document.scripts).map((node) => node.src).filter(Boolean) })`);
    assert([...resources.links, ...resources.scripts].every((url) => !url.includes("slides.css") && !url.includes("slides.js")), JSON.stringify(resources));
  }
  console.log("[PASS] 归档标识、普通博客与 Paper 不加载 Slides 专用资源");

  const acceptanceViewports = [
    { width: 1440, height: 900, mobile: false },
    { width: 1920, height: 1080, mobile: false },
    { width: 1024, height: 768, mobile: false },
    { width: 390, height: 844, mobile: true },
    { width: 320, height: 700, mobile: true },
  ];
  for (const viewport of acceptanceViewports) {
    const { width, height, mobile } = viewport;
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await cdp.navigate(`${base}/slides/acceptance.html`, ".slides-scroll");
    await cdp.waitFor(`innerWidth === ${width} && document.querySelectorAll('.slide-frame').length === 10 && document.getElementById('slides-page-status')?.textContent === '1 / 10'`, `${width}px 最终验收首页`);

    const axTree = await cdp.send("Accessibility.getFullAXTree");
    const unnamedControls = axTree.nodes
      .filter((node) => !node.ignored && ["button", "link"].includes(node.role?.value) && !String(node.name?.value || "").trim())
      .map((node) => ({ role: node.role?.value, description: node.description?.value }));
    assert.deepEqual(unnamedControls, [], `${width}px 存在无 accessible name 的按钮或链接`);
    const initialA11y = await cdp.eval(`(() => {
      const progress = document.getElementById('slides-progress');
      const current = document.querySelector('.slide-frame[aria-current="true"]');
      return {
        current: current?.id,
        currentCount: document.querySelectorAll('.slide-frame[aria-current="true"]').length,
        progressRole: progress.getAttribute('role'),
        min: progress.getAttribute('aria-valuemin'),
        max: progress.getAttribute('aria-valuemax'),
        now: progress.getAttribute('aria-valuenow'),
        text: progress.getAttribute('aria-valuetext'),
      };
    })()`);
    assert.deepEqual(initialA11y, { current: "slide-1", currentCount: 1, progressRole: "progressbar", min: "0", max: "100", now: "0", text: "第 1 页，共 10 页" });
    assert.equal(await cdp.eval(`document.getElementById('slides-progress-bar').style.transform`), "scaleX(0)");

    const alignment = await cdp.eval(`(() => {
      const slide = document.querySelector('#slide-1 .slide').getBoundingClientRect();
      const back = document.querySelector('.slides-back-link').getBoundingClientRect();
      const actions = document.querySelector('.slides-toolbar-actions').getBoundingClientRect();
      const siteBrand = document.querySelector('.site-brand').getBoundingClientRect();
      const siteActions = document.querySelector('.site-header-actions').getBoundingClientRect();
      return { slideLeft: slide.left, slideRight: slide.right, backLeft: back.left, actionsRight: actions.right, siteBrandLeft: siteBrand.left, siteActionsRight: siteActions.right };
    })()`);
    assert(Math.abs(alignment.backLeft - alignment.slideLeft) <= 1 && Math.abs(alignment.actionsRight - alignment.slideRight) <= 1, `${width}px 工具栏与幻灯片左右对齐：${JSON.stringify(alignment)}`);
    assert(Math.abs(alignment.siteBrandLeft - alignment.slideLeft) <= 1 && Math.abs(alignment.siteActionsRight - alignment.slideRight) <= 1, `${width}px 全站顶栏与幻灯片左右对齐：${JSON.stringify(alignment)}`);

    if (width === 1920) {
      const wide = await cdp.eval(`(() => { const slide = document.querySelector('#slide-1 .slide').getBoundingClientRect(); return { width: slide.width, left: slide.left, right: slide.right, viewport: innerWidth }; })()`);
      assert(wide.width <= 993 && wide.left >= 300 && wide.right <= wide.viewport - 300, JSON.stringify(wide));
    }
    if (width === 1440) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 720, y: 400, deltaX: 0, deltaY: 900 });
      await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '2 / 10' && document.getElementById('slide-2')?.getAttribute('aria-current') === 'true'`, "真实鼠标滚轮进入下一页");
      await cdp.eval(`document.getElementById('slides-scroll').focus({ preventScroll: true })`);
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Home", code: "Home", windowsVirtualKeyCode: 36 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Home", code: "Home", windowsVirtualKeyCode: 36 });
      await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '1 / 10'`, "滚轮后 Home 返回封面");
    }

    const shotPages = width === 1440 ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [1, 5, 6, 7, 8, 9, 10];
    for (let page = 1; page <= 10; page++) {
      await cdp.waitFor(`document.getElementById('slides-page-status')?.textContent === '${page} / 10' && document.getElementById('slide-${page}')?.getAttribute('aria-current') === 'true' && document.getElementById('slides-progress').getAttribute('aria-valuenow') === '${Math.round((page - 1) / 9 * 100)}'`, `${width}px 第 ${page} 页状态`);
      const geometry = await cdp.eval(`(() => {
        const container = document.querySelector('.slides-scroll');
        const slide = document.querySelector('#slide-${page} .slide');
        const content = slide.querySelector('.slide-content');
        const controls = document.querySelector('[data-slides-controls]').getBoundingClientRect();
        return {
          pageOverflow: container.scrollWidth > container.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1,
          slideOverflow: slide.scrollWidth > slide.clientWidth + 1,
          slideWidth: slide.getBoundingClientRect().width,
          contentClipped: getComputedStyle(content).overflow === 'hidden' || getComputedStyle(slide).overflow === 'hidden',
          controlsFit: controls.left >= 0 && controls.right <= innerWidth && controls.bottom <= innerHeight,
        };
      })()`);
      assert.equal(geometry.pageOverflow, false, `${width}px 第 ${page} 页：${JSON.stringify(geometry)}`);
      assert.equal(geometry.slideOverflow, false, `${width}px 第 ${page} 页：${JSON.stringify(geometry)}`);
      assert(geometry.slideWidth <= width, JSON.stringify(geometry));
      assert.equal(geometry.contentClipped, false, JSON.stringify(geometry));
      assert.equal(geometry.controlsFit, true, JSON.stringify(geometry));

      if (page === 2) {
        assert.equal(await cdp.eval(`document.querySelector('#slide-2 .slide').classList.contains('slide-has-dark-background')`), false);
        assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('#slide-2 .slide-content')).color`), "rgb(24, 26, 31)");
      }
      if (page === 3) assert.equal(await cdp.eval(`document.querySelectorAll('#slide-3 li').length`), 3);
      if (page === 4) assert.equal(await cdp.eval(`!!document.querySelector('#slide-4 .code-block .hljs-keyword')`), true);
      if (page === 5) assert.equal(await cdp.eval(`!!document.querySelector('#slide-5 .tydora-math-block .katex')`), true);
      if (page === 6) assert.equal(await cdp.eval(`document.querySelectorAll('#slide-6 .table-scroll thead th').length`), 3);
      if (page === 7) {
        assert((await cdp.eval(`getComputedStyle(document.querySelector('#slide-7 .slide')).backgroundImage`)).includes("/demo/assets/slide-background.svg"));
        for (const [theme, site, light] of [["auto", "white", true], ["light", "dark", true], ["dark", "white", false], ["auto", "dark", false]]) {
          const contrast = await cdp.eval(`(() => {
            const shell = document.querySelector('.slides-shell');
            const root = document.documentElement;
            const content = document.querySelector('#slide-7 .slide-content');
            const previous = [shell.dataset.slidesTheme, root.dataset.theme];
            shell.dataset.slidesTheme = '${theme}';
            root.dataset.theme = '${site}';
            const result = [getComputedStyle(content).color, getComputedStyle(content.querySelector('h2')).color, getComputedStyle(content).backgroundImage];
            [shell.dataset.slidesTheme, root.dataset.theme] = previous;
            return result;
          })()`);
          const text = light ? "rgb(0, 0, 0)" : "rgb(248, 250, 252)";
          assert.deepEqual(contrast.slice(0, 2), [text, text], theme + "/" + site);
          assert.ok(contrast[2].includes(light ? "rgba(255, 255, 255, 0.88)" : "rgba(15, 23, 42, 0.88)"), contrast[2]);
        }
        assert.equal(await cdp.eval(`fetch('${base}/assets/slide-background.svg').then((response) => response.ok)`), true);
      }
      if (page === 8) assert.equal(await cdp.eval(`document.getElementById('slide-8').innerText.includes('P05-LONG-SLIDE-END')`), true);
      if (page === 9) {
        assert.equal(await cdp.eval(`document.querySelectorAll('#slide-9 h1, #slide-9 h2, #slide-9 h3').length`), 0);
        assert.equal(await cdp.eval(`document.getElementById('slide-9').innerText.includes('无标题页只有正文')`), true);
      }
      if (page === 10) {
        assert.equal(await cdp.eval(`document.querySelector('[data-slides-next]').disabled`), true);
        assert.equal(await cdp.eval(`document.querySelector('#slide-10 .slide').classList.contains('slide-has-dark-background')`), true);
        assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('#slide-10 .slide-content')).color`), "rgb(248, 250, 252)");
      }
      if (shotPages.includes(page)) await cdp.capture(`p05-${width}-slide-${page}`);
      if (page < 10) await cdp.eval(`document.querySelector('[data-slides-next]').click()`);
    }
    console.log(`[PASS] P05 ${width}×${height} 十类内容、AX 名称、ARIA 进度、真实按钮导航与无裁切 / 横向溢出`);
  }
  console.log("[PASS] P05 五视口、Wide Desktop 留白、真实鼠标滚轮、图片背景、无标题页与末页验收");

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
