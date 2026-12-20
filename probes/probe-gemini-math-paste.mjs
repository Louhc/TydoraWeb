/**
 * 自清理 CDP 探针：端到端验证 Gemini 剪贴板 LaTeX 粘贴修复
 * 1) HTML 通道（Gemini `<span class="math-inline" data-math="...">` / `<div class="math-block" data-math="...">`，
 *    含公式内转义 `\$` 与外部 `font-family: "Google Sans Text" !important`）；
 * 2) 纯文本通道（`text/plain` 含段中 `$$...$$` 与 `$\mathbf{A} \xleftarrow{\$} \mathcal{R}_q^{m \times n}$`）；
 * 3) 两种通道均须完整解析为 7 个 inlineMath + 1 个 blockMath、KaTeX 渲染无报错、无模板报错、无字体污染，
 *    且 源码 ↔ 即时 往返完全一致。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3096;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const EDGE_PATH =
  process.env.TYDORA_SLIDES_BROWSER ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-gemini-math-"));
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

const EXPECTED_INLINE = [
  "(q, n, m)",
  "\\chi",
  "\\mathsf{MLWE}_{q, n, m, \\chi}",
  "\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}",
  "\\mathbf{s} \\leftarrow \\chi^n",
  "\\mathbf{e} \\leftarrow \\chi^m",
  "\\mathbf{u} \\xleftarrow{\\$} \\mathcal{R}_q^m",
];
const EXPECTED_BLOCK = [
  "(\\mathbf{A}, \\mathbf{A}\\mathbf{s} + \\mathbf{e} \\bmod q) \\quad \\text{与} \\quad (\\mathbf{A}, \\mathbf{u})",
];

const GEMINI_HTML = [
  `<p dir="ltr" data-path-to-node="35" style="font-family: &quot;Google Sans Text&quot;, sans-serif !important; line-height: 1.15 !important;">给定参数 <span class="math-inline" data-math="(q, n, m)" data-index-in-node="5" style="font-family: &quot;Google Sans Text&quot;, sans-serif !important;">$(q, n, m)$</span> 与短误差分布 <span class="math-inline" data-math="\\chi" data-index-in-node="22">$\\chi$</span>（通常为小范围中心二项分布、均匀分布或离散高斯），判定性 <span class="math-inline" data-math="\\mathsf{MLWE}_{q, n, m, \\chi}" data-index-in-node="55">$\\mathsf{MLWE}_{q, n, m, \\chi}$</span> 问题要求区分以下两个分布：</p>`,
  `<div data-path-to-node="36"><div class="math-block" data-math="(\\mathbf{A}, \\mathbf{A}\\mathbf{s} + \\mathbf{e} \\bmod q) \\quad \\text{与} \\quad (\\mathbf{A}, \\mathbf{u})">$$(\\mathbf{A}, \\mathbf{A}\\mathbf{s} + \\mathbf{e} \\bmod q) \\quad \\text{与} \\quad (\\mathbf{A}, \\mathbf{u})$$</div></div>`,
  `<p dir="ltr" data-path-to-node="37">其中 <span class="math-inline" data-math="\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}" data-index-in-node="4">$\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}$</span>，<span class="math-inline" data-math="\\mathbf{s} \\leftarrow \\chi^n" data-index-in-node="58">$\\mathbf{s} \\leftarrow \\chi^n$</span>，<span class="math-inline" data-math="\\mathbf{e} \\leftarrow \\chi^m" data-index-in-node="87">$\\mathbf{e} \\leftarrow \\chi^m$</span>，<span class="math-inline" data-math="\\mathbf{u} \\xleftarrow{\\$} \\mathcal{R}_q^m" data-index-in-node="116">$\\mathbf{u} \\xleftarrow{\\$} \\mathcal{R}_q^m$</span>。</p>`,
  `<ul dir="ltr" data-path-to-node="38"><li><p dir="ltr"><b>在聚合中的角色</b>：保证公钥与承诺的伪随机性（即<b>隐藏私钥</b>），是 ML-DSA、MuSig-L、DualMS 密钥生成与陷门承诺隐匿性的核心假设。</p></li></ul>`,
].join("");

const GEMINI_PLAIN =
  "给定参数 $(q, n, m)$ 与短误差分布 $\\chi$（通常为小范围中心二项分布、均匀分布或离散高斯），判定性 $\\mathsf{MLWE}_{q, n, m, \\chi}$ 问题要求区分以下两个分布：$$(\\mathbf{A}, \\mathbf{A}\\mathbf{s} + \\mathbf{e} \\bmod q) \\quad \\text{与} \\quad (\\mathbf{A}, \\mathbf{u})$$其中 $\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}$，$\\mathbf{s} \\leftarrow \\chi^n$，$\\mathbf{e} \\leftarrow \\chi^m$，$\\mathbf{u} \\xleftarrow{\\$} \\mathcal{R}_q^m$。在聚合中的角色：保证公钥与承诺的伪随机性（即隐藏私钥），是 ML-DSA、MuSig-L、DualMS 密钥生成与陷门承诺隐匿性的核心假设。";

let browser = null;

try {
  await waitForServer();
  browser = await puppeteer.launch({
    executablePath: EDGE_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.goto(`${BASE_URL}/edit/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("新建") || b.textContent?.includes("新建文章"),
    );
    btn?.click();
  });
  await page.waitForSelector("#tydora-new-slug", { timeout: 10000 });
  await page.type("#tydora-new-slug", "gemini-paste-test");
  await sleep(100);
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("创建并开始写作"),
    );
    btn?.click();
  });
  await page.waitForSelector(".ProseMirror", { timeout: 10000 });

  const selectAllAndPaste = async (html, plain) => {
    await page.click(".ProseMirror");
    await page.keyboard.down("Control");
    await page.keyboard.press("KeyA");
    await page.keyboard.press("KeyA");
    await page.keyboard.up("Control");
    await page.keyboard.press("Backspace");
    await sleep(100);
    await page.evaluate(
      (h, p) => {
        const pm = document.querySelector(".ProseMirror");
        pm.focus();
        const dt = new DataTransfer();
        if (h != null) dt.setData("text/html", h);
        if (p != null) dt.setData("text/plain", p);
        pm.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      },
      html,
      plain,
    );
    await sleep(300);
  };

  const inspectEditor = () =>
    page.evaluate(() => {
      const pm = document.querySelector(".ProseMirror");
      const inlineEls = [...pm.querySelectorAll('[data-type="inline-math"]')];
      const blockEls = [...pm.querySelectorAll('[data-type="block-math"]')];
      return {
        inlineLatex: inlineEls.map((e) => e.getAttribute("data-latex")),
        blockLatex: blockEls.map((e) => e.getAttribute("data-latex")),
        katexCount: pm.querySelectorAll(".katex").length,
        katexErrorCount: pm.querySelectorAll(".katex-error").length,
        templateErrorCount: pm.querySelectorAll("[data-template-error]").length,
        fontCount: pm.querySelectorAll("span[data-font]").length,
        rawText: pm.textContent || "",
      };
    });

  const switchMode = async (label) => {
    await page.evaluate((lbl) => {
      const btn = [...document.querySelectorAll("header button")].find((b) => b.textContent?.includes(lbl));
      if (!btn) throw new Error(`Mode button not found: ${lbl}`);
      btn.click();
    }, label);
    await sleep(300);
  };

  // 1. HTML 粘贴（模拟从 Gemini 直接 Ctrl+V）
  await selectAllAndPaste(GEMINI_HTML, GEMINI_PLAIN);
  const htmlRes = await inspectEditor();
  assert.deepEqual(htmlRes.inlineLatex, EXPECTED_INLINE, `HTML inline mismatch: ${JSON.stringify(htmlRes.inlineLatex)}`);
  assert.deepEqual(htmlRes.blockLatex, EXPECTED_BLOCK, `HTML block mismatch: ${JSON.stringify(htmlRes.blockLatex)}`);
  assert.equal(htmlRes.katexCount, 8, `Expected 8 rendered KaTeX nodes, got ${htmlRes.katexCount}`);
  assert.equal(htmlRes.katexErrorCount, 0, "Unexpected KaTeX error in HTML paste");
  assert.equal(htmlRes.templateErrorCount, 0, "Unexpected template error in HTML paste");
  assert.equal(htmlRes.fontCount, 0, "External Google Sans Text font leaked into data-font");

  await switchMode("源码");
  await page.waitForSelector(".cm-content", { timeout: 5000 });
  const htmlSource = await page.evaluate(() => document.querySelector(".cm-content")?.textContent || "");
  assert.ok(htmlSource.includes("$\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}$"));
  assert.ok(htmlSource.includes("$$(\\mathbf{A}, \\mathbf{A}\\mathbf{s} + \\mathbf{e} \\bmod q) \\quad \\text{与} \\quad (\\mathbf{A}, \\mathbf{u})$$"));

  await switchMode("即时");
  await page.waitForSelector(".ProseMirror", { timeout: 5000 });
  const htmlRoundtrip = await inspectEditor();
  assert.deepEqual(htmlRoundtrip.inlineLatex, EXPECTED_INLINE);
  assert.deepEqual(htmlRoundtrip.blockLatex, EXPECTED_BLOCK);
  assert.equal(htmlRoundtrip.katexErrorCount, 0);
  console.log("[PASS] 1. Gemini HTML paste (data-math + escaped \\$) parsed 7 inline + 1 block math and roundtripped cleanly");

  // 2. 纯文本粘贴（模拟 Ctrl+Shift+V）：先切源码清空再回即时，避免点击落在公式 atom 上
  await switchMode("源码");
  await page.waitForSelector(".cm-content", { timeout: 5000 });
  await page.click(".cm-content");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await sleep(150);
  await switchMode("即时");
  await page.waitForSelector(".ProseMirror", { timeout: 5000 });
  await selectAllAndPaste(null, GEMINI_PLAIN);
  const plainRes = await inspectEditor();
  assert.deepEqual(plainRes.inlineLatex, EXPECTED_INLINE, `Plain inline mismatch: ${JSON.stringify(plainRes.inlineLatex)}`);
  assert.deepEqual(plainRes.blockLatex, EXPECTED_BLOCK, `Plain block mismatch: ${JSON.stringify(plainRes.blockLatex)}`);
  assert.equal(plainRes.katexCount, 8, `Expected 8 rendered KaTeX nodes in plain paste, got ${plainRes.katexCount}`);
  assert.equal(plainRes.katexErrorCount, 0, "Unexpected KaTeX error in plain paste");
  assert.equal(plainRes.templateErrorCount, 0, "Unexpected template error in plain paste");

  await switchMode("源码");
  await page.waitForSelector(".cm-content", { timeout: 5000 });
  await switchMode("即时");
  await page.waitForSelector(".ProseMirror", { timeout: 5000 });
  const plainRoundtrip = await inspectEditor();
  assert.deepEqual(plainRoundtrip.inlineLatex, EXPECTED_INLINE);
  assert.deepEqual(plainRoundtrip.blockLatex, EXPECTED_BLOCK);
  assert.equal(plainRoundtrip.katexErrorCount, 0);
  console.log("[PASS] 2. Gemini plain-text paste (mid-line $$...$$ + escaped \\$) parsed 7 inline + 1 block math and roundtripped cleanly");

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill();
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
