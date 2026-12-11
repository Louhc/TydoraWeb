import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_CANDIDATES = [
  process.env.BROWSER_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const browserExe = BROWSER_CANDIDATES.find((candidate) => existsSync(candidate));
assert.ok(browserExe, "Chrome/Edge executable not found");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`等待 ${url} 超时`);
}

async function waitFor(check, description, timeoutMs = 15000) {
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

  async key(key, code, windowsVirtualKeyCode, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode,
      modifiers,
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode,
      modifiers,
    });
    await sleep(60);
  }

  async typeText(text) {
    for (const char of text) {
      if (char === " ") {
        await this.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: " ",
          code: "Space",
          text: " ",
          windowsVirtualKeyCode: 32,
        });
        await this.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: " ",
          code: "Space",
          windowsVirtualKeyCode: 32,
        });
      } else {
        await this.send("Input.insertText", { text: char });
      }
      await sleep(45);
    }
  }

  async setInput(selector, value) {
    await this.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("input not found: " + ${JSON.stringify(selector)});
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(80);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // already closed
    }
  }
}

const tmpRoot = await mkdtemp(path.join(process.env.TYDORA_PROBE_TMP || os.tmpdir(), "tydora-p03-tags-"));
const rootDir = path.join(tmpRoot, "blog");
const staticDir = path.join(tmpRoot, "static");
const assetsDir = path.join(staticDir, "assets");
const profileDir = path.join(tmpRoot, "browser-profile");
let server;
let browser;
let page;
let probeError = null;

