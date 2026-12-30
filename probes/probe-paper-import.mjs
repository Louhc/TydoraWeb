/**
 * 自清理 CDP 探针：验证新建论文笔记页面通过 IACR 号导入元数据与自动关联 PDF 的完整交互链路。
 * （在浏览器端拦截 /api/papers/resolve 与 /api/assets/paper/import 返回模拟响应，保证离线可复现且不依赖外网）
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3099;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const EDGE_PATH =
  process.env.TYDORA_SLIDES_BROWSER ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-paper-import-"));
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

  // 1. 先检查服务端 /api/papers/resolve 对非法编号返回 400
  const ver = await (await fetch(`${BASE_URL}/api/version`)).json();
  const invalidRes = await fetch(`${BASE_URL}/api/papers/resolve`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-client-version": String(ver.buildId || ""),
    },
    body: JSON.stringify({ query: "http://127.0.0.1:3099/secret" }),
  });
  assert.equal(invalidRes.status, 400, "服务端应拒绝非法论文编号或非白名单 URL");

  await page.setRequestInterception(true);
  let importedPdfPayload = null;
  page.on("request", (req) => {
    const url = req.url();
    if (req.method() === "POST" && url.endsWith("/api/papers/resolve")) {
      void req.respond({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          paper: {
            source: "iacr",
            id: "2024/1234",
            title: "Falcon Lattice Signatures",
            authors: ["Alice Smith", "Bob Jones"],
            year: 2024,
            venue: "IACR ePrint",
            doi: "",
            arxivId: "",
            eprintId: "2024/1234",
            pdfAvailable: true,
          },
        }),
      });
      return;
    }
    if (req.method() === "POST" && url.endsWith("/api/assets/paper/import")) {
      importedPdfPayload = JSON.parse(req.postData() || "{}");
      void req.respond({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          url: "/assets/papers/11111111-2222-3333-4444-555555555555/" + "a".repeat(64) + ".pdf",
          name: "a".repeat(64) + ".pdf",
          paperId: "11111111-2222-3333-4444-555555555555",
          pdfHash: "a".repeat(64),
          size: 1024,
        }),
      });
      return;
    }
    void req.continue();
  });

  await page.goto(`${BASE_URL}/edit/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });

  // 2. 打开新建视图并选择「论文笔记」
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("新建") || b.textContent?.includes("新建文章"),
    );
    btn?.click();
  });
  await page.waitForSelector('[data-doc-type="paper"]', { timeout: 10000 });
  await page.click('[data-doc-type="paper"]');
  await page.waitForSelector('[data-paper-import-input="1"]', { timeout: 5000 });

  // 3. 输入 IACR 号并按回车触发导入元数据
  await page.type('[data-paper-import-input="1"]', "2024/1234");
  await page.keyboard.press("Enter");
  await page.waitForSelector('[data-paper-import-card="1"]', { timeout: 5000 });

  const formState = await page.evaluate(() => ({
    title: document.querySelector("#tydora-new-title")?.value || "",
    slug: document.querySelector("#tydora-new-slug")?.value || "",
    cardText: document.querySelector('[data-paper-import-card="1"]')?.textContent || "",
    autoPdfChecked: Boolean(document.querySelector('[data-paper-auto-pdf="1"]')?.checked),
  }));
  assert.equal(formState.title, "Falcon Lattice Signatures", "导入后应自动填充文档标题");
  assert.equal(formState.slug, "Falcon Lattice Signatures", "导入后 Slug 应联动标题");
  assert.ok(formState.cardText.includes("IACR ePrint"), "预览卡片应显示来源 IACR ePrint");
  assert.ok(formState.cardText.includes("Alice Smith, Bob Jones"), "预览卡片应显示作者");
  assert.equal(formState.autoPdfChecked, true, "默认应勾选自动下载并关联 PDF");

  // 4. 点击创建并验证自动触发 /api/assets/paper/import 且落盘的文档包含完整 paper frontmatter
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("创建并开始写作"),
    );
    btn?.click();
  });
  await page.waitForSelector(".ProseMirror", { timeout: 10000 });
  await sleep(600);

  assert.deepEqual(importedPdfPayload, {
    slug: "Falcon Lattice Signatures",
    source: "iacr",
    id: "2024/1234",
  });

  const noteRes = await fetch(`${BASE_URL}/api/notes/${encodeURIComponent("Falcon Lattice Signatures")}`);
  assert.equal(noteRes.status, 200);
  const note = await noteRes.json();
  assert.ok(note.md.includes('"eprintId":"2024/1234"'), "创建的论文 frontmatter 应包含 eprintId");
  assert.ok(note.md.includes('"authors":["Alice Smith","Bob Jones"]'), "创建的论文 frontmatter 应包含 authors");
  assert.ok(note.md.includes('"pdfHash":"' + "a".repeat(64) + '"'), "创建后应自动关联下载的 PDF Hash");

  // 5. 切到源码模式，验证 YAML frontmatter 块不被误高亮为大号粗体 SetextHeading2
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("源码") || b.textContent?.includes("源码"),
    );
    btn?.click();
  });
  await page.waitForSelector(".cm-content", { timeout: 5000 });
  await sleep(200);
  const yamlStyle = await page.evaluate(() => {
    const lines = [...document.querySelectorAll(".cm-content .cm-line")];
    const titleLine = lines.find((el) => el.textContent?.startsWith("title:"));
    const paperLine = lines.find((el) => el.textContent?.startsWith("paper:"));
    const baseFontSize = parseFloat(getComputedStyle(document.querySelector(".cm-content")).fontSize);
    const titleSpan = titleLine?.querySelector("span");
    const paperSpan = paperLine?.querySelector("span");
    return {
      found: Boolean(titleLine && paperLine),
      baseFontSize,
      titleFontSize: titleSpan ? parseFloat(getComputedStyle(titleSpan).fontSize) : baseFontSize,
      paperFontSize: paperSpan ? parseFloat(getComputedStyle(paperSpan).fontSize) : baseFontSize,
      titleWeight: titleSpan ? getComputedStyle(titleSpan).fontWeight : "400",
      hasHighlightSpans: Boolean(titleSpan && paperSpan),
    };
  });
  assert.equal(yamlStyle.found, true, "源码模式应展示 title 与 paper YAML 行");
  assert.equal(yamlStyle.hasHighlightSpans, true, "YAML 键值对行应有语法高亮 span");
  assert.ok(
    Math.abs(yamlStyle.titleFontSize - yamlStyle.baseFontSize) < 0.5,
    `YAML title 行字号不应放大为标题：base=${yamlStyle.baseFontSize}, got=${yamlStyle.titleFontSize}`,
  );
  assert.ok(
    Math.abs(yamlStyle.paperFontSize - yamlStyle.baseFontSize) < 0.5,
    `YAML paper 行字号不应放大为标题：base=${yamlStyle.baseFontSize}, got=${yamlStyle.paperFontSize}`,
  );

  // 6. 切回即时模式，收起 YAML dashboard，再切模式与刷新页面，验证收起状态持久保留
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("即时") || b.textContent?.includes("即时"),
    );
    btn?.click();
  });
  await page.waitForSelector(".fm-collapse-button", { timeout: 5000 });
  const initialExpanded = await page.$eval(".fm-collapse-button", (el) => el.getAttribute("aria-expanded"));
  assert.equal(initialExpanded, "true", "论文 YAML dashboard 初始应为展开状态");

  await page.click(".fm-collapse-button");
  await sleep(100);
  assert.equal(
    await page.$eval(".fm-collapse-button", (el) => el.getAttribute("aria-expanded")),
    "false",
    "点击收起后应变为收起状态",
  );

  // 切到源码再切回即时模式
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("源码") || b.textContent?.includes("源码"),
    );
    btn?.click();
  });
  await page.waitForSelector(".cm-content", { timeout: 5000 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("即时") || b.textContent?.includes("即时"),
    );
    btn?.click();
  });
  await page.waitForSelector(".fm-collapse-button", { timeout: 5000 });
  assert.equal(
    await page.$eval(".fm-collapse-button", (el) => el.getAttribute("aria-expanded")),
    "false",
    "切换源码/即时模式后 YAML dashboard 应保持收起状态",
  );

  // 刷新页面后重新进入该论文笔记
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(".fm-collapse-button", { timeout: 10000 });
  assert.equal(
    await page.$eval(".fm-collapse-button", (el) => el.getAttribute("aria-expanded")),
    "false",
    "刷新页面后 YAML dashboard 应保持收起状态",
  );

  console.log("PROBE_OK: paper import + source YAML highlight + persistent YAML dashboard collapse checks passed");
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill("SIGTERM");
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
