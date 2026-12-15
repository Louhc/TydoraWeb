import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEMO = path.join(ROOT, "specs/002-editor-visual-redesign/demo.html");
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

  async waitFor(expression, label, timeout = 10000) {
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
    throw new Error(`等待超时：${label}; ${lastError}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async setInput(selector, value) {
    await this.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("input not found");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(100);
  }

  async setSelect(selector, value) {
    await this.eval(`(() => {
      const select = document.querySelector(${JSON.stringify(selector)});
      if (!select) throw new Error("select not found");
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify(value)});
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await sleep(100);
  }

  async viewport(width, height) {
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-visual-demo-"));
const profileDir = path.join(tmp, "browser-profile");
const downloadDir = path.join(tmp, "downloads");
fs.mkdirSync(downloadDir, { recursive: true });
let browser;
let cdp;
let browserErrors = "";
let probeError = null;

try {
  const browserPath = process.env.TYDORA_SLIDES_BROWSER || BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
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
  await cdp.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
  await cdp.viewport(1440, 900);
  await cdp.send("Page.navigate", { url: pathToFileURL(DEMO).href });
  await cdp.waitFor(`document.readyState === "complete" && !!document.querySelector("#export-pdf")`, "demo 加载");

  assert.equal(await cdp.eval(`document.querySelector("#slideCard .card-title").textContent.trim()`), "当前页面");
  assert.equal(await cdp.eval(`document.querySelector(".slide-divider .slide-number").textContent.trim()`), "第 11 页");
  assert.equal(await cdp.eval(`document.querySelector(".slide-divider").innerText.includes("SLIDE")`), false);
  assert.deepEqual(await cdp.eval(`Array.from(document.querySelectorAll("#layoutSelect option")).map(option => option.textContent)`), ["封面", "默认", "章节", "居中"]);
  assert.deepEqual(await cdp.eval(`[
    "#accordion-slide .card-body",
    "#accordion-props .article-meta",
    ".danger-zone",
    ".right-tabs",
    ".right-footer"
  ].map(selector => getComputedStyle(document.querySelector(selector)).borderTopWidth)`), ["0px", "0px", "0px", "0px", "0px"]);
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector("#export-xhs")).display`), "none");
  assert.equal(await cdp.eval(`document.querySelector(".right-footer").querySelectorAll("button").length`), 0);
  assert.deepEqual(await cdp.eval(`Array.from(document.querySelectorAll('[role="switch"]')).map(button => ({ label: button.getAttribute("aria-label"), checked: button.getAttribute("aria-checked"), sameStyle: button.className === "switch" }))`), [
    { label: "发布状态", checked: "true", sameStyle: true },
    { label: "只读保护", checked: "false", sameStyle: true },
    { label: "博客置顶", checked: "false", sameStyle: true },
  ]);
  console.log("[PASS] 中文布局、当前页面标题、装饰分隔线、Slides 导出入口与三个状态开关");

  await cdp.eval(`document.querySelector("#pageSettingsShortcut").click()`);
  assert.equal(await cdp.eval(`document.querySelector("#tab-doc").getAttribute("aria-selected")`), "true");
  assert.equal(await cdp.eval(`document.querySelector("#slideCard").classList.contains("highlight-pulse")`), true);
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector("#slideCard")).animationName`), "amberPulse");
  await cdp.waitFor(`!document.querySelector("#slideCard").classList.contains("highlight-pulse")`, "页面卡片高亮结束", 3000);
  console.log("[PASS] 页面设置切换文档页并触发 1.1 秒卡片脉冲高亮");

  await cdp.eval(`document.querySelector("#tab-search").click()`);
  assert.equal(await cdp.eval(`document.querySelector("#docSearch").placeholder`), "搜索全库，支持 #标签 关键字");
  assert.equal(await cdp.eval(`document.querySelector("#searchResults").innerText.includes("全库即时搜索")`), true);
  await cdp.eval(`document.querySelector('#searchResults [data-tag="隐私"]').click()`);
  assert.equal(await cdp.eval(`document.querySelector("#docSearch").value`), "#隐私 ");
  assert.equal(await cdp.eval(`document.querySelector(".search-summary").innerText.includes("命中 1 篇文章")`), true);
  assert.equal(await cdp.eval(`document.querySelectorAll(".search-result-group").length`), 1);
  await cdp.setInput("#docSearch", "Waku");
  assert.equal(await cdp.eval(`document.querySelectorAll(".search-result-line").length`), 2);
  assert.equal(await cdp.eval(`document.querySelectorAll(".search-result-line mark").length`), 2);
  await cdp.setInput("#docSearch", "not-a-real-term");
  assert.equal(await cdp.eval(`document.querySelector("#searchResults").innerText.includes("未找到匹配的文章或内容")`), true);
  await cdp.eval(`document.querySelector("#clearSearch").click()`);
  assert.equal(await cdp.eval(`document.querySelector("#searchResults").innerText.includes("快捷标签筛选")`), true);
  console.log("[PASS] 全库搜索空态、标签筛选、文章分组、行号命中与清空恢复");

  const assertCentered = async (width, height) => {
    const result = await cdp.eval(`(() => {
      const rect = document.querySelector(".export-dialog").getBoundingClientRect();
      return {
        fixed: getComputedStyle(document.querySelector("#exportModal")).position === "fixed",
        centerX: Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 1,
        centerY: Math.abs(rect.top + rect.height / 2 - innerHeight / 2) < 1,
        inside: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        viewport: [innerWidth, innerHeight]
      };
    })()`);
    assert.deepEqual(result, { fixed: true, centerX: true, centerY: true, inside: true, viewport: [width, height] });
  };

  await cdp.eval(`document.querySelector("#export-pdf").click()`);
  await cdp.waitFor(`!document.querySelector("#exportModal").classList.contains("hidden")`, "PDF 浮窗");
  await assertCentered(1440, 900);
  await cdp.setSelect("#pdfLayout", "a4");
  await cdp.setSelect("#pdfTheme", "light");
  assert.equal(await cdp.eval(`document.querySelector("#previewPaper").classList.contains("a4")`), true);
  assert.equal(await cdp.eval(`document.querySelector("#previewPaper").classList.contains("light")`), true);
  await cdp.eval(`document.querySelector("#previewPrev").click()`);
  assert.equal(await cdp.eval(`document.querySelector("#previewHeading").textContent`), "Unshield");
  assert.equal(await cdp.eval(`document.querySelector("#previewPageLabel").textContent`), "10 / 11");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.waitFor(`document.querySelector("#exportModal").classList.contains("hidden")`, "Escape 关闭浮窗");
  console.log("[PASS] 1440×900 固定居中浮窗、A4/浅色预览、翻页与 Escape 关闭");

  await cdp.eval(`document.querySelector("#export-html").click()`);
  assert.equal(await cdp.eval(`document.querySelector("#previewPaper").classList.contains("web")`), true);
  assert.equal(await cdp.eval(`document.querySelector("#previewPaper").classList.contains("with-toc")`), true);
  assert.equal(await cdp.eval(`document.querySelector("#previewBrowserBar").classList.contains("hidden")`), false);
  await cdp.eval(`document.querySelector("#cancelExport").click()`);
  await cdp.eval(`document.querySelector("#sourceDownload").click()`);
  const downloadPath = path.join(downloadDir, "Privacy-Wallet.tydora");
  await cdp.waitFor(`document.querySelector("#exportModal").classList.contains("hidden")`, "源文件直下载不打开浮窗");
  for (let attempt = 0; attempt < 50 && !fs.existsSync(downloadPath); attempt++) await sleep(100);
  assert(fs.existsSync(downloadPath), "源文件未下载");
  assert(fs.readFileSync(downloadPath, "utf8").includes("# Unshield"));
  console.log("[PASS] HTML 目录预览与 .tydora 直接下载");

  await cdp.viewport(1280, 800);
  await cdp.eval(`document.querySelector("#export-pdf").click()`);
  await assertCentered(1280, 800);
  assert.equal(await cdp.eval(`document.querySelector("#previewPaper").getBoundingClientRect().width > 0`), true);
  console.log("[PASS] 1280×800 浮窗居中且完整可见");

  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  assert.deepEqual(cdp.consoleErrors, [], `浏览器 Console 错误：${cdp.consoleErrors.join("\n")}`);
  console.log("[PASS] Runtime 异常与 Console 错误均为 0");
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
