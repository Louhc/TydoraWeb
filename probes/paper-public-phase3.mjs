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
  const pageCount = 4;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(" ")}] /Count ${pageCount} >>`,
  ];
  for (let index = 0; index < pageCount; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents ${index + 8} 0 R >>`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let index = 0; index < pageCount; index++) {
    const lines = [
      `Public Anchor - Page ${index + 1}`,
      "First selected line for a multi rectangle anchor",
      "Second selected line completes the quotation",
      ...Array.from({ length: 30 }, (_, line) => `Page ${index + 1} line ${line + 5} public anchor navigation`),
    ];
    const stream = `BT /F1 15 Tf 72 730 Td ${lines.map((line) => `(${line}) Tj 0 -28 Td`).join(" ")} ET`;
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
    const diagnostic = await this.eval(`({ url: location.href, scroll: { top: document.querySelector('.pdf-scroller')?.scrollTop, height: document.querySelector('.pdf-scroller')?.scrollHeight, client: document.querySelector('.pdf-scroller')?.clientHeight, pages: Array.from(document.querySelectorAll('.pdf-page')).map((page) => ({ index: page.dataset.pageIndex, top: page.offsetTop, height: page.offsetHeight })) }, message: document.querySelector('.paper-reader-anchor-message')?.textContent, text: document.body?.innerText?.slice(-500), refs: Array.from(document.querySelectorAll('.paper-ref')).map((node) => ({ id: node.dataset.paperAnchor, text: node.textContent })), pages: Array.from(document.querySelectorAll('.pdf-page')).map((page) => ({ index: page.dataset.pageIndex, spans: page.querySelectorAll('.textLayer span').length, highlights: page.querySelectorAll('.pdf-anchor-highlight').length, error: page.querySelector('.pdf-page-error')?.textContent })) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-public-phase3-"));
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
  const paperId = "00000000-0000-4000-8000-000000000003";
  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
  fs.mkdirSync(path.dirname(assetPath), { recursive: true });
  fs.writeFileSync(assetPath, pdf);

  const textAnchor = {
    anchorId: "public-text-anchor",
    label: "第二页 · 多行引用",
    kind: "text",
    pageIndex: 1,
    pdfHash,
    rects: [[72, 390, 400, 420], [72, 350, 360, 380]],
    quote: "First selected line\nSecond selected line",
  };
  const regionAnchor = {
    anchorId: "public-region-anchor",
    label: "第三页 · 区域",
    kind: "region",
    pageIndex: 2,
    pdfHash,
    rects: [[100, 200, 300, 400]],
  };
  const pageAnchor = {
    anchorId: "public-page-anchor",
    label: "第四页 · 页首",
    kind: "page",
    pageIndex: 3,
    pdfHash,
    rects: [],
  };
  const staleAnchor = { ...pageAnchor, anchorId: "public-stale-anchor", label: "旧版 PDF", pageIndex: 0, pdfHash: "f".repeat(64) };
  const missingPageAnchor = { ...pageAnchor, anchorId: "public-missing-page", label: "不存在页面", pageIndex: 99 };
  const conflictingAnchor = { ...textAnchor, pageIndex: 0, label: "冲突引用不应覆盖首次出现" };
  const meta = { ...shared.createPaperMeta("Phase 3 Public Anchor"), pdfUrl, pdfHash, pageCount: 4 };
  const body = shared.setPaperMeta([
    "# 阅读笔记",
    shared.serializePaperRef(textAnchor),
    shared.serializePaperRef(conflictingAnchor),
    shared.serializePaperRef(regionAnchor),
    shared.serializePaperRef(pageAnchor),
    shared.serializePaperRef(staleAnchor),
    shared.serializePaperRef(missingPageAnchor),
  ].join("\n\n"), meta);

  server = await startBlogServer({ rootDir, staticDir, port: 0, noAuth: true, buildId: "dev" });
  const base = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${base}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "papers/public-phase3", title: "Phase 3 Public Anchor", md: body }),
  });
  assert.equal(created.status, 201, await created.text());
  const published = await fetch(`${base}/api/publish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "papers/public-phase3" }),
  });
  assert.equal(published.status, 200, await published.text());
  const pageUrl = `${base}/papers/public-phase3.html`;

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

  await cdp.send("Page.navigate", { url: pageUrl });
  await cdp.waitFor(`document.querySelector('.paper-reader-app .pdf-page[data-page-index="0"] .textLayer span')`, "公开 Reader 首页");
  assert.equal(await cdp.eval(`document.querySelectorAll('.paper-ref[data-paper-anchor]').length`), 6);
  console.log("[PASS] SSG PaperRef 与公开 React Reader 挂载");

  await cdp.eval(`document.querySelector('[data-paper-anchor="public-page-anchor"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '4' && document.querySelector('.paper-reader-app .pdf-page[data-page-index="3"] .textLayer span') && Math.abs(document.querySelector('.pdf-scroller').scrollTop - (document.querySelector('.pdf-page[data-page-index="3"]').offsetTop - 16)) < 2`, "Page Anchor 等待末页渲染与滚动完成");
  const pagePosition = await cdp.eval(`({ actual: document.querySelector('.pdf-scroller').scrollTop, expected: document.querySelector('.pdf-page[data-page-index="3"]').offsetTop - 16, highlights: document.querySelectorAll('.pdf-anchor-highlight').length })`);
  assert(Math.abs(pagePosition.actual - pagePosition.expected) < 2, JSON.stringify(pagePosition));
  assert.equal(pagePosition.highlights, 0);
  console.log("[PASS] Page Anchor 从首页定位末页页首，无矩形时不错误高亮");

  await cdp.eval(`document.querySelector('[data-paper-anchor="public-text-anchor"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '2' && document.querySelectorAll('.pdf-page[data-page-index="1"] .pdf-anchor-highlight').length === 2`, "Text Anchor 多矩形定位");
  const textPosition = await cdp.eval(`(() => {
    const scale = document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width / 612;
    const page = document.querySelector('.pdf-page[data-page-index="1"]');
    const scroller = document.querySelector('.pdf-scroller');
    return {
      scale,
      rects: Array.from(page.querySelectorAll('.pdf-anchor-highlight')).map((node) => ({ left: parseFloat(node.style.left), top: parseFloat(node.style.top), width: parseFloat(node.style.width), height: parseFloat(node.style.height) })),
      scrollTop: scroller.scrollTop,
      pageTop: page.offsetTop,
      hash: location.hash,
      selected: document.querySelectorAll('.paper-ref.active[aria-current="location"]').length,
      conflict: document.querySelector('.paper-reader-anchor-message')?.textContent || '',
    };
  })()`);
  assert.equal(textPosition.rects.length, 2);
  assert(Math.abs(textPosition.rects[0].left - 72 * textPosition.scale) < 0.2);
  assert(Math.abs(textPosition.rects[0].top - (792 - 420) * textPosition.scale) < 0.2);
  assert(Math.abs(textPosition.rects[0].width - (400 - 72) * textPosition.scale) < 0.2);
  assert(Math.abs(textPosition.rects[1].width - (360 - 72) * textPosition.scale) < 0.2);
  assert(textPosition.scrollTop > textPosition.pageTop, `多矩形引用应滚动到页内区域：${JSON.stringify(textPosition)}`);
  assert.equal(textPosition.hash, "#paperref=public-text-anchor");
  assert.equal(textPosition.selected, 2, "同 ID 的静态引用应同步显示选中态");
  assert(textPosition.conflict.includes("首次出现"), textPosition.conflict);
  console.log("[PASS] 点击接管、目标页等待、多矩形坐标、页内滚动、URL 与选中态、冲突提示");

  const beforeZoomWidth = await cdp.eval(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width`);
  await cdp.eval(`document.querySelector('button[title="放大"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width > ${beforeZoomWidth + 5} && document.querySelectorAll('.pdf-page[data-page-index="1"] .pdf-anchor-highlight').length === 2`, "缩放后保留并重算 Anchor 高亮");
  const scaledWidth = await cdp.eval(`parseFloat(document.querySelector('.pdf-page[data-page-index="1"] .pdf-anchor-highlight').style.width)`);
  const scaledRatio = await cdp.eval(`document.querySelector('.pdf-page[data-page-index="1"] canvas').getBoundingClientRect().width / 612`);
  assert(Math.abs(scaledWidth - (400 - 72) * scaledRatio) < 0.2);
  console.log("[PASS] 缩放后高亮仍按 PDF 原始坐标重算");
  await sleep(2100);

  await cdp.eval(`document.querySelector('[data-paper-anchor="public-region-anchor"]').click()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelectorAll('.pdf-page[data-page-index="2"] .pdf-anchor-highlight').length === 1`, "Region Anchor 定位");
  assert(await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop > document.querySelector('.pdf-page[data-page-index="2"]').offsetTop`));
  console.log("[PASS] Region Anchor 定位页内区域并显示一个高亮");
  await sleep(2100);

  await cdp.eval(`document.querySelector('[data-paper-anchor="public-stale-anchor"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-reader-anchor-message.error')?.textContent.includes('旧版 PDF')`, "旧版 PDF 提示");
  assert.equal(await cdp.eval(`document.querySelector('.pdf-page-input input').value`), "3");
  await cdp.eval(`document.querySelector('[data-paper-anchor="public-missing-page"]').click()`);
  await cdp.waitFor(`document.querySelector('.paper-reader-anchor-message.error')?.textContent.includes('目标页不存在')`, "目标页不存在提示");
  await cdp.eval(`(() => {
    document.querySelector('.paper-prose').insertAdjacentHTML('beforeend', '<a id="unknown-public-anchor" class="paper-ref" data-paper-anchor="unknown-anchor" href="#page=1">未知 Anchor</a>');
    document.getElementById('unknown-public-anchor').click();
  })()`);
  await cdp.waitFor(`document.querySelector('.paper-reader-anchor-message.error')?.textContent.includes('未找到该论文引用')`, "Anchor 不存在提示");
  assert.equal(await cdp.eval(`document.querySelector('.pdf-page-input input').value`), "3");
  console.log("[PASS] Hash 不匹配、目标页不存在与 Anchor 缺失均明确提示且不跳转");

  await cdp.send("Page.navigate", { url: `${pageUrl}#paperref=public-text-anchor` });
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '2' && document.querySelectorAll('.pdf-page[data-page-index="1"] .pdf-anchor-highlight').length === 2`, "带 Anchor URL 初始化直达");
  await cdp.eval(`location.hash = '#paperref=public-region-anchor'`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '3' && document.querySelectorAll('.pdf-page[data-page-index="2"] .pdf-anchor-highlight').length === 1`, "hashchange 定位");
  console.log("[PASS] 带 Anchor URL 初始化等待 PDF 后直达，hashchange 可继续导航");

  await cdp.eval(`(() => {
    document.querySelector('[data-paper-anchor="public-text-anchor"]').click();
    document.querySelector('[data-paper-anchor="public-page-anchor"]').click();
  })()`);
  await cdp.waitFor(`document.querySelector('.pdf-page-input input')?.value === '4' && document.querySelector('.paper-reader-app .pdf-page[data-page-index="3"] .textLayer span')`, "快速连续点击最终目标");
  await sleep(500);
  assert.equal(await cdp.eval(`document.querySelectorAll('.pdf-anchor-highlight').length`), 0, "过期 Text Anchor 不应覆盖最终 Page Anchor");
  assert.equal(await cdp.eval(`location.hash`), "#paperref=public-page-anchor");
  console.log("[PASS] 快速连续点击取消过期定位，最终页与 URL 保持一致");

  assert.deepEqual(cdp.errors, [], `浏览器运行异常：${cdp.errors.join("\n")}`);
  console.log("[PASS] 全部公开 Anchor 场景 Runtime 异常为 0");
  console.log("Phase 3 public PaperRef browser probe passed.");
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
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      break;
    } catch (error) {
      if (attempt === 19) console.error(`临时目录清理失败：${error.message}`);
      else await sleep(250);
    }
  }
}

if (probeError) {
  console.error(probeError);
  if (browserErrors) console.error(browserErrors);
  process.exitCode = 1;
}
