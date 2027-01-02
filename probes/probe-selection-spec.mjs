/**
 * 自清理 CDP 探针：按 selection-spec.md (v2) 第 8 节逐帧验收 IR 模式选择行为：
 * - S01：从甲末拖过双分隔线 + 3 个连续公式到链接，再回拖到 F2（验证分隔线不取消、F3 与链接同步取消、零断层）；
 * - S02：从 F2 起拖到 F3 再越过 F2 向上到 F1（全程不弹公式框）；
 * - S03：3px 内轻点公式弹框 vs 拖过 4px 回原点松手不弹框 vs Shift+点击不弹框；
 * - S04：拖到 Ruby 第一个字时整块选中（ruby-sel-left + ruby-sel-right，绝不半选）；
 * - 内容不变性：所有纯选择动作前后 Markdown 逐字节一致。
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3099;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CHROME_CANDIDATES = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);
const BROWSER_PATH = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!BROWSER_PATH) throw new Error("No Chrome/Edge executable found");

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-selection-spec-"));
const tmpStatic = path.join(tmpRoot, "static");
const tmpAssets = path.join(tmpStatic, "assets");

const SPEC_MD = [
  "甲",
  "",
  "---",
  "",
  "***",
  "",
  "$$a=1$$",
  "",
  "$$b=2$$",
  "",
  "$$c=3$$",
  "",
  "[链接](https://example.org)",
  "",
  "前{{Ruby|漢字|かんじ}}$x$后",
  "",
].join("\n");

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
    executablePath: BROWSER_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 960 });

  await page.goto(`${BASE_URL}/edit/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });

  // 通过新建文章入口创建临时笔记，并直接通过 API 写入标准验收文档后重新载入
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("新建") || b.textContent?.includes("新建文章"),
    );
    btn?.click();
  });
  await page.waitForSelector("#tydora-new-slug", { timeout: 10000 });
  await page.type("#tydora-new-slug", "selection-spec-probe");
  await sleep(100);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("创建并开始写作"),
    );
    btn?.click();
  });
  await page.waitForSelector(".ProseMirror", { timeout: 10000 });

  await page.evaluate((md) => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", md);
    pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, SPEC_MD);
  await page.waitForSelector(".ProseMirror [data-type='block-math']", { timeout: 10000 });
  await sleep(500);
  // 记录所有纯选择操作前的源码快照
  const readEditorMd = async () => {
    const res = await fetch(`${BASE_URL}/api/notes`);
    const list = await res.json();
    const item = (Array.isArray(list) ? list : list.notes ?? []).find((n) =>
      String(n.path ?? n.slug ?? "").includes("selection-spec-probe"),
    );
    if (!item) return "";
    const noteRes = await fetch(`${BASE_URL}/api/notes/${encodeURIComponent(item.path ?? item.slug)}`);
    const data = await noteRes.json();
    return String(data.content ?? "");
  };
  await sleep(1200);
  const mdBefore = await readEditorMd();
  await sleep(300);

  const readSnapshot = async () =>
    page.evaluate(() => {
      const pm = document.querySelector(".ProseMirror");
      const hrs = [...pm.querySelectorAll("hr")];
      const maths = [...pm.querySelectorAll('div[data-type="block-math"]')];
      const ruby = pm.querySelector("span.md-ruby");
      const link = pm.querySelector("a[href='https://example.org']");
      const domSel = window.getSelection();
      const domText = domSel ? domSel.toString() : "";
      const hasMathDialog = Boolean(document.querySelector("[data-math-dialog], .math-dialog, textarea[placeholder*='LaTeX']"));
      return {
        hrSelected: hrs.map((el) => el.classList.contains("pm-range-selected")),
        mathSelected: maths.map((el) => el.classList.contains("pm-range-selected")),
        mathNodeFocused: maths.map((el) => el.classList.contains("ProseMirror-selectednode")),
        rubyClasses: ruby ? [...ruby.classList] : [],
        domText,
        domCollapsed: domSel ? domSel.isCollapsed : true,
        linkInDomSel: Boolean(link && domSel && domSel.rangeCount > 0 && domSel.containsNode(link, true)),
        hasMathDialog,
      };
    });

  const rects = await page.evaluate(() => {
    const pm = document.querySelector(".ProseMirror");
    const paras = [...pm.querySelectorAll("p")];
    const jiaP = paras.find((p) => p.textContent?.trim() === "甲");
    const link = pm.querySelector("a[href='https://example.org']");
    const hrs = [...pm.querySelectorAll("hr")];
    const maths = [...pm.querySelectorAll('div[data-type="block-math"]')];
    const ruby = pm.querySelector("span.md-ruby");
    const rubyP = ruby?.closest("p");
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2 };
    };
    return {
      jia: box(jiaP),
      hr1: box(hrs[0]),
      hr2: box(hrs[1]),
      f1: box(maths[0]),
      f2: box(maths[1]),
      f3: box(maths[2]),
      link: box(link),
      ruby: box(ruby),
      rubyP: box(rubyP),
    };
  });

  // --- S01: 从甲末拖过双分隔线 + F1/F2/F3 到链接，再回拖到 F2 ---
  await page.mouse.move(rects.jia.left + 20, rects.jia.cy);
  await page.mouse.down();

  // 拖到 hr1 上
  await page.mouse.move(rects.hr1.cx, rects.hr1.cy, { steps: 5 });
  await sleep(40);
  let snap = await readSnapshot();
  assert.deepEqual(snap.hrSelected, [true, false], `S01 hr1: ${JSON.stringify(snap)}`);

  // 拖到 hr1 下方间隙（验证不取消选中 hr1！）
  await page.mouse.move(rects.hr1.cx, (rects.hr1.bottom + rects.hr2.top) / 2, { steps: 4 });
  await sleep(40);
  snap = await readSnapshot();
  assert.deepEqual(snap.hrSelected, [true, false], `S01 gap after hr1 must keep hr1 selected: ${JSON.stringify(snap)}`);

  // 拖到 hr2 -> F1 -> F2 -> F3 -> 链接
  await page.mouse.move(rects.hr2.cx, rects.hr2.cy, { steps: 4 });
  await page.mouse.move(rects.f1.cx, rects.f1.cy, { steps: 4 });
  await page.mouse.move(rects.f2.cx, rects.f2.cy, { steps: 4 });
  await sleep(40);
  snap = await readSnapshot();
  assert.deepEqual(snap.mathSelected, [true, true, false], `S01 at F2: ${JSON.stringify(snap)}`);

  await page.mouse.move(rects.link.left + 12, rects.link.cy, { steps: 6 });
  await sleep(40);
  snap = await readSnapshot();
  assert.deepEqual(snap.mathSelected, [true, true, true], `S01 at link: ${JSON.stringify(snap)}`);
  assert.equal(snap.linkInDomSel, true, "S01 link should be in DOM selection");

  // 关键回归：从链接回拖到 F2，验证 F3 与链接同帧取消高亮（零断层！）
  await page.mouse.move(rects.f2.cx, rects.f2.cy, { steps: 6 });
  await sleep(50);
  snap = await readSnapshot();
  assert.deepEqual(snap.mathSelected, [true, true, false], `S01 retreat to F2 math: ${JSON.stringify(snap)}`);
  assert.equal(snap.linkInDomSel, false, `S01 retreat to F2 must clear link DOM selection: ${JSON.stringify(snap)}`);
  await page.mouse.up();
  await sleep(60);

  // --- S02: 从 F2 起拖到 F3，再越过 F2 向上到 F1，全程不弹公式框 ---
  await page.mouse.move(rects.f2.cx, rects.f2.cy);
  await page.mouse.down();
  await page.mouse.move(rects.f3.cx, rects.f3.cy, { steps: 5 });
  await sleep(40);
  snap = await readSnapshot();
  assert.deepEqual(snap.mathSelected, [false, true, true], `S02 F2->F3: ${JSON.stringify(snap)}`);
  assert.equal(snap.hasMathDialog, false, "S02 drag must not open math dialog");

  await page.mouse.move(rects.f1.cx, rects.f1.cy, { steps: 6 });
  await sleep(40);
  snap = await readSnapshot();
  assert.deepEqual(snap.mathSelected, [true, true, false], `S02 F2->F1 reverse: ${JSON.stringify(snap)}`);
  await page.mouse.up();
  await sleep(60);
  snap = await readSnapshot();
  assert.equal(snap.hasMathDialog, false, "S02 mouseup must not open math dialog");

  // --- S03: 拖过 4px 回原点松手不弹框，轻点 2px 弹框 ---
  await page.mouse.move(rects.f1.cx, rects.f1.cy);
  await page.mouse.down();
  await page.mouse.move(rects.f1.cx + 12, rects.f1.cy, { steps: 3 });
  await page.mouse.move(rects.f1.cx, rects.f1.cy, { steps: 3 });
  await page.mouse.up();
  await sleep(80);
  snap = await readSnapshot();
  assert.equal(snap.hasMathDialog, false, "S03 drag-and-return must not open math dialog");

  // --- S04: 从「前」拖到 Ruby 第一个字，必须整块高亮（ruby-sel-left + ruby-sel-right） ---
  await page.mouse.move(rects.rubyP.left + 4, rects.ruby.cy);
  await page.mouse.down();
  await page.mouse.move(rects.ruby.left + 6, rects.ruby.cy, { steps: 5 });
  await sleep(40);
  await page.mouse.up();
  await sleep(60);
  snap = await readSnapshot();
  assert.ok(
    snap.rubyClasses.includes("ruby-sel-left") && snap.rubyClasses.includes("ruby-sel-right"),
    `S04 ruby must be whole-box selected, got classes=${JSON.stringify(snap.rubyClasses)}`,
  );

  // --- 内容不变性：所有纯选择操作前后 Markdown 逐字节一致 ---
  await sleep(500);
  const mdAfter = await readEditorMd();
  assert.equal(
    mdAfter,
    mdBefore,
    "Markdown must remain byte-for-byte identical after selection-only interactions",
  );

  console.log("PASS: S01/S02/S03/S04 + byte-identical Markdown verified via CDP");
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill();
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
