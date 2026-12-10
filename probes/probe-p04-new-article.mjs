import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];
const browserExe = BROWSER_CANDIDATES.find((candidate) => existsSync(candidate));
assert.ok(browserExe, "Chrome/Edge executable not found");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve).once("error", reject));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // Retry until the browser is ready.
    }
    await sleep(150);
  }
  throw new Error(`等待 ${url} 超时`);
}

async function waitFor(check, description, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    try {
      lastValue = await check();
      if (lastValue) return lastValue;
    } catch {
      // Retry while React, autosave and SSG settle.
    }
    await sleep(120);
  }
  throw new Error(`等待超时：${description}；最后值=${JSON.stringify(lastValue)}`);
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.savePayloads = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
        else resolve(message.result);
      } else if (message.method === "Runtime.exceptionThrown") {
        this.errors.push(
          message.params?.exceptionDetails?.exception?.description ||
            message.params?.exceptionDetails?.text ||
            JSON.stringify(message.params),
        );
      } else if (message.method === "Network.requestWillBeSent") {
        const request = message.params?.request;
        if (request?.method === "PUT" && /\/api\/notes\//.test(request.url) && request.postData) {
          try {
            this.savePayloads.push(JSON.parse(request.postData));
          } catch {
            // Invalid JSON is rejected by the API tests.
          }
        }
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
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // Already closed.
    }
  }
}

async function openPage(cdpBase, url) {
  const target = await (await fetch(`${cdpBase}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Network.enable");
  return { cdp, targetId: target.id };
}

async function setInput(cdp, selector, value) {
  assert.equal(await cdp.eval(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`), true, `输入框 ${selector}`);
}

async function selectAllAndInsert(cdp, selector, text) {
  await cdp.eval(`document.querySelector(${JSON.stringify(selector)})?.focus()`);
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65,
  });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65,
  });
  await cdp.send("Input.insertText", { text });
}

async function previewState(cdp) {
  return cdp.eval(`({
    displayTitle: document.querySelector("[data-preview-display-title]")?.textContent || "",
    source: document.querySelector("[data-title-preview]")?.dataset.titleSource || "",
    hint: document.body.innerText.includes("正文第一个一级标题（H1）优先作为博客展示标题"),
  })`);
}

async function expectPreview(cdp, displayTitle, source) {
  await waitFor(async () => {
    const state = await previewState(cdp);
    return state.displayTitle === displayTitle && state.source === source;
  }, `新建预览 ${displayTitle} / ${source}`);
  assert.equal((await previewState(cdp)).hint, true);
}

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-p04-browser-"));
const rootDir = path.join(tmpRoot, "blog");
const staticDir = path.join(tmpRoot, "static");
const profileDir = path.join(tmpRoot, "browser-profile");
const cdpPort = await freePort();
const cdpBase = `http://127.0.0.1:${cdpPort}`;
let server;
let browser;
let page;

