import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_PATHS = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
assert(browserPath, "未找到 Edge/Chrome");

const prevBrowser = process.env.TYDORA_SLIDES_BROWSER;
process.env.TYDORA_SLIDES_BROWSER = browserPath;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-doc-export-probe-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "profile");

let server, browser, ws;
try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    siteOrigin: "http://127.0.0.1",
    buildId: "dev",
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const md = [
    "---",
    "title: 普通文档导出实测",
    "date: 2026-08-20",
    "tags: [export, test]",
    "---",
    "",
    "## 第一节：公式与表格",
    "",
    "行内公式 $a^2 + b^2 = c^2$，以及块级公式：",
    "",
    "$$",
    "\\int_0^1 x^2 \\, dx = \\frac{1}{3}",
    "$$",
    "",
    "| 项目 | 状态 |",
    "| --- | --- |",
    "| PDF 智能分页 | 正常 |",
    "| 高清长图 | 正常 |",
    "| 独立 HTML | 正常 |",
    "",
    "```ts",
    "export const ok = true;",
    "```",
  ].join("\n");

  const createRes = await fetch(`${base}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "export-demo", title: "普通文档导出实测", md }),
  });
  assert.equal(createRes.status, 201);

  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "about:blank",
  ], { stdio: "ignore" });

  let cdpPort;
  for (let i = 0; i < 80; i++) {
    const p = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(p)) {
      cdpPort = Number(fs.readFileSync(p, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, "CDP 未启动");
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => {
    const i = ++id;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: `${base}/edit/?file=export-demo` });

  for (let i = 0; i < 60; i++) {
    if (await ev(`!!document.querySelector('.workspace-header')`)) break;
    await sleep(100);
  }

  // Intercept download clicks to inspect exported Blob sizes and filenames without writing to user's Downloads folder
  await ev(`(() => {
    window.__downloads = [];
    const origCreateObjectURL = URL.createObjectURL.bind(URL);
    window.__blobMap = new Map();
    URL.createObjectURL = (blob) => {
      const url = origCreateObjectURL(blob);
      window.__blobMap.set(url, blob);
      return url;
    };
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && window.__blobMap.has(this.href)) {
        const blob = window.__blobMap.get(this.href);
        window.__downloads.push({ name: this.download, type: blob.type, size: blob.size });
        return;
      }
      return origClick.apply(this, arguments);
    };
  })()`);

  // Open right drawer and click 文档 tab
  await ev(`(() => {
    const rightBtn = document.querySelector('button[aria-label="切换右侧栏"]');
    if (rightBtn && rightBtn.getAttribute('aria-expanded') !== 'true') rightBtn.click();
  })()`);
  await sleep(200);
  await ev(`document.querySelector('#right-tab-meta')?.click()`);
  await sleep(200);

  const hasButtons = await ev(`({
    pdf: !!document.querySelector('[data-doc-export="pdf"]'),
    image: !!document.querySelector('[data-doc-export="image"]'),
    html: !!document.querySelector('[data-doc-export="html"]'),
  })`);
  assert.deepEqual(hasButtons, { pdf: true, image: true, html: true });
  console.log("[PASS] 右侧栏文档面板展示 PDF / 长图 / HTML 三个导出入口");

  // 1. Open dialog via HTML button and export HTML
  await ev(`document.querySelector('[data-doc-export="html"]').click()`);
  await sleep(250);
  const previewOk = await ev(`(() => {
    const dlg = document.querySelector('[data-doc-export-dialog="1"]');
    if (!dlg) return null;
    return {
      title: dlg.querySelector('.doc-export-title')?.textContent,
      date: dlg.querySelector('.doc-export-meta time')?.textContent,
      hasMath: !!dlg.querySelector('.katex'),
      hasTable: !!dlg.querySelector('table'),
    };
  })()`);
  assert.deepEqual(previewOk, {
    title: "普通文档导出实测",
    date: "2026-08-20",
    hasMath: true,
    hasTable: true,
  });

  await ev(`document.querySelector('[data-doc-export-submit="1"]').click()`);
  for (let i = 0; i < 40; i++) {
    if ((await ev(`window.__downloads.length`)) >= 1) break;
    await sleep(100);
  }

  // 2. Switch to Long Image and export PNG
  await ev(`document.querySelector('[data-export-tab="image"]').click()`);
  await sleep(150);
  await ev(`document.querySelector('[data-doc-export-submit="1"]').click()`);
  for (let i = 0; i < 60; i++) {
    if ((await ev(`window.__downloads.length`)) >= 2) break;
    await sleep(150);
  }

  // 3. Switch to PDF and export PDF
  await ev(`document.querySelector('[data-export-tab="pdf"]').click()`);
  await sleep(150);
  await ev(`document.querySelector('[data-doc-export-submit="1"]').click()`);
  for (let i = 0; i < 80; i++) {
    if ((await ev(`window.__downloads.length`)) >= 3) break;
    await sleep(150);
  }

  const downloads = await ev(`window.__downloads`);
  console.log("[downloads]", JSON.stringify(downloads));
  assert.equal(downloads.length, 3, JSON.stringify(downloads));
  assert.equal(downloads[0].name, "普通文档导出实测.html");
  assert.ok(downloads[0].size > 3000);
  assert.equal(downloads[1].name, "普通文档导出实测.png");
  assert.equal(downloads[1].type, "image/png");
  assert.ok(downloads[1].size > 5000);
  assert.equal(downloads[2].name, "普通文档导出实测.pdf");
  assert.equal(downloads[2].type, "application/pdf");
  assert.ok(downloads[2].size > 5000);
  console.log("[PASS] 普通文档导出 HTML / 长图 PNG / 智能分页 PDF 全链路实测通过");
} finally {
  if (prevBrowser === undefined) delete process.env.TYDORA_SLIDES_BROWSER;
  else process.env.TYDORA_SLIDES_BROWSER = prevBrowser;
  if (ws) try { ws.close(); } catch {}
  if (browser) { browser.kill(); await sleep(300); }
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
