import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";
import { parsePaperMeta, parseSlideDeck, parseTydoraDocument } from "../server/dist/shared.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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
  const initial = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert.equal(initial, '---\ntype: slides\ntheme: auto\naspectRatio: "16:9"\n---\n\n# probe-slides\n\n\n\n');
  assert.deepEqual(parseSlideDeck(initial).errors, []);
  assert.equal(parseSlideDeck(initial).slides.length, 1);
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
    "---",
    "layout: center",
    'background: "#101827"',
    "class: compact",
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
    "# Three",
    "",
  ].join("\n");
  await cdp.switchMode("source");
  await cdp.replaceSource(customSource);
  await cdp.switchMode("wysiwym");
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 2 && !!document.querySelector('[data-dashboard-kind="slide-page"]')`, "Slides 自定义内容解析");
  const rendered = await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    let pageRaw = '';
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'slideFrontmatter') pageRaw = node.attrs.raw;
    });
    return {
      md: editor.storage.markdown.getMarkdown(),
      labels: Array.from(document.querySelectorAll('hr[data-slide-separator]')).map((node) => ({ label: node.dataset.slideLabel, from: node.dataset.slideFrom, to: node.dataset.slideTo, pseudo: getComputedStyle(node, '::after').content })),
      pageRaw,
      pageTitle: document.querySelector('[data-dashboard-kind="slide-page"] .fm-heading-title')?.textContent,
      pageLayout: document.querySelector('[data-slide-page-layout]')?.value,
      pageBackground: document.querySelector('[data-slide-page-background]')?.value,
      pageClass: document.querySelector('[data-slide-page-class]')?.value,
      normalRules: Array.from(document.querySelectorAll('.ProseMirror hr')).filter((node) => !node.dataset.slideSeparator).length,
    };
  })()`);
  assert.deepEqual(rendered.labels.map((item) => [item.from, item.to]), [["1", "2"], ["2", "3"]]);
  assert(rendered.labels.every((item) => item.label.includes("下一页") && item.pseudo.includes("下一页")));
  assert.equal(rendered.pageRaw, 'layout: center\nbackground: "#101827"\nclass: compact\n---');
  assert.equal(rendered.pageTitle, "第 2 页设置");
  assert.equal(rendered.pageLayout, "center");
  assert.equal(rendered.pageBackground, "#101827");
  assert.equal(rendered.pageClass, "compact");
  assert.equal(rendered.normalRules, 1);
  assert(rendered.md.includes('---\nlayout: center\nbackground: "#101827"\nclass: compact\n---\n\n# Two'));
  assert(rendered.md.includes("***\n\nOrdinary rule"));
  assert.deepEqual(parseSlideDeck(rendered.md).errors, []);
  assert.equal(parseSlideDeck(rendered.md).slides.length, 3);
  assert.equal(parseSlideDeck(rendered.md).slides[1].layout, "center");
  assert.equal(await cdp.eval(`Array.from(document.querySelectorAll('[data-dashboard-kind="slides"] .fm-generic-fields .fm-inline-value')).every((button) => button.disabled)`), true);
  assert.equal(await cdp.eval(`!!document.querySelector('[data-dashboard-kind="slides"] .fm-remove-property')`), false);
  console.log("[PASS] 顶层分页视觉、动态页码、单页属性仪表盘与普通水平分割线");

  await cdp.setSelect('select[data-slide-page-layout="1"]', "cover");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('layout: cover')`, "单页布局写回");
  await cdp.setSelect('select[data-slide-page-class="1"]', "lead");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('class: lead')`, "单页样式写回");
  await cdp.eval(`document.querySelector('[data-slide-page-background]').focus()`);
  await cdp.setInput('[data-slide-page-background="1"]', "#0f172a");
  await cdp.eval(`document.querySelector('[data-slide-page-background]').blur()`);
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown().includes('background: "#0f172a"')`, "单页背景写回");
  const pagePatched = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert.equal(parseSlideDeck(pagePatched).slides[1].layout, "cover");
  assert.equal(parseSlideDeck(pagePatched).slides[1].background, "#0f172a");
  assert.equal(parseSlideDeck(pagePatched).slides[1].className, "lead");
  console.log("[PASS] 单页 Dashboard 布局、背景、样式写回与共享解析结果一致");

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

  const beforeInsert = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    let target = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'heading' && node.textContent === 'Three') target = pos + node.nodeSize - 1;
    });
    if (target < 0) throw new Error('Three heading not found');
    editor.commands.setTextSelection(target);
    editor.commands.setHorizontalRule();
  })()`);
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 3`, "插入第三页分隔符");
  const insertedMd = await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`);
  assert(insertedMd.split("\n---\n").length > beforeInsert.split("\n---\n").length);
  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    let target = -1;
    editor.state.doc.forEach((node, offset) => { if (node.type.name === 'horizontalRule' && node.attrs.marker === '---') target = offset; });
    editor.commands.setNodeSelection(target);
    editor.commands.deleteSelection();
  })()`);
  await cdp.waitFor(`document.querySelectorAll('hr[data-slide-separator]').length === 2`, "删除第三页分隔符");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`), beforeInsert);
  console.log("[PASS] 分隔符插入、NodeSelection 删除及标准 --- 保存");

  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    window.__slidesReadonlyRaw = editor.state.doc.firstChild.attrs.raw;
    editor.setEditable(false);
  })()`);
  await cdp.waitFor(`document.querySelector('select[data-slide-theme="1"]').disabled && document.querySelector('select[data-slide-aspect-ratio="1"]').disabled && document.querySelector('select[data-slide-page-layout="1"]').disabled && document.querySelector('select[data-slide-page-class="1"]').disabled && document.querySelector('[data-slide-page-background="1"]').disabled`, "Slides 只读 Dashboard");
  await cdp.setSelect('select[data-slide-theme="1"]', "light");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw`), await cdp.eval(`window.__slidesReadonlyRaw`));
  await cdp.eval(`document.querySelector('.ProseMirror').editor.setEditable(true)`);
  await cdp.waitFor(`!document.querySelector('select[data-slide-theme="1"]').disabled`, "恢复可编辑");
  console.log("[PASS] 动态只读禁用元数据修改且原文不变");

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
  console.log("[PASS] 临时 Vault 自动保存与浏览器零运行异常");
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
