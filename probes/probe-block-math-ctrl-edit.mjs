/**
 * 自清理 CDP 探针：验证后台即时渲染模式下（块级 + 行内公式）：
 * 1. 方向键选中 blockMath 节点后，按 Ctrl+C 不弹出编辑框，单按 Ctrl 弹出编辑框并可 Ctrl+Enter 保存；
 * 2. Shift+方向键选中 inlineMath 节点后，按 Ctrl+C 不弹出编辑框，单按 Ctrl 弹出编辑框并可 Ctrl+Enter 保存；
 * 3. 鼠标单击 blockMath 与 inlineMath 仍保持直接弹出 MathDialog 编辑框。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3098;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const EDGE_PATH =
  process.env.TYDORA_SLIDES_BROWSER ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-math-ctrl-"));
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

  await page.goto(`${BASE_URL}/edit/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });

  // 1. 新建临时文章
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("新建") || b.textContent?.includes("新建文章"),
    );
    btn?.click();
  });
  await page.waitForSelector("#tydora-new-slug", { timeout: 10000 });
  await page.type("#tydora-new-slug", "math-ctrl-edit-probe");
  await sleep(100);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("创建并开始写作"),
    );
    btn?.click();
  });
  await page.waitForSelector(".ProseMirror", { timeout: 10000 });

  // 2. 粘贴包含行内公式与块级公式的内容
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", "前文 $\\alpha + \\beta$ 后文\n\n$$E = mc^2$$\n\n第二段");
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(400);

  const hasBoth = await page.evaluate(() => ({
    block: Boolean(document.querySelector('.ProseMirror [data-type="block-math"]')),
    inline: Boolean(document.querySelector('.ProseMirror [data-type="inline-math"]')),
  }));
  assert.deepEqual(hasBoth, { block: true, inline: true }, "应成功插入 block-math 和 inline-math 节点");

  // 3. 测试行内公式：把光标放到行内公式前一个字符处，Shift+ArrowRight 选中行内公式
  await page.evaluate(() => {
    const inlineEl = document.querySelector('.ProseMirror [data-type="inline-math"]');
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStartBefore(inlineEl);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    document.querySelector(".ProseMirror").focus();
  });
  await sleep(100);
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await sleep(120);

  // 3a. 选中行内公式时按 Ctrl+C：不应弹出 MathDialog
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyC");
  await page.keyboard.up("Control");
  await sleep(150);
  const dialogAfterInlineCtrlC = await page.evaluate(() => Boolean(document.querySelector(".math-dialog")));
  assert.equal(dialogAfterInlineCtrlC, false, "选中 inline-math 时按 Ctrl+C 不应弹出编辑框");

  // 3b. 选中行内公式时单按一下 Ctrl：应弹出 MathDialog 且加载行内公式源码
  await page.keyboard.press("Control");
  await page.waitForSelector(".math-dialog .math-dialog-input", { timeout: 3000 });
  const initialInlineInput = await page.$eval(".math-dialog .math-dialog-input", (el) => el.value);
  assert.equal(initialInlineInput, "\\alpha + \\beta", "单按 Ctrl 弹出的编辑框应加载行内公式源码");

  // 3c. 修改行内公式并 Ctrl+Enter 确认
  await page.evaluate(() => {
    const el = document.querySelector(".math-dialog .math-dialog-input");
    el.focus();
    el.select();
  });
  await page.keyboard.type("\\gamma + \\delta");
  await page.keyboard.down("Control");
  await page.keyboard.press("Enter");
  await sleep(120);
  await page.keyboard.up("Control");
  await sleep(200);

  const dialogAfterInlineConfirm = await page.evaluate(() => Boolean(document.querySelector(".math-dialog")));
  assert.equal(dialogAfterInlineConfirm, false, "行内公式 Ctrl+Enter 确认后松开 Ctrl 不应重开编辑框");

  const updatedInlineLatex = await page.$eval(
    '.ProseMirror [data-type="inline-math"]',
    (el) => el.getAttribute("data-latex"),
  );
  assert.equal(updatedInlineLatex, "\\gamma + \\delta", "确认后 inline-math 的 data-latex 应已更新");

  // 4. 测试块级公式：光标放到第一段末尾，方向键移动到 blockMath 使其进入 NodeSelection
  await page.evaluate(() => {
    const p = document.querySelector(".ProseMirror p");
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(p);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    document.querySelector(".ProseMirror").focus();
  });
  await sleep(100);

  let selectedBlock = false;
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("ArrowRight");
    await sleep(80);
    selectedBlock = await page.evaluate(() =>
      Boolean(document.querySelector('.ProseMirror [data-type="block-math"].ProseMirror-selectednode')),
    );
    if (selectedBlock) break;
  }
  assert.equal(selectedBlock, true, "方向键应能选中 block-math 节点（.ProseMirror-selectednode）");

  // 4a. 选中态按 Ctrl+C：不应弹出 MathDialog
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyC");
  await page.keyboard.up("Control");
  await sleep(150);
  const dialogAfterBlockCtrlC = await page.evaluate(() => Boolean(document.querySelector(".math-dialog")));
  assert.equal(dialogAfterBlockCtrlC, false, "选中 block-math 时按 Ctrl+C 不应弹出编辑框");

  // 4b. 选中态单按一下 Ctrl：应弹出 MathDialog 且包含原公式
  await page.keyboard.press("Control");
  await page.waitForSelector(".math-dialog .math-dialog-input", { timeout: 3000 });
  const initialBlockInput = await page.$eval(".math-dialog .math-dialog-input", (el) => el.value);
  assert.equal(initialBlockInput, "E = mc^2", "单按 Ctrl 弹出的编辑框应加载块级公式源码");

  // 4c. 修改块级公式并用 Ctrl+Enter 确认
  await page.evaluate(() => {
    const el = document.querySelector(".math-dialog .math-dialog-input");
    el.focus();
    el.select();
  });
  await page.keyboard.type("a^2 + b^2 = c^2");
  await page.keyboard.down("Control");
  await page.keyboard.press("Enter");
  await sleep(120);
  await page.keyboard.up("Control");
  await sleep(200);

  const dialogAfterBlockConfirm = await page.evaluate(() => Boolean(document.querySelector(".math-dialog")));
  assert.equal(dialogAfterBlockConfirm, false, "块级公式 Ctrl+Enter 确认后松开 Ctrl 不应重开编辑框");

  const updatedBlockLatex = await page.$eval(
    '.ProseMirror [data-type="block-math"]',
    (el) => el.getAttribute("data-latex"),
  );
  assert.equal(updatedBlockLatex, "a^2 + b^2 = c^2", "确认后 block-math 的 data-latex 应已更新");

  // 5. 鼠标单击 inlineMath 与 blockMath 仍应直接弹出编辑框
  await page.click('.ProseMirror [data-type="inline-math"]');
  await page.waitForSelector(".math-dialog .math-dialog-input", { timeout: 3000 });
  const clickInlineInput = await page.$eval(".math-dialog .math-dialog-input", (el) => el.value);
  assert.equal(clickInlineInput, "\\gamma + \\delta", "鼠标单击 inline-math 仍应直接弹出编辑框");
  await page.keyboard.press("Escape");
  await sleep(120);

  await page.click('.ProseMirror [data-type="block-math"]');
  await page.waitForSelector(".math-dialog .math-dialog-input", { timeout: 3000 });
  const clickBlockInput = await page.$eval(".math-dialog .math-dialog-input", (el) => el.value);
  assert.equal(clickBlockInput, "a^2 + b^2 = c^2", "鼠标单击 block-math 仍应直接弹出编辑框");

  console.log("PROBE_OK: inline-math & block-math Ctrl-to-edit + Ctrl+C / Ctrl+Enter / click checks passed");
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill("SIGTERM");
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
