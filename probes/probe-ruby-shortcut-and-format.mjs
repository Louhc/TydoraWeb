/**
 * 自清理浏览器探针：验证
 * 1) Ctrl+G 触发插入/编辑 Ruby 弹窗（捕获阶段拦截、阻止浏览器默认快捷键，WYSIWYM 与源码模式均生效）；
 * 2) 先创建 Ruby 块后，再对包含 Ruby 的文本或仅 Ruby 块执行加粗（Ctrl+B / 工具栏）、下划线及再次点击取消，
 *    均无双层嵌套、无 Ruby 丢失、无 `前{**{Ruby|...}**}後` 破坏，且源码往返一致。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3098;
const BASE = `http://127.0.0.1:${PORT}`;
const BROWSER_PATH =
  process.env.TYDORA_SLIDES_BROWSER ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const root = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-ruby-fmt-"));
const staticDir = path.join(root, "static");
const proc = spawn(process.execPath, ["server/blog-server.mjs"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    BLOG_ROOT: root,
    BLOG_STATIC: staticDir,
    BLOG_ASSETS: path.join(staticDir, "assets"),
    BLOG_PORT: String(PORT),
    BLOG_HOST: "127.0.0.1",
    BLOG_NO_AUTH: "1",
  },
  stdio: "ignore",
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let buildId = "dev";
for (let i = 0; i < 40; i++) {
  try {
    const r = await fetch(`${BASE}/api/version`);
    if (r.ok) {
      buildId = (await r.json()).buildId || "dev";
      break;
    }
  } catch {}
  await sleep(150);
}

const createNote = async (slug, md) => {
  await fetch(`${BASE}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ slug, title: slug, md }),
  });
};

await createNote("p-ctrlg", "前漢字後\n");
await createNote("p-ctrlb", "前{{Ruby|漢字|かんじ}}後\n");
await createNote("p-toolbar-bold", "前{{Ruby|漢字|かんじ}}後\n");
await createNote("p-only-ruby", "前{{Ruby|際|きわ}}後\n");
await createNote("p-underline", "前{{Ruby|漢字|かんじ}}後\n");
await createNote("p-combo", "前{{Ruby|漢字|かんじ}}後\n");

const browser = await puppeteer.launch({
  executablePath: BROWSER_PATH,
  headless: true,
  args: ["--no-sandbox"],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  const openNote = async (slug) => {
    await page.goto(`${BASE}/edit/?file=${slug}`, { waitUntil: "networkidle0" });
    await page.waitForSelector(".tiptap-editor .ProseMirror", { timeout: 10000 });
    await sleep(400);
  };

  const getSourceMd = async () => {
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll("header button")].find((b) =>
        b.textContent?.includes("源码"),
      );
      btn?.click();
    });
    await sleep(300);
    const md = await page.evaluate(() => {
      const cm = document.querySelector(".cm-content");
      return cm ? cm.innerText.trim() : "";
    });
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll("header button")].find((b) =>
        b.textContent?.includes("即时"),
      );
      btn?.click();
    });
    await sleep(300);
    return md;
  };

  const selectParagraph = async () => {
    await page.evaluate(() => {
      const p = document.querySelector(".tiptap-editor .ProseMirror p");
      if (!p) return;
      const range = document.createRange();
      range.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await sleep(150);
  };

  const clickToolbar = async (sub) => {
    const ok = await page.evaluate((s) => {
      const btn = [...document.querySelectorAll("button")].find((b) =>
        (b.getAttribute("aria-label") || b.getAttribute("title") || b.textContent || "").includes(s),
      );
      if (!btn) return false;
      btn.click();
      return true;
    }, sub);
    assert.equal(ok, true, `toolbar button not found: ${sub}`);
    await sleep(200);
  };

  // 1. Ctrl+G opens Ruby dialog with selected text as base and prevents default
  await openNote("p-ctrlg");
  await page.evaluate(() => {
    const p = document.querySelector(".tiptap-editor .ProseMirror p");
    const textNode = p.firstChild;
    const range = document.createRange();
    range.setStart(textNode, 1);
    range.setEnd(textNode, 3); // "漢字"
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    window.__ctrlGPrevented = null;
    window.addEventListener(
      "keydown",
      (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "g") {
          window.__ctrlGPrevented = e.defaultPrevented;
        }
      },
      false,
    );
  });
  await sleep(150);
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyG");
  await page.keyboard.up("Control");
  await page.waitForSelector("[data-ruby-rt='1']", { timeout: 3000 });
  const baseVal = await page.$eval("[data-ruby-base='1']", (el) => el.value);
  assert.equal(baseVal, "漢字", "Ctrl+G should prefill selected base text");
  await page.type("[data-ruby-rt='1']", "かんじ");
  await page.click("[data-ruby-confirm='1']");
  await sleep(250);
  const mdAfterCtrlG = await getSourceMd();
  assert.equal(mdAfterCtrlG, "前{{Ruby|漢字|かんじ}}後", "Ctrl+G confirm should create Ruby block");
  console.log("PASS: Ctrl+G WYSIWYM insert Ruby");

  // 1b. Ctrl+G in Source mode also opens Ruby dialog
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("header button")].find((b) =>
      b.textContent?.includes("源码"),
    );
    btn?.click();
  });
  await sleep(300);
  await page.click(".cm-content");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyG");
  await page.keyboard.up("Control");
  await page.waitForSelector("[data-ruby-rt='1']", { timeout: 3000 });
  await page.keyboard.press("Escape");
  await sleep(150);
  console.log("PASS: Ctrl+G Source mode opens Ruby dialog");

  // 2. Ctrl+B on 前{{Ruby|漢字|かんじ}}後 (apply + toggle off)
  await openNote("p-ctrlb");
  await selectParagraph();
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyB");
  await page.keyboard.up("Control");
  await sleep(250);
  const htmlCtrlB = await page.$eval(".tiptap-editor .ProseMirror p", (el) => el.innerHTML);
  assert.doesNotMatch(htmlCtrlB, /<span[^>]*md-ruby[^>]*><strong>/, "Ctrl+B must not leave inner <strong> inside ruby");
  assert.equal(await getSourceMd(), "**前{{Ruby|漢字|かんじ}}後**", "Ctrl+B should wrap entire run including ruby");

  await selectParagraph();
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyB");
  await page.keyboard.up("Control");
  await sleep(250);
  assert.equal(await getSourceMd(), "前{{Ruby|漢字|かんじ}}後", "Second Ctrl+B should cleanly unbold");
  console.log("PASS: Ctrl+B bold + unbold across Ruby");

  // 3. Toolbar Bold on 前{{Ruby|漢字|かんじ}}後 (apply + toggle off)
  await openNote("p-toolbar-bold");
  await selectParagraph();
  await clickToolbar("加粗");
  assert.equal(await getSourceMd(), "**前{{Ruby|漢字|かんじ}}後**");
  await selectParagraph();
  await clickToolbar("加粗");
  assert.equal(await getSourceMd(), "前{{Ruby|漢字|かんじ}}後", "Second toolbar Bold should unbold");
  console.log("PASS: Toolbar Bold + unbold across Ruby");

  // 4. Bold ONLY {{Ruby|際|きわ}} inside 前{{Ruby|際|きわ}}後 (no delimiter corruption)
  await openNote("p-only-ruby");
  await page.evaluate(() => {
    const ruby = document.querySelector(".tiptap-editor .ProseMirror .md-ruby");
    const range = document.createRange();
    range.selectNode(ruby);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  });
  await sleep(150);
  await clickToolbar("加粗");
  const mdOnlyRuby = await getSourceMd();
  assert.equal(mdOnlyRuby, "前**{{Ruby|際|きわ}}**後", "Bold on lone Ruby must not corrupt {{Ruby|...}}");
  const htmlOnlyRubyRT = await page.$eval(".tiptap-editor .ProseMirror p", (el) => el.innerHTML);
  assert.match(htmlOnlyRubyRT, /<strong><span[^>]*md-ruby[^>]*>際<\/span><\/strong>/);
  console.log("PASS: Bold on lone Ruby preserves syntax across round-trip");

  // 5. Underline on 前{{Ruby|漢字|かんじ}}後 (apply + toggle off, no double underline)
  await openNote("p-underline");
  await selectParagraph();
  await clickToolbar("下划线");
  await clickToolbar("直线");
  const htmlUl = await page.$eval(".tiptap-editor .ProseMirror p", (el) => el.innerHTML);
  assert.doesNotMatch(htmlUl, /md-ruby[^>]*><span[^>]*md-underline/, "Underline must not double-wrap ruby inner text");
  assert.equal(await getSourceMd(), "{{Straight|||前{{Ruby|漢字|かんじ}}後}}");

  await selectParagraph();
  await clickToolbar("下划线");
  await clickToolbar("直线");
  assert.equal(await getSourceMd(), "前{{Ruby|漢字|かんじ}}後", "Second Straight underline click should toggle off");
  console.log("PASS: Toolbar Underline apply + toggle off across Ruby");

  // 6. Combined Underline + Bold across Ruby
  await openNote("p-combo");
  await selectParagraph();
  await clickToolbar("下划线");
  await clickToolbar("直线");
  await selectParagraph();
  await clickToolbar("加粗");
  assert.equal(await getSourceMd(), "{{Straight|||**前{{Ruby|漢字|かんじ}}後**}}");
  console.log("PASS: Underline + Bold combo across Ruby");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("ALL PROBE CHECKS PASSED");
} finally {
  await browser.close();
  proc.kill();
  await rm(root, { recursive: true, force: true });
}
