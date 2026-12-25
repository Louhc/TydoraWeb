import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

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
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += "xref\n0 5\n0000000000 65535 f \n";
  pdf += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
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
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 2200), dashboard: document.querySelector('.fm-dashboard-wrapper')?.innerText })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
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

  async key(key, code, virtualKey, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey, modifiers });
  }

  async switchMode(mode) {
    const title = mode === "source" ? "源码模式 (Ctrl+/)" : "即时渲染 (Ctrl+/)";
    await this.eval(`document.querySelector('button[title=${JSON.stringify(title)}]').click()`);
    await this.waitFor(mode === "source" ? "!!document.querySelector('.cm-content')" : "!!document.querySelector('.ProseMirror')?.editor", `切换${mode}`);
  }

  async editInline(label, value) {
    await this.eval(`(() => {
      const button = Array.from(document.querySelectorAll('.fm-inline-value')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(`${label}，点击编辑`)});
      if (!button) throw new Error("inline button not found: " + ${JSON.stringify(label)});
      button.click();
    })()`);
    const selector = `input[aria-label="${label}"]`;
    await this.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, `打开${label}编辑`);
    await this.setInput(selector, value);
    await this.eval(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
    await sleep(100);
  }

  async replaceSource(value) {
    await this.eval(`document.querySelector('.cm-content').focus()`);
    await this.key("a", "KeyA", 65, 2);
    await this.send("Input.insertText", { text: value });
    await sleep(150);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-frontmatter-dashboard-"));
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
  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  const writeNote = (slug, body) => {
    fs.writeFileSync(path.join(rootDir, "vault", `${slug}.tydora`), shared.serializeTydoraDocument(shared.createTydoraDocument({
      title: slug,
      body,
      docId: `${slug}-doc`,
    })));
  };

  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/00000000-0000-4000-8000-0000000000f3/${pdfHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", "00000000-0000-4000-8000-0000000000f3", `${pdfHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, pdf);
  const meta = {
    ...shared.createPaperMeta("Original Paper"),
    authors: ["Original Author"],
    year: 2024,
    venue: "Original Venue",
    pdfUrl,
    pdfHash,
    pageCount: 2,
    readingProgress: {
      ...shared.createPaperMeta().readingProgress,
      offsetRatio: 0.2,
      scale: 1.25,
      scaleMode: "width",
      rotation: 90,
    },
  };
  const paperBody = shared.setPaperMeta("正文锚点", meta).replace("---\n", "---\n# 保留论文注释\ntitle: Paper Notes\ntags: [research, demo]\ncustom: keep-me\n");
  writeNote("frontmatter-paper", paperBody);
  writeNote("frontmatter-normal", "---\n# 保留普通注释\ntitle: Original title\ntags: [one, two]\nnested:\n  keep: true\n...\n\nNormal body");
  writeNote("frontmatter-slides", shared.createInitialSlideDeck("Deck title"));
  writeNote("frontmatter-missing", "---\ncustom: keep\n---\nBody");
  writeNote("frontmatter-plain", "# Legacy H1\n\n#old\n\nPlain body");
  writeNote("frontmatter-only", shared.createInitialDocumentBody({ docType: "normal", title: "Only" }));
  writeNote("frontmatter-bad-paper", shared.setPaperMeta("Broken paper body", shared.createPaperMeta("Bad Paper")));
  writeNote("frontmatter-bad-yaml", "---\ntitle: Before broken\n---\n\nBroken YAML body");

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
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-paper` });
  await cdp.waitFor(`document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="paper"]') && document.querySelector('button[title="下一页"]') && !document.querySelector('button[title="下一页"]').disabled`, "论文仪表盘与 PDF");

  const initial = await cdp.eval(`(() => {
    const dashboard = document.querySelector('.fm-dashboard-wrapper');
    return {
      text: dashboard.innerText,
      progress: dashboard.querySelector('.fm-reading-progress')?.innerText,
      outerMeta: !!document.querySelector('.paper-meta-heading'),
      progressValue: dashboard.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'),
    };
  })()`);
  assert(initial.text.includes("Paper Notes"));
  assert(initial.text.includes("Original Paper"));
  assert(initial.text.includes("原论文标题"));
  assert(initial.progress.includes("第 1 / 2 页"));
  assert.equal(initial.progressValue, "50");
  assert.equal(initial.outerMeta, false);
  for (const machineValue of [pdfHash, pdfUrl, "offsetRatio", "scaleMode", "rotation", '"schema"']) {
    assert(!initial.text.includes(machineValue), `仪表盘泄露机器字段：${machineValue}`);
  }
  console.log("[PASS] 论文仪表盘渲染、阅读进度与机器字段隐藏");
  const machineBaseline = await cdp.eval(`JSON.parse(document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.match(/^paper: (.*)$/m)[1])`);

  const bodyBeforeDashboardInput = await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.child(1).textContent`);
  await cdp.editInline("文档标题", "Dashboard Notes");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('title: Dashboard Notes')`, "笔记标题写回");
  assert.equal(await cdp.eval(`document.querySelector('[data-display-title]').textContent`), "Dashboard Notes");
  assert.equal(new URL(await cdp.eval(`location.href`)).searchParams.get('file'), "frontmatter-paper");
  assert(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('"title":"Original Paper"')`));
  await cdp.eval(`Array.from(document.querySelectorAll('.fm-inline-value')).find((node) => node.getAttribute('aria-label') === '原论文标题，点击编辑').click()`);
  await cdp.setInput('input[aria-label="原论文标题"]', "Dashboard Paper");
  assert.notEqual(await cdp.eval(`getComputedStyle(document.querySelector('input[aria-label="原论文标题"]')).caretColor`), "transparent");
  await cdp.eval(`document.querySelector('input[aria-label="原论文标题"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
  assert.equal(await cdp.eval(`!!document.querySelector('.link-dialog')`), false);
  await cdp.key("Backspace", "Backspace", 8);
  await cdp.key("ArrowLeft", "ArrowLeft", 37);
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.child(1).textContent`), bodyBeforeDashboardInput);
  await cdp.setInput('input[aria-label="原论文标题"]', "Dashboard Paper");
  await cdp.eval(`document.querySelector('input[aria-label="原论文标题"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('"title":"Dashboard Paper"')`, "标题写回");
  await cdp.setInput('input[aria-label="+ 作者"]', "Bob,Alice");
  await cdp.eval(`document.querySelector('input[aria-label="+ 作者"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('"authors":["Original Author","Bob","Alice"]')`, "作者写回");
  await cdp.editInline("年份", "2026");
  await cdp.editInline("会议或期刊", "CRYPTO 2026");
  await cdp.editInline("DOI", "10.1000/dashboard");
  await cdp.editInline("arXiv", "2601.00002");
  await cdp.editInline("IACR ePrint", "https://eprint.iacr.org/2025/1234.pdf");
  await cdp.waitFor(`(() => { const raw = document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw; return raw.includes('"year":2026') && raw.includes('"venue":"CRYPTO 2026"') && raw.includes('"doi":"10.1000/dashboard"') && raw.includes('"arxivId":"2601.00002"') && raw.includes('"eprintId":"2025/1234"'); })()`, "论文字段写回");
  assert.equal(await cdp.eval(`document.querySelector('a[aria-label="打开 DOI"]').getAttribute('href')`), "https://doi.org/10.1000/dashboard");
  assert.equal(await cdp.eval(`document.querySelector('a[aria-label="打开 arXiv"]').getAttribute('href')`), "https://arxiv.org/abs/2601.00002");
  assert.equal(await cdp.eval(`document.querySelector('a[aria-label="打开 IACR ePrint"]').getAttribute('href')`), "https://eprint.iacr.org/2025/1234");

  await cdp.eval(`Array.from(document.querySelectorAll('.fm-inline-value')).find((node) => node.getAttribute('aria-label') === '会议或期刊，点击编辑').click()`);
  await cdp.setInput('input[aria-label="会议或期刊"]', "Uncommitted Venue");
  await cdp.eval(`document.querySelector('button[aria-label="收起文档属性"]').click()`);
  await cdp.eval(`document.querySelector('button[aria-label="展开文档属性"]').click()`);
  assert.equal(await cdp.eval(`document.querySelector('input[aria-label="会议或期刊"]').value`), "Uncommitted Venue");
  await cdp.eval(`document.querySelector('input[aria-label="会议或期刊"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await cdp.eval(`document.querySelector('button[aria-label="收起文档属性"]').click()`);
  assert((await cdp.eval(`document.querySelector('.fm-dashboard-heading').innerText`)).includes("Dashboard Notes"));
  await cdp.eval(`document.querySelector('button[aria-label="展开文档属性"]').click()`);
  console.log("[PASS] 标题、作者、年份、Venue、DOI、arXiv 行内编辑及折叠状态保留");

  await cdp.switchMode("source");
  await cdp.waitFor(`document.querySelector('.paper-meta-heading')?.innerText.includes('${pdfHash.slice(0, 8)}')`, "源码模式精简论文状态栏");
  const sourceText = await cdp.eval(`document.querySelector('.cm-content').innerText`);
  for (const expected of ["title: Dashboard Notes", "Dashboard Paper", "Original Author", "Bob", "Alice", "2026", "CRYPTO 2026", "10.1000/dashboard", "2601.00002", "2025/1234", pdfHash, pdfUrl, `"scale":${machineBaseline.readingProgress.scale}`, `"rotation":${machineBaseline.readingProgress.rotation}`, "# 保留论文注释", "custom: keep-me", "tags: [research, demo]"]) {
    assert(sourceText.includes(expected), `源码缺少：${expected}`);
  }
  await cdp.switchMode("wysiwym");
  let savedPaper;
  for (let attempt = 0; attempt < 60; attempt++) {
    savedPaper = shared.parseTydoraDocument(fs.readFileSync(path.join(rootDir, "vault", "frontmatter-paper.tydora"), "utf8"));
    if (shared.parsePaperMeta(savedPaper.body)?.title === "Dashboard Paper") break;
    await sleep(150);
  }
  const savedMeta = shared.parsePaperMeta(savedPaper.body);
  assert.deepEqual(shared.readDocumentMetadata(savedPaper.body), { title: "Dashboard Notes", tags: ["research", "demo"] });
  assert.equal(savedMeta.title, "Dashboard Paper");
  assert.deepEqual(savedMeta.authors, ["Original Author", "Bob", "Alice"]);
  assert.equal(savedMeta.pdfHash, pdfHash);
  assert.equal(savedMeta.readingProgress.scale, machineBaseline.readingProgress.scale);
  assert(savedPaper.body.includes("# 保留论文注释") && savedPaper.body.includes("custom: keep-me"));
  await cdp.send("Page.reload");
  await cdp.waitFor(`document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="paper"]')?.innerText.includes('Dashboard Paper') && document.querySelector('.ProseMirror')?.editor && document.querySelector('button[title="下一页"]') && !document.querySelector('button[title="下一页"]').disabled`, "刷新后论文仪表盘持久化");
  console.log("[PASS] 双模式源码一致、机器字段与注释无损、自动保存及刷新持久化");

  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    const paragraph = Array.from(document.querySelectorAll('.ProseMirror p')).find((node) => node.textContent.includes('正文锚点'));
    const range = document.createRange();
    range.setStart(paragraph.firstChild, 0);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.view.focus();
    window.__fmOriginalRaw = editor.state.doc.firstChild.attrs.raw;
  })()`);
  await cdp.key("Backspace", "Backspace", 8);
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw`), await cdp.eval(`window.__fmOriginalRaw`));
  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    const paragraph = Array.from(document.querySelectorAll('.ProseMirror p')).find((node) => node.textContent.includes('正文锚点'));
    const range = document.createRange();
    range.setStart(paragraph.firstChild, paragraph.firstChild.textContent.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.view.focus();
  })()`);
  await cdp.send("Input.insertText", { text: "_UNDO_MARK" });
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.textContent.includes('_UNDO_MARK')`, "正文输入");
  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    window.__fmBody = editor.view.dom.children[1];
    window.__fmSelection = editor.state.selection.head;
    window.__fmStats = { silent: 0, full: 0 };
    editor.on('transaction', ({ transaction }) => {
      if (transaction.getMeta('frontmatterSilent')) window.__fmStats.silent++;
      if (transaction.getMeta('frontmatterExternalSetContent')) window.__fmStats.full++;
    });
  })()`);
  await cdp.eval(`document.querySelector('button[title="下一页"]').click()`);
  await cdp.waitFor(`document.querySelector('.fm-reading-progress')?.innerText.includes('第 2 / 2 页') && document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('"pageIndex":1')`, "PDF 翻页同步仪表盘");
  const silent = await cdp.eval(`(() => { const editor = document.querySelector('.ProseMirror').editor; return { sameBody: window.__fmBody === editor.view.dom.children[1], sameSelection: window.__fmSelection === editor.state.selection.head, stats: window.__fmStats }; })()`);
  assert(silent.sameBody && silent.sameSelection);
  assert(silent.stats.silent > 0 && silent.stats.full === 0);
  await cdp.eval(`document.querySelector('.ProseMirror').editor.view.focus()`);
  await cdp.key("z", "KeyZ", 90, 2);
  await cdp.waitFor(`!document.querySelector('.ProseMirror').editor.state.doc.textContent.includes('_UNDO_MARK')`, "撤销正文而非翻页");
  assert(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('"pageIndex":1')`));
  await cdp.key("a", "KeyA", 65, 2);
  await cdp.key("Backspace", "Backspace", 8);
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.type.name`), "frontmatter");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.child(1).textContent`), "");
  console.log("[PASS] PDF 静默联动、正文 Undo 隔离、Backspace 与全选删除保护");

  await cdp.eval(`document.querySelector('.ProseMirror').editor.setEditable(false)`);
  await cdp.waitFor(`document.querySelector('.fm-paper-title-row .fm-inline-value')?.disabled`, "只读仪表盘");
  assert(await cdp.eval(`document.querySelector('[data-public-field="title"] .fm-inline-value')?.disabled`));
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-public-field="tags"] input, [data-public-field="tags"] button').length`), 0);
  assert.equal(await cdp.eval(`!!document.querySelector('.fm-dashboard-wrapper input')`), false);
  assert.equal(await cdp.eval(`!!document.querySelector('a[aria-label="打开 DOI"]')`), true);
  await cdp.eval(`document.querySelector('button[aria-label="收起文档属性"]').click()`);
  await cdp.eval(`document.querySelector('button[aria-label="展开文档属性"]').click()`);
  await cdp.eval(`document.querySelector('.ProseMirror').editor.setEditable(true)`);
  await cdp.waitFor(`!document.querySelector('.fm-paper-title-row .fm-inline-value')?.disabled`, "恢复可编辑");
  for (const theme of ["black-yellow", "dark", "white"]) {
    await cdp.eval(`(() => { if (${JSON.stringify(theme)} === 'dark') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = ${JSON.stringify(theme)}; })()`);
    await sleep(100);
    assert(await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth && document.querySelector('.fm-dashboard-wrapper').scrollWidth <= document.querySelector('.fm-dashboard-wrapper').clientWidth`), `${theme} 横向溢出`);
  }
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(250);
  assert(await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth && document.querySelector('.fm-dashboard-wrapper').getBoundingClientRect().width <= window.innerWidth && document.querySelector('.fm-dashboard-wrapper').scrollWidth <= document.querySelector('.fm-dashboard-wrapper').clientWidth`), "390px 论文仪表盘横向溢出");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  console.log("[PASS] 动态只读、三套主题与 390×844 窄屏布局");

  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-normal` });
  await cdp.waitFor(`!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="normal"]')`, "普通文章属性栏");
  assert((await cdp.eval(`document.querySelector('.fm-dashboard-heading').innerText`)).includes("one · two"));
  await cdp.eval(`document.querySelector('button[aria-label="展开文档属性"]').click()`);
  await cdp.editInline("文档标题", "Updated title");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('title: Updated title')`, "普通标量写回");
  assert.equal(await cdp.eval(`document.querySelectorAll('[aria-label="删除属性 title"], [aria-label="删除属性 tags"]').length`), 0);
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-public-field="title"]').length`), 1);
  await cdp.setInput('input[aria-label="+ 标签"]', "three,four");
  await cdp.eval(`document.querySelector('input[aria-label="+ 标签"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('tags: [one, two, three, four]')`, "标签添加");
  await cdp.eval(`document.querySelector('button[aria-label="删除 one"]').click()`);
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('tags: [two, three, four]')`, "标签删除");
  await cdp.eval(`document.querySelector('.fm-add-property').click()`);
  await cdp.setInput('input[aria-label="新属性名称"]', "status");
  await cdp.setInput('input[aria-label="新属性值"]', "draft");
  await cdp.eval(`Array.from(document.querySelectorAll('.fm-add-property-form button')).find((button) => button.textContent === '添加').click()`);
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('status: draft')`, "新增属性");
  await cdp.eval(`document.querySelector('button[aria-label="删除属性 status"]').click()`);
  await cdp.waitFor(`!document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('status: draft')`, "删除属性");
  assert((await cdp.eval(`document.querySelector('.fm-readonly-value').innerText`)).includes("源码模式编辑"));
  await cdp.switchMode("source");
  const normalSource = await cdp.eval(`document.querySelector('.cm-content').innerText`);
  assert(normalSource.includes("# 保留普通注释") && normalSource.includes("nested:") && normalSource.includes("keep: true") && normalSource.includes("..."));
  await cdp.switchMode("wysiwym");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(200);
  assert(await cdp.eval(`document.documentElement.scrollWidth <= window.innerWidth && document.querySelector('.fm-dashboard-wrapper').scrollWidth <= document.querySelector('.fm-dashboard-wrapper').clientWidth`), "390px 普通属性栏横向溢出");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  console.log("[PASS] 普通标量、标签、新增/删除属性、只读复杂字段与原文保留");

  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-missing` });
  await cdp.waitFor(`!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="normal"]')`, "缺少公共字段的属性栏");
  await cdp.eval(`document.querySelector('button[aria-label="展开文档属性"]').click()`);
  await cdp.editInline("文档标题", "Added title");
  await cdp.setInput('input[aria-label="+ 标签"]', "added");
  await cdp.eval(`document.querySelector('input[aria-label="+ 标签"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await cdp.waitFor(`(() => { const raw = document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw; return raw.includes('title: Added title') && raw.includes('tags: [added]') && raw.includes('custom: keep'); })()`, "补齐公共字段");
  console.log("[PASS] 已有 YAML 缺少 title / tags 时由公共 UI 补齐");

  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-slides` });
  await cdp.waitFor(`!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="slides"]')`, "Slides 属性栏");
  await cdp.editInline("文档标题", "Updated deck");
  await cdp.setInput('input[aria-label="+ 标签"]', "presentation,demo");
  await cdp.eval(`document.querySelector('input[aria-label="+ 标签"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  await cdp.eval(`(() => { const select = document.querySelector('select[aria-label="Slides 主题"]'); select.value = 'dark'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await cdp.waitFor(`(() => { const raw = document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw; return raw.includes('title: Updated deck') && raw.includes('tags: [presentation, demo]') && raw.includes('theme: dark') && raw.includes('aspectRatio: "16:9"'); })()`, "Slides 公共与专属字段写回");
  assert(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.textContent.includes('Deck title')`));
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-public-field="title"]').length`), 1);
  console.log("[PASS] Slides 文档标题、标签、主题与页面比例共存，首张 H1 独立");

  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-only` });
  await cdp.waitFor(`!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="normal"]')`, "仅 Frontmatter 文档");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()`), "---\ntitle: Only\ntags: []\n---");
  console.log("[PASS] 仅 Frontmatter、无正文文档的 Markdown 往返");

  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-plain` });
  await cdp.waitFor(`document.querySelector('.ProseMirror')?.editor?.state.doc.textContent.includes('Plain body')`, "无 YAML 文章");
  assert.equal(await cdp.eval(`!!document.querySelector('.fm-dashboard-wrapper')`), false);
  await cdp.eval(`document.querySelector('#right-tab-meta').click()`);
  await cdp.waitFor(`!!document.querySelector('button[data-add-frontmatter="1"]')`, "旧文档 YAML 入口");
  await cdp.eval(`document.querySelector('button[data-add-frontmatter="1"]').click()`);
  await cdp.waitFor(`!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="normal"]')`, "迁移后统一 Dashboard");
  const expectedMigrated = "---\ntitle: Legacy H1\ntags: [old]\n---\n# Legacy H1\n\n#old\n\nPlain body";
  let savedLegacy;
  for (let attempt = 0; attempt < 60; attempt++) {
    savedLegacy = shared.parseTydoraDocument(fs.readFileSync(path.join(rootDir, "vault", "frontmatter-plain.tydora"), "utf8"));
    if (savedLegacy.body === expectedMigrated) break;
    await sleep(150);
  }
  assert.equal(savedLegacy.body, expectedMigrated);
  assert.equal(savedLegacy.body.slice(savedLegacy.body.indexOf("# Legacy H1")), "# Legacy H1\n\n#old\n\nPlain body");
  assert.equal(await cdp.eval(`!!document.querySelector('button[data-add-frontmatter="1"]')`), false);
  console.log("[PASS] 旧文档显式添加 YAML，展示标题与旧标签合并且正文原样保留");

  const badPaperRaw = '---\npaper: {"schema":1,\n---\n\nBroken paper body';
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-bad-paper` });
  await cdp.waitFor(`!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="paper"]')`, "损坏测试论文初始加载");
  await cdp.switchMode("source");
  await cdp.replaceSource(badPaperRaw);
  await cdp.switchMode("wysiwym");
  await cdp.waitFor(`document.querySelector('.fm-dashboard-wrapper.is-invalid')?.innerText.includes('第 2 行')`, "损坏 paper 降级卡片");
  assert.equal(await cdp.eval(`document.querySelector('.fm-invalid-source').textContent`), '---\npaper: {"schema":1,\n---');
  assert(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.textContent.includes('Broken paper body')`));
  await cdp.eval(`Array.from(document.querySelectorAll('.fm-invalid-heading button')).find((button) => button.textContent.includes('切至源码修复')).click()`);
  await cdp.waitFor(`document.querySelector('.cm-content')?.innerText.includes('Broken paper body')`, "paper 修复按钮返回源码");

  const badYamlRaw = "---\ntitle: 'broken\n---\n\nBroken YAML body";
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-bad-yaml` });
  await cdp.waitFor(`!!document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="normal"]')`, "损坏测试文章初始加载");
  await cdp.switchMode("source");
  await cdp.replaceSource(badYamlRaw);
  await cdp.switchMode("wysiwym");
  await cdp.waitFor(`document.querySelector('.fm-dashboard-wrapper.is-invalid')?.innerText.includes('未闭合')`, "普通 YAML 降级卡片");
  assert.equal(await cdp.eval(`document.querySelector('.fm-invalid-source').textContent`), "---\ntitle: 'broken\n---");
  assert(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.textContent.includes('Broken YAML body')`));
  await cdp.eval(`Array.from(document.querySelectorAll('.fm-invalid-heading button')).find((button) => button.textContent.includes('切至源码修复')).click()`);
  await cdp.waitFor(`document.querySelector('.cm-content')?.innerText.includes('Broken YAML body')`, "YAML 修复按钮返回源码");
  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log("[PASS] 无 YAML 文章回归、两类损坏 YAML 降级与原文无损修复入口");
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
