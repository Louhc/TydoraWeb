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
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePdf(pageCount = 6) {
  const fontObject = pageCount + 3;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, i) => `${i + 3} 0 R`).join(" ")}] /Count ${pageCount} >>`,
  ];
  for (let i = 0; i < pageCount; i++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObject} 0 R >> >> /Contents ${fontObject + i + 1} 0 R >>`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < pageCount; i++) {
    const lines = [`Paper Scroll Center Probe - Page ${i + 1}`, ...Array.from({ length: 30 }, (_, l) => `Page ${i + 1} line ${l + 2} sample paper content`)];
    const stream = `BT /F1 14 Tf 60 750 Td ${lines.map((line) => `(${line}) Tj 0 -22 Td`).join(" ")} ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((obj, idx) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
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
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.errors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || "unknown");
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
  async waitFor(expression, label, timeout = 25000) {
    const deadline = Date.now() + timeout;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(expression)) return;
      } catch (err) {
        lastError = err.message;
      }
      await sleep(120);
    }
    throw new Error(`Timeout waiting for ${label}: ${lastError}`);
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

async function checkPdfHorizontalLockAndCenter(cdp, label) {
  const before = await cdp.eval(`(() => {
    const scroller = document.querySelector('.pdf-scroller');
    const page = document.querySelector('.pdf-page[data-page-index="0"]');
    const sr = scroller.getBoundingClientRect();
    const pr = page.getBoundingClientRect();
    const scrollerCenter = sr.left + scroller.clientWidth / 2;
    const pageCenter = pr.left + pr.width / 2;
    return {
      overflowX: getComputedStyle(scroller).overflowX,
      overflowY: getComputedStyle(scroller).overflowY,
      touchAction: getComputedStyle(scroller).touchAction,
      scrollLeft: scroller.scrollLeft,
      scrollerClientWidth: scroller.clientWidth,
      pageWidth: Math.round(pr.width),
      centerDelta: Math.round((pageCenter - scrollerCenter) * 10) / 10,
    };
  })()`);
  assert.equal(before.overflowX, "hidden", `${label} fit: overflowX should be hidden: ${JSON.stringify(before)}`);
  assert.equal(before.overflowY, "auto", `${label} fit: overflowY should be auto: ${JSON.stringify(before)}`);
  assert.equal(before.scrollLeft, 0, `${label} fit: scrollLeft should be 0`);
  assert(Math.abs(before.centerDelta) <= 2, `${label} fit: page not centered: ${JSON.stringify(before)}`);

  // Zoom in 6 times so page becomes wider than scroller
  for (let i = 0; i < 6; i++) {
    await cdp.eval(`document.querySelector('.pdf-toolbar button[title="放大"]').click()`);
    await sleep(60);
  }
  await cdp.waitFor(`(() => {
    const scroller = document.querySelector('.pdf-scroller');
    const page = document.querySelector('.pdf-page[data-page-index="0"]');
    return page && scroller && page.getBoundingClientRect().width > scroller.clientWidth + 40;
  })()`, `${label} zoomed wider than scroller`);

  const pt = await cdp.eval(`(() => {
    const r = document.querySelector('.pdf-scroller').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: pt.x, y: pt.y, deltaX: 300, deltaY: 0 });
  await sleep(150);
  await cdp.eval(`(() => { const s = document.querySelector('.pdf-scroller'); s.scrollLeft = 120; s.dispatchEvent(new Event('scroll')); })()`);
  await sleep(100);

  const zoomed = await cdp.eval(`(() => {
    const scroller = document.querySelector('.pdf-scroller');
    const page = document.querySelector('.pdf-page[data-page-index="0"]');
    const sr = scroller.getBoundingClientRect();
    const pr = page.getBoundingClientRect();
    const scrollerCenter = sr.left + scroller.clientWidth / 2;
    const pageCenter = pr.left + pr.width / 2;
    return {
      scrollLeft: scroller.scrollLeft,
      scrollerClientWidth: scroller.clientWidth,
      pageWidth: Math.round(pr.width),
      pageLeftRel: Math.round((pr.left - sr.left) * 10) / 10,
      centerDelta: Math.round((pageCenter - scrollerCenter) * 10) / 10,
    };
  })()`);
  assert.equal(zoomed.scrollLeft, 0, `${label} zoomed: scrollLeft must remain 0: ${JSON.stringify(zoomed)}`);
  assert(Math.abs(zoomed.centerDelta) <= 2, `${label} zoomed: page must stay centered when zoomed in: ${JSON.stringify(zoomed)}`);
  console.log(`[PASS] ${label}: overflowX=hidden, scrollLeft=0, fit centerDelta=${before.centerDelta}px, zoomed(${zoomed.pageWidth}px > ${zoomed.scrollerClientWidth}px) centerDelta=${zoomed.centerDelta}px`);

  // Verify Ctrl+wheel zoom & vertical center preservation
  await cdp.eval(`document.querySelector('.pdf-toolbar button[title="适应宽度"]').click()`);
  await sleep(180);
  const centerBefore = await cdp.eval(`(() => {
    const scroller = document.querySelector('.pdf-scroller');
    const page2 = document.querySelector('.pdf-page[data-page-index="2"]');
    scroller.scrollTop = Math.max(0, page2.offsetTop + page2.offsetHeight * 0.5 - scroller.clientHeight / 2);
    const centerY = scroller.scrollTop + scroller.clientHeight / 2;
    return {
      ratio: (centerY - page2.offsetTop) / page2.offsetHeight,
      zoomText: document.querySelector('.pdf-zoom-label').textContent.trim(),
      visualScale: window.visualViewport?.scale ?? 1,
    };
  })()`);
  await sleep(120);
  // Ctrl+wheel up (modifiers: 2 = Ctrl) -> zoom in
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: pt.x, y: pt.y, deltaX: 0, deltaY: -120, modifiers: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: pt.x, y: pt.y, deltaX: 0, deltaY: -120, modifiers: 2 });
  await sleep(220);
  const centerAfterIn = await cdp.eval(`(() => {
    const scroller = document.querySelector('.pdf-scroller');
    const page2 = document.querySelector('.pdf-page[data-page-index="2"]');
    const centerY = scroller.scrollTop + scroller.clientHeight / 2;
    return {
      ratio: (centerY - page2.offsetTop) / page2.offsetHeight,
      zoomText: document.querySelector('.pdf-zoom-label').textContent.trim(),
      visualScale: window.visualViewport?.scale ?? 1,
    };
  })()`);
  assert(parseInt(centerAfterIn.zoomText, 10) > parseInt(centerBefore.zoomText, 10), `${label} Ctrl+wheel up did not zoom PDF: ${JSON.stringify({ centerBefore, centerAfterIn })}`);
  assert.equal(centerAfterIn.visualScale, 1, `${label} browser page zoomed unexpectedly`);
  assert(Math.abs(centerAfterIn.ratio - centerBefore.ratio) <= 0.025, `${label} vertical center drifted on zoom in: ${JSON.stringify({ centerBefore, centerAfterIn })}`);

  // Ctrl+wheel down -> zoom out
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: pt.x, y: pt.y, deltaX: 0, deltaY: 120, modifiers: 2 });
  await sleep(220);
  const centerAfterOut = await cdp.eval(`(() => {
    const scroller = document.querySelector('.pdf-scroller');
    const page2 = document.querySelector('.pdf-page[data-page-index="2"]');
    const centerY = scroller.scrollTop + scroller.clientHeight / 2;
    return {
      ratio: (centerY - page2.offsetTop) / page2.offsetHeight,
      zoomText: document.querySelector('.pdf-zoom-label').textContent.trim(),
    };
  })()`);
  assert(parseInt(centerAfterOut.zoomText, 10) < parseInt(centerAfterIn.zoomText, 10), `${label} Ctrl+wheel down did not zoom out PDF: ${JSON.stringify({ centerAfterIn, centerAfterOut })}`);
  assert(Math.abs(centerAfterOut.ratio - centerBefore.ratio) <= 0.025, `${label} vertical center drifted on zoom out: ${JSON.stringify({ centerBefore, centerAfterOut })}`);
  console.log(`[PASS] ${label} Ctrl+wheel zoom (${centerBefore.zoomText} -> ${centerAfterIn.zoomText} -> ${centerAfterOut.zoomText}) kept center ratio (${centerBefore.ratio.toFixed(3)} -> ${centerAfterIn.ratio.toFixed(3)} -> ${centerAfterOut.ratio.toFixed(3)})`);
}

