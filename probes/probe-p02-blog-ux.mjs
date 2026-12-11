import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "archive", "shots", "p02-2026-12-11");
const BROWSER_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

  async waitFor(expression, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch {}
      await sleep(100);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 1200) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async key(key, code, virtualKey, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey, text: key === "Enter" ? "\r" : undefined, modifiers });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-p02-blog-ux-"));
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
  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: true, siteOrigin: "http://127.0.0.1", buildId: "dev" });
  const base = `http://127.0.0.1:${server.address().port}`;
  await server._services.ssg.rebuildAll();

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
  await cdp.send("Browser.grantPermissions", { origin: base, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });

  const viewport = async (width, height = 900, mobile = width < 600) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await sleep(180);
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
  const clickSelector = async (selector) => {
    await cdp.eval(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await sleep(150);
    const point = await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const r = el.getBoundingClientRect(); const x = r.x + r.width / 2; const y = r.y + r.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, hit: hit ? hit.outerHTML.slice(0, 240) : null, matches: !!(hit && hit.closest(${JSON.stringify(selector)}) === el) }; })()`);
    assert.equal(point.matches, true, `点击目标未命中 ${selector}: ${JSON.stringify(point)}`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
  };
  const setTheme = async (theme) => {
    await cdp.eval(`localStorage.setItem('blog-theme', ${JSON.stringify(theme)})`);
    await cdp.send("Page.reload");
    await cdp.waitFor("document.readyState === 'complete' && !!document.querySelector('.site-header')", `主题 ${theme}`);
    await sleep(300);
  };
  const measure = async (name) => {
    const value = await cdp.eval(`(() => {
      const rect = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
      return {
        path: location.pathname,
        viewport: { width: innerWidth, height: innerHeight },
        documentWidth: document.documentElement.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
        header: rect('.site-header-inner'),
        brand: rect('.site-brand'),
        brandText: rect('.site-brand span:last-child'),
        actions: rect('.site-header-actions'),
        nav: rect('.site-nav'),
        navLinks: Array.from(document.querySelectorAll('.site-nav a')).map((el) => { const r = el.getBoundingClientRect(); return { text: el.textContent, width: Math.round(r.width), height: Math.round(r.height), current: el.getAttribute('aria-current') }; }),
        prose: rect('.prose'),
        toc: rect('.article-toc'),
        mobileToc: document.querySelector('.mobile-toc') ? getComputedStyle(document.querySelector('.mobile-toc')).display : null,
        postTitle: rect('.post-item-title'),
        tagCount: document.querySelectorAll('.post-tag-chip').length,
        code: Array.from(document.querySelectorAll('.code-block pre')).map((el) => ({ client: el.clientWidth, scroll: el.scrollWidth })),
        tables: Array.from(document.querySelectorAll('.table-scroll')).map((el) => ({ client: el.clientWidth, scroll: el.scrollWidth, tabindex: el.tabIndex })),
        math: document.querySelectorAll('.katex').length,
        images: Array.from(document.querySelectorAll('.prose img')).map((el) => ({ complete: el.complete, width: el.naturalWidth })),
      };
    })()`);
    results.measurements[name] = value;
    assert.equal(value.horizontalOverflow, false, `${name} 横向溢出：${JSON.stringify(value)}`);
    if (value.viewport.width <= 640) {
      assert.ok(value.nav.y >= value.brand.bottom - 1, `${name} 导航未独立成行`);
      assert.ok(value.brandText.height < 30, `${name} 品牌换行`);
      assert.ok(value.navLinks.every((link) => link.height >= 44 && link.width >= 44), `${name} 导航触控目标不足`);
      assert.ok(value.brand.right <= value.actions.x + 1, `${name} 品牌与操作区重叠`);
    }
    return value;
  };
  const createPost = async (slug, title, md, pinned = false) => {
    const created = await fetch(`${base}/api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug, title, md }) });
    assert.equal(created.status, 201, await created.text());
    const published = await fetch(`${base}/api/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug }) });
    assert.equal(published.status, 200, await published.text());
    if (pinned) {
      const pin = await fetch(`${base}/api/notes/pin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug, pinned: true }) });
      assert.equal(pin.status, 200, await pin.text());
    }
  };

  await viewport(390, 844);
  await navigate("/", "document.querySelector('.empty-state')");
  await shot("00-home-empty-mobile");
  results.interactions.emptyHome = await cdp.eval(`document.querySelector('.empty-state').innerText`);

  const articleBody = `这是一篇用于公开博客体验验证的文章摘要，介绍导航、阅读和搜索之间的关系。

## 信息层级

**清晰的层级**应当帮助读者快速定位内容，而不是依赖装饰。这里是一段较长的中文正文，用于观察正文栏宽、行高、段落间距以及中英文混排时的实际效果。TydoraWeb renders Markdown with a consistent reading rhythm.

### 小节与目录

目录需要清楚地指出当前章节，并且在移动端容易展开和收起。

> 引用应当与正文有区别，但不应抢夺注意力。

![站点图标](/static/favicon-32x32.png)

## 复杂内容

\`inline code\` 与代码块都需要在窄屏下保持页面宽度稳定。

\`\`\`ts
const aVeryLongIdentifierForOverflowChecking = "long code should scroll inside its own container rather than widening the whole article";
console.log(aVeryLongIdentifierForOverflowChecking);
\`\`\`

| 维度 | 当前表现 | 后续建议 | 额外列一 | 额外列二 | 额外列三 |
| --- | --- | --- | --- | --- | --- |
| 阅读 | 正文、目录与进度 | 检查不同视口 | 较宽表格内容 | 较宽表格内容 | 较宽表格内容 |
| 交互 | 搜索、筛选与复制 | 保留键盘能力 | 较宽表格内容 | 较宽表格内容 | 较宽表格内容 |

$$E = mc^2$$

## 文末导航

上一篇与下一篇入口需要在长标题下保持稳定。

${Array.from({ length: 8 }, (_, index) => `第 ${index + 1} 个补充段落，用于阅读进度和目录当前章节的真实滚动验证。`).join("\n\n")}
`;
  await createPost("ux-reading", "旧元数据标题", `---\ntags: [UX, 设计, 技术]\n---\n\n# 正文 H1 标题：从阅读到写作\n\n${articleBody}`);
  await createPost("notes/long-pinned", "一篇非常长的置顶文章标题，用于验证标题在窄屏下自然换行且不会挤压日期与元数据", "---\ntags: [UX, 设计, 技术, 密码学, 语言, 读书笔记]\n---\n", true);
  await createPost("notes/architecture", "静态站点与动态应用的架构边界", "---\ntags: [架构, 技术]\n---\n\n静态生成与 React Islands 如何协作，是本篇摘要关注的主题。\n\n## 发布边界\n\n保存草稿与正式发布是两个不同操作。\n");
  await createPost("notes/short", "无摘要短文章", "---\ntags: [UX]\n---\n");
  const rebuilt = await fetch(`${base}/api/rebuild`, { method: "POST" });
  assert.equal(rebuilt.status, 200, await rebuilt.text());

  await viewport(1440);
  await navigate("/", "document.querySelectorAll('.post-item').length === 4");
  await setTheme("white");
  for (const width of [320, 360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
    await viewport(width, width < 600 ? 844 : 900);
    await navigate("/", "document.querySelectorAll('.post-item').length === 4");
    await measure(`home-${width}`);
    if (width === 320) await shot("01-home-mobile-320-light");
    if (width === 390) await shot("02-home-mobile-390-light");
    if (width === 768) await shot("03-home-tablet-768-light");
    if (width === 1440) await shot("04-home-desktop-light");
  }
  await viewport(1440);
  await setTheme("black-yellow");
  await shot("05-home-desktop-dark");
  results.interactions.titleConsistency = await cdp.eval(`(() => {
    const index = JSON.parse(document.getElementById('blog-index').textContent);
    const post = index.find((item) => item.slug === 'ux-reading');
    return { home: Array.from(document.querySelectorAll('.post-item-link')).find((a) => a.href.endsWith('/ux-reading.html')).textContent, search: post.title, metadataTitle: post.metadataTitle };
  })()`);
  assert.equal(results.interactions.titleConsistency.home, "正文 H1 标题：从阅读到写作");
  assert.equal(results.interactions.titleConsistency.search, results.interactions.titleConsistency.home);

  await setTheme("white");
  await cdp.eval(`document.querySelector('[data-filter-tag="UX"]').click()`);
  results.interactions.cardTag = await cdp.eval(`({ path: location.pathname, tag: new URLSearchParams(location.search).get('tag'), count: document.querySelectorAll('.post-item:not([hidden])').length, active: document.querySelector('.tag-pill.active').textContent, pressed: document.querySelector('.tag-pill.active').getAttribute('aria-pressed') })`);
  assert.equal(results.interactions.cardTag.path, "/");
  assert.equal(results.interactions.cardTag.tag, "UX");
  assert.equal(results.interactions.cardTag.pressed, "true");
  await navigate("/?tag=not-a-tag", "!document.getElementById('filter-empty').hidden");
  results.interactions.tagEmpty = await cdp.eval(`document.getElementById('filter-empty').innerText`);
  await shot("06-home-filter-empty");
  await cdp.eval(`document.querySelector('[data-clear-filter]').click()`);
  results.interactions.clearFilter = await cdp.eval(`({ visible: document.querySelectorAll('.post-item:not([hidden])').length, emptyHidden: document.getElementById('filter-empty').hidden, focus: document.activeElement.textContent })`);
  assert.equal(results.interactions.clearFilter.visible, 4);
  assert.equal(results.interactions.clearFilter.focus, "全部文章");

  await cdp.eval(`document.querySelector('[data-open-search]').focus(); document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor("!document.getElementById('search-overlay').hidden && document.activeElement.id === 'search-input'", "搜索自动聚焦");
  results.interactions.searchOpen = await cdp.eval(`({ active: document.activeElement.id, results: document.querySelectorAll('.search-item').length, expanded: document.getElementById('search-input').getAttribute('aria-expanded'), selected: document.querySelectorAll('.search-item[aria-selected="true"]').length })`);
  await shot("07-search-desktop-light");
  await cdp.key("Tab", "Tab", 9, 8);
  results.interactions.searchShiftTab = await cdp.eval(`({ active: document.activeElement.className, inside: document.getElementById('search-overlay').contains(document.activeElement), last: document.activeElement === document.querySelector('.search-item:last-child') })`);
  assert.equal(results.interactions.searchShiftTab.inside, true);
  assert.equal(results.interactions.searchShiftTab.last, true);
  await cdp.key("Tab", "Tab", 9);
  assert.equal(await cdp.eval(`document.activeElement.id`), "search-input");
  await cdp.key("Tab", "Tab", 9);
  await cdp.key("Enter", "Enter", 13);
  await cdp.waitFor("document.getElementById('search-overlay').hidden", "关闭按钮 Enter");
  results.interactions.searchCloseEnter = await cdp.eval(`({ path: location.pathname, focus: document.activeElement.getAttribute('data-open-search') !== null })`);
  assert.equal(results.interactions.searchCloseEnter.path, "/");

  await cdp.eval(`document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor("document.activeElement.id === 'search-input'", "搜索方向键");
  await cdp.key("ArrowDown", "ArrowDown", 40);
  results.interactions.searchArrow = await cdp.eval(`({ activeDescendant: document.getElementById('search-input').getAttribute('aria-activedescendant'), selected: document.querySelector('.search-item.selected').id, href: document.querySelector('.search-item.selected').href })`);
  assert.equal(results.interactions.searchArrow.activeDescendant, "search-result-1");
  await cdp.key("Enter", "Enter", 13);
  await cdp.waitFor("location.pathname.endsWith('.html') && !!document.querySelector('.article-title')", "Enter 打开搜索结果");
  results.interactions.searchEnter = await cdp.eval(`({ path: location.pathname, title: document.querySelector('.article-title').textContent })`);
  assert.equal(results.interactions.searchEnter.path, new URL(results.interactions.searchArrow.href).pathname);
  await navigate("/", "document.querySelectorAll('.post-item').length === 4");
  await cdp.eval(`document.querySelector('[data-open-search]').focus(); document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor("document.activeElement.id === 'search-input'", "结果焦点恢复");
  await cdp.key("Tab", "Tab", 9, 8);
  await cdp.key("Escape", "Escape", 27);
  results.interactions.searchEscape = await cdp.eval(`({ hidden: document.getElementById('search-overlay').hidden, focusRestored: document.activeElement.hasAttribute('data-open-search'), expanded: document.querySelector('[data-open-search]').getAttribute('aria-expanded') })`);
  assert.equal(results.interactions.searchEscape.focusRestored, true);
  await cdp.eval(`document.querySelector('[data-open-search]').click()`);
  await cdp.waitFor("document.activeElement.id === 'search-input'", "搜索无结果");
  await cdp.eval(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(document.getElementById('search-input'), '不存在的文章'); document.getElementById('search-input').dispatchEvent(new Event('input', { bubbles: true }))`);
  results.interactions.searchEmpty = await cdp.eval(`({ text: document.querySelector('.search-empty').innerText, items: document.querySelectorAll('.search-item').length, activeDescendant: document.getElementById('search-input').hasAttribute('aria-activedescendant') })`);
  await shot("08-search-empty");
  await cdp.key("Escape", "Escape", 27);
  await cdp.eval(`document.querySelector('.site-brand').focus()`);
  await cdp.key("k", "KeyK", 75, 2);
  await cdp.waitFor("document.activeElement.id === 'search-input'", "Ctrl+K 打开");
  await cdp.key("k", "KeyK", 75, 2);
  results.interactions.searchShortcut = await cdp.eval(`({ hidden: document.getElementById('search-overlay').hidden, focus: document.activeElement.className })`);
  assert.equal(results.interactions.searchShortcut.focus, "site-brand");

  await viewport(390, 844);
  await clickSelector("[data-open-search]");
  await cdp.waitFor("document.activeElement.id === 'search-input'", "移动搜索");
  await shot("09-search-mobile-390-light");
  await viewport(390, 500);
  results.interactions.searchSmallViewport = await cdp.eval(`(() => { const overlay = document.getElementById('search-overlay').getBoundingClientRect(); const modal = document.querySelector('.search-modal').getBoundingClientRect(); return { viewport: innerHeight, overlayHeight: overlay.height, modalBottom: modal.bottom, inputVisible: document.getElementById('search-input').getBoundingClientRect().bottom <= innerHeight }; })()`);
  assert.ok(results.interactions.searchSmallViewport.modalBottom <= 500);
  assert.equal(results.interactions.searchSmallViewport.inputVisible, true);
  await shot("10-search-mobile-small-viewport");
  await cdp.key("Escape", "Escape", 27);

  for (const width of [320, 390, 768, 1280, 1920]) {
    await viewport(width, width < 600 ? 844 : 900);
    await navigate("/ux-reading.html", "document.querySelector('.article-shell') && document.querySelectorAll('.katex').length > 0 && !!document.querySelector('.prose img')");
    results.interactions[`image-${width}`] = await cdp.eval(`(async () => {
      const source = document.querySelector('.prose img').currentSrc || document.querySelector('.prose img').src;
      return await Promise.race([
        new Promise((resolve, reject) => { const probe = new Image(); probe.onload = () => resolve({ src: source, width: probe.naturalWidth }); probe.onerror = () => reject(new Error('图片加载失败：' + source)); probe.src = source; }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('图片加载超时：' + source)), 5000)),
      ]);
    })()`);
    assert.ok(results.interactions[`image-${width}`].width > 0);
    const value = await measure(`article-${width}`);
    assert.ok(value.math > 0);
    assert.ok(value.code.every((code) => code.scroll >= code.client));
    assert.ok(value.tables.every((table) => table.scroll >= table.client && table.tabindex === 0));
    if (width === 390) {
      assert.equal(value.mobileToc, "block");
      assert.ok(value.tables.some((table) => table.scroll > table.client));
      await shot("11-article-mobile-390-light");
    }
    if (width === 768) await shot("12-article-tablet-768-light");
    if (width === 1280) await shot("13-article-desktop-light");
  }
  results.interactions.articleTitle = await cdp.eval(`({ title: document.title, h1: document.querySelector('.article-title').textContent })`);
  assert.equal(results.interactions.articleTitle.title, "正文 H1 标题：从阅读到写作 · LOUHC's BLOG");
  assert.equal(results.interactions.articleTitle.h1, "正文 H1 标题：从阅读到写作");
  await cdp.eval(`document.querySelector('.article-toc .toc-link[data-toc="toc-1"]').click()`);
  await sleep(600);
  results.interactions.toc = await cdp.eval(`({ hash: location.hash, active: document.querySelector('.article-toc .toc-link.active').getAttribute('data-toc'), current: document.querySelector('.article-toc .toc-link.active').getAttribute('aria-current') })`);
  assert.equal(results.interactions.toc.current, "location");
  await clickSelector(".code-block-copy");
  await cdp.waitFor("['已复制', '复制失败'].includes(document.querySelector('.code-block-copy').textContent)", "代码复制反馈");
  results.interactions.codeCopy = await cdp.eval(`({ text: document.querySelector('.code-block-copy').textContent, mode: 'real Clipboard with fallback' })`);
  await cdp.eval(`window.scrollTo(0, document.documentElement.scrollHeight)`);
  await sleep(500);
  results.interactions.readingProgress = await cdp.eval(`document.getElementById('reading-progress-bar').style.width`);
  assert.notEqual(results.interactions.readingProgress, "0.00%");
  await shot("14-article-desktop-bottom-light");
  await setTheme("black-yellow");
  await shot("15-article-desktop-dark");
  await setTheme("white");
  await viewport(390, 844);
  await cdp.eval(`document.querySelector('.mobile-toc').open = true`);
  await sleep(200);
  await clickSelector(".mobile-toc .toc-link[data-toc='toc-1']");
  await sleep(500);
  await sleep(1500);
  results.interactions.mobileToc = await cdp.eval(`({ open: document.querySelector('.mobile-toc').open, hash: location.hash, active: document.querySelector('.mobile-toc .toc-link.active')?.getAttribute('data-toc'), scrollY, headings: Array.from(document.querySelectorAll('.prose h2, .prose h3')).map((el) => ({ id: el.id, top: Math.round(el.getBoundingClientRect().top) })) })`);
  assert.equal(results.interactions.mobileToc.open, false);
  assert.equal(results.interactions.mobileToc.active, "toc-1", JSON.stringify(results.interactions.mobileToc));

  await viewport(1440);
  await navigate("/archive.html", "document.querySelector('.archive-timeline')");
  await measure("archive-desktop");
  results.interactions.archiveNav = await cdp.eval(`document.querySelector('.site-nav a.active').getAttribute('aria-current')`);
  await shot("16-archive-desktop-light");
  await viewport(390, 844);
  await measure("archive-mobile");
  await shot("17-archive-mobile-light");
  await viewport(1440);
  await navigate("/about.html", "document.querySelector('.about-grid')");
  await measure("about-desktop");
  await shot("18-about-desktop-light");
  await viewport(390, 844);
  await measure("about-mobile");
  await shot("19-about-mobile-light");

  const missing = await fetch(`${base}/missing/article.html`);
  assert.equal(missing.status, 404);
  await viewport(390, 844);
  await navigate("/missing/article.html", "document.querySelector('.error-page')");
  await measure("not-found-mobile");
  results.interactions.notFound = await cdp.eval(`({ title: document.title, text: document.querySelector('.error-page').innerText, home: document.querySelector('.error-action-primary').href })`);
  await shot("20-not-found-mobile");
  await cdp.eval(`document.querySelector('.error-action-primary').click()`);
  await cdp.waitFor("location.pathname === '/' && document.querySelectorAll('.post-item').length === 4", "404 返回首页");

  results.browserErrors = cdp.errors;
  assert.deepEqual(cdp.errors, [], "浏览器运行时不应有异常");
  console.log(`P02 screenshots: ${results.screenshots.length}`);
  console.log(`P02 home measurements: ${Object.keys(results.measurements).filter((key) => key.startsWith("home-")).length}`);
  console.log(`P02 article measurements: ${Object.keys(results.measurements).filter((key) => key.startsWith("article-")).length}`);
  console.log(`Browser exceptions: ${cdp.errors.length}`);
  console.log(`Output: ${OUT}`);
} catch (error) {
  probeError = error;
  results.error = String(error?.stack || error);
} finally {
  results.browserErrors = cdp?.errors || results.browserErrors || [];
  fs.writeFileSync(path.join(OUT, "verification-results.json"), JSON.stringify(results, null, 2));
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
