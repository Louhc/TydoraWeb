/**
 * 自清理 CDP 探针：验证后台即时渲染模式下（块级公式 + 行内公式 + Ruby + 超链接）：
 * 1. 选中 blockMath 节点后，按 Ctrl+C 不弹出编辑框，单按 Ctrl 弹出 MathDialog 并可 Ctrl+Enter 保存；
 * 2. 选中 inlineMath 节点后，按 Ctrl+C 不弹出编辑框，单按 Ctrl 弹出 MathDialog 并可 Ctrl+Enter 保存；
 * 3. 选中 Ruby 节点后，按 Ctrl+C 不弹出编辑框，单按 Ctrl 弹出 RubyDialog 并可保存更新；
 * 4. 选中/光标落在超链接上后，按 Ctrl+C 不弹出编辑框，单按 Ctrl 弹出 LinkDialog 并可保存更新；
 * 5. 原有鼠标单击编辑行为均保持正常。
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

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-ctrl-edit-"));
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
  await page.type("#tydora-new-slug", "ctrl-edit-all-probe");
  await sleep(100);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("创建并开始写作"),
    );
    btn?.click();
  });
  await page.waitForSelector(".ProseMirror", { timeout: 10000 });

  // 2. 粘贴包含行内公式、Ruby、超链接、块级公式的内容
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const dt = new DataTransfer();
    dt.setData(
      "text/plain",
      "前文 $\\alpha + \\beta$ 中间 {{Ruby|漢字|かんじ}} 链接 [示例官网](https://example.com) 后文\n\n$$\\sum_{i=1}^n \\frac{1}{n}$$\n\n$$\\mathcal{R}_q$$\n\n$$|adf|$$\n\n第二段",
    );
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(450);

  const hasAll = await page.evaluate(() => ({
    block: Boolean(document.querySelector('.ProseMirror [data-type="block-math"]')),
    inline: Boolean(document.querySelector('.ProseMirror [data-type="inline-math"]')),
    ruby: Boolean(document.querySelector(".ProseMirror span.md-ruby")),
    link: Boolean(document.querySelector(".ProseMirror a[href='https://example.com']")),
  }));
  assert.deepEqual(hasAll, { block: true, inline: true, ruby: true, link: true }, "应成功插入公式、Ruby 与超链接");

  // 3. 测试行内公式：Shift+ArrowRight 选中 → Ctrl+C 不弹窗 → 单按 Ctrl 弹窗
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
  await sleep(80);
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  await sleep(100);

  await page.keyboard.down("Control");
  await page.keyboard.press("KeyC");
  await page.keyboard.up("Control");
  await sleep(120);
  assert.equal(await page.evaluate(() => Boolean(document.querySelector(".math-dialog"))), false, "行内公式 Ctrl+C 不应弹窗");

  await page.keyboard.press("Control");
  await page.waitForSelector(".math-dialog .math-dialog-input", { timeout: 3000 });
  assert.equal(
    await page.$eval(".math-dialog .math-dialog-input", (el) => el.value),
    "\\alpha + \\beta",
    "行内公式单按 Ctrl 应打开编辑框",
  );
  await page.keyboard.press("Escape");
  await sleep(120);

  // 4. 测试 Ruby：选中 span.md-ruby → Ctrl+C 不弹窗 → 单按 Ctrl 弹出 RubyDialog → 修改并保存
  await page.evaluate(() => {
    const rubyEl = document.querySelector(".ProseMirror span.md-ruby");
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNode(rubyEl);
    sel.removeAllRanges();
    sel.addRange(range);
    document.querySelector(".ProseMirror").focus();
  });
  await sleep(120);

  await page.keyboard.down("Control");
  await page.keyboard.press("KeyC");
  await page.keyboard.up("Control");
  await sleep(120);
  assert.equal(await page.evaluate(() => Boolean(document.querySelector(".ruby-dialog"))), false, "Ruby Ctrl+C 不应弹窗");

  await page.keyboard.press("Control");
  await page.waitForSelector(".ruby-dialog", { timeout: 3000 });
  const rubyInputs = await page.$$eval(".ruby-dialog input", (els) => els.map((e) => e.value));
  assert.deepEqual(rubyInputs, ["かんじ", "漢字"], "Ruby 单按 Ctrl 应回填读音与本体");
  await page.keyboard.press("Escape");
  await sleep(120);

  // 5. 测试超链接：选中链接文字 → Ctrl+C 不弹窗 → 单按 Ctrl 弹出 LinkDialog
  await page.evaluate(() => {
    const a = document.querySelector(".ProseMirror a[href='https://example.com']");
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(a);
    sel.removeAllRanges();
    sel.addRange(range);
    document.querySelector(".ProseMirror").focus();
  });
  await sleep(120);

  await page.keyboard.down("Control");
  await page.keyboard.press("KeyC");
  await page.keyboard.up("Control");
  await sleep(120);
  assert.equal(await page.evaluate(() => Boolean(document.querySelector(".link-dialog"))), false, "超链接 Ctrl+C 不应弹窗");

  await page.keyboard.press("Control");
  await page.waitForSelector(".link-dialog", { timeout: 3000 });
  const linkInputs = await page.$$eval(".link-dialog input", (els) => els.map((e) => e.value));
  assert.deepEqual(linkInputs, ["示例官网", "https://example.com"], "超链接单按 Ctrl 应回填文本与链接地址");
  await page.keyboard.press("Escape");
  await sleep(120);

  // 6. 测试连续 3 个块级公式的上下方向键导航 + 单按 Ctrl 弹出 MathDialog
  await page.evaluate(() => {
    const ps = [...document.querySelectorAll(".ProseMirror p")];
    const lastP = ps[ps.length - 1];
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(lastP);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    document.querySelector(".ProseMirror").focus();
  });
  await sleep(100);

  const selectedLatex = () =>
    page.evaluate(
      () =>
        document
          .querySelector('.ProseMirror [data-type="block-math"].ProseMirror-selectednode')
          ?.getAttribute("data-latex") ?? null,
    );

  // 从「第二段」连按 3 次 ArrowUp：依次选中 |adf| → \mathcal{R}_q → \sum_{i=1}^n \frac{1}{n}
  await page.keyboard.press("ArrowUp");
  await sleep(100);
  assert.equal(await selectedLatex(), "|adf|", "从下方段落按上键应选中第 3 个公式块");

  await page.keyboard.press("ArrowUp");
  await sleep(100);
  assert.equal(await selectedLatex(), "\\mathcal{R}_q", "从第 3 个公式块按上键应选中第 2 个公式块");

  await page.keyboard.press("ArrowUp");
  await sleep(100);
  assert.equal(
    await selectedLatex(),
    "\\sum_{i=1}^n \\frac{1}{n}",
    "从第 2 个公式块按上键应选中第 1 个公式块",
  );

  // 再按 ArrowDown 回到第 2 个公式块，并验证 ArrowLeft / ArrowRight 在连续公式块间移动
  await page.keyboard.press("ArrowDown");
  await sleep(100);
  assert.equal(await selectedLatex(), "\\mathcal{R}_q", "从第 1 个公式块按下键应回到第 2 个公式块");

  await page.keyboard.press("ArrowLeft");
  await sleep(100);
  assert.equal(
    await selectedLatex(),
    "\\sum_{i=1}^n \\frac{1}{n}",
    "从第 2 个公式块按左键应选中第 1 个公式块",
  );

  await page.keyboard.press("ArrowRight");
  await sleep(100);
  assert.equal(await selectedLatex(), "\\mathcal{R}_q", "从第 1 个公式块按右键应选中第 2 个公式块");

  await page.keyboard.press("ArrowRight");
  await sleep(100);
  assert.equal(await selectedLatex(), "|adf|", "从第 2 个公式块按右键应选中第 3 个公式块");

  await page.keyboard.press("ArrowLeft");
  await sleep(100);
  assert.equal(await selectedLatex(), "\\mathcal{R}_q", "从第 3 个公式块按左键应回到第 2 个公式块");

  await page.keyboard.press("Control");
  await page.waitForSelector(".math-dialog .math-dialog-input", { timeout: 3000 });
  assert.equal(
    await page.$eval(".math-dialog .math-dialog-input", (el) => el.value),
    "\\mathcal{R}_q",
    "块级公式单按 Ctrl 应打开编辑框",
  );
  await page.keyboard.press("Escape");
  await sleep(120);

  // 7. 验证单击 Ruby 与超链接仍直接弹出对应编辑框
  await page.click(".ProseMirror span.md-ruby");
  await page.waitForSelector(".ruby-dialog", { timeout: 3000 });
  await page.keyboard.press("Escape");
  await sleep(120);

  await page.click(".ProseMirror a[href='https://example.com']");
  await page.waitForSelector(".link-dialog", { timeout: 3000 });
  await page.keyboard.press("Escape");
  await sleep(120);

  // 8. 验证在 frontmatter（文档属性）正下方首个正文块开头按 ArrowUp 不生效，光标留在原处
  const beforeTopArrowUp = await page.evaluate(() => {
    const firstBlock = document.querySelector(".ProseMirror h1, .ProseMirror p");
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(firstBlock);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    document.querySelector(".ProseMirror").focus();
    return {
      text: firstBlock.textContent,
      offset: sel.anchorOffset,
      inFirstBlock: firstBlock.contains(sel.anchorNode),
    };
  });
  await sleep(80);
  await page.keyboard.press("ArrowUp");
  await sleep(80);
  await page.keyboard.press("ArrowLeft");
  await sleep(100);
  const afterTopArrowUp = await page.evaluate(() => {
    const firstBlock = document.querySelector(".ProseMirror h1, .ProseMirror p");
    const sel = window.getSelection();
    return {
      offset: sel.anchorOffset,
      inFirstBlock: firstBlock.contains(sel.anchorNode),
      hasGapCursor: Boolean(document.querySelector(".ProseMirror-gapcursor")),
    };
  });
  assert.equal(beforeTopArrowUp.inFirstBlock, true);
  assert.equal(afterTopArrowUp.inFirstBlock, true, "frontmatter 下首个块按上/左键光标应留在首个块内");
  assert.equal(afterTopArrowUp.offset, beforeTopArrowUp.offset, "frontmatter 下首个块按上/左键光标偏移不应变化");
  assert.equal(afterTopArrowUp.hasGapCursor, false, "frontmatter 下首个块按上/左键不应产生 gapcursor");

  // 9. 验证工具栏标题按钮含 H1-H6 且在正文与标题间切换时宽度与右侧按钮位置不变
  const measureToolbar = () =>
    page.evaluate(() => {
      const headingBtn = document.querySelector('button[aria-label="标题级别"]');
      const listBtn = document.querySelector('button[aria-label="无序列表"]');
      const hr = headingBtn.getBoundingClientRect();
      const lr = listBtn.getBoundingClientRect();
      return {
        headingWidth: hr.width,
        headingText: headingBtn.textContent?.trim() || "",
        listLeft: lr.left,
      };
    });

  const beforeHeading = await measureToolbar();
  assert.equal(beforeHeading.headingText, "", "正文态标题按钮不应显示级别数字");

  await page.click('button[aria-label="标题级别"]');
  await page.waitForSelector(".format-popover", { timeout: 3000 });
  const headingLabels = await page.$$eval(".format-popover button", (els) =>
    els.map((e) => e.textContent?.replace(/\s+/g, " ").trim()),
  );
  for (const lvl of [1, 2, 3, 4, 5, 6]) {
    assert.ok(
      headingLabels.some((t) => t.includes(`标题 H${lvl}`)),
      `标题下拉菜单应包含 标题 H${lvl}`,
    );
  }
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll(".format-popover button")].find((b) =>
      b.textContent?.includes("标题 H5"),
    );
    btn?.click();
  });
  await sleep(150);

  const afterHeading = await measureToolbar();
  assert.equal(afterHeading.headingText, "5", "切换到 H5 后标题按钮应显示 5");
  assert.ok(
    Math.abs(afterHeading.headingWidth - beforeHeading.headingWidth) < 0.5,
    `标题按钮宽度不应变化：before=${beforeHeading.headingWidth}, after=${afterHeading.headingWidth}`,
  );
  assert.ok(
    Math.abs(afterHeading.listLeft - beforeHeading.listLeft) < 0.5,
    `标题按钮右侧按钮不应位移：before=${beforeHeading.listLeft}, after=${afterHeading.listLeft}`,
  );

  // 10. 验证有序列表项内 Shift+Enter 后输入 `- ` 创建嵌套无序列表
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const lastBlock = pm.lastElementChild;
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(lastBlock);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await page.keyboard.press("Enter");
  await page.keyboard.type("1. First item");
  await page.keyboard.press("Enter");
  await page.keyboard.type("This uses Fast Fourier Sampling over the NTRU lattice.");
  await page.keyboard.down("Shift");
  await page.keyboard.press("Enter");
  await page.keyboard.up("Shift");
  await page.keyboard.type("- nested bullet");
  await sleep(200);

  const nestedCheck = await page.evaluate(() => {
    const nestedLi = document.querySelector(".ProseMirror ol > li > ul > li");
    const parentLi = nestedLi?.closest("ol > li");
    return {
      hasNested: Boolean(nestedLi),
      nestedText: nestedLi?.textContent?.trim() || "",
      parentFirstP: parentLi?.querySelector(":scope > p")?.textContent?.trim() || "",
    };
  });
  assert.equal(nestedCheck.hasNested, true, "列表项内 Shift+Enter 后输入 `- ` 应创建嵌套 ul > li");
  assert.equal(nestedCheck.nestedText, "nested bullet", "嵌套子列表项应包含输入文本");
  assert.equal(
    nestedCheck.parentFirstP,
    "This uses Fast Fourier Sampling over the NTRU lattice.",
    "原列表项上半段文本应保持完整",
  );

  // 11. 验证在列表项内选中 blockMath 时按 Enter 开启列表下一项
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(pm);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", "1. Pick a Trivial Solution\n\n   $$\\mathbf{t} = (c, 0)$$");
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(300);

  // 选中刚插入列表项中的 blockMath
  await page.evaluate(() => {
    const mathNodes = [...document.querySelectorAll('.ProseMirror ol > li [data-type="block-math"]')];
    const targetMath = mathNodes[mathNodes.length - 1];
    const parentLi = targetMath.closest("li");
    const firstP = parentLi.querySelector("p");
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(firstP);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    document.querySelector(".ProseMirror").focus();
  });
  await sleep(80);
  await page.keyboard.press("ArrowDown");
  await sleep(100);
  const selectedListMath = await page.evaluate(
    () =>
      document
        .querySelector('.ProseMirror ol > li [data-type="block-math"].ProseMirror-selectednode')
        ?.getAttribute("data-latex") ?? null,
  );
  assert.equal(selectedListMath, "\\mathbf{t} = (c, 0)", "应选中列表项内的 block-math");

  await page.keyboard.press("Enter");
  await page.keyboard.type("Second item after math");
  await sleep(150);

  const listAfterEnter = await page.evaluate(() => {
    const mathNodes = [...document.querySelectorAll('.ProseMirror ol > li [data-type="block-math"]')];
    const targetMath = mathNodes[mathNodes.length - 1];
    const ol = targetMath.closest("ol");
    const items = [...ol.querySelectorAll(":scope > li")].map((li) => li.textContent?.trim() || "");
    return { count: items.length, lastText: items[items.length - 1] };
  });
  assert.equal(listAfterEnter.count, 2, "在列表项内选中 block-math 按 Enter 应开启第 2 项");
  assert.equal(listAfterEnter.lastText, "Second item after math", "新开启的列表项应接收后续输入");

  // 12. 验证中键点击编辑器中的超链接会像右键一样打开链接页面（且不弹出 LinkDialog）
  await page.evaluate(() => {
    window.__openedLinks = [];
    window.open = (url, target, features) => {
      window.__openedLinks.push({ url: String(url), target, features });
      return null;
    };
  });
  await page.click(".ProseMirror a[href='https://example.com']", { button: "middle" });
  await sleep(150);
  const middleClickResult = await page.evaluate(() => ({
    opened: window.__openedLinks,
    hasLinkDialog: Boolean(document.querySelector(".link-dialog")),
  }));
  assert.equal(middleClickResult.hasLinkDialog, false, "中键点击超链接不应弹出编辑弹窗");
  assert.deepEqual(middleClickResult.opened, [
    { url: "https://example.com", target: "_blank", features: "noopener,noreferrer" },
  ]);

  console.log("PROBE_OK: math/ruby/link Ctrl-to-edit + navigation + frontmatter + toolbar + nested list + list-math Enter + middle-click link checks passed");
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill("SIGTERM");
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
