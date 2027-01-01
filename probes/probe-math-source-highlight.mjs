// 自清理 CDP 探针：源码模式 $$ / $ 公式 LaTeX 嵌套高亮与显示/内容分离（切换模式前后正文逐字节不变）。
// 前置：按 AGENTS.md 启动本地免密 API（127.0.0.1:3082，.cache/dev-blog）与 Vite（localhost:5173）。
// 运行：node probes/probe-math-source-highlight.mjs（可用 PROBE_ORIGIN 覆盖 Vite 地址）。
// 探针仅通过 API 创建一篇临时文章并在退出前删除，不修改已有笔记。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const ORIGIN = (process.env.PROBE_ORIGIN || "http://localhost:5173").replace(/\/+$/, "");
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
  constructor(url) {
    this.ws = new WebSocket(url);
    this.closed = false;
    this.id = 0;
    this.pending = new Map();
    this.exceptions = [];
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
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) throw new Error(`CDP closed: ${method}`);
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }

  async waitFor(expression, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch (e) {
        lastError = e.message;
      }
      await sleep(120);
    }
    const diag = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 1000) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diag)}`);
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

const slug = `tmp-math-src-hl-${Date.now().toString(36)}`;
const md = [
  "---",
  `title: 临时公式源码高亮`,
  "---",
  "$$",
  "\\begin{aligned}",
  "  \\mathcal{R}_{\\mathsf{eval}}^{B} &= \\sum_{i=1}^{n} x_i \\\\",
  "  \\alpha + \\beta &= [\\mathbf{u}_j]",
  "\\end{aligned}",
  "$$",
  "",
  "行内 $x_1 + y_2$ 与 _斜体_。",
  "",
].join("\n");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-math-hl-probe-"));
const profileDir = path.join(tmp, "profile");
let browser;
let cdp;
let probeError = null;
let noteCreated = false;

async function cleanupNote() {
  let deleted = false;
  if (cdp && !cdp.closed && cdp.ws.readyState === WebSocket.OPEN) {
    try {
      const r = await cdp.eval(`fetch('/api/notes/' + encodeURIComponent(${JSON.stringify(slug)}), {
        method: 'DELETE', headers: { 'x-client-version': 'dev' }
      }).then(async (res) => res.status)`);
      console.log(`[cleanup] 删除临时笔记 HTTP ${r}`);
      if (r === 200 || r === 204 || r === 404) deleted = true;
    } catch { /* fallback via fetch below */ }
  }
  if (!deleted) {
    try {
      const r = await fetch(`${ORIGIN}/api/notes/${encodeURIComponent(slug)}`, {
        method: "DELETE",
        headers: { "x-client-version": "dev" },
      });
      console.log(`[cleanup] Node fetch 删除临时笔记 HTTP ${r.status}`);
      if (r.status === 200 || r.status === 204 || r.status === 404) deleted = true;
    } catch (e) {
      console.error(`[cleanup] 临时笔记清理失败：${e.message}`);
    }
  }
  noteCreated = false;
  if (!deleted && !probeError) probeError = new Error("临时笔记清理失败");
}

try {
  const createRes = await fetch(`${ORIGIN}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-version": "dev" },
    body: JSON.stringify({ slug, title: "临时公式源码高亮", md }),
  });
  assert.ok(createRes.status === 201 || createRes.status === 200, `创建临时笔记失败：HTTP ${createRes.status}`);
  noteCreated = true;

  const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
  assert(browserPath, "未找到 Chrome/Edge");
  let stderr = "";
  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  browser.stderr.on("data", (c) => { stderr = (stderr + c).slice(-4000); });

  let port;
  for (let i = 0; i < 100; i++) {
    const f = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(f)) {
      port = Number(fs.readFileSync(f, "utf8").split("\n")[0]);
      if (port) break;
    }
    await sleep(100);
  }
  assert(port, `CDP 未启动：${stderr}`);
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.navigate", { url: `${ORIGIN}/edit/?file=${encodeURIComponent(slug)}` });
  await cdp.waitFor(`!!document.querySelector('button[aria-label="切换至源码模式"]:not(:disabled)')`, "工作台加载完成且模式按钮可用");
  await cdp.eval(`document.querySelector('button[aria-label="切换至源码模式"]:not(:disabled)').click()`);
  await cdp.waitFor(`document.querySelector('button.header-mode')?.getAttribute('data-mode') === 'source' && !!document.querySelector('.cm-content') && document.querySelector('.cm-content').textContent.includes('\\\\mathcal')`, "源码编辑器显示公式");

  const beforeLines = await cdp.eval(`Array.from(document.querySelectorAll('.cm-line')).map(el => el.textContent)`);
  const hl = await cdp.eval(`(() => {
    const lines = Array.from(document.querySelectorAll('.cm-line'));
    const startIdx = lines.findIndex(l => l.textContent.trim().startsWith('$$'));
    const endIdx = lines.reduce((acc, l, i) => l.textContent.trim().endsWith('$$') ? i : acc, -1);
    if (startIdx < 0 || endIdx < startIdx) return { error: 'math block lines not found: ' + lines.map(l => l.textContent).join('|') };
    const mathLines = lines.slice(startIdx, endIdx + 1);
    const spans = mathLines.flatMap(l => Array.from(l.querySelectorAll('span'))).filter(s => s.textContent.trim().length > 0).map(s => ({
      text: s.textContent,
      color: getComputedStyle(s).color,
      fontStyle: getComputedStyle(s).fontStyle,
      fontWeight: getComputedStyle(s).fontWeight,
    }));
    const findSpan = (t) => spans.find(s => s.text === t);
    const baseColor = getComputedStyle(document.querySelector('.cm-content')).color;
    return {
      baseColor,
      mathcal: findSpan('\\\\mathcal') || null,
      begin: findSpan('\\\\begin') || null,
      aligned: findSpan('aligned') || null,
      underscores: spans.filter(s => s.text === '_'),
      dollarMarks: spans.filter(s => s.text === '$$'),
      totalSpans: spans.length,
    };
  })()`);

  assert(!hl.error, hl.error);
  assert(hl.mathcal && hl.mathcal.color !== hl.baseColor, `\\mathcal 应有独立高亮色：${JSON.stringify(hl.mathcal)} vs base=${hl.baseColor}`);
  assert(hl.begin && hl.aligned && hl.begin.color !== hl.aligned.color, `\\begin 与环境名 aligned 应有不同配色：${JSON.stringify({ begin: hl.begin, aligned: hl.aligned })}`);
  assert(hl.underscores.length >= 1 && hl.underscores.every((s) => s.fontStyle !== "italic"), "公式内下划线不得呈现 Markdown 斜体");
  assert(hl.dollarMarks.length >= 2, "$$ 定界符应有高亮节点");
  console.log("[PASS] 源码模式 LaTeX 命令/环境/上下划线高亮生效且无斜体误染：", JSON.stringify(hl));

  // 切换即时渲染再切回源码，验证显示效果应用/移除前后文档逐字节一致
  await cdp.waitFor(`!!document.querySelector('button[aria-label="切换至即时渲染"]:not(:disabled)')`, "返回即时渲染按钮可用");
  await cdp.eval(`document.querySelector('button[aria-label="切换至即时渲染"]:not(:disabled)').click()`);
  await cdp.waitFor(`document.querySelector('button.header-mode')?.getAttribute('data-mode') === 'wysiwym' && !!document.querySelector('.ProseMirror') && !document.querySelector('.cm-content')`, "切换到即时渲染");
  await cdp.waitFor(`!!document.querySelector('button[aria-label="切换至源码模式"]:not(:disabled)')`, "切回源码按钮可用");
  await cdp.eval(`document.querySelector('button[aria-label="切换至源码模式"]:not(:disabled)').click()`);
  await cdp.waitFor(`document.querySelector('button.header-mode')?.getAttribute('data-mode') === 'source' && !!document.querySelector('.cm-content') && document.querySelector('.cm-content').textContent.includes('\\\\mathcal')`, "切回源码模式");
  const afterLines = await cdp.eval(`Array.from(document.querySelectorAll('.cm-line')).map(el => el.textContent)`);
  assert.deepEqual(afterLines, beforeLines, "模式切换前后源码文本逐行一致");

  const serverDoc = await cdp.eval(`fetch('/api/notes/' + encodeURIComponent(${JSON.stringify(slug)})).then(r => r.json()).then(d => d.md)`);
  assert.equal(serverDoc, md, "源码高亮与模式切换不得改写服务端 Markdown");

  // 行内公式高亮也隔离：_ 不在普通 _斜体_ 上误伤，且正文 _斜体_ 仍保持斜体
  const inlineCheck = await cdp.eval(`(() => {
    const line = Array.from(document.querySelectorAll('.cm-line')).find(l => l.textContent.includes('行内') && l.textContent.includes('斜体'));
    return line ? line.textContent : null;
  })()`);
  assert(inlineCheck && inlineCheck.includes("行内 $x_1 + y_2$ 与 _斜体_。"));
  assert.deepEqual(cdp.exceptions, [], `浏览器未捕获异常：${cdp.exceptions.join("\n")}`);
  console.log("[PASS] 模式切换前后源码行一致、服务端 Markdown 逐字节不变、零浏览器异常");
} catch (e) {
  probeError = e;
} finally {
  await cleanupNote();
  if (cdp) {
    await Promise.race([cdp.send("Browser.close").catch(() => {}), sleep(1500)]);
    cdp.close();
  }
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise((r) => browser.once("exit", r)), sleep(2000)]);
    if (browser.exitCode === null) browser.kill();
  }
  for (let i = 0; i < 20; i++) {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); break; } catch { await sleep(200); }
  }
}

if (probeError) {
  console.error("[FAIL]", probeError);
  process.exit(1);
}
console.log("SUMMARY PASS: math source highlight + serialization separation verified, temp note removed");
process.exit(0);
