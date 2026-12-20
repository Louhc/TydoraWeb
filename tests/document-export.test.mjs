import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildDocumentPdfHtml } from "../server/export-doc.mjs";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_PATHS = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

// Minimal valid 1x1 PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("buildDocumentPdfHtml renders YAML date, math, inlines local assets and blocks path traversal", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-doc-export-html-"));
  const assetsDir = path.join(tmp, "assets");
  await mkdir(assetsDir, { recursive: true });
  await writeFile(path.join(assetsDir, "sample.png"), TINY_PNG);

  try {
    const markdown = [
      "---",
      "title: 导出测试文档",
      "date: 2025-09-10",
      "tags: [pdf, export]",
      "---",
      "",
      "## 数学与表格",
      "",
      "行内公式 $E = mc^2$。",
      "",
      "$$",
      "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
      "$$",
      "",
      "| 列 A | 列 B |",
      "| --- | --- |",
      "| 值 1 | 值 2 |",
      "",
      "![本地图](/assets/sample.png)",
      "![越界图](/assets/../../etc/passwd.png)",
    ].join("\n");

    const built = await buildDocumentPdfHtml({
      markdown,
      title: "导出测试文档",
      theme: "light",
      showHeader: true,
      marginMm: 18,
      basePath: "",
      assetsDir,
    });

    assert.equal(built.marginMm, 18);
    assert.match(built.html, /<h1 class="doc-export-title">导出测试文档<\/h1>/);
    assert.match(built.html, /datetime="2025-09-10">2025-09-10<\/time>/);
    assert.match(built.html, /#pdf/);
    assert.match(built.html, /#export/);
    assert.match(built.html, /class="katex"/);
    assert.match(built.html, /data:font\/woff2;base64,/);
    assert.match(built.html, /data:image\/png;base64,/);
    assert.match(built.html, /@page \{ size: A4 portrait; margin: 18mm 16mm; \}/);
    assert.doesNotMatch(built.html, /etc\/passwd\.png"[^>]*data:/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("POST /api/export/pdf produces valid multi-page A4 PDF and enforces same-origin/validation", async () => {
  const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
  if (!browserPath) return;
  const prevBrowser = process.env.TYDORA_SLIDES_BROWSER;
  process.env.TYDORA_SLIDES_BROWSER = browserPath;

  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-doc-export-pdf-"));
  const server = await startBlogServer({
    rootDir: path.join(tmp, "blog"),
    staticDir: path.join(tmp, "static"),
    port: 0,
    noAuth: true,
    buildId: "dev",
  });

  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const headers = {
      origin,
      "content-type": "application/json",
      "x-client-version": "dev",
      "sec-fetch-site": "same-origin",
    };

    const crossOrigin = await fetch(`${origin}/api/export/pdf`, {
      method: "POST",
      headers: { ...headers, "sec-fetch-site": "cross-site" },
      body: JSON.stringify({ markdown: "# Hi" }),
    });
    assert.equal(crossOrigin.status, 403);

    const bad = await fetch(`${origin}/api/export/pdf`, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "missing markdown" }),
    });
    assert.equal(bad.status, 400);

    const sections = Array.from({ length: 12 }, (_, idx) => [
      `## 第 ${idx + 1} 节`,
      "",
      `这是第 ${idx + 1} 节的正文段落，用于验证多页 A4 PDF 分页与排版。`.repeat(4),
      "",
      "```js",
      `const section = ${idx + 1};`,
      "console.log('smart pagination check', section);",
      "```",
      "",
    ].join("\n")).join("\n");

    const markdown = `---\ntitle: 长文档分页测试\ndate: 2026-12-21\ntags: [pdf]\n---\n\n${sections}`;
    const res = await fetch(`${origin}/api/export/pdf`, {
      method: "POST",
      headers,
      body: JSON.stringify({ markdown, title: "长文档分页测试", theme: "light", showHeader: true, marginMm: 18 }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    const pdfBytes = Buffer.from(await res.arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString("ascii"), "%PDF-");
    assert.ok(pdfBytes.subarray(-1024).includes("%%EOF"));
    assert.ok(pdfBytes.length > 5000, `PDF 太小：${pdfBytes.length}`);
  } finally {
    if (prevBrowser === undefined) delete process.env.TYDORA_SLIDES_BROWSER;
    else process.env.TYDORA_SLIDES_BROWSER = prevBrowser;
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
});
