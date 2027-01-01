// 自包含 CDP 探针：demo 允许改公网前台主题，且与 prod 本地主题存储隔离。
// 自动启动 basePath=/demo 的临时本地服务（免登录、无管理员令牌）与无头 Chrome，退出时清理全部临时数据。
// 前置：npm run build（确保 web/dist 与 server/dist/shared.mjs 最新）。运行：node probes/probe-demo-frontend-theme.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_PATHS = [
  process.env.TYDORA_PROBE_BROWSER || "",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class CDP {
  constructor(url, exceptions) {
    this.ws = new WebSocket(url);
    this.closed = false;
    this.id = 0;
    this.pending = new Map();
    this.exceptions = exceptions;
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
        const detail = message.params?.exceptionDetails;
        this.exceptions.push(detail?.exception?.description || detail?.text || "unknown exception");
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) throw new Error(`CDP socket closed: ${method}`);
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
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(120);
    }
    const diagnostic = await this.eval(`({ url: location.href, title: document.title, text: document.body?.innerText?.slice(0, 1200) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}`);
  }

  async selectValue(selector, value) {
    await this.eval(`(() => {
      const select = document.querySelector(${JSON.stringify(selector)});
      if (!select) throw new Error("select not found: " + ${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify(value)});
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await sleep(60);
  }

  async key(key, code, virtualKey) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey });
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-demo-fe-theme-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

const browserExceptions = [];
const clients = [];
let server;
let browser;
let probeError = null;

async function openPageTarget(cdpHttp, browserContextId) {
  let targetId;
  if (browserContextId) {
    const version = await (await fetch(`${cdpHttp}/json/version`)).json();
    const browserCdp = new CDP(version.webSocketDebuggerUrl, browserExceptions);
    try {
      const created = await browserCdp.send("Target.createTarget", { url: "about:blank", browserContextId });
      targetId = created.targetId;
    } finally {
      browserCdp.close();
    }
    const list = await (await fetch(`${cdpHttp}/json/list`)).json();
    const found = list.find((t) => t.id === targetId);
    const cdp = new CDP(found.webSocketDebuggerUrl, browserExceptions);
    clients.push(cdp);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    return { targetId, cdp };
  }
  const target = await (await fetch(`${cdpHttp}/json/new?about:blank`, { method: "PUT" })).json();
  const cdp = new CDP(target.webSocketDebuggerUrl, browserExceptions);
  clients.push(cdp);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return { targetId: target.id, cdp };
}

try {
  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: true, basePath: "/demo", buildId: "dev" });
  await server._services.vault.createDoc("theme-probe-note", {
    title: "主题探针",
    body: "---\ntitle: 主题探针\n---\n# 主题探针\n\nProbe body\n",
  });
  await server._services.vault.setMetaEntry("theme-probe-note", { published: true });
  await server._services.ssg.rebuildAll();

  const base = `http://127.0.0.1:${server.address().port}`;
  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Chrome/Edge");
  let browserStderr = "";
  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  browser.stderr.on("data", (chunk) => { browserStderr = (browserStderr + chunk).slice(-4000); });

  let cdpPort;
  for (let attempt = 0; attempt < 100; attempt++) {
    const activePort = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(activePort)) {
      cdpPort = Number(fs.readFileSync(activePort, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, `CDP 未启动：${browserStderr}`);
  const cdpHttp = `http://127.0.0.1:${cdpPort}`;

  // 1. 先模拟用户访问主站（非 demo 路径），主站写入“素笺”到共享 localStorage 键
  const pageA = await openPageTarget(cdpHttp);
  await pageA.cdp.send("Page.navigate", { url: `${base}/` });
  await pageA.cdp.waitFor(`document.readyState === "complete"`, "主站路径初始加载");
  await pageA.cdp.eval(`(() => {
    localStorage.setItem("tydora-theme-v2", JSON.stringify({
      workbench: { lightThemeId: "sage-light", darkThemeId: "black-yellow" },
      frontend: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" },
      workbenchManualScheme: "dark",
      frontendManualScheme: "dark",
    }));
    localStorage.setItem("blog-theme", "paper-warm");
  })()`);

  // 2. 打开 demo 工作台（/demo/edit/，访客未登录管理员），验证设置读取 demo 服务端主题而非主站本地值
  await pageA.cdp.send("Page.navigate", { url: `${base}/demo/edit/?file=theme-probe-note` });
  await pageA.cdp.waitFor(
    `!!document.querySelector('[data-tree-path="theme-probe-note"][data-active="1"]') && document.title === "theme-probe-note · Tydora Web"`,
    "demo 工作台加载并打开笔记",
  );
  await pageA.cdp.eval(`document.querySelector('[data-sidebar-settings="1"]').click()`);
  await pageA.cdp.waitFor(`!!document.querySelector('[data-settings-tab="theme"]')`, "设置弹窗打开");
  await pageA.cdp.eval(`document.querySelector('[data-settings-tab="theme"]').click()`);
  await pageA.cdp.waitFor(`!!document.querySelector('select[data-theme-light="frontend"]')`, "前台主题下拉框出现");
  await pageA.cdp.waitFor(
    `(async () => { const d = await (await fetch('/demo/api/themes')).json(); return document.querySelector('select[data-theme-light="frontend"]').value === d.frontend.lightThemeId; })()`,
    "前台主题下拉框与服务端一致",
  );

  const beforeEdit = await pageA.cdp.eval(`({
    feSelect: document.querySelector('select[data-theme-light="frontend"]').value,
    demoKey: JSON.parse(localStorage.getItem('tydora-demo-theme-v2') || 'null')?.frontend?.lightThemeId,
    prodKey: JSON.parse(localStorage.getItem('tydora-theme-v2') || 'null')?.workbench?.lightThemeId,
  })`);
  assert.deepEqual(beforeEdit, { feSelect: "white", demoKey: "white", prodKey: "sage-light" });
  console.log("[PASS] 主站 localStorage 为素笺时，demo 设置仍显示 demo 服务端配置：", JSON.stringify(beforeEdit));

  // 3. demo 访客把前台白天改为素笺、黑夜改为 nord-dark，并把本地工作台白天改为 latte（仅本地）
  await pageA.cdp.selectValue('select[data-theme-light="frontend"]', "paper-warm");
  await pageA.cdp.selectValue('select[data-theme-dark="frontend"]', "nord-dark");
  await pageA.cdp.selectValue('select[data-theme-light="workbench"]', "latte");
  await pageA.cdp.eval(`document.body.focus()`);
  await pageA.cdp.key("Escape", "Escape", 27);
  await pageA.cdp.waitFor(`!!document.querySelector('[data-theme-unsaved-save="1"]')`, "未保存确认弹窗出现");
  await pageA.cdp.eval(`document.querySelector('[data-theme-unsaved-save="1"]').click()`);
  await pageA.cdp.waitFor(
    `(async () => { const d = await (await fetch('/demo/api/themes')).json(); return d.frontend.lightThemeId === 'paper-warm' && d.frontend.darkThemeId === 'nord-dark'; })()`,
    "服务端前台主题已保存为素笺 / nord-dark",
  );
  await sleep(300);

  const afterSave = await pageA.cdp.eval(`(async () => {
    const serverCfg = await (await fetch('/demo/api/themes')).json();
    const demoPref = JSON.parse(localStorage.getItem('tydora-demo-theme-v2'));
    const prodPref = JSON.parse(localStorage.getItem('tydora-theme-v2'));
    return {
      serverFrontend: serverCfg.frontend,
      serverWorkbenchLight: serverCfg.workbench.lightThemeId,
      localWbLight: demoPref.workbench.lightThemeId,
      localFeLight: demoPref.frontend.lightThemeId,
      prodWbLight: prodPref.workbench.lightThemeId,
      prodFeManualScheme: prodPref.frontendManualScheme,
      editorTheme: document.documentElement.dataset.theme,
    };
  })()`);
  assert.deepEqual(afterSave.serverFrontend, { lightThemeId: "paper-warm", darkThemeId: "nord-dark" });
  assert.equal(afterSave.serverWorkbenchLight, "white", "访客本地工作台修改不得覆盖服务端 workbench 默认配置");
  assert.equal(afterSave.localWbLight, "latte");
  assert.equal(afterSave.localFeLight, "paper-warm");
  assert.equal(afterSave.prodWbLight, "sage-light", "demo 保存不得改写主站 localStorage 工作台配置");
  assert.equal(afterSave.prodFeManualScheme, "dark");
  assert.equal(afterSave.editorTheme, "black-yellow", "工作台处于 dark 模式时仍显示深色配对");
  await pageA.cdp.eval(`document.querySelector('[data-day-night-toggle="1"]').click()`);
  await pageA.cdp.waitFor(`document.documentElement.dataset.theme === "latte"`, "切换工作台到白天后应用本地 latte");
  console.log("[PASS] demo 访客保存前台主题到服务端，工作台配对仅本地生效且主站 localStorage 未被污染");

  // 4. demo 公网页面使用新配置（黑夜 nord-dark → 切换白天素笺），且切换不影响主站 scheme 偏好
  const pageB = await openPageTarget(cdpHttp);
  await pageB.cdp.send("Page.navigate", { url: `${base}/demo/` });
  await pageB.cdp.waitFor(`!!document.getElementById('theme-toggle') && !document.getElementById('theme-toggle').hidden`, "demo 前台主题切换按钮可见");
  const publicInitial = await pageB.cdp.eval(`({
    manifestLight: window.__TYDORA_THEME_DEFAULTS__.frontend.lightThemeId,
    domTheme: document.documentElement.dataset.theme,
  })`);
  assert.deepEqual(publicInitial, { manifestLight: "paper-warm", domTheme: "nord-dark" });
  await pageB.cdp.eval(`document.getElementById('theme-toggle').click()`);
  await pageB.cdp.waitFor(`document.documentElement.dataset.theme === "paper-warm"`, "公网切换白天后为主题素笺");
  const publicLight = await pageB.cdp.eval(`({
    domTheme: document.documentElement.dataset.theme,
    bgPrimary: getComputedStyle(document.documentElement).getPropertyValue('--bg-primary').trim().toLowerCase(),
    expectedBg: window.__TYDORA_THEMES__.find(t => t.id === 'paper-warm').colors.bgPrimary.toLowerCase(),
    demoScheme: JSON.parse(localStorage.getItem('tydora-demo-theme-v2')).frontendManualScheme,
    prodScheme: JSON.parse(localStorage.getItem('tydora-theme-v2')).frontendManualScheme,
  })`);
  assert.equal(publicLight.bgPrimary, publicLight.expectedBg);
  assert.notEqual(publicLight.bgPrimary, "#ffffff", "公网白天不应再是浅白纯白背景");
  assert.equal(publicLight.demoScheme, "light");
  assert.equal(publicLight.prodScheme, "dark", "demo 公网切换白天/黑夜不得改写主站 scheme 偏好");
  await pageB.cdp.send("Page.reload");
  await pageB.cdp.waitFor(`document.documentElement.dataset.theme === "paper-warm" && window.__TYDORA_THEME_DEFAULTS__.frontend.lightThemeId === "paper-warm"`, "刷新后仍为素笺");
  console.log("[PASS] demo 公网页面前台白天已变为素笺，背景色匹配且刷新后保持：", JSON.stringify(publicLight));

  // 5. 全新访客上下文（零 localStorage）验证服务端配置对所有访客生效
  const version = await (await fetch(`${cdpHttp}/json/version`)).json();
  const browserCdp = new CDP(version.webSocketDebuggerUrl, browserExceptions);
  let contextId;
  try {
    contextId = (await browserCdp.send("Target.createBrowserContext")).browserContextId;
    const pageC = await openPageTarget(cdpHttp, contextId);
    await pageC.cdp.send("Page.navigate", { url: `${base}/demo/` });
    await pageC.cdp.waitFor(`!!document.getElementById('theme-toggle') && !document.getElementById('theme-toggle').hidden && document.documentElement.dataset.theme === "nord-dark"`, "新访客初始显示服务端前台黑夜配置");
    await pageC.cdp.eval(`document.getElementById('theme-toggle').click()`);
    await pageC.cdp.waitFor(`document.documentElement.dataset.theme === "paper-warm"`, "新访客白天显示服务端前台白天素笺");
    console.log("[PASS] 零 localStorage 的全新访客在 demo 公网看到服务端新主题（nord-dark / paper-warm）");
  } finally {
    await browserCdp.send("Target.disposeBrowserContext", { browserContextId: contextId }).catch(() => {});
    browserCdp.close();
  }

  assert.deepEqual(browserExceptions, [], `浏览器运行异常：${browserExceptions.join("\n")}`);
} catch (error) {
  probeError = error;
} finally {
  const liveClient = clients.find((cdp) => !cdp.closed && cdp.ws.readyState === WebSocket.OPEN);
  if (liveClient) {
    await Promise.race([liveClient.send("Browser.close").catch(() => {}), sleep(1500)]);
  }
  for (const cdp of clients) cdp.close();
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise((resolve) => browser.once("exit", resolve)), sleep(2000)]);
    if (browser.exitCode === null) browser.kill();
  }
  if (server) {
    await Promise.race([
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
      sleep(3000),
    ]);
  }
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

if (probeError) {
  console.error("[FAIL]", probeError);
  process.exit(1);
}
console.log("SUMMARY PASS: demo public frontend theme sync + prod storage isolation all verified");
process.exit(0);
