/**
 * 自清理 CDP 探针：验证块级公式 `$$\sum_{i}^{n}$$` 在编辑器正文与 SSG 前台博客中
 * 均以 KaTeX displayMode（上下限居中叠放 `.katex-display` / `.op-limits`）渲染，
 * 与 MathDialog 块级预览一致；行内公式 `$\sum_{i}^{n}$` 保持行内排版。
 */
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3097;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const EDGE_PATH =
  process.env.TYDORA_SLIDES_BROWSER ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-block-math-"));
const tmpStatic = path.join(tmpRoot, "static");
const tmpAssets = path.join(tmpStatic, "assets");

const serverProc = spawn(process.execPath, ["server/blog-server.mjs"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    BLOG_ROOT: tmpRoot,
    BLOG_STATIC: tmpStatic,
    BLOG_ASSETS: tmpAssets,
    BLOG_PORT: String(PORT),
    BLOG_HOST: "127.0.0.1",
    BLOG_NO_AUTH: "1",
  },
  stdio: "ignore",
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE_URL}/api/version`);
      if (res.ok) return;
    } catch {
      // wait
    }
    await sleep(150);
  }
  throw new Error("local blog-server failed to start");
}

function inspectSumGeometry(selector) {
  const root = document.querySelector(selector);
  if (!root) return { found: false };
  const hasDisplay = Boolean(root.querySelector(".katex-display"));
  const hasOpLimits = Boolean(root.querySelector(".op-limits"));
  const spans = [...root.querySelectorAll(".katex-html span")];
  const findSpan = (ch) =>
    spans.find((el) => el.childElementCount === 0 && (el.textContent || "").trim() === ch);
  const sumEl = findSpan("∑");
  const nEl = findSpan("n");
  const iEl = findSpan("i");
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2 };
  };
  return {
    found: true,
    hasDisplay,
    hasOpLimits,
    sum: box(sumEl),
    n: box(nEl),
    i: box(iEl),
  };
}

let browser = null;

try {
  await waitForServer();
  browser = await puppeteer.launch({
    executablePath: EDGE_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const page = await browser.newPage();

  // 1. 在编辑器中新建文章并粘贴块级 + 行内 \sum_{i}^{n}
  await page.goto(`${BASE_URL}/edit/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("新建") || b.textContent?.includes("新建文章"),
    );
    btn?.click();
  });
  await page.waitForSelector("#tydora-new-slug", { timeout: 10000 });
  await page.type("#tydora-new-slug", "sum-display-test");
  await sleep(100);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("创建并开始写作"),
    );
    btn?.click();
  });
  await page.waitForSelector(".ProseMirror", { timeout: 10000 });

  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", "行内 $\\sum_{i}^{n}$ 如下：\n\n$$\\sum_{i}^{n}$$");
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(400);

  const editorBlock = await page.evaluate(inspectSumGeometry, '.ProseMirror [data-type="block-math"]');
  const editorInline = await page.evaluate(inspectSumGeometry, '.ProseMirror [data-type="inline-math"]');

  assert.equal(editorBlock.found, true, "Editor block-math not found");
  assert.equal(editorBlock.hasDisplay, true, "Editor block-math missing .katex-display");
  assert.equal(editorBlock.hasOpLimits, true, "Editor block-math missing .op-limits");
  assert.ok(editorBlock.n && editorBlock.sum && editorBlock.i, "Missing sum/n/i boxes in editor");
  assert.ok(editorBlock.n.cy < editorBlock.sum.cy && editorBlock.i.cy > editorBlock.sum.cy, "Editor block sum limits not stacked vertically");
  assert.ok(Math.abs(editorBlock.n.cx - editorBlock.sum.cx) < 8, `Editor block n not centered over sum: n.cx=${editorBlock.n.cx} sum.cx=${editorBlock.sum.cx}`);
  assert.ok(Math.abs(editorBlock.i.cx - editorBlock.sum.cx) < 8, `Editor block i not centered under sum: i.cx=${editorBlock.i.cx} sum.cx=${editorBlock.sum.cx}`);

  assert.equal(editorInline.found, true, "Editor inline-math not found");
  assert.equal(editorInline.hasDisplay, false, "Editor inline-math should not use .katex-display");
  console.log("[PASS] 1. Editor BlockMath renders \\sum_{i}^{n} in displayMode (limits centered above/below)");

  // 2. 主动保存并触发静态博客重建，验证前台博客页
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyS");
  await page.keyboard.up("Control");
  await sleep(800);
  const ver = await (await fetch(`${BASE_URL}/api/version`)).json();
  const pubRes = await fetch(`${BASE_URL}/api/publish`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-client-version": ver.buildId || "dev",
    },
    body: JSON.stringify({ slug: "sum-display-test" }),
  });
  assert.equal(pubRes.ok, true, `Publish failed: ${pubRes.status}`);
  const pubData = await pubRes.json();
  // 用临时静态服务器托管 tmpStatic（模拟生产 nginx 托管 /var/www/blog），确保 CSS 与 KaTeX 字体真实加载
  const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
  const staticSrv = http.createServer(async (req, res) => {
    const reqPath = decodeURIComponent((req.url || "/").split("?")[0]);
    const candidates = reqPath.endsWith("/")
      ? [path.join(tmpStatic, reqPath, "index.html")]
      : [path.join(tmpStatic, reqPath), path.join(tmpStatic, `${reqPath}.html`), path.join(tmpStatic, reqPath, "index.html")];
    for (const fp of candidates) {
      try {
        const buf = await readFile(fp);
        res.writeHead(200, { "Content-Type": MIME[path.extname(fp)] || "application/octet-stream" });
        res.end(buf);
        return;
      } catch {
        // try next
      }
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((r) => staticSrv.listen(0, "127.0.0.1", r));
  const staticPort = staticSrv.address().port;
  try {
    const pubPath = new URL(pubData.url, "http://127.0.0.1").pathname;
    await page.goto(`http://127.0.0.1:${staticPort}${pubPath}`, { waitUntil: "networkidle0" });
    const blogBlock = await page.evaluate(inspectSumGeometry, ".prose .tydora-math-block");
    const blogInline = await page.evaluate(inspectSumGeometry, ".prose .tydora-math-inline");

    assert.equal(blogBlock.found, true, "Blog .tydora-math-block not found");
    assert.equal(blogBlock.hasDisplay, true, "Blog block-math missing .katex-display");
    assert.equal(blogBlock.hasOpLimits, true, "Blog block-math missing .op-limits");
    assert.ok(blogBlock.n && blogBlock.sum && blogBlock.i, "Missing sum/n/i boxes in blog");
    assert.ok(blogBlock.n.cy < blogBlock.sum.cy && blogBlock.i.cy > blogBlock.sum.cy, "Blog block sum limits not stacked vertically");
    assert.ok(Math.abs(blogBlock.n.cx - blogBlock.sum.cx) < 8, `Blog block n not centered over sum: n.cx=${blogBlock.n.cx} sum.cx=${blogBlock.sum.cx}`);
    assert.ok(Math.abs(blogBlock.i.cx - blogBlock.sum.cx) < 8, `Blog block i not centered under sum: i.cx=${blogBlock.i.cx} sum.cx=${blogBlock.sum.cx}`);
    assert.equal(blogInline.hasDisplay, false, "Blog inline-math should not use .katex-display");
    console.log("[PASS] 2. Published blog .tydora-math-block renders \\sum_{i}^{n} in displayMode (limits centered above/below)");
  } finally {
    staticSrv.close();
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill();
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
