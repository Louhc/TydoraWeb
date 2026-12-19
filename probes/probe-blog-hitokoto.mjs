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

  close() {
    try { this.ws.close(); } catch {}
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-hitokoto-probe-"));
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
    noAuth: false,
    token: "probe-token",
    siteOrigin: "http://127.0.0.1",
    buildId: "dev",
  });
  await server._services.ssg.rebuildAll();
  const base = `http://127.0.0.1:${server.address().port}`;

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
  await cdp.send("Page.navigate", { url: `${base}/` });

  let first = null;
  for (let i = 0; i < 60; i++) {
    first = await cdp.eval(`(() => {
      const box = document.getElementById("hero-hitokoto");
      const text = box?.querySelector(".hitokoto-text")?.textContent?.trim() || "";
      const from = box?.querySelector(".hitokoto-from")?.textContent?.trim() || "";
      const loading = box?.classList.contains("is-loading") || false;
      return { exists: !!box, text, from, loading };
    })()`);
    if (first.exists && first.text && !first.loading) break;
    await sleep(150);
  }

  console.log("[initial]", JSON.stringify(first));
  assert(first.exists && first.text.length > 0, "首页应加载并显示一言正文");
  assert.notEqual(first.text, "笔记、密码学、语言与随笔", "应成功从真实一言 API 获取句子而非回退默认文案");
  assert.equal(cdp.errors.length, 0, `页面存在未捕获异常: ${JSON.stringify(cdp.errors)}`);

  // 点击触发换一句
  await cdp.eval(`document.getElementById("hero-hitokoto").click()`);
  let second = null;
  for (let i = 0; i < 60; i++) {
    await sleep(150);
    second = await cdp.eval(`(() => {
      const box = document.getElementById("hero-hitokoto");
      const text = box?.querySelector(".hitokoto-text")?.textContent?.trim() || "";
      const from = box?.querySelector(".hitokoto-from")?.textContent?.trim() || "";
      const loading = box?.classList.contains("is-loading") || false;
      return { text, from, loading };
    })()`);
    if (second.text && !second.loading) break;
  }
  console.log("[after-click]", JSON.stringify(second));
  assert(second.text.length > 0, "点击后应正常显示一言");
  assert.equal(cdp.errors.length, 0, `点击后存在未捕获异常: ${JSON.stringify(cdp.errors)}`);
  console.log("[PASS] 首页一言接入与点击切换 CDP 探针通过");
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
