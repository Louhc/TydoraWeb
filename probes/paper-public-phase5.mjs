import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makePdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = "BT /F1 18 Tf 72 720 Td (Phase 5 deployment asset probe) Tj ET";
  objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

function expectedReaderFiles(manifest) {
  const entryKey = Object.keys(manifest).find((key) => (
    manifest[key]?.isEntry && manifest[key]?.src?.endsWith("paper-reader-entry.tsx")
  ));
  assert(entryKey, "Vite manifest 缺少公开 Reader 入口");
  const files = new Set();
  const visited = new Set();
  const collect = (key) => {
    if (visited.has(key)) return;
    visited.add(key);
    const chunk = manifest[key];
    assert(chunk, `manifest 依赖不存在：${key}`);
    if (chunk.file) files.add(chunk.file);
    for (const file of [...(chunk.css || []), ...(chunk.assets || [])]) files.add(file);
    for (const imported of chunk.imports || []) collect(imported);
  };
  collect(entryKey);
  return { entry: manifest[entryKey], files: [...files].sort() };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-paper-public-phase5-"));
const prodRoot = path.join(tmp, "blog-prod");
const demoRoot = path.join(tmp, "blog-demo");
const prodStatic = path.join(tmp, "static-prod");
const demoStatic = path.join(tmp, "static-demo");
for (const directory of [prodRoot, demoRoot, prodStatic, demoStatic]) fs.mkdirSync(directory, { recursive: true });

let prodServer;
let demoServer;
let probeError = null;

try {
  const distDir = path.join(ROOT, "web", "dist");
  const viteManifest = JSON.parse(fs.readFileSync(path.join(distDir, ".vite", "manifest.json"), "utf8"));
  const expected = expectedReaderFiles(viteManifest);
  assert(expected.files.some((file) => /pdf\.worker\.min-[\w-]+\.js$/.test(file)), "Reader 闭包缺少 PDF Worker");
  assert(expected.files.some((file) => file.endsWith(".css")), "Reader 闭包缺少 CSS");
  assert(expected.files.every((file) => !/assets\/main-/.test(file)), "Reader 闭包不得包含后台编辑器入口");
  assert(expected.files.every((file) => /^assets\/.*-[\w-]+\.[a-z0-9]+$/i.test(file)), `Reader 资源必须带内容 Hash：${expected.files}`);

  const shared = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);
  const paperId = "00000000-0000-4000-8000-000000000005";
  const pdf = makePdf();
  const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
  const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
  for (const staticDir of [prodStatic, demoStatic]) {
    const assetPath = path.join(staticDir, "assets", "papers", paperId, `${pdfHash}.pdf`);
    fs.mkdirSync(path.dirname(assetPath), { recursive: true });
    fs.writeFileSync(assetPath, pdf);
  }

  prodServer = await startBlogServer({ rootDir: prodRoot, staticDir: prodStatic, port: 0, noAuth: true, buildId: "phase5" });
  demoServer = await startBlogServer({ rootDir: demoRoot, staticDir: demoStatic, port: 0, noAuth: true, basePath: "/demo", buildId: "phase5" });
  const prodBase = `http://127.0.0.1:${prodServer.address().port}`;
  const demoBase = `http://127.0.0.1:${demoServer.address().port}/demo`;
  const paperBody = shared.setPaperMeta("# 部署验收\n\n完整静态正文。", {
    ...shared.createPaperMeta("Phase 5 Deployment"),
    pdfUrl,
    pdfHash,
    pageCount: 1,
  });

  for (const [server, staticDir, base] of [
    [prodServer, prodStatic, prodBase],
    [demoServer, demoStatic, demoBase],
  ]) {
    const assets = await server._services.ssg.ensureAssets(true);
    assert.deepEqual(assets.reader.files, expected.files);
    assert.equal(assets.reader.script, expected.entry.file);
    for (const file of expected.files) {
      const copied = fs.readFileSync(path.join(staticDir, "static", "paper-reader", ...file.split("/")));
      const original = fs.readFileSync(path.join(distDir, ...file.split("/")));
      assert.deepEqual(copied, original, `Reader 复制产物不一致：${file}`);
    }
    assert.equal((await server._services.ssg.ensureAssets(true)).version, assets.version, "相同产物应得到稳定资源版本");

    for (const [slug, title, md] of [
      ["papers/phase5", "Phase 5 Deployment", paperBody],
      ["ordinary-phase5", "Ordinary Phase 5", "## 普通文章\n\n不得加载论文 Reader。"],
    ]) {
      const created = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-client-version": "phase5" },
        body: JSON.stringify({ slug, title, md }),
      });
      assert.equal(created.status, 201, await created.text());
      const published = await fetch(`${base}/api/publish`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-client-version": "phase5" },
        body: JSON.stringify({ slug }),
      });
      assert.equal(published.status, 200, await published.text());
    }
  }

  for (const [base, prefix] of [[prodBase, ""], [demoBase, "/demo"]]) {
    const pageResponse = await fetch(`${base}/papers/phase5.html`);
    assert.equal(pageResponse.status, 200);
    assert.match(pageResponse.headers.get("cache-control") || "", /no-cache/);
    const html = await pageResponse.text();
    const scriptSrc = html.match(/<script type="module" src="([^"]*paper-reader[^"]*)"><\/script>/)?.[1];
    const styleHref = html.match(/<link rel="stylesheet" href="([^"]*paper-reader[^"]*)">/)?.[1];
    assert(scriptSrc?.startsWith(`${prefix}/static/paper-reader/assets/`), scriptSrc);
    assert(styleHref?.startsWith(`${prefix}/static/paper-reader/assets/`), styleHref);
    assert(!html.includes("/@vite/") && !html.includes("/node_modules/") && !html.includes("web/dist"));

    const manifest = JSON.parse(html.match(/<script id="paper-manifest" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    assert.equal(manifest.pdfUrl, `${prefix}${pdfUrl}`);
    const ordinary = await (await fetch(`${base}/ordinary-phase5.html`)).text();
    assert(!ordinary.includes("paper-reader") && !ordinary.includes("paper-manifest"));

    for (const [resourceUrl, mime] of [[scriptSrc, /application\/javascript/], [styleHref, /text\/css/]]) {
      const response = await fetch(new URL(resourceUrl, base));
      assert.equal(response.status, 200, resourceUrl);
      assert.match(response.headers.get("content-type") || "", mime);
      assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert((await response.arrayBuffer()).byteLength > 0);
    }

    const workerFile = expected.files.find((file) => /pdf\.worker\.min-/.test(file));
    const workerResponse = await fetch(new URL(`${prefix}/static/paper-reader/${workerFile}`, base));
    assert.equal(workerResponse.status, 200);
    assert.match(workerResponse.headers.get("content-type") || "", /application\/javascript/);
    assert.equal(workerResponse.headers.get("cache-control"), "public, max-age=31536000, immutable");

    const fullPdf = await fetch(new URL(`${prefix}${pdfUrl}`, base), { method: "HEAD" });
    assert.equal(fullPdf.status, 200);
    assert.match(fullPdf.headers.get("content-type") || "", /application\/pdf/);
    assert.equal(fullPdf.headers.get("accept-ranges"), "bytes");
    assert.equal(fullPdf.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(Number(fullPdf.headers.get("content-length")), pdf.length);

    const rangeEnd = Math.min(1023, pdf.length - 1);
    const rangePdf = await fetch(new URL(`${prefix}${pdfUrl}`, base), { headers: { range: `bytes=0-${rangeEnd}` } });
    assert.equal(rangePdf.status, 206);
    assert.equal(rangePdf.headers.get("content-range"), `bytes 0-${rangeEnd}/${pdf.length}`);
    assert.equal(rangePdf.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.deepEqual(Buffer.from(await rangePdf.arrayBuffer()), pdf.subarray(0, rangeEnd + 1));
    console.log(`[PASS] ${prefix || "Prod"} HTML/入口/CSS/Worker/PDF 路径、MIME、immutable 缓存与真实 206 Range`);
  }

  const nginx = fs.readFileSync(path.join(ROOT, "deploy", "nginx", "homepage.conf"), "utf8");
  for (const location of [
    "/static/paper-reader/",
    "/demo/static/paper-reader/",
    "/assets/papers/",
    "/demo/assets/papers/",
  ]) {
    const start = nginx.indexOf(`location ^~ ${location} {`);
    assert(start >= 0, `Nginx 缺少 ${location}`);
    const end = nginx.indexOf("\n    }", start);
    const block = nginx.slice(start, end);
    assert(block.includes('Cache-Control "public, max-age=31536000, immutable" always'), `${location} 缺少 immutable 缓存`);
  }
  console.log("[PASS] Reader 闭包逐字节同步、普通文章隔离、稳定资源版本与 Nginx 缓存契约");
  console.log("Phase 5 build and deployment asset probe passed.");
} catch (error) {
  probeError = error;
} finally {
  if (prodServer) await new Promise((resolve) => prodServer.close(resolve));
  if (demoServer) await new Promise((resolve) => demoServer.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (probeError) {
  console.error(probeError);
  process.exitCode = 1;
}