try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });
  const origin = `http://127.0.0.1:${server.address().port}/demo`;
  const buildId = (await (await fetch(`${origin}/api/version`)).json()).buildId;

  async function api(method, apiPath, body) {
    const response = await fetch(`${origin}${apiPath}`, {
      method,
      headers: { "content-type": "application/json", "x-client-version": buildId },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }

  async function create(slug, title, md) {
    const result = await api("POST", "/api/notes", { slug, title, md });
    assert.equal(result.status, 201, `create ${slug}: ${JSON.stringify(result.data)}`);
    return result.data;
  }

  const editorMd = "---\ntitle: P03 Editor\ntags: [yaml-only]\n---";
  const legacyMd = "---\ntitle: Legacy Existing\ntags: [yaml] # keep\ncustom: keep\n...\n#legacy\n\n#yaml\n";
  const plainMd = "# Legacy H1\n\n#old\n\nPlain body";
  const readOnlyMd = "---\ntitle: Read Only\ntags: [yaml]\n---\n#legacy";
  const slidesMd = [
    "---",
    "title: P03 Deck",
    "tags: [deck-yaml]",
    "type: slides",
    "theme: auto",
    'aspectRatio: "16:9"',
    "---",
    "# Cover",
    "",
    "#body-only",
    "",
    "---",
    "layout: center",
    "tags: [page-only]",
    "---",
    "## Page",
  ].join("\n");
  await create("target", "Target Note", "---\ntitle: Target Note\ntags: []\n---\n# Target");
  await create("p03-editor", "P03 Editor", editorMd);
  await create("p03-legacy", "Legacy Existing", legacyMd);
  await create("p03-plain", "Legacy H1", plainMd);
  const readOnlyCreated = await create("p03-read-only", "Read Only", readOnlyMd);
  assert.equal((await api("POST", "/api/notes/protect", { slug: "p03-read-only", protected: true })).status, 200);
  await create("p03-slides", "P03 Deck", slidesMd);

  browser = spawn(browserExe, [
    "--headless=new",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: "ignore" });

  let cdpPort = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    const activePort = path.join(profileDir, "DevToolsActivePort");
    if (existsSync(activePort)) {
      cdpPort = Number((await readFile(activePort, "utf8")).split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert.ok(cdpPort, "CDP 未启动");
  const cdpBase = `http://127.0.0.1:${cdpPort}`;
  await waitForHttp(`${cdpBase}/json/list`);
  const target = await (await fetch(`${cdpBase}/json/new?about:blank`, { method: "PUT" })).json();
  page = new CDP(target.webSocketDebuggerUrl);
  await page.send("Runtime.enable");
  await page.send("Page.enable");

  async function navigate(slug, expectedTitle) {
    await page.send("Page.navigate", { url: `${origin}/edit/?file=${encodeURIComponent(slug)}` });
    await waitFor(
      () => page.eval(`document.querySelector("[data-display-title]")?.textContent === ${JSON.stringify(expectedTitle)} && !!document.querySelector(".ProseMirror")?.editor`),
      `打开 ${slug}`,
    );
  }

  async function focusEditorEnd() {
    await page.eval(`document.querySelector(".ProseMirror").editor.commands.focus("end")`);
    await sleep(80);
  }

  await navigate("p03-editor", "P03 Editor");
  await page.eval(`(() => {
    window.__p03TagEvents = [];
    for (const name of ["tag-trigger", "tag-click", "tag-hover", "tag-hover-end"]) {
      window.addEventListener(name, () => window.__p03TagEvents.push(name));
    }
  })()`);
  await focusEditorEnd();
  await page.typeText("# H1");
  await waitFor(() => page.eval(`document.querySelector(".ProseMirror h1")?.textContent === "H1"`), "Markdown H1");
  await page.key("Enter", "Enter", 13);
  await page.typeText("## H2");
  await waitFor(() => page.eval(`document.querySelector(".ProseMirror h2")?.textContent === "H2"`), "Markdown H2");
  await page.key("Enter", "Enter", 13);
  await page.typeText("prefix #AI ");
  await waitFor(() => page.eval(`document.querySelector(".ProseMirror")?.textContent.includes("prefix #AI")`), "正文普通 #AI 文本");
  assert.equal(await page.eval(`!!document.querySelector(".tag-autocomplete, .md-tag, span[data-tag]")`), false);
  assert.equal(await page.eval(`document.querySelector(".ProseMirror").editor.schema.nodes.tag === undefined`), true);
  assert.deepEqual(await page.eval(`window.__p03TagEvents`), []);
  assert.equal(await page.eval(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown().includes("prefix #AI")`), true);

  const copied = await page.eval(`(async () => {
    const editorDom = document.querySelector(".ProseMirror");
    const paragraph = [...editorDom.querySelectorAll("p")].find((node) => node.textContent.includes("prefix #AI"));
    editorDom.focus();
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const data = new DataTransfer();
    editorDom.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
    return { plain: data.getData("text/plain"), html: data.getData("text/html") };
  })()`);
  assert.ok(copied.plain.includes("prefix #AI"), JSON.stringify(copied));
  assert.doesNotMatch(copied.html, /md-tag|data-tag/);

  await focusEditorEnd();
  await page.key("Enter", "Enter", 13);
  await page.typeText("[[Tar");
  await waitFor(() => page.eval(`document.querySelector(".wiki-autocomplete")?.textContent.includes("Target Note")`), "WikiLink 自动补全");
  await page.key("Enter", "Enter", 13);
  await waitFor(() => page.eval(`document.querySelector(".ProseMirror .wiki-link")?.textContent.includes("Target Note")`), "WikiLink 插入");
  assert.deepEqual(await page.eval(`window.__p03TagEvents`), []);
  console.log("[PASS] 正文 #AI 无节点/补全/事件，H1/H2、复制和 WikiLink 正常");

  await waitFor(async () => (await api("GET", "/api/notes/p03-editor")).data.md.includes("prefix #AI"), "普通文本自动保存");
  assert.equal((await api("GET", "/api/search?q=%23AI")).data.totalFiles, 0);
  assert.equal((await api("GET", "/api/search?q=%23yaml-only")).data.totalFiles, 1);

  await page.eval(`document.querySelector("#right-tab-search").click()`);
  await page.setInput('input[aria-label="全局搜索"]', "");
  await waitFor(() => page.eval(`[...document.querySelectorAll("#right-panel-search button")].some((button) => button.textContent.trim() === "#yaml-only")`), "YAML 快捷标签");
  await page.eval(`[...document.querySelectorAll("#right-panel-search button")].find((button) => button.textContent.trim() === "#yaml-only").click()`);
  await waitFor(() => page.eval(`document.querySelector('button[title="p03-editor"]') !== null`), "全局 #tag 搜索命中 YAML 标签");
  await page.setInput('input[aria-label="全局搜索"]', "#AI");
  await waitFor(() => page.eval(`document.querySelector("#right-panel-search")?.textContent.includes("命中 0 篇文章")`), "正文 #AI 不作为标签搜索");

  await page.eval(`document.querySelector("#right-tab-meta").click()`);
  assert.equal(await page.eval(`!!document.querySelector("[data-tags-toggle-all], [data-all-tag]")`), false);
  await page.eval(`document.querySelector('button[aria-label="展开文档属性"]')?.click()`);
  await page.setInput('input[aria-label="+ 标签"]', "search-two");
  await page.key("Enter", "Enter", 13);
  await waitFor(() => page.eval(`document.querySelector(".ProseMirror").editor.state.doc.firstChild.attrs.raw.includes("search-two")`), "YAML 标签写回");
  await waitFor(async () => (await api("GET", "/api/search?q=%23search-two")).data.totalFiles === 1, "YAML 标签编辑后索引更新");
  console.log("[PASS] RightDrawer 无标签增删区，YAML 编辑、快捷筛选与全局搜索均为 YAML-only");

  await navigate("p03-legacy", "Legacy Existing");
  const legacyEditorText = await page.eval(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown()`);
  assert.ok(legacyEditorText.includes("#legacy\n\n#yaml"));
  assert.equal(legacyEditorText.includes(" #legacy"), false);
  assert.equal(await page.eval(`!!document.querySelector(".md-tag, span[data-tag]")`), false);
  await page.eval(`document.querySelector("#right-tab-meta").click()`);
  await waitFor(() => page.eval(`document.querySelector('[data-migrate-legacy-tags="1"]')?.textContent.includes("迁移 1 个")`), "已有 YAML 的旧标签迁移入口");
  await page.eval(`document.querySelector('[data-migrate-legacy-tags="1"]').click()`);
  const migratedLegacy = legacyMd.replace("tags: [yaml] # keep", "tags: [yaml, legacy] # keep");
  await waitFor(async () => (await api("GET", "/api/notes/p03-legacy")).data.md === migratedLegacy, "已有 YAML 迁移保存");
  assert.equal((await api("GET", "/api/notes/p03-legacy")).data.md.slice(-"#legacy\n\n#yaml\n".length), "#legacy\n\n#yaml\n");
  assert.equal(await page.eval(`!!document.querySelector("[data-migrate-legacy-tags]")`), false);
  console.log("[PASS] 已有 YAML 单独迁移、去重、幂等且正文逐字节不变");

  await navigate("p03-plain", "Legacy H1");
  assert.equal(await page.eval(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown()`), plainMd);
  await page.eval(`document.querySelector("#right-tab-meta").click()`);
  await page.eval(`document.querySelector('[data-add-frontmatter="1"]').click()`);
  const migratedPlain = "---\ntitle: Legacy H1\ntags: [old]\n---\n# Legacy H1\n\n#old\n\nPlain body";
  await waitFor(async () => (await api("GET", "/api/notes/p03-plain")).data.md === migratedPlain, "无 YAML 文档迁移保存");
  console.log("[PASS] 无 YAML 文档添加属性仍合并且保留旧正文");

  await navigate("p03-read-only", "Read Only");
  await page.eval(`document.querySelector("#right-tab-meta").click()`);
  await waitFor(() => page.eval(`document.querySelector('[data-migrate-legacy-tags="1"]')?.disabled === true`), "只读迁移按钮禁用");
  await page.eval(`document.querySelector('[data-migrate-legacy-tags="1"]').click()`);
  await sleep(250);
  assert.equal((await api("GET", "/api/notes/p03-read-only")).data.md, readOnlyMd);
  const denied = await api("PUT", "/api/notes/p03-read-only", {
    title: "Read Only",
    md: "denied",
    expectedRevision: readOnlyCreated.revision,
    expectedDocId: readOnlyCreated.docId,
  });
  assert.equal(denied.status, 403);
  console.log("[PASS] 只读文档 UI 与服务端均禁止迁移");

  for (const slug of ["p03-editor", "p03-legacy", "p03-slides"]) {
    assert.equal((await api("POST", "/api/publish", { slug })).status, 200);
  }
  const home = await (await fetch(`${origin}/`)).text();
  for (const tag of ["yaml-only", "search-two", "legacy", "deck-yaml"]) {
    assert.ok(home.includes(`data-tag="${tag}"`), `首页缺少 YAML 标签 ${tag}`);
  }
  for (const tag of ["AI", "body-only", "page-only"]) {
    assert.equal(home.includes(`data-tag="${tag}"`), false, `首页误入正文/单页标签 ${tag}`);
  }
  const article = await (await fetch(`${origin}/p03-editor.html`)).text();
  assert.match(article, /<p>prefix #AI<\/p>/);
  assert.doesNotMatch(article, /class="md-tag"/);
  const deck = await (await fetch(`${origin}/p03-slides.html`)).text();
  assert.match(deck, /<p>#body-only<\/p>/);
  assert.ok(deck.includes("?tag=deck-yaml"));
  assert.equal(deck.includes("?tag=body-only"), false);
  assert.equal(deck.includes("?tag=page-only"), false);

  await page.send("Page.navigate", { url: `${origin}/` });
  await waitFor(() => page.eval(`!!document.querySelector('.tag-pill[data-tag="yaml-only"]')`), "首页标签筛选条");
  assert.equal(await page.eval(`document.querySelector('.tag-pill[data-tag="yaml-only"] .tag-pill-count')?.textContent`), "1");
  await page.eval(`document.querySelector('.tag-pill[data-tag="yaml-only"]').click()`);
  await waitFor(() => page.eval(`document.querySelectorAll(".post-item:not([hidden])").length === 1`), "首页 YAML 标签过滤");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".post-item:not([hidden]) .post-item-link")].map((node) => node.textContent)`), ["P03 Editor"]);
  assert.equal(await page.eval(`document.querySelector('.tag-pill[data-tag="yaml-only"]').getAttribute("aria-pressed")`), "true");
  assert.equal(await page.eval(`document.getElementById("post-count-badge")?.textContent`), "1 篇");
  console.log("[PASS] 首页过滤、普通文章和 Slides 仅展示文档级 YAML 标签");

  assert.deepEqual(page.errors, []);
  console.log("PASS P03 browser: plain body tags, YAML-only index/search/SSG, safe migration and read-only protection");
} catch (error) {
  probeError = error;
} finally {
  if (page) await page.send("Browser.close").catch(() => {});
  if (browser && browser.exitCode === null) {
    await Promise.race([
      new Promise((resolve) => browser.once("exit", resolve)),
      sleep(3000).then(() => browser.kill()),
    ]);
  }
  page?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
}

if (probeError) throw probeError;