async function main() {
  const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
  assert(browserPath, "No Chrome/Edge browser found");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-scroll-"));
  const blogRoot = path.join(tmpRoot, "blog");
  const staticRoot = path.join(tmpRoot, "static");
  const profileDir = path.join(tmpRoot, "profile");
  fs.mkdirSync(path.join(blogRoot, "papers"), { recursive: true });
  fs.mkdirSync(staticRoot, { recursive: true });

  const pdfBytes = makePdf(6);
  const pdfHash = crypto.createHash("sha256").update(pdfBytes).digest("hex");
  const paperId = "00000000-0000-4000-8000-000000000099";
  for (const dir of [
    path.join(blogRoot, "assets", "papers", paperId),
    path.join(staticRoot, "assets", "papers", paperId),
  ]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${pdfHash}.pdf`), pdfBytes);
  }

  const paperMeta = {
    schema: 1,
    title: "Test Paper for Scroll & Centering",
    authors: ["Alice", "Bob"],
    year: 2026,
    venue: "TestConf",
    doi: "",
    arxivId: "",
    pdfUrl: `/assets/papers/${paperId}/${pdfHash}.pdf`,
    pdfHash,
    pageCount: 6,
    readingProgress: { pageIndex: 0, offsetRatio: 0, viewMode: "continuous", scale: 1, scaleMode: "width", rotation: 0 },
  };
  const longNotes = Array.from({ length: 45 }, (_, i) => `## Section ${i + 1}\n\nParagraph ${i + 1} with enough content to ensure the notes card scrolls independently inside the locked viewport.`).join("\n\n");
  const md = `---\ntitle: 论文滚动与居中测试\ntags: [paper]\npaper: ${JSON.stringify(paperMeta)}\n---\n\n${longNotes}\n`;

  const server = await startBlogServer({
    port: 0,
    rootDir: blogRoot,
    staticDir: staticRoot,
    noAuth: true,
    buildId: "dev",
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  let browser;
  let cdp;
  try {
    const created = await fetch(`${baseUrl}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "papers/demo", title: "论文滚动与居中测试", md }),
    });
    assert.equal(created.status, 201, `create failed: ${await created.text()}`);
    const published = await fetch(`${baseUrl}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "papers/demo" }),
    });
    assert.equal(published.status, 200, `publish failed: ${await published.text()}`);

    browser = spawn(browserPath, [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      "--window-size=1440,900",
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ], { stdio: ["ignore", "pipe", "pipe"] });

    let cdpPort = 0;
    let stderr = "";
    browser.stderr.on("data", (chunk) => {
      stderr += String(chunk);
      const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (m) cdpPort = Number(m[1]);
    });
    const deadline = Date.now() + 15000;
    while (!cdpPort && Date.now() < deadline) await sleep(100);
    assert(cdpPort, `CDP failed to start: ${stderr}`);

    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    cdp = new CDP(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    // 1. Frontend Desktop
    await cdp.send("Page.navigate", { url: `${baseUrl}/papers/demo.html` });
    await cdp.waitFor(`document.querySelector('.paper-reader-app .pdf-page[data-page-index="0"] .textLayer span')`, "frontend paper reader");

    const desktopLock = await cdp.eval(`(() => {
      const notes = document.querySelector('.paper-notes');
      const scroller = document.querySelector('.pdf-scroller');
      const footer = document.querySelector('.site-footer');
      return {
        docScrollHeight: document.documentElement.scrollHeight,
        innerHeight: window.innerHeight,
        bodyOverflowY: getComputedStyle(document.body).overflowY,
        htmlOverflowY: getComputedStyle(document.documentElement).overflowY,
        footerDisplay: footer ? getComputedStyle(footer).display : null,
        notesScrollable: notes.scrollHeight > notes.clientHeight,
        pdfScrollable: scroller.scrollHeight > scroller.clientHeight,
      };
    })()`);
    assert(desktopLock.docScrollHeight <= desktopLock.innerHeight + 1, `Main page should not scroll: ${JSON.stringify(desktopLock)}`);
    assert.equal(desktopLock.bodyOverflowY, "hidden");
    assert.equal(desktopLock.htmlOverflowY, "hidden");
    assert.equal(desktopLock.footerDisplay, "none");
    assert(desktopLock.notesScrollable && desktopLock.pdfScrollable, `Both panes must be scrollable: ${JSON.stringify(desktopLock)}`);

    // Wheel on header -> window.scrollY stays 0
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 500, y: 25, deltaX: 0, deltaY: 400 });
    await sleep(120);
    assert.equal(await cdp.eval("window.scrollY"), 0, "Main page scrolled on header wheel");

    // Independent scroll: notes & pdf
    await cdp.eval(`document.querySelector('.paper-notes').scrollTop = 300`);
    await cdp.eval(`document.querySelector('.pdf-scroller').scrollTop = 250`);
    await sleep(80);
    const indep = await cdp.eval(`({ notes: document.querySelector('.paper-notes').scrollTop, pdf: document.querySelector('.pdf-scroller').scrollTop, win: window.scrollY })`);
    assert(indep.notes >= 290 && indep.pdf >= 240 && indep.win === 0, JSON.stringify(indep));
    console.log(`[PASS] Frontend desktop: main page locked (${desktopLock.docScrollHeight}px/${desktopLock.innerHeight}px), notes & PDF scroll independently`);

    await checkPdfHorizontalLockAndCenter(cdp, "Frontend desktop");

    // 2. Frontend Mobile
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(200);
    const mobileLock = await cdp.eval(`({
      docScrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      notesScrollable: document.querySelector('.paper-notes').scrollHeight > document.querySelector('.paper-notes').clientHeight,
    })`);
    assert(mobileLock.docScrollHeight <= mobileLock.innerHeight + 1, `Mobile main page should not scroll: ${JSON.stringify(mobileLock)}`);
    assert(mobileLock.notesScrollable, `Mobile notes should scroll: ${JSON.stringify(mobileLock)}`);
    console.log(`[PASS] Frontend mobile: main page locked (${mobileLock.docScrollHeight}px/${mobileLock.innerHeight}px)`);

    // 3. Backend Editor Workbench Desktop
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send("Page.navigate", { url: `${baseUrl}/edit/?file=${encodeURIComponent("papers/demo")}` });
    await cdp.waitFor(`document.querySelector('.paper-pdf-pane .pdf-page[data-page-index="0"] .textLayer span')`, "backend editor pdf viewer");

    await checkPdfHorizontalLockAndCenter(cdp, "Backend editor continuous");

    // Verify simplified backend toolbar, open-in-new-tab, selection menu with 页引用, and RightDrawer 替换 PDF
    const toolbarAudit = await cdp.eval(`(() => {
      const tb = document.querySelector('.paper-pdf-pane .pdf-toolbar');
      const labels = Array.from(tb.querySelectorAll('button, a')).map((el) => el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent.trim());
      const openLink = tb.querySelector('a[title="在新标签页打开 PDF"]');
      return {
        labels,
        hasOpenLink: Boolean(openLink && openLink.getAttribute('target') === '_blank' && openLink.getAttribute('href')?.includes('.pdf')),
      };
    })()`);
    assert(toolbarAudit.hasOpenLink, `Missing open-in-new-tab link: ${JSON.stringify(toolbarAudit)}`);
    for (const removed of ["全文搜索", "缩略图导航", "顺时针旋转", "切换单页模式", "将当前页作为定位按钮插入笔记", "在 PDF 上拖选区域并插入笔记", "替换 PDF", "更多 PDF 工具"]) {
      assert(!toolbarAudit.labels.includes(removed), `Removed button still present: ${removed} in ${JSON.stringify(toolbarAudit.labels)}`);
    }

    // Select text on currently visible page 2 -> selection popup should include 页引用
    await cdp.waitFor(`!!document.querySelector('.paper-pdf-pane .pdf-page[data-page-index="2"] .textLayer span')`, "page 2 textLayer");
    const selectionMenu = await cdp.eval(`(() => {
      const span = document.querySelector('.paper-pdf-pane .pdf-page[data-page-index="2"] .textLayer span');
      const range = document.createRange();
      range.selectNodeContents(span);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      span.closest('.pdf-page').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return true;
    })()`);
    assert(selectionMenu);
    await cdp.waitFor(`!!document.querySelector('.pdf-selection-toolbar')`, "selection popup");
    const popupButtons = await cdp.eval(`Array.from(document.querySelectorAll('.pdf-selection-toolbar button')).map((b) => b.textContent.trim())`);
    assert.deepEqual(popupButtons, ["添加到笔记", "页引用", "复制原文"], `Unexpected selection popup buttons: ${JSON.stringify(popupButtons)}`);
    await cdp.eval(`Array.from(document.querySelectorAll('.pdf-selection-toolbar button')).find((b) => b.textContent.includes('页引用')).click()`);
    await cdp.waitFor(`!document.querySelector('.pdf-selection-toolbar')`, "selection popup closed after 页引用");

    // Verify 替换 PDF is in RightDrawer 文档 tab
    await cdp.eval(`(() => {
      const toggle = document.querySelector('button[title*="右侧"], button[aria-label*="右侧"]');
      const drawer = document.querySelector('aside[aria-label="右侧工作栏"]');
      if (drawer && drawer.getBoundingClientRect().width < 50 && toggle) toggle.click();
    })()`);
    await sleep(150);
    await cdp.eval(`Array.from(document.querySelectorAll('aside[aria-label="右侧工作栏"] button')).find((b) => b.textContent.trim() === '文档')?.click()`);
    await cdp.waitFor(`!!document.querySelector('aside[aria-label="右侧工作栏"] [data-replace-paper-pdf="1"]')?.textContent.includes('替换 PDF')`, "RightDrawer 替换 PDF button");
    console.log(`[PASS] Backend toolbar simplified (${toolbarAudit.labels.join(", ")}), selection popup has 页引用, RightDrawer 文档 tab has 替换 PDF`);

    assert.equal(cdp.errors.length, 0, `Runtime exceptions: ${JSON.stringify(cdp.errors)}`);
    console.log("[ALL PASS] Paper scroll lock & horizontal center verification succeeded.");
  } finally {
    cdp?.close();
    if (browser) browser.kill();
    await new Promise((resolve) => server.close(resolve));
    await sleep(300);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
