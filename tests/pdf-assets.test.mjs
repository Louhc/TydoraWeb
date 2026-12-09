import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";
import { parsePdfRange } from "../server/pdf-range.mjs";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");

test("PDF byte range parser handles bounded, open, suffix and invalid ranges", () => {
  assert.deepEqual(parsePdfRange(undefined, 100), { kind: "none" });
  assert.deepEqual(parsePdfRange("bytes=10-19", 100), { kind: "range", start: 10, end: 19 });
  assert.deepEqual(parsePdfRange("bytes=90-999", 100), { kind: "range", start: 90, end: 99 });
  assert.deepEqual(parsePdfRange("bytes=-10", 100), { kind: "range", start: 90, end: 99 });
  assert.deepEqual(parsePdfRange("bytes=-1000", 100), { kind: "range", start: 0, end: 99 });
  assert.equal(parsePdfRange("bytes=100-", 100).kind, "unsatisfiable");
  assert.equal(parsePdfRange("bytes=-0", 100).kind, "unsatisfiable");
  assert.equal(parsePdfRange("bytes=20-10", 100).kind, "invalid");
  assert.equal(parsePdfRange("items=0-1", 100).kind, "invalid");
  assert.equal(parsePdfRange("bytes=0-1,4-5", 100).kind, "invalid");
});

test("PDF Assets enforce Demo permissions, signatures, size and immutable paths with streamed Range reads", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-pdf-assets-"));
  const server = await startBlogServer({
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    pdfMaxBytes: 128,
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/demo`;
    const createdRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "paper/demo", title: "论文", md: "" }),
    });
    assert.equal(createdRes.status, 201);
    const token = (await readFile(path.join(tmp, "root", "token"), "utf8")).trim();
    const adminHeaders = {
      authorization: `Bearer ${token}`,
      "x-note-slug": encodeURIComponent("paper/demo"),
    };
    const upload = (body, headers = {}) => fetch(`${base}/api/assets/paper`, {
      method: "POST",
      headers: {
        "content-type": "application/pdf",
        "x-filename": encodeURIComponent("paper.pdf"),
        ...adminHeaders,
        ...headers,
      },
      body,
    });

    const guest = await fetch(`${base}/api/assets/paper`, {
      method: "POST",
      headers: {
        "content-type": "application/pdf",
        "x-filename": "paper.pdf",
        "x-note-slug": encodeURIComponent("paper/demo"),
      },
      body: PDF,
    });
    assert.equal(guest.status, 403);

    assert.equal((await upload("not a pdf")).status, 400);
    assert.equal((await upload(PDF, { "content-type": "image/png" })).status, 400);
    assert.equal((await upload(PDF, { "x-filename": "evil.exe" })).status, 400);
    assert.equal((await upload(Buffer.concat([PDF, Buffer.alloc(128)]))).status, 413);
    assert.equal((await upload(PDF, { "x-note-slug": encodeURIComponent("../outside") })).status, 404);

    const firstRes = await upload(PDF);
    assert.equal(firstRes.status, 201);
    const first = await firstRes.json();
    assert.match(first.url, /^\/assets\/papers\/[a-f0-9-]{36}\/[a-f0-9]{64}\.pdf$/);
    assert.equal(first.pdfHash, first.name.replace(".pdf", ""));
    const secondRes = await upload(Buffer.concat([PDF, Buffer.from(" ")]));
    assert.equal(secondRes.status, 201);
    const second = await secondRes.json();
    assert.notEqual(first.url, second.url);

    const full = await fetch(`${base}${first.url}`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "application/pdf");
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    assert.equal(Number(full.headers.get("content-length")), PDF.length);
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), PDF);

    const range = await fetch(`${base}${first.url}`, { headers: { range: "bytes=0-4" } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("content-range"), `bytes 0-4/${PDF.length}`);
    assert.equal(range.headers.get("content-length"), "5");
    assert.equal(await range.text(), "%PDF-");

    const suffix = await fetch(`${base}${first.url}`, { headers: { range: "bytes=-6" } });
    assert.equal(suffix.status, 206);
    assert.equal(await suffix.text(), "%%EOF\n");

    const head = await fetch(`${base}${first.url}`, { method: "HEAD", headers: { range: "bytes=1-3" } });
    assert.equal(head.status, 206);
    assert.equal(head.headers.get("content-length"), "3");
    assert.equal((await head.arrayBuffer()).byteLength, 0);

    const invalid = await fetch(`${base}${first.url}`, { headers: { range: "bytes=9999-" } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("content-range"), `bytes */${PDF.length}`);
    assert.equal((await fetch(`${base}/assets/papers/..%2F..%2Fsecret.pdf`)).status, 404);
    assert.equal((await fetch(`${base}${first.url}`)).status, 200, "old immutable PDF remains readable");

    const incoming = await readdir(path.join(tmp, "static", "assets", "papers", ".incoming"));
    assert.deepEqual(incoming, [], "failed uploads must clean temporary files");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
});
