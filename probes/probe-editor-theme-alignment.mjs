import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE_URL = process.env.TYDORA_DEV_URL || "http://localhost:5174/";
const SCREENSHOT = process.env.TYDORA_PROBE_SCREENSHOT;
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
      } else if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
        this.errors.push(message.params.args?.map((arg) => arg.value ?? arg.description ?? arg.type).join(" ") || "unknown console error");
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
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(100);
    }
    throw new Error(`等待超时：${label}; ${lastError}`);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-editor-theme-"));
const profileDir = path.join(tmp, "browser-profile");
let external, browserContextId;
let browser;
let cdp;
let browserErrors = "";
let probeError = null;

try {
  if (process.env.TYDORA_PROBE_CDP_PORT) {
    const endpoint = "http://127.0.0.1:" + Number(process.env.TYDORA_PROBE_CDP_PORT);
    const info = await (await fetch(endpoint + "/json/version")).json();
    external = new CDP(info.webSocketDebuggerUrl);
    ({ browserContextId } = await external.send("Target.createBrowserContext", { disposeOnDetach: true }));
    const { targetId } = await external.send("Target.createTarget", { url: "about:blank", browserContextId });
    const targets = await (await fetch(endpoint + "/json/list")).json();
    cdp = new CDP(targets.find(target => target.id === targetId).webSocketDebuggerUrl);
  } else {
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
  }
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("tydora-web-theme", "black-yellow");`,
  });
  if (process.env.TYDORA_PROBE_TREE === "1") {
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `const originalFetch = window.fetch;
        window.fetch = (input, options) => String(input).endsWith("/api/tree-markers")
          ? Promise.resolve(Response.json({ initialized: true, folded: ["1"], starred: [] }))
          : originalFetch(input, options);`,
    });
  }
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: BASE_URL });
  await cdp.waitFor(`document.documentElement.dataset.theme === "black-yellow" && !!document.querySelector(".dash-shell > main .tiptap-editor .tiptap")`, "黑黄主题编辑器加载");

  const styles = await cdp.eval(`(() => {
    const main = document.querySelector(".dash-shell > main");
    const page = document.querySelector(".tiptap-editor .tiptap");
    const fixture = document.createElement("div");
    fixture.className = "tiptap-editor";
    fixture.style.display = "none";
    fixture.innerHTML = '<div class="tiptap"><p><strong>粗体</strong><code>code</code><span class="md-underline" style="border-bottom:2px solid var(--accent)">下划线</span></p></div>';
    main.appendChild(fixture);
    const strong = getComputedStyle(fixture.querySelector("strong"));
    const code = getComputedStyle(fixture.querySelector("code"));
    const underline = getComputedStyle(fixture.querySelector(".md-underline"));
    const result = {
      mainBackground: getComputedStyle(main).backgroundColor,
      pageBackground: getComputedStyle(page).backgroundColor,
      strongColor: strong.color,
      strongWeight: strong.fontWeight,
      strongBackgroundImage: strong.backgroundImage,
      strongFilter: strong.filter,
      underlineColor: underline.borderBottomColor,
      codeColor: code.color,
      codeBackground: code.backgroundColor,
      accent: getComputedStyle(main).getPropertyValue("--accent").trim()
    };
    fixture.remove();
    return result;
  })()`);

  assert.equal(styles.mainBackground, "rgb(28, 27, 26)");
  assert.equal(styles.pageBackground, "rgb(28, 27, 26)");
  assert.equal(styles.strongColor, "rgba(0, 0, 0, 0)");
  assert.equal(styles.strongWeight, "600");
  assert.match(styles.strongBackgroundImage, /^linear-gradient\(to top,/);
  assert.match(styles.strongBackgroundImage, /rgb\(244, 203, 105\)/);
  assert.match(styles.strongBackgroundImage, /rgb\(248, 215, 132\)/);
  assert.match(styles.strongBackgroundImage, /rgb\(234, 230, 223\)/);
  assert.equal(styles.strongFilter, "drop-shadow(rgba(244, 203, 105, 0.15) 0px 2px 6px)");
  assert.equal(styles.underlineColor, "rgb(244, 203, 105)");
  assert.equal(styles.codeColor, "rgb(244, 203, 105)");
  assert.equal(styles.codeBackground, "rgb(33, 32, 30)");
  assert.equal(styles.accent, "#f4cb69");

  await cdp.eval(`(() => {
    const buttons = Array.from(document.querySelectorAll(".sidebar-tree-body [data-is-dir='0'] button[aria-label^='打开文章']"));
    (buttons.find((button) => button.textContent.includes("Privacy Wallet")) || buttons[0])?.click();
  })()`);
  await cdp.waitFor(`!!document.querySelector(".tree-row-active .file-dot")`, "demo 文件树选中项");
  await sleep(250);
  const treeStyles = await cdp.eval(`(() => {
    const row = document.querySelector(".tree-row-active");
    const rowStyle = getComputedStyle(row, "::before");
    const dotStyle = getComputedStyle(row.querySelector(".file-dot"));
    const nameStyle = getComputedStyle(row.querySelector(".tree-name"));
    const sidebar = document.querySelector(".side-left");
    return {
      background: rowStyle.backgroundColor,
      border: rowStyle.boxShadow,
      dotBackground: dotStyle.backgroundColor,
      dotShadow: dotStyle.boxShadow,
      fontSize: nameStyle.fontSize,
      fontWeight: nameStyle.fontWeight,
      sidebarBackground: getComputedStyle(sidebar).backgroundColor,
      footerBackground: getComputedStyle(document.querySelector("[data-sidebar-settings]").parentElement).backgroundColor
    };
  })()`);
  assert.match(treeStyles.background, /^rgba?\(33, 32, 30/);
  assert.match(treeStyles.border, /inset/);
  assert.match(treeStyles.border, /1px/);
  assert.equal(treeStyles.dotBackground, "rgb(244, 203, 105)");
  assert.notEqual(treeStyles.dotShadow, "none");
  assert.equal(treeStyles.fontSize, "12.5px");
  assert.equal(treeStyles.fontWeight, "400");
  assert.equal(treeStyles.footerBackground, treeStyles.sidebarBackground);

  const settingsBefore = await cdp.eval(`(() => {
    const button = document.querySelector(".slide-separator-settings");
    button.scrollIntoView({ block: "center" });
    const rect = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      background: style.backgroundColor,
      border: style.borderTopColor
    };
  })()`);
  await sleep(150);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: settingsBefore.x, y: settingsBefore.y });
  await sleep(150);
  const settingsHover = await cdp.eval(`(() => {
    const style = getComputedStyle(document.querySelector(".slide-separator-settings:hover"));
    return { background: style.backgroundColor, border: style.borderTopColor };
  })()`);
  assert.equal(settingsHover.background, settingsBefore.background);
  assert.equal(settingsHover.border, settingsBefore.border);

  await cdp.eval(`(() => {
    const toggle = document.querySelector('[aria-label="切换右侧栏"]');
    if (toggle.getAttribute("aria-expanded") !== "true") toggle.click();
    document.getElementById("right-tab-toc")?.click();
  })()`);
  await cdp.waitFor(`document.querySelector('[aria-label="切换右侧栏"]').getAttribute("aria-expanded") === "true" && !!document.querySelector(".side-right [data-slide-toc]")`, "Slides 大纲展开");
  const outlineStyles = await cdp.eval(`({
    currentPages: Array.from(document.querySelectorAll(".side-right [data-slide-toc][aria-current='location']")).map((element) => getComputedStyle(element).boxShadow),
    currentHeadings: Array.from(document.querySelectorAll(".side-right [data-toc-heading][aria-current='location']")).map((element) => getComputedStyle(element).boxShadow),
    childBorders: Array.from(document.querySelectorAll(".side-right .slide-toc-children")).map((element) => getComputedStyle(element).borderLeftWidth)
  })`);
  assert(outlineStyles.currentPages.length > 0);
  assert(outlineStyles.currentPages.every((shadow) => shadow === "none"));
  assert(outlineStyles.currentHeadings.every((shadow) => shadow === "none"));
  assert(outlineStyles.childBorders.every((width) => width === "0px"));

  const footerStyles = await cdp.eval(`(() => {
    const sidebar = document.querySelector(".side-right");
    const footer = sidebar.querySelector("kbd").parentElement;
    return {
      sidebarBackground: getComputedStyle(sidebar).backgroundColor,
      footerBackground: getComputedStyle(footer).backgroundColor
    };
  })()`);
  assert.equal(footerStyles.footerBackground, footerStyles.sidebarBackground);

  const interactionStyles = { treeStyles, settingsBefore, settingsHover, outlineStyles, footerStyles };

  if (SCREENSHOT) {
    fs.mkdirSync(path.dirname(SCREENSHOT), { recursive: true });
    const screenshot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(SCREENSHOT, Buffer.from(screenshot.data, "base64"));
  }
  if (process.env.TYDORA_PROBE_TREE === "1") {
    // Local fixture: a top-level folder with a direct child note.
    const toggle = 'document.querySelector("[data-folded-toggle]")';
    const folder = 'document.querySelector(".tree-folder button[data-is-dir]")';
    const folderHeight = await cdp.eval(`${folder}.closest(".tree-folder").getBoundingClientRect().height`);
    const checkFoldHeight = async (state) => {
      const height = await cdp.eval(`${toggle}.getBoundingClientRect().height`);
      assert.equal(height, folderHeight / 2, state);
      console.log(`[PASS] ${state}: ${height}px / folder ${folderHeight}px`);
    };
    await cdp.eval(`if (!${toggle}.classList.contains("expanded")) ${toggle}.click()`);
    await cdp.waitFor('!!document.querySelector(".tree-folded-group .tree-row")', "folded note");
    await checkFoldHeight("expanded");
    assert.equal(await cdp.eval(`getComputedStyle(${toggle}, "::before").backgroundColor`), "rgb(33, 32, 30)");
    await cdp.eval(`${toggle}.click()`);
    await cdp.waitFor('!document.querySelector(".tree-folded-group")', "folded group collapse");
    await checkFoldHeight("collapsed");
    const foldPoint = await cdp.eval(`(() => {
      const rect = ${toggle}.getBoundingClientRect();
      return { x: rect.left + 30, y: rect.top + rect.height / 2 };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...foldPoint });
    await cdp.waitFor(`${toggle}.matches(":hover")`, "fold hover");
    await checkFoldHeight("hover");
    const child = 'document.querySelector(".tree-children .tree-row")';
    await cdp.eval(`if (${folder}.ariaExpanded !== "true") ${folder}.click()`);
    await cdp.waitFor("!!" + child, "nested note");
    await sleep(250);
    const point = await cdp.eval(`(() => {
      const rect = ${child}.getBoundingClientRect();
      return { x: rect.left + 30, y: rect.top + rect.height / 2 };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    const highlight = `getComputedStyle(${child}, "::before")`;
    assert.equal(await cdp.eval(`${highlight}.left`), "15px");
    assert.equal(await cdp.eval(`${highlight}.backgroundColor`), "rgb(42, 40, 38)");
    await cdp.eval(`${child}.querySelector("button").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }))`);
    await cdp.waitFor(`${child}.matches(".tree-row-selected")`, "Ctrl selection");
    assert.equal(await cdp.eval(`${highlight}.backgroundColor`), "rgb(33, 32, 30)");
    await cdp.eval(`${folder}.click()`);
    await cdp.waitFor(`!${child}`, "collapse");
    console.log("[PASS] nested hover, Ctrl selection and collapse");
  }

  assert.deepEqual(cdp.errors, [], `浏览器错误：${cdp.errors.join("\n")}`);
  console.log(JSON.stringify(styles, null, 2));
  console.log("[PASS] 编辑区背景、加粗、下划线与行内代码均使用 demo 对齐色");
  console.log(JSON.stringify(interactionStyles, null, 2));
  console.log("[PASS] 页面设置悬停无边框/背景变化，文件树与底栏对齐 demo，大纲无左侧强调线");
} catch (error) {
  probeError = error;
} finally {
  if (external) {
    cdp?.close();
    if (browserContextId) await external.send("Target.disposeBrowserContext", { browserContextId });
    external.close();
  } else if (cdp) {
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
