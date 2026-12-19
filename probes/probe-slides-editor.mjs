import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";
import { createInitialSlideDeck, parsePaperMeta, parseSlideDeck, parseTydoraDocument } from "../server/dist/shared.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOT_DIR = process.env.TYDORA_SLIDES_SHOT_DIR || "";
const BROWSER_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePdf() {
  const stream = "BT /F1 15 Tf 72 730 Td (P02 PDF upload regression) Tj ET";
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
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 2600), separators: document.querySelectorAll('[data-slide-separator]').length })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async setInput(selector, value) {
    await this.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("input not found: " + ${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(100);
  }

  async setSelect(selector, value) {
    await this.eval(`(() => {
      const select = document.querySelector(${JSON.stringify(selector)});
      if (!select) throw new Error("select not found: " + ${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify(value)});
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await sleep(120);
  }

  async key(key, code, virtualKey, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
  }

  async capture(name) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const { data } = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(path.join(SHOT_DIR, `${name}.png`), Buffer.from(data, "base64"));
  }

  async switchMode(mode) {
    const title = mode === "source" ? "源码模式 (Ctrl+/)" : "即时渲染 (Ctrl+/)";
    await this.eval(`document.querySelector('button[title=${JSON.stringify(title)}]').click()`);
    await this.waitFor(mode === "source" ? "!!document.querySelector('.cm-content')" : "!!document.querySelector('.ProseMirror')?.editor", `切换${mode}`);
    await sleep(150);
  }

  async replaceSource(value) {
    await this.eval(`document.querySelector('.cm-content').focus()`);
    await this.key("a", "KeyA", 65, 2);
    await this.send("Input.insertText", { text: value });
    await sleep(200);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-slides-editor-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

let server;
let browser;
let cdp;
let browserErrors = "";
let probeError = null;

try {
  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: false, buildId: "dev" });
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = fs.readFileSync(path.join(rootDir, "token"), "utf8").trim();
  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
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
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("tydora-blog-token", ${JSON.stringify(token)});`,
  });
  await cdp.send("Page.navigate", { url: `${base}/edit/` });
  await cdp.waitFor(`!!document.querySelector('button[title="新建文章"]')`, "编辑器加载");

  const createDocument = async (title, type, expectedSelector, pdfPath) => {
    await cdp.eval(`document.querySelector('button[title="新建文章"]').click()`);
    await cdp.waitFor(`!!document.querySelector('#tydora-new-title')`, `打开${type}新建页`);
    assert.equal(await cdp.eval(`document.querySelectorAll('input[name="document-type"]').length`), 3);
    await cdp.setInput("#tydora-new-title", title);
    await cdp.eval(`document.querySelector('label[data-doc-type="${type}"]').click()`);
    await sleep(100);
    if (type === "slides") {
      assert.equal(await cdp.eval(`!!document.querySelector('[data-pdf-input]')`), false);
      assert.equal(await cdp.eval(`!!document.querySelector('[data-slides-template-hint]')`), true);
      assert.equal(await cdp.eval(`!!document.querySelector('[data-template-option]')`), false);
    }
    if (type === "paper") {
      assert.equal(await cdp.eval(`!!document.querySelector('[data-pdf-input]')`), true);
      if (pdfPath) {
        const dom = await cdp.send("DOM.getDocument", { depth: 1 });
        const fileInput = await cdp.send("DOM.querySelector", { nodeId: dom.root.nodeId, selector: "[data-pdf-input]" });
        assert(fileInput.nodeId, "新建页未找到 PDF 上传控件");
        await cdp.send("DOM.setFileInputFiles", { nodeId: fileInput.nodeId, files: [pdfPath] });
        await cdp.waitFor(`document.querySelector('[data-pdf-selected]')?.textContent?.includes('p02-upload.pdf')`, "新建页 PDF 选择状态");
      }
    }
    await cdp.eval(`Array.from(document.querySelectorAll('button')).find((button) => button.textContent.includes('创建并开始写作')).click()`);
    await cdp.waitFor(expectedSelector, `创建${type}`);
    await sleep(200);
  };

  await createDocument("probe-slides", "slides", `!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="slides"]')`);
  const dashboardFocus = await cdp.eval(`(() => {
    const button = document.querySelector('.format-tool-button');
    button.focus();
    const style = getComputedStyle(button);
    return { outline: style.outlineStyle, shadow: style.boxShadow };
  })()`);
  assert.deepEqual(dashboardFocus, { outline: "none", shadow: "none" });
  const initial = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert.equal(initial, createInitialSlideDeck("probe-slides"));
  assert.deepEqual(parseSlideDeck(initial).errors, []);
  assert.equal(parseSlideDeck(initial).slides.length, 1);
  assert.equal(parseSlideDeck(initial).slides[0].layout, "cover");
  console.log("[PASS] 新建 Slides、合法初始 Markdown、无 PDF 与模板歧义");

  const customSource = [
    "---",
    "# keep document comment",
    "type: slides",
    "theme: auto # keep theme comment",
    'aspectRatio: "16:9"',
    "custom: keep-me",
    "nested:",
    "  keep: true",
    "---",
    "",
    "# One",
    "",
    "| $x$ | Label |",
    "| --- | --- |",
    "| $y^2$ | text $z$ |",
    "",
    "---",
    "layout: center # keep page layout comment",
    'background: "#101827"',
    "class: compact",
    "custom: keep-page",
    "nestedPage:",
    "  keep: true",
    "# keep trailing page comment",
    "---",
    "",
    "# Two",
    "",
    "***",
    "",
    "Ordinary rule",
    "",
    "---",
    "",
    "Three",
    "",
  ].join("\n");
  await cdp.switchMode("source");
  await cdp.replaceSource(customSource);
  await cdp.switchMode("wysiwym");
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 2 && document.querySelectorAll('.ProseMirror .slide-frontmatter-node').length === 1 && getComputedStyle(document.querySelector('.ProseMirror .slide-frontmatter-node')).display === 'none' && !document.querySelector('[data-dashboard-kind="slide-page"]')`, "Slides 自定义内容解析");
  assert.equal(await cdp.eval(`document.querySelectorAll('.ProseMirror table .katex').length`), 3);
  const tableMd = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert(tableMd.includes("| $x$ | Label |") && tableMd.includes("| $y^2$ | text $z$ |"), tableMd);
  console.log("[PASS] Slides table math round trip");
  await cdp.eval(`document.querySelector('.slide-separator-settings[data-open-slide-inspector="2"]').click()`);
  await cdp.waitFor(`document.querySelector('[data-current-slide-inspector]')?.textContent.includes('Slide 02') && !!document.querySelector('[data-current-slide-inspector] [data-slide-page-layout]')`, "打开第 2 页检查器");
  const rendered = await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    let pageRaw = '';
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'slideFrontmatter') pageRaw = node.attrs.raw;
    });
    return {
      md: editor.storage.markdown.getMarkdown(),
      labels: Array.from(document.querySelectorAll('hr[data-slide-separator]')).map((node) => ({ label: node.dataset.slideLabel, from: node.dataset.slideFrom, to: node.dataset.slideTo, text: node.parentElement.querySelector('.slide-separator-label')?.textContent })),
      pageRaw,
      pageCards: document.querySelectorAll('[data-dashboard-kind="slide-page"]').length,
      hiddenFrontmatter: Array.from(document.querySelectorAll('.ProseMirror .slide-frontmatter-node')).filter((node) => getComputedStyle(node).display === 'none').length,
      pageLayout: document.querySelector('[data-slide-page-layout]')?.value,
      pageBackground: document.querySelector('[data-slide-page-background]')?.value,
      pageClass: document.querySelector('[data-slide-page-class]')?.value,
      normalRules: Array.from(document.querySelectorAll('.ProseMirror hr')).filter((node) => !node.dataset.slideSeparator).length,
      bodyForm: !!document.querySelector('.ProseMirror .fm-slide-page-grid'),
      inspectorForm: !!document.querySelector('[data-current-slide-inspector] .fm-slide-page-grid'),
    };
  })()`);
  assert.deepEqual(rendered.labels.map((item) => [item.from, item.to]), [["1", "2"], ["2", "3"]]);
  assert(rendered.labels.every((item) => item.label.startsWith("SLIDE") && item.text === item.label));
  assert.equal(rendered.pageRaw, 'layout: center # keep page layout comment\nbackground: "#101827"\nclass: compact\ncustom: keep-page\nnestedPage:\n  keep: true\n# keep trailing page comment\n---');
  assert.equal(rendered.pageCards, 0);
  assert.equal(rendered.hiddenFrontmatter, 1);
  assert.equal(rendered.pageLayout, "center");
  assert.equal(rendered.pageBackground, "#101827");
  assert.equal(rendered.pageClass, "compact");
  assert.equal(rendered.normalRules, 1);
  assert.equal(rendered.bodyForm, false);
  assert.equal(rendered.inspectorForm, true);
  assert(rendered.md.includes('---\nlayout: center # keep page layout comment\nbackground: "#101827"\nclass: compact\ncustom: keep-page\nnestedPage:\n  keep: true\n# keep trailing page comment\n---\n\n# Two'));
  assert(rendered.md.includes("***\n\nOrdinary rule"));
  assert.deepEqual(parseSlideDeck(rendered.md).errors.map((error) => error.message), ["不支持的单页字段 custom", "不支持的单页字段 nestedPage"]);
  assert.equal(parseSlideDeck(rendered.md).slides.length, 3);
  assert.equal(parseSlideDeck(rendered.md).slides[1].layout, "center");
  assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('[data-dashboard-kind="slides"] .fm-generic-fields .fm-inline-value')).every((button) => button.disabled)`), true);
  assert.equal(await cdp.eval(`!!document.querySelector('[data-dashboard-kind="slides"] .fm-remove-property')`), false);
  assert.equal(await cdp.eval(`!!document.querySelector('[data-current-slide-inspector] [data-slide-theme], [data-current-slide-inspector] [data-slide-aspect-ratio]')`), false);
  console.log("[PASS] 隐藏重复单页卡片、保留 Frontmatter、右侧检查器与普通水平分割线");
  assert.equal(await cdp.eval(`getComputedStyle(document.querySelector('.fm-slide-background-kind')).color`), await cdp.eval(`getComputedStyle(document.querySelector('.fm-slide-page-background > span')).color`));
  await cdp.capture("background-control");

  await cdp.setSelect('select[data-slide-page-layout="1"]', "cover");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('layout: cover')`, "单页布局写回");
  await cdp.setSelect('select[data-slide-page-class="1"]', "lead");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('class: lead')`, "单页样式写回");
  await cdp.eval(`document.querySelector('[data-slide-page-background]').focus()`);
  await cdp.setInput('[data-slide-page-background="1"]', "#0f172a");
  await cdp.eval(`document.querySelector('[data-slide-page-background]').blur()`);
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('background: "#0f172a"')`, "单页背景写回");
  let pagePatched = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert.equal(parseSlideDeck(pagePatched).slides[1].layout, "cover");
  assert.equal(parseSlideDeck(pagePatched).slides[1].background, "#0f172a");
  assert.equal(parseSlideDeck(pagePatched).slides[1].className, "lead");
  console.log("[PASS] RightDrawer 仅修改当前页布局、背景、样式并与共享解析一致");

  assert.equal(await cdp.eval(`document.querySelector('[data-slide-page-background-color]').value`), "#0f172a");
  await cdp.setInput('[data-slide-page-background-color="1"]', "#2563eb");
  await cdp.waitFor(`document.querySelector('[data-slide-page-background]').value === '#2563eb' && document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('background: "#2563eb"')`, "颜色选择器同步文本与 Markdown");
  for (const [text, hex] of [["rgb(18, 52, 86)", "#123456"], ["hsl(120, 50%, 50%)", "#40bf40"], ["rebeccapurple", "#663399"]]) {
    await cdp.eval(`document.querySelector('[data-slide-page-background]').focus()`);
    await cdp.setInput('[data-slide-page-background="1"]', text);
    await cdp.eval(`document.querySelector('[data-slide-page-background]').blur()`);
    await cdp.waitFor(`document.querySelector('[data-slide-page-background-color]').value === ${JSON.stringify(hex)}`, `文本颜色 ${text} 同步选择器`);
  }
  console.log("[PASS] 颜色选择器与 HEX / RGB / HSL / 命名颜色文本双向同步");

  await cdp.eval(`document.querySelector('[data-slide-page-background]').focus()`);
  await cdp.setInput('[data-slide-page-background="1"]', "/assets/background.png");
  await cdp.eval(`document.querySelector('[data-slide-page-background]').blur()`);
  await cdp.waitFor(`document.querySelector('[data-slide-page-background-preview]').dataset.slidePageBackgroundPreview === 'image' && document.querySelector('[data-slide-page-background-color]').disabled`, "图片背景预览");
  assert((await cdp.eval(`document.querySelector('[data-slide-page-background-preview]').getAttribute('aria-label')`)).includes("图片预览"));
  assert((await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`)).includes('background: /assets/background.png'));
  assert.equal(await cdp.eval(`document.querySelector('[data-slide-page-background]').value`), "/assets/background.png");
  console.log("[PASS] 图片 URL 保留原文、显示可访问预览且不会误转为颜色");

  const beforeInvalid = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  await cdp.eval(`document.querySelector('[data-slide-page-background]').focus()`);
  await cdp.setInput('[data-slide-page-background="1"]', "not-a-color");
  await cdp.eval(`document.querySelector('[data-slide-page-background]').blur()`);
  await cdp.waitFor(`document.querySelector('.fm-slide-page-background [role="alert"]')?.textContent.includes('背景必须是')`, "无效背景错误");
  assert.equal(await cdp.eval(`document.querySelector('[data-slide-page-background]').value`), "not-a-color");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`), beforeInvalid);
  await cdp.eval(`document.querySelector('[data-slide-page-background-reset]').click()`);
  await cdp.waitFor(`!document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('background:') && document.querySelector('[data-slide-page-background]').value === ''`, "恢复默认背景");
  pagePatched = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert(pagePatched.includes("# keep document comment") && pagePatched.includes("custom: keep-me") && pagePatched.includes("nested:\n  keep: true"));
  assert(pagePatched.includes("custom: keep-page") && pagePatched.includes("nestedPage:\n  keep: true") && pagePatched.includes("# keep trailing page comment"));
  assert(pagePatched.includes("layout: cover # keep page layout comment") && pagePatched.includes("class: lead"));
  console.log("[PASS] 无效值保留原始 Frontmatter，恢复默认仅移除背景且保留其他字段");

  const secondPageBeforeFirst = parseSlideDeck(pagePatched).slides[1];
  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    let target = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'heading' && node.textContent === 'One') target = pos + 1;
    });
    editor.commands.setTextSelection(target);
  })()`);
  await cdp.waitFor(`document.querySelector('[data-current-slide-inspector]')?.textContent.includes('Slide 01') && document.querySelector('[data-slide-page-layout]')?.value === 'cover'`, "光标跨页自动识别首页");
  await cdp.setSelect('select[data-slide-page-layout="1"]', "default");
  await cdp.setInput('[data-slide-page-background-color="1"]', "#f8fafc");
  await cdp.setSelect('select[data-slide-page-class="1"]', "compact");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('background: "#f8fafc"')`, "首页配置写回");
  pagePatched = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  const firstPageDeck = parseSlideDeck(pagePatched);
  assert.equal(firstPageDeck.slides[0].layout, "default");
  assert.equal(firstPageDeck.slides[0].background, "#f8fafc");
  assert.equal(firstPageDeck.slides[0].className, "compact");
  assert.deepEqual(
    [firstPageDeck.slides[1].layout, firstPageDeck.slides[1].background, firstPageDeck.slides[1].className, firstPageDeck.slides[1].markdown],
    [secondPageBeforeFirst.layout, secondPageBeforeFirst.background, secondPageBeforeFirst.className, secondPageBeforeFirst.markdown],
  );
  assert.equal(await cdp.eval(`document.querySelectorAll('hr[data-slide-separator]').length`), 2);
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-dashboard-kind="slide-page"]').length`), 0);
  assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('.ProseMirror .slide-frontmatter-node')).filter((node) => getComputedStyle(node).display === 'none').length`), 2);
  console.log("[PASS] 光标跨页同步、首页显式配置与单页事务隔离");

  await cdp.eval(`document.querySelector('.slide-separator-settings[data-open-slide-inspector="2"]').click()`);
  await cdp.waitFor(`document.querySelector('[data-current-slide-inspector]')?.textContent.includes('Slide 02')`, "分隔符设置入口定位第 2 页");
  console.log("[PASS] Separator 设置入口定位正确页面");

  await cdp.setSelect('select[data-slide-theme="1"]', "dark");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('theme: dark # keep theme comment')`, "主题写回");
  const patched = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert(patched.includes("# keep document comment") && patched.includes("custom: keep-me") && patched.includes("nested:\n  keep: true"));
  assert.equal(patched.split("# One")[1], pagePatched.split("# One")[1]);
  assert.equal(await cdp.eval(`document.querySelector('select[data-slide-aspect-ratio="1"]').value`), "16:9");
  console.log("[PASS] Dashboard 主题与比例、未知字段、注释和正文无损");

  for (let round = 0; round < 3; round++) {
    await cdp.switchMode("source");
    await cdp.switchMode("wysiwym");
    assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`), patched);
    assert.equal(await cdp.eval(`document.querySelectorAll('hr[data-slide-separator]').length`), 2);
  }
  console.log("[PASS] 三次源码 / WYSIWYG 往返无分隔符或元数据丢失、重复");

  await cdp.eval(`document.getElementById('right-tab-toc').click()`);
  await cdp.waitFor(`document.querySelectorAll('[data-slide-toc-group]').length === 3`, "Slides 分组大纲");
  const outline = await cdp.eval(`Array.from(document.querySelectorAll('[data-slide-toc-group]')).map((group) => ({
    title: group.querySelector('[data-slide-toc]')?.textContent,
    headings: group.querySelectorAll('[data-toc-heading]').length,
  }))`);
  assert.deepEqual(outline, [
    { title: "01One", headings: 1 },
    { title: "02Two", headings: 1 },
    { title: "03无标题页", headings: 0 },
  ]);
  await cdp.eval(`document.querySelector('[data-slide-toc-group="2"] [data-toc-heading]').click()`);
  await cdp.waitFor(`document.querySelector('[data-slide-toc="2"]')?.getAttribute('aria-current') === 'location' && document.querySelector('[data-slide-toc-group="2"] [data-toc-heading]')?.getAttribute('aria-current') === 'location'`, "大纲子标题跳转与双激活状态");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.selection.$from.parent.textContent`), "Two");
  const activeStyles = await cdp.eval(`({
    slide: getComputedStyle(document.querySelector('[data-slide-toc="2"]')).boxShadow,
    heading: getComputedStyle(document.querySelector('[data-slide-toc-group="2"] [data-toc-heading]')).boxShadow,
  })`);
  assert.deepEqual(activeStyles, { slide: "none", heading: "none" });
  await cdp.eval(`document.querySelector('[data-slide-toc="3"]').click()`);
  await cdp.waitFor(`document.querySelector('[data-slide-toc="3"]')?.dataset.currentSlide === 'true'`, "无标题页跳转");
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-slide-toc][aria-current="location"]').length`), 1);
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-slide-toc-group] [data-toc-heading][aria-current="location"]').length`), 0);
  assert.equal(await cdp.eval(`document.querySelector('[data-slide-toc="2"]').getAttribute('aria-current')`), null);
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.selection.$from.parent.textContent`), "Three");
  await sleep(250);
  await cdp.capture("slides-outline");
  console.log("[PASS] Slides 大纲页码、标题子项、无标题页、跳转和不同激活状态");

  const beforeInsert = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    let target = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'heading' && node.textContent === 'Two') target = pos + node.nodeSize - 1;
    });
    if (target < 0) throw new Error('Two heading not found');
    editor.commands.setTextSelection(target);
    editor.commands.setHorizontalRule();
    let inserted = -1;
    editor.state.doc.forEach((node, offset) => {
      if (inserted < 0 && offset > target && node.type.name === 'horizontalRule' && node.attrs.marker === '---') inserted = offset;
    });
    window.__insertedSeparatorPos = inserted;
  })()`);
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 3`, "插入第三页分隔符");
  const insertedMd = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert(insertedMd.split("\n---\n").length > beforeInsert.split("\n---\n").length);
  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    editor.commands.setNodeSelection(window.__insertedSeparatorPos);
    editor.commands.deleteSelection();
  })()`);
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 2`, "删除第三页分隔符");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`), beforeInsert);
  console.log("[PASS] 分隔符插入、NodeSelection 删除及标准 --- 保存");

  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    let bodyIndex = 0;
    let target = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === 'frontmatter' && offset === 0) return;
      if (target < 0 && bodyIndex > 0 && node.type.name === 'horizontalRule' && node.attrs.marker === '---') target = offset;
      bodyIndex++;
    });
    if (target < 0) throw new Error('分页符节点不存在');
    editor.commands.setNodeSelection(target);
  })()`);
  await cdp.waitFor(`!!document.querySelector('.slide-separator-node.ProseMirror-selectednode .slide-separator-label')`, "Separator 选中态");
  assert.notEqual(await cdp.eval(`getComputedStyle(document.querySelector('.slide-separator-node.ProseMirror-selectednode .slide-separator-label')).boxShadow`), "none");
  await cdp.capture("separator-selected");
  console.log("[PASS] Separator NodeSelection 选中样式清晰");

  const beforeShortcut = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    let target = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent === 'Three') target = pos + node.nodeSize - 1;
    });
    editor.commands.focus();
    editor.commands.setTextSelection(target);
  })()`);
  await cdp.key("Enter", "Enter", 13, 2);
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 3 && document.querySelector('.ProseMirror').editor.state.selection.$from.parent.type.name === 'paragraph'`, "Ctrl+Enter 插入新页并定位正文");
  await cdp.eval(`document.getElementById('right-tab-meta').click()`);
  await cdp.waitFor(`document.querySelector('[data-current-slide-inspector]')?.textContent.includes('Slide 04')`, "新页检查器同步");
  assert.notEqual(await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`), beforeShortcut);
  await cdp.eval(`document.querySelector('.ProseMirror').editor.commands.focus()`);
  await cdp.key("z", "KeyZ", 90, 2);
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 2 && document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown() === ${JSON.stringify(beforeShortcut)}`, "撤销快捷键插页");

  await cdp.eval(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((item) => item.getAttribute('aria-label')?.startsWith('插入下一页 ('));
    if (!button) throw new Error('插入下一页按钮不存在');
    button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  })()`);
  await cdp.waitFor(`document.querySelector('[role="tooltip"]')?.textContent.includes('插入下一页') && document.querySelector('[role="tooltip"]')?.textContent.includes('Ctrl+Enter')`, "插页按钮平台快捷键 Tooltip");
  await cdp.capture("insert-slide-toolbar");
  await cdp.eval(`Array.from(document.querySelectorAll('button')).find((item) => item.getAttribute('aria-label')?.startsWith('插入下一页 (')).click()`);
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 3`, "工具栏插入新页");
  await cdp.key("z", "KeyZ", 90, 2);
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 2 && document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown() === ${JSON.stringify(beforeShortcut)}`, "撤销工具栏插页");
  console.log("[PASS] 真实 Ctrl+Enter、工具栏插页、光标位置、检查器同步与平台 Tooltip");

  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    window.__slidesReadonlyRaw = editor.state.doc.firstChild.attrs.raw;
    editor.setEditable(false);
  })()`);
  await cdp.waitFor(`document.querySelector('select[data-slide-theme="1"]').disabled && document.querySelector('select[data-slide-aspect-ratio="1"]').disabled && document.querySelector('select[data-slide-page-layout="1"]').disabled && document.querySelector('select[data-slide-page-class="1"]').disabled && document.querySelector('[data-slide-page-background="1"]').disabled && document.querySelector('[data-slide-page-background-color="1"]').disabled && document.querySelector('[data-slide-page-background-reset="1"]').disabled`, "Slides 只读 Dashboard");
  await cdp.setSelect('select[data-slide-theme="1"]', "light");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw`), await cdp.eval(`window.__slidesReadonlyRaw`));
  await cdp.eval(`document.querySelector('.ProseMirror').editor.setEditable(true)`);
  await cdp.waitFor(`!document.querySelector('select[data-slide-theme="1"]').disabled`, "恢复可编辑");
  console.log("[PASS] 动态只读禁用元数据修改且原文不变");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(250);
  await cdp.eval(`(() => {
    const toggle = document.querySelector('button[aria-label="切换右侧栏"]');
    if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
  })()`);
  await cdp.waitFor(`document.querySelector('[data-current-slide-inspector] [data-slide-page-layout]') && document.querySelector('.side-right').getBoundingClientRect().left < window.innerWidth`, "移动检查器可见");
  const mobileSizes = await cdp.eval(`(['select[data-slide-page-layout="1"]', '[data-slide-page-background="1"]', '[data-slide-page-background-reset="1"]', '.slide-separator-settings[data-open-slide-inspector]']).map((selector) => {
    const element = document.querySelector(selector);
    const rect = element?.getBoundingClientRect();
    return { selector, width: rect?.width, height: rect?.height };
  })`);
  assert(mobileSizes.slice(0, 3).every((item) => item.height >= 40));
  assert(mobileSizes[3].width >= 40 && mobileSizes[3].height >= 40);
  assert(await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth`));
  await cdp.capture("mobile-slide-inspector");
  console.log("[PASS] 390px 检查器与 Separator 触摸尺寸、无页面横向溢出");

  for (const viewport of [
    { width: 320, height: 700, mobile: true },
    { width: 1024, height: 768, mobile: false },
    { width: 1920, height: 1080, mobile: false },
  ]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.mobile });
    await sleep(300);
    await cdp.eval(`(() => {
      const toggle = document.querySelector('button[aria-label="切换右侧栏"]');
      if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
    })()`);
    await cdp.waitFor(`innerWidth === ${viewport.width} && !!document.querySelector('[data-current-slide-inspector] [data-slide-page-layout]')`, `${viewport.width}px 编辑器检查器`);
    const editorLayout = await cdp.eval(`(() => {
      const inspector = document.querySelector('[data-current-slide-inspector]').getBoundingClientRect();
      const separatorButton = document.querySelector('.slide-separator-settings[data-open-slide-inspector]').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > innerWidth + 1,
        inspectorVisible: inspector.width > 0 && inspector.height > 0 && inspector.left >= 0 && inspector.right <= innerWidth + 1,
        separatorTouch: { width: separatorButton.width, height: separatorButton.height },
      };
    })()`);
    assert.equal(editorLayout.overflow, false, `${viewport.width}px：${JSON.stringify(editorLayout)}`);
    assert.equal(editorLayout.inspectorVisible, true, `${viewport.width}px：${JSON.stringify(editorLayout)}`);
    if (viewport.mobile) assert(editorLayout.separatorTouch.width >= 40 && editorLayout.separatorTouch.height >= 40, JSON.stringify(editorLayout));
    await cdp.capture(`p05-editor-${viewport.width}`);
  }
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(250);
  console.log("[PASS] P05 编辑器 1920 / 1024 / 390 / 320px 检查器可见、无横向溢出与窄屏触摸热区");

  await cdp.switchMode("source");
  await cdp.replaceSource(patched.replace("theme: dark", "theme: sepia"));
  await cdp.switchMode("wysiwym");
  await cdp.waitFor(`document.querySelector('[data-slide-meta-error]')?.innerText.includes('sepia')`, "非法主题提示");
  await cdp.setSelect('select[data-slide-theme="1"]', "light");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('theme: light') && !document.querySelector('[data-slide-meta-error]')`, "非法主题修复");
  await cdp.switchMode("source");
  await cdp.replaceSource("---\ntype: slides\ntheme: 'broken\n---\n\nBroken body");
  await cdp.switchMode("wysiwym");
  await cdp.waitFor(`document.querySelector('.fm-dashboard-wrapper.is-invalid')?.innerText.includes('未闭合')`, "损坏 YAML 降级");
  await cdp.eval(`Array.from(document.querySelectorAll('.fm-invalid-heading button')).find((button) => button.textContent.includes('切至源码修复')).click()`);
  await cdp.waitFor(`document.querySelector('.cm-content')?.innerText.includes('Broken body')`, "源码修复入口");
  console.log("[PASS] 非法字段白名单修复与损坏 YAML 源码入口");

  await cdp.switchMode("wysiwym");
  await createDocument("probe-normal", "normal", `!!document.querySelector('.ProseMirror')`);
  assert.equal(await cdp.eval(`!!document.querySelector('[data-dashboard-kind="slides"]')`), false);
  await cdp.switchMode("source");
  await cdp.replaceSource("Normal before\n\n---\n\nNormal after");
  await cdp.switchMode("wysiwym");
  assert.equal(await cdp.eval(`document.querySelectorAll('hr[data-slide-separator]').length`), 0);
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`), "Normal before\n\n---\n\nNormal after");
  const beforeGlobalShortcuts = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  await cdp.key("/", "Slash", 191, 2);
  await cdp.waitFor(`!!document.querySelector('.cm-content')`, "Ctrl+/ 切换源码");
  await cdp.key("/", "Slash", 191, 2);
  await cdp.waitFor(`!!document.querySelector('.ProseMirror')?.editor`, "Ctrl+/ 返回即时渲染");
  await cdp.key("F", "KeyF", 70, 10);
  await cdp.waitFor(`document.getElementById('right-tab-search')?.getAttribute('aria-selected') === 'true' && document.activeElement?.getAttribute('aria-label') === '全局搜索'`, "Ctrl+Shift+F 打开并聚焦全局搜索");
  await cdp.key(",", "Comma", 188, 2);
  await cdp.waitFor(`!!document.querySelector('[role="dialog"][aria-label="工作台设置"]')`, "Ctrl+, 打开设置");
  await cdp.key(",", "Comma", 188, 2);
  await cdp.waitFor(`!document.querySelector('[role="dialog"][aria-label="工作台设置"]')`, "Ctrl+, 关闭设置");
  await cdp.key("k", "KeyK", 75, 2);
  await cdp.waitFor(`!!document.querySelector('[role="dialog"][aria-label="插入超链接"]')`, "Ctrl+K 打开插入链接");
  await cdp.key("Escape", "Escape", 27);
  await cdp.waitFor(`!document.querySelector('[role="dialog"][aria-label="插入超链接"]')`, "Escape 关闭插入链接");
  await cdp.key("s", "KeyS", 83, 2);
  await cdp.waitFor(`!!document.querySelector('[data-save-status="saved"]')`, "Ctrl+S 手动保存");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`), beforeGlobalShortcuts);
  console.log("[PASS] Ctrl+/、Ctrl+Shift+F、Ctrl+,、Ctrl+K、Ctrl+S 全局快捷键无冲突且普通文档 Markdown 不变");

  await cdp.key("Enter", "Enter", 13, 2);
  const normalAfterModEnter = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert.equal((normalAfterModEnter.match(/\n---\n/g) || []).length, (beforeGlobalShortcuts.match(/\n---\n/g) || []).length);
  assert.equal(await cdp.eval(`document.querySelectorAll('hr[data-slide-separator], [data-slide-frontmatter]').length`), 0);
  assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('button')).some((button) => button.getAttribute('aria-label')?.startsWith('插入下一页 ('))`), false);
  console.log("[PASS] 普通文档 Mod+Enter 不转为 Slides 分页，HR 与工具栏保持普通模式");

  await cdp.eval(`document.querySelector('.workspace-publish-button').click()`);
  await cdp.waitFor(`location.pathname === '/probe-normal.html' && document.readyState === 'complete' && !!document.querySelector('.article-shell')`, "普通博客通过工作台发布并跳转前台", 20000);
  const normalPublicResponse = await fetch(`${base}/probe-normal.html`);
  assert.equal(normalPublicResponse.status, 200);
  const normalPublicHtml = await normalPublicResponse.text();
  assert(normalPublicHtml.includes('class="article-shell"') && normalPublicHtml.includes("Normal before") && normalPublicHtml.includes("Normal after"));
  assert(!normalPublicHtml.includes("slides.css") && !normalPublicHtml.includes("slides.js"));
  await cdp.send("Page.navigate", { url: `${base}/probe-normal.html` });
  await cdp.waitFor(`document.readyState === 'complete' && !!document.querySelector('.article-shell')`, "普通博客前台阅读");
  assert.equal(await cdp.eval(`document.querySelector('.article-shell').innerText.includes('Normal before') && document.querySelector('.article-shell').innerText.includes('Normal after')`), true);
  await cdp.capture("p05-normal-public-1440");
  await cdp.send("Page.navigate", { url: `${base}/edit/` });
  await cdp.waitFor(`!!document.querySelector('button[title="新建文章"]')`, "普通博客发布后返回工作台");
  console.log("[PASS] 普通博客创建、编辑、保存、工作台发布与 Production 根路径阅读完整链路");

  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfPath = path.join(tmp, "p02-upload.pdf");
  fs.writeFileSync(pdfPath, pdf);
  await createDocument("probe-paper", "paper", `!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="paper"]')`, pdfPath);
  assert.equal(await cdp.eval(`!!document.querySelector('[data-dashboard-kind="slides"]')`), false);
  await cdp.waitFor(`document.querySelector('.ProseMirror')?.editor?.state.doc.firstChild.attrs.raw.includes('${pdfHash}') && !!document.querySelector('.pdf-page')`, "创建 Paper 后自动上传 PDF", 20000);
  console.log("[PASS] 普通文档水平分割线、Paper 创建、真实 PDF 上传与阅读器回归");

  for (let attempt = 0; attempt < 60; attempt++) {
    const slidesPath = path.join(rootDir, "vault", "probe-slides.tydora");
    if (fs.existsSync(slidesPath)) {
      const body = parseTydoraDocument(fs.readFileSync(slidesPath, "utf8")).body;
      if (body.includes("Broken body")) break;
    }
    await sleep(150);
  }
  const savedSlides = parseTydoraDocument(fs.readFileSync(path.join(rootDir, "vault", "probe-slides.tydora"), "utf8")).body;
  assert(savedSlides.includes("Broken body"));
  assert(fs.existsSync(path.join(rootDir, "vault", "probe-normal.tydora")));
  assert(fs.existsSync(path.join(rootDir, "vault", "probe-paper.tydora")));
  let savedPaperMeta;
  for (let attempt = 0; attempt < 60; attempt++) {
    const paperBody = parseTydoraDocument(fs.readFileSync(path.join(rootDir, "vault", "probe-paper.tydora"), "utf8")).body;
    savedPaperMeta = parsePaperMeta(paperBody);
    if (savedPaperMeta?.pdfHash === pdfHash) break;
    await sleep(150);
  }
  assert.equal(savedPaperMeta?.pdfHash, pdfHash);
  assert(savedPaperMeta?.pdfUrl);
  assert(fs.existsSync(path.join(staticDir, savedPaperMeta.pdfUrl.replace(/^\/+/, ""))));
  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  assert.deepEqual(cdp.consoleErrors, [], `浏览器 Console 错误：${cdp.consoleErrors.join("\n")}`);
  console.log("[PASS] 临时 Vault 自动保存、浏览器零运行异常与零 Console 错误");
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
  if (server) await new Promise((resolve) => server.close(resolve));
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
