import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_CANDIDATES = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];
const browserExe = BROWSER_CANDIDATES.find((p) => p && existsSync(p));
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
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry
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
      // retry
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
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.errors.push(
          msg.params?.exceptionDetails?.exception?.description ||
            msg.params?.exceptionDetails?.text ||
            JSON.stringify(msg.params),
        );
      } else if (msg.method === "Network.requestWillBeSent") {
        const req = msg.params?.request;
        if (req?.method === "PUT" && /\/api\/notes\//.test(req.url) && req.postData) {
          try {
            this.savePayloads.push(JSON.parse(req.postData));
          } catch {
            // non-JSON request is asserted by API tests, not this UI probe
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
      throw new Error(
        result.exceptionDetails.exception?.description || result.exceptionDetails.text,
      );
    }
    return result.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // already closed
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

async function navigate(cdp, url, expectedTitle) {
  await cdp.send("Page.navigate", { url });
  await waitFor(
    async () => (await cdp.eval(`document.querySelector("[data-display-title]")?.textContent || ""`)) === expectedTitle,
    `页面 ${url} 展示标题 ${expectedTitle}`,
  );
}

async function switchToSource(cdp) {
  await cdp.eval(`document.querySelector('button[title="源码模式 (Ctrl+/)"]')?.click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector(".cm-content")`), "源码编辑器加载");
}

async function selectAllAndInsert(cdp, selector, text) {
  await cdp.eval(`document.querySelector(${JSON.stringify(selector)})?.focus()`);
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "a",
    code: "KeyA",
    modifiers: 2,
    windowsVirtualKeyCode: 65,
  });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "a",
    code: "KeyA",
    modifiers: 2,
    windowsVirtualKeyCode: 65,
  });
  await cdp.send("Input.insertText", { text });
}

async function replaceSource(cdp, md) {
  await selectAllAndInsert(cdp, ".cm-content", md);
  await waitFor(
    () => cdp.eval(`document.querySelector(".cm-content")?.textContent?.includes(${JSON.stringify(md.split("\n")[0] || md.slice(0, 12))})`),
    "源码输入生效",
  );
}

async function headerState(cdp) {
  return cdp.eval(`({
    displayTitle: document.querySelector("[data-display-title]")?.textContent || "",
    metadataTitle: document.querySelector('input[aria-label="备用标题（元数据）"]')?.value ?? null,
    sidebarTitles: [...document.querySelectorAll('[data-is-dir="0"] .tree-name')].map((el) => el.textContent),
  })`);
}

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-p02-browser-"));
const rootDir = path.join(tmpRoot, "blog");
const staticDir = path.join(tmpRoot, "static");
const assetsDir = path.join(staticDir, "assets");
const profileDir = path.join(tmpRoot, "browser-profile");
const cdpPort = await freePort();
const cdpBase = `http://127.0.0.1:${cdpPort}`;
let server;
let browser;
let first;
let second;

