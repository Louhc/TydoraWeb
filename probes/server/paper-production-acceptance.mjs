import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { readFile, mkdir, rm, writeFile } from "node:fs/promises";

const ROOT = "/opt/TydoraWeb";
const SLUG = "papers/ssg-reader-production-acceptance-20261210";
const PAPER_ID = "00000000-0000-4000-8000-000000000055";
const MODE = process.argv[2] || "create";
const shared = await import(`file://${path.join(ROOT, "server/dist/shared.mjs")}`);
let adminToken = "";
let buildId = "";

function makePdf(pageCount = 4) {
  const fontObject = pageCount + 3;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(" ")}] /Count ${pageCount} >>`,
  ];
  for (let index = 0; index < pageCount; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObject} 0 R >> >> /Contents ${fontObject + index + 1} 0 R >>`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let index = 0; index < pageCount; index++) {
    const lines = [`Production Reader - Page ${index + 1}`, "PaperRef production acceptance target", ...Array.from({ length: 30 }, (_, line) => `Page ${index + 1} line ${line + 3}`)];
    const stream = `BT /F1 14 Tf 60 750 Td ${lines.map((line) => `(${line}) Tj 0 -22 Td`).join(" ")} ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  let pdf = `%PDF-1.4\n%${"x".repeat(4 * 1024 * 1024)}\n`;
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

async function request(port, route, { method = "GET", body, prod = false, allow = [] } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") {
    if (!buildId) buildId = JSON.parse(await readFile(path.join(ROOT, "server/dist/build-id.json"), "utf8")).buildId;
    headers["x-client-version"] = buildId;
  }
  if (prod) {
    if (!adminToken) adminToken = (await readFile("/root/blog/token", "utf8")).trim();
    headers.authorization = `Bearer ${adminToken}`;
  }
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok && !allow.includes(response.status)) {
    throw new Error(`${method} ${port}${route} -> ${response.status}: ${await response.text()}`);
  }
  return response;
}

const instances = [
  { port: 3082, staticDir: "/var/www/blog", prod: true },
  { port: 3083, staticDir: "/var/www/demo/blog", prod: false },
];

async function cleanup() {
  for (const instance of instances) {
    await request(instance.port, `/api/notes/${SLUG}`, { method: "DELETE", prod: instance.prod, allow: [404] });
    await rm(path.join(instance.staticDir, "assets/papers", PAPER_ID), { recursive: true, force: true });
  }
  for (const instance of instances) {
    await request(instance.port, "/api/rebuild", { method: "POST", prod: instance.prod });
  }
}

if (MODE === "cleanup") {
  await cleanup();
  console.log("production acceptance fixture cleaned");
} else if (MODE === "create") {
  try {
    const pdf = makePdf();
    const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
    const pdfUrl = `/assets/papers/${PAPER_ID}/${pdfHash}.pdf`;
    const anchor = {
      anchorId: "production-acceptance-anchor",
      label: "第二页 · 公网定位验收",
      kind: "text",
      pageIndex: 1,
      pdfHash,
      rects: [[60, 520, 420, 550]],
      quote: "PaperRef production acceptance target",
    };
    const meta = {
      ...shared.createPaperMeta("SSG Reader Production Acceptance"),
      authors: ["Tydora Probe"],
      year: 2026,
      pdfUrl,
      pdfHash,
      pageCount: 4,
    };
    const md = shared.setPaperMeta(`# 公网验收笔记\n\n完整静态正文与 ${shared.serializePaperRef(anchor)}。`, meta);

    for (const instance of instances) {
      const existing = await request(instance.port, `/api/notes/${SLUG}`, { prod: instance.prod, allow: [404] });
      assert.equal(existing.status, 404, `测试 slug 已存在：${instance.port}`);
      const assetDir = path.join(instance.staticDir, "assets/papers", PAPER_ID);
      await mkdir(assetDir, { recursive: true });
      await writeFile(path.join(assetDir, `${pdfHash}.pdf`), pdf, { flag: "wx" });
      await request(instance.port, "/api/notes", {
        method: "POST",
        prod: instance.prod,
        body: { slug: SLUG, title: "SSG Reader Production Acceptance", md },
      });
      await request(instance.port, "/api/publish", { method: "POST", prod: instance.prod, body: { slug: SLUG } });
    }
    console.log(JSON.stringify({ slug: SLUG, paperId: PAPER_ID, pdfHash, prodPath: `/${SLUG}.html`, demoPath: `/demo/${SLUG}.html` }));
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
} else {
  throw new Error("usage: create|cleanup");
}
