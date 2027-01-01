// 自包含 CDP 探针：后台浏览器标签页标题方案 A（<slug 末段> · Tydora Web）。
// 自动启动临时 vault 的本地服务与无头浏览器，覆盖登录回退、嵌套文件名、多标签隔离、新建态、F2 重命名、退出登录重置与 Markdown 不变。
// 运行前需构建前端产物：npm run build（随后 node probes/probe-workbench-tab-title.mjs）。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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

  async setInput(selector, value) {
    await this.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("input not found: " + ${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(80);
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-tab-title-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

const notes = [
  {
    slug: "hello-world",
    title: "完全不同的展示标题",
    body: "---\ntitle: 完全不同的展示标题\n---\n# 正文 H1 也不同\n\nAlpha body\n",
  },
  {
    slug: "papers/v1.2 论文笔记",
    title: "论文元数据标题",
    body: "# 论文正文 H1\n\nBeta body\n",
  },
  {
    slug: "second-tab",
    title: "第二标签标题",
    body: "# Second Tab H1\n\nGamma body\n",
  },
];

const browserExceptions = [];
const clients = [];
let server;
let browser;
let probeError = null;

async function openTarget(cdpHttp) {
  const target = await (await fetch(`${cdpHttp}/json/new?about:blank`, { method: "PUT" })).json();
  const cdp = new CDP(target.webSocketDebuggerUrl, browserExceptions);
  clients.push(cdp);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return { targetId: target.id, cdp };
}

try {
  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  for (const [index, item] of notes.entries()) {
    const filePath = path.join(rootDir, "vault", `${item.slug}.tydora`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, shared.serializeTydoraDocument(shared.createTydoraDocument({
      title: item.title,
      body: item.body,
      docId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    })));
  }

  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: false, buildId: "dev" });
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = fs.readFileSync(path.join(rootDir, "token"), "utf8").trim();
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

  const pageA = await openTarget(cdpHttp);
  const cdpA = pageA.cdp;

  await cdpA.send("Page.navigate", { url: `${base}/edit/?file=hello-world` });
  await cdpA.waitFor(`!!document.querySelector("#tydora-login-token")`, "登录页渲染");
  assert.equal(await cdpA.eval("document.title"), "Tydora Web", "登录页标题保持默认");
  console.log("[PASS] 未登录登录页 document.title =", await cdpA.eval("document.title"));

  await cdpA.setInput("#tydora-login-token", token);
  await cdpA.eval(`document.querySelector("#tydora-login-token").form.requestSubmit()`);
  await cdpA.waitFor(
    `document.querySelector('[data-tree-path="hello-world"][data-active="1"] .tree-name')?.textContent === "hello-world" && document.title === "hello-world · Tydora Web"`,
    "登录后标签页标题显示文件名",
  );
  const opened = await cdpA.eval(`({
    title: document.title,
    sidebar: document.querySelector('[data-tree-path][data-active="1"] .tree-name')?.textContent,
    headerTitle: document.querySelector('[data-display-title]')?.textContent,
  })`);
  assert.deepEqual(opened, {
    title: "hello-world · Tydora Web",
    sidebar: "hello-world",
    headerTitle: "完全不同的展示标题",
  });
  console.log("[PASS] 文件名与展示标题不同时标签页跟随文件名：", JSON.stringify(opened));

  await cdpA.eval(`(() => {
    const btn = document.querySelector('button[aria-label="展开文件夹：papers"]')
      || Array.from(document.querySelectorAll('aside button[aria-expanded]')).find((b) => b.textContent.trim().includes('papers'));
    if (!btn) throw new Error("papers folder toggle not found");
    if (btn.getAttribute("aria-expanded") !== "true") btn.click();
  })()`);
  await cdpA.waitFor(`!!document.querySelector('button[aria-label="打开文章：v1.2 论文笔记"]')`, "展开 papers 目录");
  await cdpA.eval(`document.querySelector('button[aria-label="打开文章：v1.2 论文笔记"]').click()`);
  await cdpA.waitFor(`document.title === "v1.2 论文笔记 · Tydora Web"`, "嵌套路径文章标签页标题");
  const nestedTitle = await cdpA.eval("document.title");
  assert.equal(nestedTitle, "v1.2 论文笔记 · Tydora Web");
  assert(!nestedTitle.includes(".tydora") && !nestedTitle.includes("papers/"));
  console.log("[PASS] 嵌套目录含点号/空格/中文文件名：", nestedTitle);

  await cdpA.eval(`document.querySelector('button[aria-label="打开文章：hello-world"]').click()`);
  await cdpA.waitFor(`document.title === "hello-world · Tydora Web"`, "切回 hello-world 标题");
  for (const item of notes.slice(0, 2)) {
    const persisted = await server._services.vault.readDoc(item.slug);
    assert.equal(persisted.body, item.body, `${item.slug} 正文被改写`);
    assert.equal(persisted.revision, 1, `${item.slug} revision 不应变化`);
  }
  console.log("[PASS] 显示标题切换不改变笔记 Markdown 与 revision");

  const pageB = await openTarget(cdpHttp);
  await pageB.cdp.send("Page.navigate", { url: `${base}/edit/?file=${encodeURIComponent("second-tab")}` });
  await pageB.cdp.waitFor(`document.title === "second-tab · Tydora Web"`, "第二个标签页独立标题");
  await cdpA.send("Page.bringToFront");
  assert.equal(await cdpA.eval("document.title"), "hello-world · Tydora Web");
  assert.equal(await pageB.cdp.eval("document.title"), "second-tab · Tydora Web");
  await fetch(`${cdpHttp}/json/close/${pageB.targetId}`);
  pageB.cdp.close();
  await sleep(200);
  assert.equal(await cdpA.eval("document.title"), "hello-world · Tydora Web");
  console.log("[PASS] 多浏览器标签页标题各自独立：A =", await cdpA.eval("document.title"));

  await cdpA.eval(`document.querySelector('button[title="新建文章"]').click()`);
  await cdpA.waitFor(`!!document.querySelector("#tydora-new-title") && document.title === "新建文章 · Tydora Web"`, "新建文章视图标题");
  console.log("[PASS] 新建文章视图标签页标题：", await cdpA.eval("document.title"));
  await cdpA.eval(`document.querySelector('button[aria-label="打开文章：hello-world"]').click()`);
  await cdpA.waitFor(`document.title === "hello-world · Tydora Web"`, "退出新建视图恢复文件名标题");

  await cdpA.eval(`document.querySelector('button[aria-label="打开文章：hello-world"]').focus()`);
  await cdpA.key("F2", "F2", 113);
  await cdpA.waitFor(`!!document.querySelector('input[aria-label="文件路径名称"]')`, "F2 重命名输入框出现");
  await cdpA.setInput('input[aria-label="文件路径名称"]', "renamed-file");
  await cdpA.eval(`document.querySelector('input[aria-label="文件路径名称"]').focus()`);
  await cdpA.key("Enter", "Enter", 13);
  await cdpA.waitFor(
    `document.title === "renamed-file · Tydora Web" && !!document.querySelector('[data-tree-path="renamed-file"][data-active="1"]')`,
    "重命名后标签页标题同步更新",
  );
  const afterRename = await cdpA.eval(`({
    title: document.title,
    headerTitle: document.querySelector('[data-display-title]')?.textContent,
  })`);
  assert.deepEqual(afterRename, { title: "renamed-file · Tydora Web", headerTitle: "完全不同的展示标题" });
  const renamedDoc = await server._services.vault.readDoc("renamed-file");
  assert.equal(renamedDoc.body, notes[0].body, "重命名不应修改正文 Markdown");
  assert.equal(await server._services.vault.docExists("hello-world"), false);
  console.log("[PASS] F2 重命名后标签页标题同步：", JSON.stringify(afterRename));

  await cdpA.eval(`document.querySelector('[data-sidebar-settings="1"]').click()`);
  await cdpA.waitFor(
    `Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === '账号')`,
    "设置弹窗账号标签",
  );
  await cdpA.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === '账号').click()`);
  await cdpA.waitFor(
    `Array.from(document.querySelectorAll('button')).some((b) => b.textContent.trim() === '退出登录')`,
    "设置弹窗退出按钮",
  );
  await cdpA.eval(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === '退出登录').click()`);
  await cdpA.waitFor(`!!document.querySelector("#tydora-login-token") && document.title === "Tydora Web"`, "退出登录后标题重置");
  assert.deepEqual(browserExceptions, [], `浏览器运行异常：${browserExceptions.join("\n")}`);
  console.log("[PASS] 退出登录卸载工作台后标题重置为 Tydora Web，浏览器零未捕获异常");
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
console.log("SUMMARY PASS: workbench tab title (Plan A) all scenarios verified");
process.exit(0);
