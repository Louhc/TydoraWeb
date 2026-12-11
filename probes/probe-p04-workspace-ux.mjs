import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "archive", "shots", "p04-2026-12-11");
const BROWSER_PATHS = [
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makePdf() {
  const stream = "BT /F1 18 Tf 72 720 Td (Tydora P04 temporary paper) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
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
    this.apiResponses = [];
    this.saveRequests = [];
    this.onRequestPaused = null;
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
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
      } else if (message.method === "Network.requestWillBeSent" && message.params?.request?.method === "PUT" && message.params.request.url.includes("/api/notes/")) {
        try {
          const payload = JSON.parse(message.params.request.postData || "{}");
          this.saveRequests.push({ url: message.params.request.url, expectedRevision: payload.expectedRevision, pdfHash: typeof payload.md === "string" && payload.md.includes("pdfHash") });
        } catch {}
      } else if (message.method === "Network.responseReceived" && message.params?.response?.url?.includes("/api/")) {
        this.apiResponses.push({ url: message.params.response.url, status: message.params.response.status });
      } else if (message.method === "Fetch.requestPaused") {
        this.onRequestPaused?.(message.params);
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

  async waitFor(check, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
      try {
        last = typeof check === "function" ? await check() : await this.eval(check);
        if (last) return last;
      } catch {
        // React, local API and PDF rendering settle asynchronously.
      }
      await sleep(100);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 1800) })`).catch(() => null);
    throw new Error(`等待超时：${label}; last=${JSON.stringify(last)}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async key(key, code, virtualKey, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-p04-workspace-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(rootDir, { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
const pdfPath = path.join(tmp, "temporary-paper.pdf");
fs.writeFileSync(pdfPath, makePdf());
fs.writeFileSync(path.join(tmp, "not-a-pdf.txt"), "temporary invalid upload");
fs.writeFileSync(path.join(tmp, "pixel.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
fs.writeFileSync(path.join(rootDir, "templates.json"), JSON.stringify({
  templates: [
    { id: "custom-h1", label: "P04 自定义 H1", md: "# 模板展示标题\n\n正文 {{title}}" },
    { id: "custom-plain", label: "P04 自定义正文", md: "正文 {{title}}" },
  ],
  defaultTemplateId: "blank",
  initialized: true,
}));

let server;
let browser;
let cdp;
let browserErrors = "";
let probeError = null;
const results = { generatedAt: new Date().toISOString(), screenshots: [], measurements: {}, interactions: [], errors: [] };

try {
  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: false, basePath: "", siteOrigin: "http://127.0.0.1" });
  const adminToken = fs.readFileSync(path.join(rootDir, "token"), "utf8").trim();
  let base = `http://127.0.0.1:${server.address().port}`;
  let buildId = (await (await fetch(`${base}/api/version`)).json()).buildId;
  const api = async (method, apiPath, body) => {
    const response = await fetch(`${base}${apiPath}`, {
      method,
      headers: { "content-type": "application/json", "x-client-version": buildId, authorization: `Bearer ${adminToken}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    return { status: response.status, data };
  };
  for (const [slug, title, md] of [
    ["welcome", "工作台示例", "# 工作台示例\n\n摘要 searchable-marker\n\n## 第一节\n\n普通文本用于格式。\n\n## 第二节\n\n保存与发布是不同操作。\n"],
    ["notes/deep/old", "嵌套旧文", "# 嵌套旧文\n\n用于目录选择回归。\n"],
    ["format-fixture", "格式回归", "格式样品\n"],
  ]) {
    assert.equal((await api("POST", "/api/notes", { slug, title, md })).status, 201);
  }
  assert.equal((await api("POST", "/api/folders", { dir: "empty" })).status, 200);

  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, ["--headless=new", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--window-size=1440,900", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-component-extensions-with-background-pages", "--disable-sync", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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
  await cdp.send("Network.enable");
  await cdp.send("Fetch.enable", { patterns: [{ url: "*://*/api/notes*" }] });

  let failNextSave = false;
  let failNextCreate = false;
  cdp.onRequestPaused = (request) => {
    const { requestId, request: req } = request;
    if (failNextSave && req.method === "PUT" && /\/api\/notes\/welcome(?:\?|$)/.test(req.url)) {
      failNextSave = false;
      void cdp.send("Fetch.failRequest", { requestId, errorReason: "Failed" });
      return;
    }
    if (failNextCreate && req.method === "POST" && /\/api\/notes(?:\?|$)/.test(req.url)) {
      failNextCreate = false;
      void cdp.send("Fetch.failRequest", { requestId, errorReason: "Failed" });
      return;
    }
    void cdp.send("Fetch.continueRequest", { requestId });
  };

  const viewport = async (width, height = 900) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    await sleep(250);
  };
  const navigate = async (url, ready = "document.readyState === 'complete'") => {
    await cdp.send("Page.navigate", { url: `${base}${url}` });
    await cdp.waitFor(ready, url);
    await sleep(400);
  };
  const shot = async (name) => {
    const result = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    const filename = name.endsWith(".png") ? name : `${name}.png`;
    fs.writeFileSync(path.join(OUT, filename), Buffer.from(result.data, "base64"));
    results.screenshots.push(filename);
  };
  const click = async (selector) => {
    assert.equal(await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`), true, `点击 ${selector}`);
    await sleep(100);
  };
  const clickText = async (selector, text) => {
    assert.equal(await cdp.eval(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.textContent?.trim() === ${JSON.stringify(text)}); if (!el) return false; el.click(); return true; })()`), true, `点击 ${selector} / ${text}`);
    await sleep(100);
  };
  const clickContains = async (selector, text) => {
    assert.equal(await cdp.eval(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.textContent?.includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true; })()`), true, `点击 ${selector} 包含 ${text}`);
    await sleep(100);
  };
  const setInput = async (selector, value) => {
    assert.equal(await cdp.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) return false;
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
      return true;
    })()`), true, `输入 ${selector}`);
    await sleep(80);
  };
  const setSource = async (text) => {
    await cdp.eval(`document.querySelector(".cm-content")?.focus()`);
    await cdp.key("a", "KeyA", 65, 2);
    await cdp.send("Input.insertText", { text });
    await sleep(100);
  };
  const sourceIncludes = async (text) => {
    await cdp.waitFor(`(() => { const content = document.querySelector(".cm-content"); if (!content) return false; const lines = [...content.querySelectorAll(".cm-line")]; return (lines.length ? lines.map((line) => line.textContent).join("\\n") : content.textContent).includes(${JSON.stringify(text)}); })()`, `源码包含 ${text}`);
  };
  const openMore = async () => {
    if (!await cdp.eval(`!!document.querySelector("[data-more-formats]")`)) await click('button[aria-label^="更多格式："]');
    await cdp.waitFor(`!!document.querySelector("[data-more-formats]")`, "更多格式菜单");
  };
  const clickMore = async (label) => {
    await openMore();
    await click(`[data-more-formats] button[aria-label=${JSON.stringify(label)}]`);
  };
  const setFile = async (selector, filePath) => {
    const doc = await cdp.send("DOM.getDocument", { depth: 0 });
    const node = await cdp.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector });
    assert(node.nodeId, `文件输入 ${selector}`);
    await cdp.send("DOM.setFileInputFiles", { nodeId: node.nodeId, files: [filePath] });
    await sleep(120);
  };
  const openCreate = async () => {
    await click('button[title="新建文章"]');
    await cdp.waitFor(`!!document.querySelector("#tydora-new-title")`, "新建文章页");
  };
  const createClick = async () => clickText("button", "创建并开始写作");
  const closeSettings = async () => {
    await click('[role="dialog"][aria-label="工作台设置"] button[aria-label="关闭设置"]');
    await cdp.waitFor(`!document.querySelector('[role="dialog"][aria-label="工作台设置"]')`, "关闭设置");
  };
  const measure = async (name) => {
    results.measurements[name] = await cdp.eval(`(() => {
      const rect = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
      const header = document.querySelector(".workspace-header");
      const toolbar = document.querySelector(".format-toolbar");
      return {
        viewport: { width: innerWidth, height: innerHeight },
        pageOverflow: document.documentElement.scrollWidth > innerWidth + 1,
        header: rect(".workspace-header"),
        headerOverflow: header ? header.scrollWidth > header.clientWidth + 1 : null,
        saveText: document.querySelector("[data-save-status]")?.textContent?.trim() || "",
        toolbar: toolbar ? { ...rect(".format-toolbar"), horizontalScroll: toolbar.scrollWidth > toolbar.clientWidth + 1, directButtons: toolbar.querySelectorAll(":scope > button").length } : null,
        composer: rect("#tydora-new-title"),
        leftOpen: document.querySelector(".side-left")?.classList.contains("translate-x-0") || false,
        rightOpen: document.querySelector(".side-right")?.classList.contains("translate-x-0") || false,
      };
    })()`);
    assert.equal(results.measurements[name].pageOverflow, false, `${name} 页面横向溢出`);
    assert.notEqual(results.measurements[name].headerOverflow, true, `${name} 顶栏横向溢出`);
  };

  await navigate("/edit/?file=welcome");
  if (await cdp.eval(`!!document.querySelector("#tydora-login-token")`)) {
    await setInput("#tydora-login-token", adminToken);
    await clickText("button", "进入写作台");
  }
  await cdp.waitFor(`document.querySelector('[data-save-status="saved"]')?.textContent?.includes("已保存")`, "临时管理员进入工作台");
  await measure("desktop-default");
  await shot("01-desktop-default.png");
  assert.equal(await cdp.eval(`document.querySelector('[data-display-title]')?.textContent`), "工作台示例");
  assert.equal(await cdp.eval(`document.querySelector('[title="源码模式 (Ctrl+/)"]')?.getAttribute("aria-pressed")`), "false");
  assert.equal(await cdp.eval(`document.querySelector('[title="即时渲染 (Ctrl+/)"]')?.getAttribute("aria-pressed")`), "true");
  assert.equal(await cdp.eval(`document.querySelector('[data-tree-path="welcome"]')?.dataset.active`), "1");
  results.interactions.push("桌面顶栏、标题、当前文件和保存成功状态");

  await setInput('input[aria-label="筛选文章"]', "工作台");
  await cdp.waitFor(`document.querySelector('[data-tree-path="welcome"]') && !document.querySelector('[data-tree-path="format-fixture"]')`, "文件树筛选");
  await click('button[aria-label="清空文章筛选"]');
  await click('button[aria-label="排序方式"]');
  await clickText('[role="menuitemradio"]', "名称 Z → A");
  assert.equal(await cdp.eval(`document.querySelector('[data-tree-path="notes"]')?.getBoundingClientRect().top < document.querySelector('[data-tree-path="empty"]')?.getBoundingClientRect().top`), true);
  await click('button[aria-label="排序方式"]');
  await clickText('[role="menuitemradio"]', "名称 A → Z");
  await click('button[aria-label="展开文件夹：empty"]');
  await cdp.waitFor(`document.querySelector(".sidebar-tree-body")?.textContent?.includes("空文件夹")`, "空文件夹提示");
  await click('button[aria-label="收起文件夹：empty"]');
  await cdp.eval(`document.querySelector('[data-tree-path="welcome"]')?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))`);
  await cdp.waitFor(`!!document.querySelector(".tree-context-menu")`, "文章上下文菜单");
  await clickContains('.tree-context-menu [role="menuitem"]', "置顶到博客");
  await cdp.waitFor(async () => (await api("GET", "/api/notes")).data.find((note) => note.slug === "welcome")?.pinned === true, "置顶写回");
  await cdp.eval(`document.querySelector('[data-tree-path="welcome"]')?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))`);
  await clickContains('.tree-context-menu [role="menuitem"]', "取消博客置顶");
  await cdp.waitFor(async () => (await api("GET", "/api/notes")).data.find((note) => note.slug === "welcome")?.pinned === false, "取消置顶写回");
  results.interactions.push("文件树筛选、双向名称排序、空文件夹提示、上下文菜单置顶与取消置顶");

  await click('button[aria-label="切换右侧栏"]');
  await cdp.waitFor(`document.querySelector('#right-tab-toc')?.getAttribute('aria-selected') === 'true'`, "大纲标签");
  await click('[data-toc-heading="5:0"]');
  assert.equal(await cdp.eval(`document.querySelector('[data-toc-heading="5:0"]')?.getAttribute("aria-current")`), "location");
  await cdp.eval(`document.querySelector('#right-tab-toc')?.focus()`);
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await cdp.waitFor(`document.querySelector('#right-tab-meta')?.getAttribute('aria-selected') === 'true'`, "方向键到文档属性");
  assert.equal(await cdp.eval(`document.querySelector('#right-panel-meta')?.textContent?.includes("welcome")`), true);
  await shot("02-document-properties.png");
  await cdp.key("ArrowRight", "ArrowRight", 39);
  await cdp.waitFor(`document.querySelector('#right-tab-search')?.getAttribute('aria-selected') === 'true'`, "方向键到搜索");
  await setInput('input[aria-label="全局搜索"]', "searchable-marker");
  await cdp.waitFor(`document.querySelector('#right-panel-search')?.textContent?.includes("命中 1 篇文章")`, "全局搜索结果");
  await shot("03-global-search.png");
  await clickText('#right-panel-search button', "工作台示例");
  results.interactions.push("右栏标签键盘切换、大纲定位反馈、文档属性和全局搜索");

  await click('button[title="源码模式 (Ctrl+/)"]');
  await cdp.waitFor(`!!document.querySelector(".cm-content")`, "源码模式");
  const originalWelcome = (await api("GET", "/api/notes/welcome")).data;
  await click('button[title="即时渲染 (Ctrl+/)"]');
  await cdp.waitFor(`!!document.querySelector(".tiptap-editor .ProseMirror")`, "即时模式");
  await click('button[title="源码模式 (Ctrl+/)"]');
  await cdp.waitFor(`!!document.querySelector(".cm-content")`, "返回源码模式");
  assert.equal((await api("GET", "/api/notes/welcome")).data.revision, originalWelcome.revision);
  assert.equal((await api("GET", "/api/notes/welcome")).data.md, originalWelcome.md);
  results.interactions.push("即时/源码往返不修改 Markdown 或 Revision");

  await click('[data-sidebar-settings="1"]');
  await click('[role="switch"][aria-label="自动保存"]');
  await closeSettings();
  await setSource(`${originalWelcome.md}\n手动保存-marker`);
  await cdp.waitFor(`document.querySelector('[data-save-status="dirty"]')?.textContent?.includes("未保存")`, "未保存状态");
  await click('[data-save-status="dirty"]');
  await cdp.waitFor(`!!document.querySelector('[data-save-status="saved"]')`, "手动保存成功");
  assert.equal((await api("GET", "/api/notes/welcome")).data.md.includes("手动保存-marker"), true);

  await click('[data-sidebar-settings="1"]');
  await click('[role="switch"][aria-label="自动保存"]');
  await closeSettings();
  failNextSave = true;
  await setSource(`${originalWelcome.md}\n手动保存-marker\n失败重试-marker`);
  await cdp.waitFor(`document.querySelector('[data-save-status="error"]')?.textContent?.includes("保存失败")`, "保存失败状态");
  await shot("04-save-error.png");
  assert.equal((await api("GET", "/api/notes/welcome")).data.md.includes("失败重试-marker"), false);
  await click('[data-save-status="error"]');
  await cdp.waitFor(`!!document.querySelector('[data-save-status="saved"]')`, "失败重试成功");
  assert.equal((await api("GET", "/api/notes/welcome")).data.md.includes("失败重试-marker"), true);
  await setSource(`${originalWelcome.md}\n自动保存-marker`);
  await cdp.waitFor(`!!document.querySelector('[data-save-status="saved"]')`, "自动保存完成");
  await cdp.waitFor(async () => (await api("GET", "/api/notes/welcome")).data.md.includes("自动保存-marker"), "自动保存真实写回");
  results.interactions.push("手动保存、自动保存、失败保留与点击重试均真实写回");

  await navigate("/edit/?file=format-fixture", `!!document.querySelector(".tiptap-editor .ProseMirror") && document.querySelector('[data-display-title]')?.textContent === "格式回归"`);
  await click('button[title="源码模式 (Ctrl+/)"]');
  await cdp.waitFor(`!!document.querySelector(".cm-content")`, "格式夹具源码模式");
  await click('[data-sidebar-settings="1"]');
  await click('[role="switch"][aria-label="自动保存"]');
  await closeSettings();
  const inlineCases = [
    ["加粗 (⌘B)", "**粗体文字**"],
    ["斜体 (⌘I)", "*斜体文字*"],
    ["删除线", "~~删除文字~~"],
    ["行内代码 (⌘E)", "`code`"],
    ["无序列表", "- "],
    ["有序列表", "1. "],
    ["任务列表", "- [ ] "],
    ["引用块", "> "],
    ["代码块", "```ts"],
  ];
  for (const [label, expected] of inlineCases) {
    await setSource("");
    await click(`button[aria-label="${label}"]`);
    await sourceIncludes(expected);
  }
  await setSource("");
  await click('button[aria-label="标题级别"]');
  await clickContains('[role="dialog"] button', "标题 H2");
  await sourceIncludes("## ");

  await setSource("");
  await click('button[aria-label="超链接 (⌘K)"]');
  await setInput('[data-link-text="1"]', "示例链接");
  await setInput('[data-link-href="1"]', "https://example.com");
  await click('[data-link-confirm="1"]');
  await sourceIncludes("[示例链接](https://example.com)");

  await setSource("");
  await clickMore("插入表格");
  await cdp.waitFor(`!!document.querySelector('[data-table-confirm="1"]')`, "表格对话框");
  await click('[data-table-confirm="1"]');
  await sourceIncludes("| 列 1 |");

  await setSource("");
  await clickMore("插入行内公式");
  await setInput(".math-dialog-input", "x^2");
  await clickText('.math-dialog button', "确认");
  await sourceIncludes("$x^2$");
  await setSource("");
  await clickMore("插入块级公式");
  await setInput(".math-dialog-input", "E=mc^2");
  await clickText('.math-dialog button', "确认");
  await sourceIncludes("$$\nE=mc^2\n$$");

  await setSource("文字");
  await setFile('input[type="file"][accept^="image/"]', path.join(tmp, "pixel.png"));
  await sourceIncludes("![pixel](/assets/");
  await setSource("");
  await clickMore("下划线样式");
  await cdp.waitFor(`document.querySelector('.format-popover')?.textContent?.includes("清除下划线")`, "下划线浮层");
  await clickContains('.format-popover button', "波浪下划线");
  await sourceIncludes("{{Wavy|");
  await setSource("");
  await clickMore("文字颜色");
  await click('[data-color-id]');
  await sourceIncludes("{{Color|");
  await setSource("");
  await clickMore("高亮底色");
  await click('[data-hilite-id]');
  await sourceIncludes("{{Hilite|");
  await setSource("");
  await clickMore("插入注音（Ruby）");
  await setInput('[data-ruby-base="1"]', "東京");
  await setInput('[data-ruby-rt="1"]', "とうきょう");
  await click('[data-ruby-confirm="1"]');
  await sourceIncludes("{{Ruby|東京|とうきょう}}");
  await openMore();
  await measure("format-popover-desktop");
  assert.equal(await cdp.eval(`(() => { const r = document.querySelector('.format-popover').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`), true);
  await shot("05-more-formats.png");
  await cdp.key("Escape", "Escape", 27);
  results.interactions.push("常用格式、标题、链接及更多菜单中的表格/图片/公式/下划线/颜色/高亮/Ruby 全部执行");

  await openCreate();
  assert.equal(await cdp.eval(`document.querySelector('[data-blank-template="1"]')?.getAttribute("aria-pressed")`), "true");
  assert.equal(await cdp.eval(`document.querySelector('[data-doc-type="normal"]')?.dataset.active`), "1");
  await setInput("#tydora-new-title", "普通创建");
  assert.equal(await cdp.eval(`document.querySelector("#tydora-new-slug")?.value`), "普通创建");
  await setInput("#tydora-new-slug", "custom-path");
  await setInput("#tydora-new-title", "修改标题不覆盖路径");
  assert.equal(await cdp.eval(`document.querySelector("#tydora-new-slug")?.value`), "custom-path");
  await clickText("button", "恢复跟随标题");
  assert.equal(await cdp.eval(`document.querySelector("#tydora-new-slug")?.value`), "修改标题不覆盖路径");
  await click('[data-manage-templates="1"]');
  await cdp.waitFor(`document.querySelector('[data-settings-tab="templates"]')?.classList.contains("bg-[var(--bg-surface)]")`, "自定义模板管理");
  await closeSettings();
  await click('[data-template-option="custom-h1"]');
  await createClick();
  await cdp.waitFor(`document.querySelector('[data-display-title]')?.textContent === "模板展示标题"`, "普通文章创建后进入编辑器");
  assert.equal((await api("GET", "/api/notes/修改标题不覆盖路径")).data.md.includes("正文 修改标题不覆盖路径"), true);
  results.interactions.push("空白默认、slug 联动与手动保护、自定义模板和管理入口、创建后进入编辑");

  await openCreate();
  await setInput("#tydora-new-title", "创建失败回归");
  failNextCreate = true;
  await createClick();
  await cdp.waitFor(`document.querySelector('[data-create-error="1"]')?.textContent?.includes("创建失败")`, "创建失败内联反馈");
  assert.equal(await cdp.eval(`document.querySelector("#tydora-new-title")?.value`), "创建失败回归");
  await createClick();
  await cdp.waitFor(`document.querySelector('[data-display-title]')?.textContent === "创建失败回归"`, "创建失败重试");
  results.interactions.push("创建请求失败保留输入并可重试");

  await openCreate();
  await setInput('select[aria-label="浏览子目录"]', "notes");
  await setInput('select[aria-label="浏览子目录"]', "notes/deep");
  await setInput("#tydora-new-title", "嵌套目录文章");
  assert.equal(await cdp.eval(`document.querySelector("[data-slug-dir]")?.dataset.slugDir`), "notes/deep");
  await clickContains("button", "返回");
  await openCreate();
  await click('button[aria-label="新建目录"]');
  await setInput('input[aria-label="新目录路径"]', "custom/nested");
  await cdp.key("Enter", "Enter", 13);
  await setInput("#tydora-new-title", "自定义目录文章");
  await createClick();
  await cdp.waitFor(`document.querySelector('[data-display-title]')?.textContent === "自定义目录文章"`, "自定义目录创建");
  assert.equal((await api("GET", "/api/notes/custom/nested/自定义目录文章")).status, 200);
  results.interactions.push("已有嵌套目录选择不重复路径，自定义多层目录创建成功");

  await openCreate();
  await setInput("#tydora-new-title", "P04 临时论文");
  await click('[data-doc-type="paper"]');
  await setFile('[data-pdf-input="1"]', path.join(tmp, "not-a-pdf.txt"));
  await cdp.waitFor(`document.querySelector('[data-pdf-error="1"]')?.textContent?.includes("PDF")`, "非法 PDF 反馈");
  await setFile('[data-pdf-input="1"]', pdfPath);
  await cdp.waitFor(`document.querySelector('[data-pdf-selected="1"]')?.textContent?.includes("temporary-paper.pdf")`, "PDF 已选择");
  await shot("06-paper-composer.png");
  await createClick();
  await cdp.waitFor(`!!document.querySelector(".paper-splitter")`, "创建后进入论文工作区", 25000);
  await cdp.waitFor(async () => (await api("GET", "/api/notes/P04 临时论文")).data.md.includes("/assets/papers/"), "论文 PDF 元数据写回", 25000);
  const paper = (await api("GET", "/api/notes/P04 临时论文")).data;
  assert.match(paper.md, /pdfHash/);
  assert.match(paper.md, /temporary-paper|\/assets\/papers\//);
  results.paperSaveRequests = cdp.saveRequests.filter((entry) => entry.url.includes("P04"));
  results.interactions.push("论文类型、非法/有效 PDF、上传关联与论文工作区切换");

  await navigate("/edit/?file=修改标题不覆盖路径", `document.querySelector('[data-display-title]')?.textContent === "模板展示标题"`);
  const frontendUrl = await cdp.eval(`document.querySelector("[data-frontend-url]")?.dataset.frontendUrl`);
  assert.equal(frontendUrl, "/");
  await click(".workspace-publish-button");
  await cdp.waitFor(`decodeURIComponent(location.pathname).endsWith("/修改标题不覆盖路径.html") && document.querySelector("h1")?.textContent === "模板展示标题"`, "正式发布与公开文章", 25000);
  await navigate("/edit/?file=修改标题不覆盖路径", `document.querySelector('[data-display-title]')?.textContent === "模板展示标题"`);
  assert(decodeURIComponent(await cdp.eval(`document.querySelector("[data-frontend-url]")?.dataset.frontendUrl`)).endsWith("/修改标题不覆盖路径.html"));
  await click('button[aria-label="预览已发布文章"]');
  await cdp.waitFor(`decodeURIComponent(location.pathname).endsWith("/修改标题不覆盖路径.html")`, "预览已发布文章");
  results.interactions.push("预览与正式发布入口分别打开真实公开文章");

  await navigate("/edit/?file=welcome", `document.querySelector('[data-display-title]')?.textContent === "工作台示例"`);
  await click('[data-sidebar-settings="1"]');
  await click('[data-settings-tab="theme"]');
  await click('[data-settings-theme="white"]');
  await closeSettings();
  await openCreate();
  for (const width of [390, 320, 768, 1280, 1440]) {
    await viewport(width, width < 768 ? 844 : 900);
    await measure(`composer-${width}`);
    assert.equal(await cdp.eval(`document.querySelector("#tydora-new-title").getBoundingClientRect().width > 200`), true);
  }
  await viewport(390, 844);
  await shot("07-composer-mobile-light.png");
  await clickContains("button", "返回");
  await viewport(390, 844);
  await measure("editor-390-light");
  await shot("08-editor-mobile-light.png");
  assert.equal(await cdp.eval(`document.querySelector('[data-save-status]')?.textContent?.trim().length > 0`), true);
  assert.equal(await cdp.eval(`document.querySelector(".format-toolbar").scrollWidth <= document.querySelector(".format-toolbar").clientWidth + 1`), true);
  await click('button[aria-label="切换左侧文章栏"]');
  await cdp.waitFor(`document.querySelector(".side-left")?.classList.contains("translate-x-0")`, "移动文件树打开");
  assert.equal(await cdp.eval(`document.querySelector(".side-right")?.classList.contains("translate-x-0") || false`), false);
  await measure("mobile-tree-390");
  assert.equal(await cdp.eval(`document.querySelector('[data-mobile-note-more="welcome"]')?.getBoundingClientRect().width >= 44`), true);
  await shot("09-mobile-tree.png");
  await click('[data-mobile-folder-more="notes"]');
  await cdp.waitFor(`!!document.querySelector(".tree-context-menu")`, "文件夹更多菜单");
  await shot("10-mobile-folder-menu.png");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector(".tree-context-menu")`, "关闭文件夹菜单");
  await cdp.key("Escape", "Escape", 27);
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector(".side-left")?.classList.contains("translate-x-0")`, "Escape 清除树选区后关闭文件树");
  await click('button[aria-label="切换右侧栏"]');
  await cdp.waitFor(`document.querySelector(".side-right")?.classList.contains("translate-x-0")`, "移动右栏打开");
  assert.equal(await cdp.eval(`document.querySelector(".side-left")?.classList.contains("translate-x-0") || false`), false);
  assert.equal(await cdp.eval(`document.querySelector('button[aria-label="关闭右侧栏"]')?.getBoundingClientRect().width >= 44`), true);
  await shot("11-mobile-right-drawer.png");
  await click('button[aria-label="关闭右侧栏"]');
  await openMore();
  await measure("mobile-more-390");
  assert.equal(await cdp.eval(`(() => { const r = document.querySelector('.format-popover').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`), true);
  await shot("12-mobile-more-formats.png");
  await cdp.key("Escape", "Escape", 27);
  await viewport(320, 740);
  await measure("editor-320-light");
  await shot("13-editor-320-light.png");
  await viewport(390, 844);
  await click('[data-sidebar-settings="1"]');
  await click('[data-settings-tab="theme"]');
  await click('[data-settings-theme="dark"]');
  await closeSettings();
  await shot("14-editor-mobile-dark.png");
  results.interactions.push("320–1440px 新建页、390/320px 编辑器、互斥抽屉、触控目标、更多浮层和深浅主题");

  await new Promise((resolve) => server.close(resolve));
  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: true, basePath: "/demo", siteOrigin: "http://127.0.0.1" });
  base = `http://127.0.0.1:${server.address().port}`;
  buildId = (await (await fetch(`${base}/demo/api/version`)).json()).buildId;
  await viewport(1280, 900);
  await navigate("/demo/edit/?file=welcome", `document.querySelector('[data-display-title]')?.textContent === "工作台示例"`);
  assert.equal(await cdp.eval(`document.querySelector('[data-save-status]')?.textContent?.includes("已保存")`), true);
  await openCreate();
  assert.equal(await cdp.eval(`document.querySelector('[data-blank-template="1"]')?.getAttribute("aria-pressed")`), "true");
  assert.equal(await cdp.eval(`document.querySelector('[data-doc-type="normal"]')?.dataset.active`), "1");
  results.interactions.push("同一临时数据下 Prod 根路径与 Demo /demo 路径工作台行为一致");

  assert.equal(cdp.apiResponses.some((entry) => entry.status === 409), false, "工作台流程不应产生 Revision 冲突");
  assert.deepEqual(cdp.errors, []);
  results.errors = cdp.errors;
  console.log(`PASS P04 workspace UX: ${results.screenshots.length} screenshots, ${Object.keys(results.measurements).length} measurements, ${results.interactions.length} interaction groups`);
} catch (error) {
  probeError = error;
  results.errors.push(String(error?.stack || error));
  console.error(error);
  console.error("Recent API responses:", cdp?.apiResponses?.slice(-20) ?? []);
  console.error("Save requests:", cdp?.saveRequests ?? []);
  process.exitCode = 1;
} finally {
  results.errors.push(...(cdp?.errors ?? []));
  fs.writeFileSync(path.join(OUT, "verification-results.json"), JSON.stringify(results, null, 2));
  if (cdp) await cdp.send("Browser.close").catch(() => {});
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise((resolve) => browser.once("exit", resolve)), sleep(3000).then(() => browser.kill())]);
  }
  cdp?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await sleep(200);
  fs.rmSync(tmp, { recursive: true, force: true });
}