try {
  await mkdir(rootDir, { recursive: true });
  await writeFile(path.join(rootDir, "templates.json"), JSON.stringify({
    templates: [
      { id: "p04-h1", label: "P04 H1 模板", md: "# 模板展示标题\n\n正文 {{title}}" },
      { id: "p04-plain", label: "P04 无 H1 模板", md: "正文 {{title}}" },
    ],
    defaultTemplateId: "blank",
    initialized: true,
  }));
  server = await startBlogServer({
    rootDir,
    staticDir,
    assetsDir: path.join(staticDir, "assets"),
    port: 0,
    noAuth: true,
    basePath: "",
    siteOrigin: "https://blog.example.test",
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const buildId = (await (await fetch(`${origin}/api/version`)).json()).buildId;
  async function api(method, apiPath, body) {
    const response = await fetch(`${origin}${apiPath}`, {
      method,
      headers: { "content-type": "application/json", "x-client-version": buildId },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }

  browser = spawn(browserExe, [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "about:blank",
  ], { stdio: "ignore" });
  await waitForHttp(`${cdpBase}/json/list`);
  page = await openPage(cdpBase, `${origin}/edit/`);
  const cdp = page.cdp;
  await waitFor(() => cdp.eval(`!!document.querySelector('button[title="新建文章"]')`), "新建文章入口");
  await cdp.eval(`document.querySelector('button[title="新建文章"]').click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector('input[aria-label="备用标题（新建文章）"]')`), "新建文章页");
  await expectPreview(cdp, "未命名文章", "fallback");

  await setInput(cdp, 'input[aria-label="备用标题（新建文章）"]', "P04 备用标题");
  await cdp.eval(`document.querySelector('[data-template-option="p04-h1"]').click()`);
  await expectPreview(cdp, "模板展示标题", "h1");
  await cdp.eval(`document.querySelector('[data-template-option="p04-plain"]').click()`);
  await expectPreview(cdp, "P04 备用标题", "metadata");
  await setInput(cdp, 'input[aria-label="备用标题（新建文章）"]', "P04 另一个备用标题");
  await expectPreview(cdp, "P04 另一个备用标题", "metadata");
  await setInput(cdp, "#tydora-new-slug", "p04-created");
  await setInput(cdp, 'input[aria-label="备用标题（新建文章）"]', "");
  await expectPreview(cdp, "p04-created", "slug");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await cdp.eval(`document.documentElement.scrollWidth <= innerWidth + 1`), true, "新建页 390px 横向溢出");
  assert.equal(await cdp.eval(`document.querySelector("[data-title-preview]").getBoundingClientRect().width <= innerWidth`), true);
  await cdp.send("Emulation.clearDeviceMetricsOverride");

  await setInput(cdp, 'input[aria-label="备用标题（新建文章）"]', "P04 最终备用标题");
  await cdp.eval(`document.querySelector('[data-template-option="p04-h1"]').click()`);
  await expectPreview(cdp, "模板展示标题", "h1");
  await cdp.eval(`[...document.querySelectorAll("button")].find((button) => button.textContent === "创建并开始写作")?.click()`);
  await waitFor(() => cdp.eval(`document.querySelector("[data-display-title]")?.textContent === "模板展示标题"`), "创建后展示 H1");
  const created = await api("GET", "/api/notes/p04-created");
  assert.equal(created.status, 200);
  assert.equal(created.data.title, "P04 最终备用标题");
  assert.equal(created.data.displayTitle, "模板展示标题");
  assert.equal(created.data.md, "# 模板展示标题\n\n正文 P04 最终备用标题");
  assert.equal(created.data.revision, 1);
  assert.equal(await cdp.eval(`document.querySelector('input[aria-label="备用标题（元数据）"]')?.value`), "P04 最终备用标题");
  assert.equal(await cdp.eval(`document.querySelector('input[aria-label="备用标题（元数据）"]')?.title.includes("这是备用标题。正文存在 H1 时，博客优先显示 H1")`), true);

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  assert.equal(await cdp.eval(`document.documentElement.scrollWidth <= innerWidth + 1`), true, "后台编辑器 390px 横向溢出");
  const mobileHeader = await cdp.eval(`(() => {
    const rect = document.querySelector("[data-display-title]").getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: rect.width, viewport: innerWidth };
  })()`);
  assert.ok(mobileHeader.width > 0, "移动端博客展示标题不可见");
  assert.ok(mobileHeader.left >= -1 && mobileHeader.right <= mobileHeader.viewport + 1, JSON.stringify(mobileHeader));
  await cdp.send("Emulation.clearDeviceMetricsOverride");

  for (const query of ["模板展示标题", "P04 最终备用标题", "p04-created"]) {
    const result = await api("GET", `/api/search?q=${encodeURIComponent(query)}`);
    assert.equal(result.data.totalFiles, 1, `搜索 ${query}`);
    assert.equal(result.data.results[0].displayTitle, "模板展示标题");
  }

  await cdp.eval(`document.querySelector('button[title="源码模式 (Ctrl+/)"]')?.click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector(".cm-content")`), "源码编辑器");
  const updatedMd = "# 自动保存新 H1\n\n更新正文-marker";
  await selectAllAndInsert(cdp, ".cm-content", updatedMd);
  await waitFor(async () => (await api("GET", "/api/notes/p04-created")).data.revision === 2, "H1 自动保存");
  const updated = await api("GET", "/api/notes/p04-created");
  assert.equal(updated.data.title, "P04 最终备用标题");
  assert.equal(updated.data.displayTitle, "自动保存新 H1");
  assert.equal(updated.data.md, updatedMd);
  assert.ok(cdp.savePayloads.length >= 1);
  assert.ok(cdp.savePayloads.every((payload) => !Object.hasOwn(payload, "displayTitle")));

  const stale = await api("PUT", "/api/notes/p04-created", {
    title: "旧 Revision 不得覆盖",
    md: "stale",
    expectedRevision: 1,
    expectedDocId: created.data.docId,
  });
  assert.equal(stale.status, 409);
  assert.equal((await api("POST", "/api/publish", { slug: "p04-created" })).status, 200);
  const articleResponse = await fetch(`${origin}/p04-created.html`);
  assert.equal(articleResponse.status, 200);
  const articleHtml = await articleResponse.text();
  assert.match(articleHtml, /<h1 class="article-title">自动保存新 H1<\/h1>/);
  assert.doesNotMatch(articleHtml, /<div class="prose[^>]*>[\s\S]*<h1[^>]*>自动保存新 H1<\/h1>/);

  const withoutH1 = "没有一级标题-marker";
  await selectAllAndInsert(cdp, ".cm-content", withoutH1);
  await waitFor(async () => (await api("GET", "/api/notes/p04-created")).data.revision === 3, "删除 H1 自动保存");
  assert.equal((await api("GET", "/api/notes/p04-created")).data.displayTitle, "P04 最终备用标题");
  await selectAllAndInsert(cdp, 'input[aria-label="备用标题（元数据）"]', "");
  await waitFor(async () => (await api("GET", "/api/notes/p04-created")).data.revision === 4, "清空备用标题自动保存");
  const fallback = await api("GET", "/api/notes/p04-created");
  assert.equal(fallback.data.displayTitle, "p04-created");
  assert.equal(fallback.data.title, "p04-created");
  assert.equal(fallback.data.md, withoutH1);
  assert.equal((await api("POST", "/api/unpublish/p04-created")).status, 200);
  assert.equal((await fetch(`${origin}/p04-created.html`)).status, 404);
  assert.deepEqual(cdp.errors, []);
  const persisted = await readFile(path.join(rootDir, "vault", "p04-created.tydora"), "utf8");
  assert.ok(persisted.includes(withoutH1));
  console.log("PASS P04 browser: H1/metadata/slug previews, template switching, mobile layout, create, autosave, search, Revision, publish/unpublish");
  console.log(`PASS P04 browser: ${cdp.savePayloads.length} autosave PUT payloads contained no displayTitle`);
} finally {
  if (page?.cdp) await page.cdp.send("Browser.close").catch(() => {});
  if (browser && browser.exitCode === null) {
    await Promise.race([
      new Promise((resolve) => browser.once("exit", resolve)),
      sleep(3000).then(() => browser.kill()),
    ]);
  }
  page?.cdp.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true });
}
