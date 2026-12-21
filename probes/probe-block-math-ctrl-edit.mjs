/**
 * 自清理 CDP 探针：验证后台即时渲染模式下：
 * 1. 方向键选中 blockMath 节点（.ProseMirror-selectednode）后，按 Ctrl+C 不弹出编辑框；
 * 2. 选中 blockMath 节点后单按一下 Ctrl 键，弹出 MathDialog 编辑框并回填对应 LaTeX；
 * 3. 在 MathDialog 中修改公式并按 Ctrl+Enter 确认后，弹窗关闭、内容更新且松开 Ctrl 不会误重开；
 * 4. 鼠标单击 blockMath 仍保持直接弹出 MathDialog 编辑框。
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

  // 2. 粘贴包含前后段落与块级公式的内容
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", "第一段\n\n$$E = mc^2$$\n\n第二段");
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(400);

  const hasBlockMath = await page.evaluate(
    () => Boolean(document.querySelector('.ProseMirror [data-type="block-math"]')),
  );
  assert.equal(hasBlockMath, true, "应成功插入 block-math 节点");

  // 3. 把光标放在第一段，然后用方向键向下/向右移动到 blockMath，使其进入 NodeSelection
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

  let selected = false;
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("ArrowRight");
    await sleep(80);
    selected = await page.evaluate(() =>
      Boolean(document.querySelector('.ProseMirror [data-type="block-math"].ProseMirror-selectednode')),
    );
    if (selected) break;
  }
  assert.equal(selected, true, "方向键应能选中 block-math 节点（.ProseMirror-selectednode）");

  // 4. 选中态按 Ctrl+C：不应弹出 MathDialog
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyC");
  await page.keyboard.up("Control");
  await sleep(150);
  const dialogAfterCtrlC = await page.evaluate(() => Boolean(document.querySelector(".math-dialog")));
  assert.equal(dialogAfterCtrlC, false, "选中 block-math 时按 Ctrl+C 不应弹出编辑框");

  // 5. 选中态单按一下 Ctrl：应弹出 MathDialog 且包含原公式
  await page.keyboard.press("Control");
  await page.waitForSelector(".math-dialog .math-dialog-input", { timeout: 3000 });
  const initialInput = await page.$eval(".math-dialog .math-dialog-input", (el) => el.value);
  assert.equal(initialInput, "E = mc^2", "单按 Ctrl 弹出的编辑框应加载当前公式源码");

  // 6. 修改公式并用 Ctrl+Enter 确认：弹窗关闭、公式更新、松开 Ctrl 不误重开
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

  const dialogAfterConfirm = await page.evaluate(() => Boolean(document.querySelector(".math-dialog")));
  assert.equal(dialogAfterConfirm, false, "Ctrl+Enter 确认后松开 Ctrl 不应重新弹出编辑框");

  const updatedLatex = await page.$eval(
    '.ProseMirror [data-type="block-math"]',
    (el) => el.getAttribute("data-latex"),
  );
  assert.equal(updatedLatex, "a^2 + b^2 = c^2", "确认后 block-math 的 data-latex 应已更新");

  // 7. 鼠标单击 blockMath 仍应直接弹出编辑框
  await page.click('.ProseMirror [data-type="block-math"]');
  await page.waitForSelector(".math-dialog .math-dialog-input", { timeout: 3000 });
  const clickInput = await page.$eval(".math-dialog .math-dialog-input", (el) => el.value);
  assert.equal(clickInput, "a^2 + b^2 = c^2", "普通鼠标单击仍应直接弹出编辑框");

  console.log("PROBE_OK: block-math Ctrl-to-edit & Ctrl+C / Ctrl+Enter / click checks passed");
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill("SIGTERM");
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