try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
  });
  const origin = `http://127.0.0.1:${server.address().port}/demo`;
  const buildId = (await (await fetch(`${origin}/api/version`)).json()).buildId;

  async function api(method, apiPath, body) {
    const res = await fetch(`${origin}${apiPath}`, {
      method,
      headers: { "content-type": "application/json", "x-client-version": buildId },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  }

  const slug = "p02-live-title";
  const initialMd = "---\ntitle: 浏览器 YAML 标题\ntags: []\n---\n# 浏览器初始 H1\n\n初始正文-marker";
  const created = await api("POST", "/api/notes", {
    slug,
    title: "浏览器备用标题",
    md: initialMd,
  });
  assert.equal(created.status, 201);

  browser = spawn(
    browserExe,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  await waitForHttp(`${cdpBase}/json/list`);
  first = await openPage(cdpBase, `${origin}/edit/?file=${encodeURIComponent(slug)}`);
  const pageA = first.cdp;
  await waitFor(
    async () => (await headerState(pageA)).displayTitle === "浏览器 YAML 标题",
    "首个标签初始展示标题",
  );
  let state = await headerState(pageA);
  assert.equal(state.metadataTitle, null);
  assert.ok(state.sidebarTitles.includes(slug));
  assert.ok(!state.sidebarTitles.includes("浏览器 YAML 标题"));
  assert.ok(!state.sidebarTitles.includes("浏览器备用标题"));
  assert.ok(!state.sidebarTitles.includes("浏览器初始 H1"));

  await switchToSource(pageA);
  second = await openPage(cdpBase, `${origin}/edit/?file=${encodeURIComponent(slug)}`);
  const pageB = second.cdp;
  await waitFor(
    async () => (await headerState(pageB)).displayTitle === "浏览器 YAML 标题",
    "第二个标签初始展示标题",
  );

  const updatedMd = "---\ntitle: 浏览器即时 YAML\ntags: []\n---\n# 浏览器即时 H1\n\n更新正文-marker";
  await replaceSource(pageA, updatedMd);
  state = await headerState(pageA);
  assert.equal(state.displayTitle, "浏览器即时 YAML");
  assert.equal(state.metadataTitle, null);
  assert.ok(state.sidebarTitles.includes(slug));
  assert.ok(!state.sidebarTitles.includes("浏览器即时 YAML"));
  await waitFor(
    async () => (await headerState(pageB)).displayTitle === "浏览器即时 YAML",
    "跨标签 YAML 标题即时同步",
  );
  assert.equal((await headerState(pageB)).metadataTitle, null);
  await waitFor(async () => (await api("GET", `/api/notes/${slug}`)).data.revision === 2, "YAML 标题自动保存");
  const saved2 = await api("GET", `/api/notes/${slug}`);
  assert.equal(saved2.data.title, "浏览器备用标题");
  assert.equal(saved2.data.displayTitle, "浏览器即时 YAML");
  assert.equal(saved2.data.md, updatedMd);
  assert.ok(pageA.savePayloads.length >= 1);
  assert.ok(pageA.savePayloads.every((payload) => payload.title === "浏览器备用标题"));
  assert.ok(pageA.savePayloads.every((payload) => !Object.hasOwn(payload, "displayTitle")));

  const withoutH1 = "---\ntitle: 浏览器即时 YAML\ntags: []\n---\n只有正文，没有一级标题-marker";
  await replaceSource(pageA, withoutH1);
  await waitFor(
    async () => (await headerState(pageA)).displayTitle === "浏览器即时 YAML",
    "删除 H1 后 YAML 标题保持不变",
  );
  await waitFor(
    async () => (await headerState(pageB)).displayTitle === "浏览器即时 YAML",
    "删除 H1 后跨标签标题保持不变",
  );
  await waitFor(async () => (await api("GET", `/api/notes/${slug}`)).data.revision === 3, "删除 H1 自动保存");
  const saved3 = await api("GET", `/api/notes/${slug}`);
  assert.equal(saved3.data.title, "浏览器备用标题");
  assert.equal(saved3.data.displayTitle, "浏览器即时 YAML");
  assert.equal(saved3.data.md, withoutH1);

  const renamedTitleMd = "---\ntitle: 浏览器新 YAML 标题\ntags: []\n---\n只有正文，没有一级标题-marker";
  await replaceSource(pageA, renamedTitleMd);
  await waitFor(
    async () => (await headerState(pageA)).displayTitle === "浏览器新 YAML 标题",
    "YAML 标题编辑即时展示",
  );
  await waitFor(async () => (await api("GET", `/api/notes/${slug}`)).data.revision === 4, "YAML 标题自动保存");
  const saved4 = await api("GET", `/api/notes/${slug}`);
  assert.equal(saved4.data.title, "浏览器备用标题");
  assert.equal(saved4.data.displayTitle, "浏览器新 YAML 标题");
  assert.equal(saved4.data.md, renamedTitleMd);

  const finalMd = "---\ntitle: 浏览器新 YAML 标题\ntags: []\n---\n# 浏览器最终 H1\n\n最终正文-marker";
  await replaceSource(pageA, finalMd);
  await waitFor(async () => (await api("GET", `/api/notes/${slug}`)).data.revision === 5, "再次添加 H1 自动保存");
  const saved5 = await api("GET", `/api/notes/${slug}`);
  assert.equal(saved5.data.title, "浏览器备用标题");
  assert.equal(saved5.data.displayTitle, "浏览器新 YAML 标题");
  assert.equal(saved5.data.md, finalMd);
  assert.ok(pageA.savePayloads.every((payload) => !Object.hasOwn(payload, "displayTitle")));

  for (const query of ["浏览器新 YAML 标题", "浏览器备用标题", slug]) {
    const result = await api("GET", `/api/search?q=${encodeURIComponent(query)}`);
    assert.equal(result.data.totalFiles, 1, `搜索 ${query}`);
    assert.equal(result.data.results[0].displayTitle, "浏览器新 YAML 标题");
    assert.equal(result.data.results[0].metadataTitle, "浏览器备用标题");
  }

  await pageA.eval(`document.querySelector('kbd[title^="全局搜索"]')?.click()`);
  await waitFor(() => pageA.eval(`!!document.querySelector('input[aria-label="全局搜索"]')`), "打开全局搜索");
  await pageA.eval(`(() => {
    const input = document.querySelector('input[aria-label="全局搜索"]');
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "浏览器备用标题");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await waitFor(
    () => pageA.eval(`[...document.querySelectorAll('button[title="${slug}"]')].some((el) => el.textContent.includes("浏览器新 YAML 标题"))`),
    "搜索 UI 使用展示标题检索旧元数据",
  );

  await pageA.eval(`document.querySelector(".sidebar-tree-body")?.focus()`);
  await pageA.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "F2",
    code: "F2",
    windowsVirtualKeyCode: 114,
  });
  await pageA.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "F2",
    code: "F2",
    windowsVirtualKeyCode: 114,
  });
  await waitFor(() => pageA.eval(`!!document.querySelector('input[aria-label="文件路径名称"]')`), "F2 文件重命名输入");
  const renamedSlug = "p02-renamed-ui";
  await selectAllAndInsert(pageA, 'input[aria-label="文件路径名称"]', renamedSlug);
  await pageA.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await pageA.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await waitFor(async () => (await api("GET", `/api/notes/${renamedSlug}`)).status === 200, "侧栏重命名完成");
  await waitFor(async () => (await headerState(pageA)).sidebarTitles.includes(renamedSlug), "文件树显示新文件名");
  const renamed = await api("GET", `/api/notes/${renamedSlug}`);
  assert.equal(renamed.data.title, "浏览器备用标题");
  assert.equal(renamed.data.displayTitle, "浏览器新 YAML 标题");
  assert.equal(renamed.data.md, finalMd);
  assert.equal((await api("GET", `/api/notes/${slug}`)).status, 404);
  await waitFor(
    async () => (await headerState(pageA)).displayTitle === "浏览器新 YAML 标题",
    "重命名后编辑器展示标题保持",
  );
  assert.equal((await headerState(pageA)).metadataTitle, null);

  const visiblePublishLabel = () => pageA.eval(`(() => {
    const label = document.querySelector(".workspace-publish-button span");
    const box = label.getBoundingClientRect();
    const button = label.parentElement.getBoundingClientRect();
    const plane = label.parentElement.querySelector("svg").getBoundingClientRect();
    return plane.width >= 12 && plane.left >= button.left && plane.right <= box.left
      && box.width >= 20 && box.left >= button.left && box.right <= button.right
      && getComputedStyle(label).clipPath === "none" ? label.textContent : null;
  })()`);
  for (const width of [1440, 1050, 780, 430, 390, 375, 320]) {
    await pageA.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(350);
    if (width <= 430) {
      await pageA.eval(`document.querySelector('.header-leading button[aria-expanded="true"]')?.click()`);
      await sleep(300);
    }
    const metrics = await pageA.eval(`(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const bar = rect(".workspace-header");
      const title = rect("[data-display-title]");
      const area = rect(".header-document");
      const left = rect(".header-leading button");
      const right = rect(".header-trailing");
      const verticalDelta = (left.top + left.bottom - right.top - right.bottom) / 2;
      const insetDelta = (left.left - bar.left) - (bar.right - right.right);
      const overlaps = [".header-save", ".header-mode", ".header-actions", ".header-leading", ".header-trailing"].some(selector => {
        const r = rect(selector);
        return area.left < r.right && area.right > r.left && area.top < r.bottom && area.bottom > r.top;
      });
      const controls = [...document.querySelectorAll(".header-mode button, .header-actions button")];
      const rows = new Set([left, ...controls.map(b => b.getBoundingClientRect())].map(r => Math.round(r.top + r.height / 2))).size;
      const overflow = controls.some(button => button.getBoundingClientRect().right > bar.right);
      return { width: bar.width, rows, verticalDelta, insetDelta, overflow, delta: (title.left + title.right - bar.left - bar.right) / 2, overlaps };
    })()`);
    console.log("Title layout", metrics);
    assert.equal(await visiblePublishLabel(), "发布");
    if (metrics.width >= 320) assert.equal(metrics.rows, 1);
    assert.equal(await pageA.eval('document.querySelector(".workspace-header").innerText.includes("已保存")'), false);
    assert.ok(Math.abs(metrics.verticalDelta) < 1 && Math.abs(metrics.insetDelta) < 1);
    assert.ok(Math.abs(metrics.delta) < 1 && !metrics.overlaps && !metrics.overflow);
  }
  assert.equal((await api("POST", "/api/publish", { slug: renamedSlug })).status, 200);
  await navigate(pageA, `${origin}/edit/?file=${encodeURIComponent(renamedSlug)}`, "浏览器新 YAML 标题");
  await waitFor(async () => (await visiblePublishLabel()) === "重发", "窄屏发布后显示重发");
  await pageA.send("Emulation.clearDeviceMetricsOverride");
  await sleep(350);
  assert.equal(await visiblePublishLabel(), "重发");
  console.log("PASS 发布和重发在窄屏和宽屏均可见");
  async function editHeader(value, key) {
    await pageA.eval('document.querySelector("[data-display-title]").click()');
    await waitFor(() => pageA.eval('!!document.querySelector(".header-title-editor")'), "标题输入框");
    await selectAllAndInsert(pageA, ".header-title-editor", value);
    if (key) {
      await pageA.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: key === "Escape" ? 27 : 13 });
      await pageA.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key });
    } else await pageA.eval('document.activeElement.blur()');
  }
  await editHeader("放弃修改", "Escape");
  assert.equal((await headerState(pageA)).displayTitle, "浏览器新 YAML 标题");
  await editHeader("  顶栏修改  ", "Enter");
  await waitFor(async () => (await api("GET", `/api/notes/${renamedSlug}`)).data.md === finalMd.replace("浏览器新 YAML 标题", "顶栏修改"), "顶栏仅修改 YAML 标题");
  const legacy = "browser/legacy";
  const body = "# 初始 H1\n\n保留正文";
  assert.equal((await api("POST", "/api/notes", { slug: legacy, title: "备用", md: body })).status, 201);
  await navigate(pageA, `${origin}/edit/?file=${encodeURIComponent(legacy)}`, "初始 H1");
  await editHeader("失焦标题");
  await waitFor(async () => (await api("GET", `/api/notes/${legacy}`)).data.displayTitle === "失焦标题", "失焦保存");
  assert.ok((await api("GET", `/api/notes/${legacy}`)).data.md.endsWith(body));

  const readOnlySlug = "browser/p02-read-only";
  const readOnlyMd = "# 只读展示 H1\n\n只读正文";
  const readOnlyCreated = await api("POST", "/api/notes", {
    slug: readOnlySlug,
    title: "只读备用标题",
    md: readOnlyMd,
  });
  assert.equal(readOnlyCreated.status, 201);
  assert.equal((await api("POST", "/api/notes/protect", { slug: readOnlySlug, protected: true })).status, 200);
  await navigate(pageA, `${origin}/edit/?file=${encodeURIComponent(readOnlySlug)}`, "只读展示 H1");
  state = await headerState(pageA);
  assert.equal(state.displayTitle, "只读展示 H1");
  assert.equal(await pageA.eval('document.querySelector("[data-display-title]").disabled'), true);
  assert.equal(state.metadataTitle, null);
  assert.ok(await pageA.eval(`document.body.innerText.includes("此文章已开启只读保护")`));
  await pageA.eval(`document.querySelector('#right-tab-meta').click()`);
  await waitFor(() => pageA.eval(`document.querySelector('button[data-add-frontmatter="1"]')?.disabled === true`), "只读文档禁用 YAML 迁移");
  assert.equal(await pageA.eval(`document.body.innerText.includes("只读正文")`), true);
  const denied = await api("PUT", `/api/notes/${readOnlySlug}`, {
    title: "只读覆盖",
    md: "denied",
    expectedRevision: 1,
    expectedDocId: readOnlyCreated.data.docId,
  });
  assert.equal(denied.status, 403);

  assert.deepEqual(pageA.errors, []);
  assert.deepEqual(pageB.errors, []);
  console.log("PASS P02 browser: YAML title priority, independent H1, autosave isolation, cross-tab sync, search UI, path-only rename, and read-only migration protection");
  console.log(`PASS P02 browser: ${pageA.savePayloads.length} autosave PUT payloads contained metadata title/md and no displayTitle`);
} finally {
  if (second?.targetId) await fetch(`${cdpBase}/json/close/${second.targetId}`).catch(() => {});
  if (first?.cdp) await first.cdp.send("Browser.close").catch(() => {});
  if (browser && browser.exitCode === null) {
    await Promise.race([
      new Promise((resolve) => browser.once("exit", resolve)),
      sleep(3000).then(() => browser.kill()),
    ]);
  }
  first?.cdp.close();
  second?.cdp.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
}
