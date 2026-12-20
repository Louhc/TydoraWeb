/**
 * 自清理 CDP 探针：端到端验证 YAML `latex: |` 导言区全链路
 * 1) 在 YAML 属性面板点击添加 LaTeX 导言区，输入 `\usepackage{bm, tikz}`、`\DeclareMathOperator{\negl}{negl}`、`\newcommand{\Rq}{\mathcal{R}_q}`；
 * 2) 校验面板对不支持宏包 `tikz` 的提示，以及正文中行内/块级公式实时使用自定义宏与 `bm` 渲染且零报错；
 * 3) 发布到 SSG 静态博客，校验前台文章页同样完整渲染自定义宏、无 `.katex-error` / 未定义红字。
 */
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3098;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const EDGE_PATH =
  process.env.TYDORA_SLIDES_BROWSER ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-latex-preamble-"));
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

let browser = null;

try {
  await waitForServer();
  browser = await puppeteer.launch({
    executablePath: EDGE_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const page = await browser.newPage();

  // 1. 新建文章
  await page.goto(`${BASE_URL}/edit/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("新建") || b.textContent?.includes("新建文章"),
    );
    btn?.click();
  });
  await page.waitForSelector("#tydora-new-slug", { timeout: 10000 });
  await page.type("#tydora-new-slug", "latex-preamble-test");
  await sleep(100);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("创建并开始写作"),
    );
    btn?.click();
  });
  await page.waitForSelector(".ProseMirror", { timeout: 10000 });

  // 2. 先粘贴使用自定义宏的公式（此时尚未定义宏，应呈错误态），再在 YAML 面板写入导言区验证实时重渲染
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", "向量 $\\bm{s} \\in \\Rq^n$：\n\n$$\\negl(\\lambda) + \\sum_{i}^{n} \\bm{x}_i$$");
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(300);

  const beforeErrors = await page.evaluate(() => ({
    inlineErr: document.querySelectorAll(".ProseMirror .inline-math-error").length,
    blockErr: document.querySelectorAll(".ProseMirror .block-math-error").length,
  }));
  assert.equal(beforeErrors.inlineErr, 1, "Before preamble, undefined \\bm/\\Rq should error in inlineMath");
  assert.equal(beforeErrors.blockErr, 1, "Before preamble, undefined \\negl/\\bm should error in blockMath");

  // 3. 展开 YAML 面板并填写 LaTeX 导言区
  await page.click('.fm-dashboard-wrapper .fm-collapse-button');
  await page.waitForSelector('[data-latex-preamble-add="1"]', { timeout: 5000 });
  await page.click('[data-latex-preamble-add="1"]');
  await page.waitForSelector('[data-latex-preamble="1"]', { timeout: 5000 });
  await page.type(
    '[data-latex-preamble="1"]',
    "\\usepackage{bm, tikz}\n\\DeclareMathOperator{\\negl}{negl}\n\\newcommand{\\Rq}{\\mathcal{R}_q}",
  );
  // 失焦触发保存与公式实时重渲染
  await page.evaluate(() => {
    const ta = document.querySelector('[data-latex-preamble="1"]');
    ta?.blur();
  });
  await sleep(400);

  const afterState = await page.evaluate(() => ({
    unsupportedText: document.querySelector('[data-latex-unsupported="1"]')?.textContent || "",
    inlineErr: document.querySelectorAll(".ProseMirror .inline-math-error").length,
    blockErr: document.querySelectorAll(".ProseMirror .block-math-error").length,
    katexCount: document.querySelectorAll(".ProseMirror .katex").length,
    hasDisplay: Boolean(document.querySelector('.ProseMirror [data-type="block-math"] .katex-display')),
    hasOpLimits: Boolean(document.querySelector('.ProseMirror [data-type="block-math"] .op-limits')),
  }));
  assert.match(afterState.unsupportedText, /tikz/, `Expected tikz unsupported warning, got: ${afterState.unsupportedText}`);
  assert.equal(afterState.inlineErr, 0, "After preamble, inlineMath should live-rerender without error");
  assert.equal(afterState.blockErr, 0, "After preamble, blockMath should live-rerender without error");
  assert.equal(afterState.katexCount, 2, `Expected 2 KaTeX nodes, got ${afterState.katexCount}`);
  assert.equal(afterState.hasDisplay, true);
  assert.equal(afterState.hasOpLimits, true);
  console.log("[PASS] 1. YAML latex preamble live-updates editor formulas and warns on unsupported tikz");

  // 4. 保存并发布到 SSG 静态博客，核验前台页面
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyS");
  await page.keyboard.up("Control");
  await sleep(700);
  const ver = await (await fetch(`${BASE_URL}/api/version`)).json();
  const pubRes = await fetch(`${BASE_URL}/api/publish`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-client-version": ver.buildId || "dev",
    },
    body: JSON.stringify({ slug: "latex-preamble-test" }),
  });
  assert.equal(pubRes.ok, true, `Publish failed: ${pubRes.status}`);
  const pubData = await pubRes.json();

  const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript", ".woff2": "font/woff2" };
  const staticSrv = http.createServer(async (req, res) => {
    const reqPath = decodeURIComponent((req.url || "/").split("?")[0]);
    const candidates = reqPath.endsWith("/")
      ? [path.join(tmpStatic, reqPath, "index.html")]
      : [path.join(tmpStatic, reqPath), path.join(tmpStatic, `${reqPath}.html`)];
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
    const blogState = await page.evaluate(() => ({
      katexCount: document.querySelectorAll(".prose .katex").length,
      katexErrCount: document.querySelectorAll(".prose .katex-error").length,
      hasRedUndefined: document.querySelector(".prose")?.innerHTML.includes("color:#cc0000") || false,
      hasDisplay: Boolean(document.querySelector(".prose .tydora-math-block .katex-display")),
      hasOpLimits: Boolean(document.querySelector(".prose .tydora-math-block .op-limits")),
    }));
    assert.equal(blogState.katexCount, 2);
    assert.equal(blogState.katexErrCount, 0);
    assert.equal(blogState.hasRedUndefined, false);
    assert.equal(blogState.hasDisplay, true);
    assert.equal(blogState.hasOpLimits, true);
    console.log("[PASS] 2. Published blog renders YAML latex preamble macros cleanly with displayMode");
  } finally {
    staticSrv.close();
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill();
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
