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
  const pageCount = 3;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(" ")}] /Count ${pageCount} >>`,
  ];
  for (let index = 0; index < pageCount; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> /Contents ${index + 7} 0 R >>`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let index = 0; index < pageCount; index++) {
    const lines = [
      `Phase 3 - Page ${index + 1}`,
      "Alpha line one for text selection",
      "Second line completes the quote",
      "Markdown **literal** [brackets] must stay literal",
      ...Array.from({ length: 24 }, (_, line) => `Page ${index + 1} line ${line + 5} PDF anchor rendering`),
    ];
    const stream = `BT /F1 15 Tf 72 730 Td ${lines.map((line) => `(${line.replace(/[()\\]/g, "\\$&")}) Tj 0 -28 Td`).join(" ")} ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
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
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(-1400), refs: Array.from(document.querySelectorAll('.paper-ref')).map((node) => ({ id: node.dataset.anchorId, text: node.textContent })), pages: Array.from(document.querySelectorAll('.pdf-page')).map((page) => ({ index: page.dataset.pageIndex, spans: page.querySelectorAll('.textLayer span').length, highlights: page.querySelectorAll('.pdf-anchor-highlight').length, error: page.querySelector('.pdf-page-error')?.textContent })), toasts: Array.from(document.querySelectorAll('[class*=toast]')).map((node) => node.textContent) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-phase3-"));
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
  const pdfUrl = `/assets/papers/00000000-0000-4000-8000-000000000003/${pdfHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", "00000000-0000-4000-8000-000000000003", `${pdfHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, pdf);

  const staleAnchor = {
    anchorId: "stale-pdf-anchor",
    label: "旧版 PDF 引用",
    kind: "page",
    pageIndex: 0,
    pdfHash: "f".repeat(64),
    rects: [],
  };
  const missingAnchor = {
    anchorId: "missing-page-anchor",
    label: "不存在页面引用",
    kind: "page",
    pageIndex: 99,
    pdfHash,
    rects: [],
  };
  const meta = { ...shared.createPaperMeta("Phase 3 Probe Paper"), pdfUrl, pdfHash, pageCount: 3 };
  const initialBody = `# 阅读笔记\n\n**粗体样式**\n\nWYSIWYG_INSERT\n\nSOURCE_INSERT\n\n${shared.serializePaperRef(staleAnchor)}\n\n${shared.serializePaperRef(missingAnchor)}\n\nEND_MARKER`;
  const notePath = path.join(rootDir, "vault", "paper-phase3.tydora");
  fs.writeFileSync(notePath, shared.serializeTydoraDocument(shared.createTydoraDocument({
    title: "Phase 3 Probe Paper",
    body: shared.setPaperMeta(initialBody, meta),
    docId: "phase3-probe-doc",
  })));
  const ordinaryBody = `---\ntags: [旧文档]\ncustom: <保留> & 原文\n...\n\n普通正文\nEND_NORMAL`;
  const ordinaryPath = path.join(rootDir, "vault", "ordinary-frontmatter.tydora");
  fs.writeFileSync(ordinaryPath, shared.serializeTydoraDocument(shared.createTydoraDocument({
    title: "Ordinary Frontmatter",
    body: ordinaryBody,
    docId: "phase3-ordinary-doc",
  })));

  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: false, buildId: "dev" });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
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
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("tydora-blog-token", ${JSON.stringify(token)});`,
  });
  await cdp.send("Browser.grantPermissions", { origin: base, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }).catch(() => {});
  await cdp.send("Page.navigate", { url: `${base}/edit/?file=paper-phase3` });
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="0"] .textLayer span') && document.querySelectorAll('.paper-ref').length === 2`, "论文工作区与初始引用");
  const strongStyle = await cdp.eval(`(() => { const style = getComputedStyle(document.querySelector('.tiptap strong')); return { weight: style.fontWeight, color: style.color, image: style.backgroundImage, clip: style.backgroundClip, filter: style.filter }; })()`);
  assert.equal(strongStyle.weight, "600");
  assert.equal(strongStyle.color, "rgba(0, 0, 0, 0)");
  assert(strongStyle.image.includes("linear-gradient") && strongStyle.image.includes("229, 192, 123"));
  assert.equal(strongStyle.clip, "text");
  assert(strongStyle.filter.includes("drop-shadow"));
  const ordinaryStrongStyle = await cdp.eval(`(() => { delete document.documentElement.dataset.theme; const style = getComputedStyle(document.querySelector('.tiptap strong')); const result = { color: style.color, image: style.backgroundImage }; document.documentElement.dataset.theme = 'black-yellow'; return result; })()`);
  assert.notEqual(ordinaryStrongStyle.color, "rgba(0, 0, 0, 0)");
  assert.equal(ordinaryStrongStyle.image, "none");
  console.log("[PASS] 黑黄主题粗体渐变样式生效，其他主题不受影响");
  const sidebarRows = await cdp.eval(`Array.from(document.querySelectorAll('.tree-row[data-is-dir="0"]')).map((row) => ({ text: row.textContent, title: row.querySelector('.tree-name')?.textContent }))`);
  assert(sidebarRows.length >= 2);
  sidebarRows.forEach((row) => assert.equal(row.text, row.title, "左侧文档行不应包含常驻时间戳"));
  console.log("[PASS] 左侧文档列表不再显示常驻时间戳");
  await sleep(500);

  await cdp.eval(`(() => {
    const walker = document.createTreeWalker(document.querySelector('.tiptap'), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const offset = node.textContent.indexOf('WYSIWYG_INSERT');
      if (offset >= 0) {
        const range = document.createRange();
        range.setStart(node, offset + 'WYSIWYG_INSERT'.length);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.querySelector('.tiptap').focus();
        return;
      }
    }
    throw new Error('WYSIWYG insertion marker not found');
  })()`);

  await cdp.eval(`(() => {
    const page = document.querySelector('.pdf-page[data-page-index="0"]');
    const spans = Array.from(page.querySelectorAll('.textLayer span'));
    const first = spans.find((span) => span.textContent.includes('Alpha line one'));
    const second = spans.find((span) => span.textContent.includes('Second line completes'));
    if (!first || !second) throw new Error('selection spans not found');
    const range = document.createRange();
    range.setStart(first.firstChild, 6);
    range.setEnd(second.firstChild, second.textContent.length);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    window.__phase3SelectionClientRects = Array.from(range.getClientRects()).map((rect) => {
      const host = page.getBoundingClientRect();
      return { left: rect.left - host.left, top: rect.top - host.top, width: rect.width, height: rect.height };
    }).filter((rect) => rect.width >= 0.5 && rect.height >= 0.5);
    page.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  })()`);
  await cdp.waitFor(`document.querySelector('.pdf-selection-toolbar')?.textContent.includes('添加到笔记')`, "多行选区工具栏");
  assert((await cdp.eval(`window.__phase3SelectionClientRects.length`)) >= 2, "测试选区应包含多个矩形");
  await cdp.eval(`Array.from(document.querySelectorAll('.pdf-selection-toolbar button')).find((button) => button.textContent.includes('复制原文')).click()`);
  await cdp.waitFor(`navigator.clipboard.readText().then((text) => text.includes('line one for text selection') && text.includes('Second line completes'))`, "复制 PDF 原文");
  await cdp.eval(`Array.from(document.querySelectorAll('.pdf-selection-toolbar button')).find((button) => button.textContent.includes('添加到笔记')).click()`);
  await cdp.waitFor(`document.querySelectorAll('.paper-ref').length === 3 && document.querySelector('.tiptap').textContent.includes('Second line completes the quote')`, "多行引用插入即时编辑器");
  await cdp.waitFor(`document.querySelector('.tiptap').contains(document.activeElement)`, "插入后恢复即时编辑器焦点", 3000);
  const textAnchorId = await cdp.eval(`Array.from(document.querySelectorAll('.paper-ref')).find((node) => node.textContent.includes('line one'))?.dataset.anchorId`);
  assert(textAnchorId, "未生成文本 Anchor");
  console.log("[PASS] 单页多矩形真实文本选区、复制原文、即时模式插入与焦点恢复");

  await cdp.eval(`document.querySelector('button[title="源码模式 (Ctrl+/)"]').click()`);
  await cdp.waitFor(`document.querySelector('.cm-content')?.textContent.includes('paperref:')`, "源码模式显示 PaperRef 字面量");
  await cdp.eval(`document.querySelector('.cm-scroller').scrollTop = document.querySelector('.cm-scroller').scrollHeight`);
  await sleep(150);
  await cdp.eval(`(() => {
    const root = document.querySelector('.cm-content');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const offset = node.textContent.indexOf('END_MARKER');
      if (offset >= 0) {
        root.focus();
        const range = document.createRange();
        range.setStart(node, offset + 'END_MARKER'.length);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
    }
    throw new Error('source insertion marker not found: ' + root.innerText.slice(0, 1800));
  })()`);
  await sleep(150);
  await cdp.eval(`document.querySelector('button[title="在 PDF 上拖选区域并插入笔记"]').click()`);
  const region = await cdp.eval(`(() => { const rect = document.querySelector('.pdf-page[data-page-index="0"]').getBoundingClientRect(); return { x: rect.left + 120, y: rect.top + 400 }; })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: region.x, y: region.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: region.x + 180, y: region.y + 70, button: "left", buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: region.x + 180, y: region.y + 70, button: "left", clickCount: 1 });
  await cdp.waitFor(`document.querySelector('.cm-content').textContent.includes('定位到论文第 1 页 · 区域')`, "源码模式插入 Region Anchor");
  assert(await cdp.eval(`document.querySelector('.cm-content').contains(document.activeElement)`), "插入后未恢复源码编辑器焦点");
  await cdp.eval(`document.querySelector('button[title="将当前页作为定位按钮插入笔记"]').click()`);
  await cdp.waitFor(`document.querySelector('.cm-content').textContent.includes('定位到论文第 1 页](paperref:')`, "源码模式插入 Page Anchor");
  console.log("[PASS] 源码模式恢复选区，插入 Region/Page Anchor 并恢复焦点");

  await cdp.eval(`document.querySelector('.pdf-viewer').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  await cdp.eval(`(() => {
    const page = document.querySelector('.pdf-page[data-page-index="0"]');
    const span = Array.from(page.querySelectorAll('.textLayer span')).find((node) => node.textContent.includes('Markdown **literal**'));
    if (!span) throw new Error('Markdown selection span not found');
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    page.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  })()`);
  await cdp.waitFor(`document.querySelector('.pdf-selection-toolbar')?.textContent.includes('添加到笔记')`, "Markdown 特殊字符选区工具栏");
  await cdp.eval(`Array.from(document.querySelectorAll('.pdf-selection-toolbar button')).find((button) => button.textContent.includes('添加到笔记')).click()`);
  await cdp.waitFor(`document.querySelector('.cm-content').textContent.includes('Markdown')`, "源码模式插入特殊字符原文");

  await cdp.eval(`document.querySelector('button[title="即时渲染 (Ctrl+/)"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.paper-ref').length === 6`, "源码切换后六个 PaperRef 节点");
  assert(await cdp.eval(`document.querySelector('.tiptap').textContent.includes('Markdown **literal** [brackets] must stay literal')`), "特殊字符原文在模式切换后未逐字保留");
  assert(!(await cdp.eval(`Array.from(document.querySelectorAll('.tiptap strong')).some((node) => node.textContent === 'literal')`)), "PDF 原文中的 **literal** 被误解析为粗体");
  await cdp.waitFor(`document.querySelector('header')?.textContent.includes('已保存') || document.querySelector('header')?.textContent.includes('保存')`, "自动保存状态", 10000);
  let saved;
  for (let attempt = 0; attempt < 60; attempt++) {
    saved = shared.parseTydoraDocument(fs.readFileSync(notePath, "utf8"));
    if ((saved.body.match(/paperref:/g) || []).length === 6) break;
    await sleep(150);
  }
  const savedAnchors = saved.body.split("paperref:").slice(1).map((tail) => shared.decodePaperRef(tail.split(")")[0]));
  assert.equal(savedAnchors.filter(Boolean).length, 6, `自动保存后应有六个可解码 Anchor：${saved.body}`);
  assert.equal(savedAnchors.find((anchor) => anchor.anchorId === textAnchorId).kind, "text");
  assert(savedAnchors.find((anchor) => anchor.anchorId === textAnchorId).rects.length >= 2);
  assert(savedAnchors.some((anchor) => anchor.kind === "region" && anchor.rects.length === 1));
  assert(savedAnchors.some((anchor) => anchor.kind === "page" && anchor.rects.length === 0));
  assert.equal(saved.docId, "phase3-probe-doc");
  assert(saved.revision > 1);
  console.log(`[PASS] PaperRef Markdown 自动保存与完整字段往返（revision=${saved.revision}）`);
  const pageAnchorId = savedAnchors.find((anchor) => anchor.kind === "page" && anchor.pdfHash === pdfHash && anchor.pageIndex === 0).anchorId;
  const regionAnchorId = savedAnchors.find((anchor) => anchor.kind === "region").anchorId;

  await cdp.eval(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(document.querySelector('input[aria-label="PDF 页码"]'), '3'); document.querySelector('input[aria-label="PDF 页码"]').dispatchEvent(new Event('input', { bubbles: true }));`);
  await cdp.eval(`document.querySelector('input[aria-label="PDF 页码"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input').value === '3' && !!document.querySelector('.pdf-page[data-page-index="2"] .textLayer span')`, "跳转前移到第三页");
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${pageAnchorId}"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input').value === '1' && Math.abs(document.querySelector('.pdf-scroller').scrollTop - document.querySelector('.pdf-page[data-page-index="0"]').offsetTop) < 2`, "Page Anchor 定位页首");
  console.log("[PASS] Page Anchor 从末页定位到目标页页首");
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${textAnchorId}"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-page[data-page-index="0"] .pdf-anchor-highlight').length >= 2`, "文本 Anchor 多矩形定位");
  const initialPrecision = await cdp.eval(`(() => {
    const actual = Array.from(document.querySelectorAll('.pdf-page[data-page-index="0"] .pdf-anchor-highlight')).map((node) => ({ left: parseFloat(node.style.left), top: parseFloat(node.style.top), width: parseFloat(node.style.width), height: parseFloat(node.style.height) }));
    return { actual, expected: window.__phase3SelectionClientRects };
  })()`);
  assert.equal(initialPrecision.actual.length, initialPrecision.expected.length);
  initialPrecision.actual.forEach((rect, index) => {
    const expected = initialPrecision.expected[index];
    for (const key of ["left", "top", "width", "height"]) assert(Math.abs(rect[key] - expected[key]) < 2, `初始多矩形 ${index}.${key} 偏差：${rect[key]} vs ${expected[key]}`);
  });
  console.log("[PASS] 点击 Text Anchor 等待目标页渲染，多矩形坐标与原始选区误差 < 2px");
  await sleep(2100);
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${regionAnchorId}"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-page[data-page-index="0"] .pdf-anchor-highlight').length === 1`, "Region Anchor 定位");
  const regionHighlight = await cdp.eval(`(() => { const node = document.querySelector('.pdf-page[data-page-index="0"] .pdf-anchor-highlight'); const scroller = document.querySelector('.pdf-scroller'); const page = document.querySelector('.pdf-page[data-page-index="0"]'); return { top: parseFloat(node.style.top), height: parseFloat(node.style.height), scrollTop: scroller.scrollTop, pageTop: page.offsetTop }; })()`);
  assert(regionHighlight.top > 0 && regionHighlight.height > 0);
  assert(regionHighlight.scrollTop > regionHighlight.pageTop, "Region Anchor 应滚动到页内区域而非页首");
  console.log("[PASS] Region Anchor 定位到页内区域并显示单个高亮");
  await sleep(2100);

  await cdp.eval(`document.querySelector('button[title="顺时针旋转"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="0"] canvas').getBoundingClientRect().width > document.querySelector('.pdf-page[data-page-index="0"] canvas').getBoundingClientRect().height`, "旋转 90 度");
  await sleep(2100);
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${textAnchorId}"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-page[data-page-index="0"] .pdf-anchor-highlight').length >= 2`, "旋转后文本高亮");
  const rotatedPrecision = await cdp.eval(`(() => {
    const source = ${JSON.stringify(savedAnchors.find((anchor) => anchor.anchorId === textAnchorId))};
    const scale = parseFloat(document.querySelector('.pdf-zoom-label').textContent) / 100;
    return source.rects.map((rect) => ({ left: Math.min(rect[1], rect[3]) * scale, top: Math.min(rect[0], rect[2]) * scale, width: Math.abs(rect[3] - rect[1]) * scale, height: Math.abs(rect[2] - rect[0]) * scale }));
  })()`);
  const rotatedActual = await cdp.eval(`Array.from(document.querySelectorAll('.pdf-page[data-page-index="0"] .pdf-anchor-highlight')).map((node) => ({ left: parseFloat(node.style.left), top: parseFloat(node.style.top), width: parseFloat(node.style.width), height: parseFloat(node.style.height) }))`);
  rotatedActual.forEach((rect, index) => {
    for (const key of ["left", "top", "width", "height"]) assert(Math.abs(rect[key] - rotatedPrecision[index][key]) < 0.1, `旋转矩形 ${index}.${key} 偏差`);
  });
  const beforePhase3Zoom = await cdp.eval(`document.querySelector('.pdf-zoom-label').textContent`);
  await cdp.eval(`document.querySelector('button[title="放大"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-zoom-label').textContent !== '${beforePhase3Zoom}'`, "放大后重渲染");
  await sleep(2100);
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${textAnchorId}"]').click()`);
  await cdp.waitFor(`!!document.querySelector('.pdf-page[data-page-index="0"] .pdf-anchor-highlight')`, "缩放后文本高亮");
  const scaled = await cdp.eval(`({ scale: parseFloat(document.querySelector('.pdf-zoom-label').textContent) / 100, width: parseFloat(document.querySelector('.pdf-page[data-page-index="0"] .pdf-anchor-highlight').style.width), expected: ${JSON.stringify(savedAnchors.find((anchor) => anchor.anchorId === textAnchorId).rects[0])}[3] - ${JSON.stringify(savedAnchors.find((anchor) => anchor.anchorId === textAnchorId).rects[0])}[1] })`);
  assert(Math.abs(scaled.width - scaled.expected * scaled.scale) < 0.1, "缩放后高亮宽度未按 PDF 坐标重算");
  const split = await cdp.eval(`(() => { const rect = document.querySelector('.paper-splitter').getBoundingClientRect(); return { x: rect.left + 3, y: rect.top + 200 }; })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: split.x, y: split.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: split.x + 60, y: split.y, button: "left", buttons: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: split.x + 60, y: split.y, button: "left", clickCount: 1 });
  await cdp.eval(`document.querySelector('button[title="适应宽度"]').click()`);
  await cdp.waitFor(`document.querySelector('button[title="适应宽度"]').classList.contains('active')`, "分栏尺寸变化后适应宽度");
  await sleep(2100);
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${textAnchorId}"]').click()`);
  await cdp.waitFor(`!!document.querySelector('.pdf-page[data-page-index="0"] .pdf-anchor-highlight')`, "分栏 resize 后文本高亮");
  console.log("[PASS] 旋转、缩放、分栏 resize 与适应宽度后均按 PDF 坐标重算高亮");

  await cdp.eval(`document.querySelector('button[title="切换单页模式"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-page').length === 1`, "进入单页模式");
  await cdp.eval(`document.querySelector('button[title="下一页"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page')?.dataset.pageIndex === '1' && document.querySelector('.pdf-page .textLayer span')`, "单页移到第二页");
  await sleep(2100);
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${textAnchorId}"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page')?.dataset.pageIndex === '0' && document.querySelectorAll('.pdf-anchor-highlight').length >= 2`, "单页跨页定位");
  console.log("[PASS] 单页模式跨页跳转并等待目标页渲染");

  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="stale-pdf-anchor"]').click()`);
  await cdp.waitFor(`document.body.innerText.includes('该引用属于旧版 PDF')`, "旧版 PDF 失效提示");
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="missing-page-anchor"]').click()`);
  await cdp.waitFor(`document.body.innerText.includes('引用目标页不存在')`, "Anchor 页面不存在提示");
  console.log("[PASS] PDF 哈希失效与目标页不存在均明确阻止错误定位");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.eval(`Array.from(document.querySelectorAll('.paper-mobile-tabs button')).find((button) => button.textContent.includes('笔记')).click()`);
  await cdp.waitFor(`getComputedStyle(document.querySelector('.paper-note-pane')).display === 'flex'`, "移动端笔记面板");
  await sleep(2100);
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${textAnchorId}"]').click()`);
  await cdp.waitFor(`getComputedStyle(document.querySelector('.paper-pdf-pane')).display === 'flex' && !!document.querySelector('.pdf-page[data-page-index="0"] .pdf-anchor-highlight')`, "移动端引用点击定位");
  console.log("[PASS] 移动端点击引用自动切换 PDF 并完成定位");

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.reload");
  await sleep(500);
  await cdp.waitFor(`document.querySelectorAll('.paper-ref').length === 6 && !!document.querySelector('.pdf-page[data-page-index="0"] .textLayer span')`, "刷新恢复全部 PaperRef");
  await cdp.eval(`document.querySelector('.paper-ref[data-anchor-id="${textAnchorId}"]').click()`);
  await cdp.waitFor(`document.querySelectorAll('.pdf-page[data-page-index="0"] .pdf-anchor-highlight').length >= 2`, "刷新后文本定位");
  console.log("[PASS] 刷新后引用仍可解析定位");

  await cdp.send("Page.navigate", { url: `${base}/edit/?file=ordinary-frontmatter` });
  await sleep(400);
  await cdp.waitFor(`!document.querySelector('.paper-workspace') && !!document.querySelector('.tiptap [data-type="frontmatter"]')`, "普通 YAML 旧文档");
  assert.equal(await cdp.eval(`document.querySelector('.ProseMirror').editor.state.doc.firstChild.attrs.raw`), `---\ntags: [旧文档]\ncustom: <保留> & 原文\n...`);
  assert(await cdp.eval(`document.querySelector('.fm-dashboard-wrapper[data-dashboard-kind="normal"]')?.innerText.includes('旧文档')`));
  await cdp.eval(`(() => {
    const walker = document.createTreeWalker(document.querySelector('.tiptap'), NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const offset = node.textContent.indexOf('END_NORMAL');
      if (offset >= 0) {
        const range = document.createRange();
        range.setStart(node, offset + 'END_NORMAL'.length);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.querySelector('.tiptap').focus();
        return;
      }
    }
    throw new Error('ordinary insertion marker not found');
  })()`);
  await cdp.send("Input.insertText", { text: "新增" });
  let ordinarySaved;
  for (let attempt = 0; attempt < 50; attempt++) {
    ordinarySaved = shared.parseTydoraDocument(fs.readFileSync(ordinaryPath, "utf8"));
    if (ordinarySaved.body.includes("END_NORMAL新增")) break;
    await sleep(150);
  }
  assert(ordinarySaved.body.startsWith(`---\ntags: [旧文档]\ncustom: <保留> & 原文\n...\n\n`));
  assert(ordinarySaved.body.endsWith("END_NORMAL新增"));
  assert.equal(shared.parsePaperMeta(ordinarySaved.body), null);
  console.log("[PASS] 普通旧文档 frontmatter 逐字保留，正文可编辑保存，不误判为论文");
  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log("[PASS] 全部场景 Runtime 异常为 0");
  console.log("Phase 3 浏览器探针全部通过。临时 vault、浏览器 profile 与服务器即将清理。");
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
