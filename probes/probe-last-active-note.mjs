import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_PATHS = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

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
        this.errors.push(
          message.params?.exceptionDetails?.exception?.description ||
            message.params?.exceptionDetails?.text ||
            "unknown exception",
        );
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
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  }

  async waitFor(expression, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch {}
      await sleep(120);
    }
    throw new Error(`等待超时：${label}`);
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-last-active-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

let server;
let browser;
let cdp;

try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    siteOrigin: "http://127.0.0.1",
    buildId: "dev",
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const [slug, title, marker] of [
    ["alpha", "Alpha 笔记", "ALPHA_MARKER_TEXT"],
    ["beta", "Beta 笔记", "BETA_MARKER_TEXT"],
  ]) {
    const r = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug, title, md: `---\ntitle: ${title}\n---\n\n${marker}\n` }),
    });
    assert.equal(r.status, 201, `创建 ${slug} 失败`);
    const p = await fetch(`${base}/api/publish`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug }),
    });
    assert.equal(p.status, 200, `发布 ${slug} 失败`);
  }

  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到可用的 Edge/Chrome 浏览器");

  browser = spawn(
    browserPath,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--window-size=1280,800",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  let cdpPort;
  for (let attempt = 0; attempt < 100; attempt++) {
    const activePort = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(activePort)) {
      cdpPort = Number(fs.readFileSync(activePort, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, "CDP 未启动");

  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const target = targets.find((item) => item.type === "page");
  assert(target, "未找到 CDP page target");

  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  // 1. 首次进入后台并切换到 beta
  await cdp.send("Page.navigate", { url: `${base}/edit/` });
  await cdp.waitFor(`Boolean(document.querySelector(".ProseMirror"))`, "首次进入后台编辑器加载");

  const toggle = 'button[aria-label="切换右侧栏"]';
  const click = selector => cdp.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const checkTab = (tab, open) => cdp.waitFor(
    `document.querySelector('#right-tab-${tab}')?.getAttribute("aria-selected") === "true" &&
      document.querySelector('${toggle}')?.getAttribute("aria-expanded") === "${open}"`,
    `右栏恢复 ${tab}，展开状态 ${open}`,
  );
  async function reloadEditor() {
    await cdp.eval("window.beforeReload = true");
    await cdp.send("Page.reload");
    await cdp.waitFor('!window.beforeReload && !!document.querySelector(".ProseMirror")', "刷新后编辑器加载");
  }

  await checkTab("toc", false);
  await click(toggle);
  await click("#right-tab-meta");
  await checkTab("meta", true);
  await click(toggle);
  await checkTab("meta", false);
  await click(toggle);
  await checkTab("meta", true);
  await reloadEditor();
  await checkTab("meta", true);
  await click(toggle);
  await checkTab("meta", false);
  await reloadEditor();
  await checkTab("meta", false);
  await click(toggle);
  await checkTab("meta", true);
  for (const tab of ["search", "toc"]) {
    await click("#right-tab-" + tab);
    await reloadEditor();
    await checkTab(tab, true);
  }
  await click(toggle);
  await checkTab("toc", false);
  console.log("[PASS] 右栏文档、搜索、大纲在收起重开和刷新后恢复");

  const switched = await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll("aside button, aside [role='treeitem'], [data-note-slug]"));
    const betaBtn = items.find((el) => (el.textContent || "").includes("beta") || (el.getAttribute("data-note-slug") === "beta"));
    if (!betaBtn) return false;
    betaBtn.click();
    return true;
  })()`);
  assert.equal(switched, true, "应在侧栏找到并点击 beta 笔记");
  await cdp.waitFor(`(document.querySelector(".ProseMirror")?.textContent || "").includes("BETA_MARKER_TEXT")`, "切换到 beta 正文");
  const storedAfterSwitch = await cdp.eval(`localStorage.getItem("tydora-last-active-slug")`);
  assert.equal(storedAfterSwitch, "beta", "切换文章后应持久化上次打开的 slug");

  // 2. 返回前台首页并点击「写作」按钮跳回后台
  await cdp.send("Page.navigate", { url: `${base}/` });
  await cdp.waitFor(`Boolean(document.querySelector(".header-edit-link"))`, "前台首页写作按钮加载");
  await cdp.eval(`document.querySelector(".header-edit-link").click()`);
  await cdp.waitFor(`location.pathname.endsWith("/edit/") && (document.querySelector(".ProseMirror")?.textContent || "").includes("BETA_MARKER_TEXT")`, "点击写作返回后台应自动恢复上次离开时的 beta 文件");

  // 3. 带 ?file=alpha 的链接仍优先打开 alpha
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=alpha` });
  await cdp.waitFor(`(document.querySelector(".ProseMirror")?.textContent || "").includes("ALPHA_MARKER_TEXT")`, "显式 ?file=alpha 应优先打开 alpha");

  // 4. 记忆了不存在的文件时应安全回退到列表首个文件
  await cdp.eval(`localStorage.setItem("tydora-last-active-slug", "deleted-ghost-note")`);
  await cdp.send("Page.navigate", { url: `${base}/edit/` });
  await cdp.waitFor(`(() => { const t = document.querySelector(".ProseMirror")?.textContent || ""; return t.includes("ALPHA_MARKER_TEXT") || t.includes("BETA_MARKER_TEXT"); })()`, "记忆失效时应安全回退");

  assert.equal(cdp.errors.length, 0, `存在未捕获异常: ${JSON.stringify(cdp.errors)}`);
  console.log("[PASS] 前台点击写作恢复上次离开文件 CDP 探针全部通过");
} finally {
  if (cdp) cdp.close();
  if (browser) {
    browser.kill();
    await sleep(300);
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  } catch {}
}
