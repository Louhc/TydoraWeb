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
  pdf += `xref\n0 5\n0000000000 65535 f \n`;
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
    const diagnostic = await this.eval(`({ text: document.body?.innerText?.slice(0, 1600), stats: window.__fmPhase2Stats })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-frontmatter-phase2-"));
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
  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/00000000-0000-4000-8000-0000000000f2/${pdfHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", "00000000-0000-4000-8000-0000000000f2", `${pdfHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, pdf);
  const meta = { ...shared.createPaperMeta("Frontmatter Phase 2"), pdfUrl, pdfHash, pageCount: 2 };
  const notePath = path.join(rootDir, "vault", "frontmatter-phase2.tydora");
  fs.writeFileSync(notePath, shared.serializeTydoraDocument(shared.createTydoraDocument({
    title: "Frontmatter Phase 2",
    body: shared.setPaperMeta("正文锚点", meta),
    docId: "frontmatter-phase2-doc",
  })));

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
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=frontmatter-phase2` });
  await cdp.waitFor(`document.querySelector('.ProseMirror')?.editor && document.querySelector('.pdf-page-input input')?.value === '1' && document.querySelector('.pdf-page canvas') && !document.querySelector('button[title="下一页"]')?.disabled`, "编辑器与可交互 PDF");
  await sleep(300);

  await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    const paragraph = Array.from(document.querySelectorAll('.ProseMirror p')).find((node) => node.textContent.includes('正文锚点'));
    const text = paragraph.firstChild;
    const range = document.createRange();
    range.setStart(text, text.textContent.length);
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
    window.__fmPhase2Body = editor.view.dom.children[1];
    window.__fmPhase2Selection = editor.state.selection.head;
    window.__fmPhase2Stats = { silent: 0, externalSetContent: 0 };
    editor.on('transaction', ({ transaction }) => {
      if (transaction.getMeta('frontmatterSilent')) window.__fmPhase2Stats.silent++;
      if (transaction.getMeta('frontmatterExternalSetContent')) window.__fmPhase2Stats.externalSetContent++;
    });
  })()`);
  await cdp.eval(`document.querySelector('button[title="下一页"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '2'`, "PDF 翻到第二页");
  await cdp.waitFor(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw.includes('"pageIndex":1')`, "Frontmatter 阅读进度静默更新");

  const silent = await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    return {
      sameBodyDom: window.__fmPhase2Body === editor.view.dom.children[1],
      sameSelection: window.__fmPhase2Selection === editor.state.selection.head,
      bodyText: editor.state.doc.child(1).textContent,
      stats: window.__fmPhase2Stats,
    };
  })()`);
  assert.equal(silent.sameBodyDom, true, "PDF 翻页不得重建正文 DOM");
  assert.equal(silent.sameSelection, true, "PDF 翻页不得移动正文选区");
  assert(silent.bodyText.includes("正文锚点") && silent.bodyText.includes("_UNDO_MARK"));
  assert(silent.stats.silent > 0, "未触发 frontmatterSilent 事务");
  assert.equal(silent.stats.externalSetContent, 0, "仅 Frontmatter 变化不得调用全量 setContent");
  console.log("[PASS] PDF 翻页走静默快速通道，正文 DOM 与选区保持不变");

  await cdp.eval(`document.querySelector('.ProseMirror').editor.view.focus()`);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await cdp.waitFor(`!document.querySelector('.ProseMirror').editor.state.doc.textContent.includes('_UNDO_MARK')`, "撤销正文输入");
  const undo = await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    return {
      pageIndex: JSON.parse(editor.state.doc.firstChild.attrs.raw.match(/^paper: (.*)$/m)[1]).readingProgress.pageIndex,
      frontmatter: editor.state.doc.firstChild.type.name,
    };
  })()`);
  assert.equal(undo.pageIndex, 1, "Ctrl+Z 不得撤销 PDF 阅读进度");
  assert.equal(undo.frontmatter, "frontmatter");
  console.log("[PASS] Ctrl+Z 只撤销正文输入，不回退 PDF 阅读进度");

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  const protectedState = await cdp.eval(`(() => {
    const editor = document.querySelector('.ProseMirror').editor;
    return { type: editor.state.doc.firstChild.type.name, body: editor.state.doc.child(1)?.textContent };
  })()`);
  assert.equal(protectedState.type, "frontmatter");
  assert.equal(protectedState.body, "");
  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log("[PASS] Ctrl+A + Backspace 仅清空正文，Frontmatter 保留，Runtime 异常为 0");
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
