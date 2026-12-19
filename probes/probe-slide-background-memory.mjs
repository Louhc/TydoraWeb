import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { startBlogServer } from "../server/index.mjs";

const tmp = await mkdtemp(path.join(os.tmpdir(), "slide-background-"));
let browser, server;
try {
  server = await startBlogServer({
    rootDir: path.join(tmp, "notes"), staticDir: path.join(tmp, "static"),
    noAuth: true, port: 0,
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { buildId } = await (await fetch(base + "/api/version")).json();
  for (const slug of ["deck-a", "deck-b"]) {
    const md = `---\ntype: slides\ntitle: ${slug}\n---\n\n# One\n\n---\n\n# Two\n\n---\n\n# Three`;
    const response = await fetch(base + "/api/notes", {
      method: "POST", headers: { "x-client-version": buildId, "content-type": "application/json" },
      body: JSON.stringify({ slug, title: slug, md }),
    });
    assert.equal(response.status, 201);
  }
  browser = await puppeteer.launch({
    executablePath: process.env.TYDORA_SLIDES_BROWSER || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    headless: true, timeout: 12000, args: ["--disable-gpu"], userDataDir: path.join(tmp, "profile"), protocolTimeout: 12000,
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  let uploads = 0;
  page.on("request", req => {
    if (req.url() === base + "/api/assets" && req.method() === "POST") uploads++;
  });
  const click = async selector => {
    await page.waitForSelector(selector);
    await page.$eval(selector, el => el.click());
  };
  const inspect = async n => {
    await click(`[data-open-slide-inspector="${n}"]`);
    await page.waitForSelector(`[data-current-slide-inspector][data-page="${n}"] .slide-bg-grid`);
  };
  const mode = name => click(".slide-bg-thumb-" + name);
  const waitKind = kind => page.waitForSelector(`[data-slide-page-background-preview="${kind}"]`);
  const saved = () => page.waitForSelector('[data-save-status="saved"]');
  const open = async slug => {
    await page.goto(base + "/edit/?file=" + slug);
    await inspect(2);
  };
  await open("deck-a");
  assert.equal(await page.$eval("[data-slide-page-background-reset]", el => el.textContent.trim()), "无背景");
  await mode("image");
  const png = path.join(tmp, "sample.png");
  await writeFile(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  await (await page.waitForSelector(".slide-bg-panel input[type=file]")).uploadFile(png);
  await waitKind("image");
  const image = await page.$eval("[data-slide-page-background]", el => el.value);
  assert.match(image, /^\/assets\//);
  for (const kind of ["color", "gradient", "none"]) {
    await mode(kind);
    await waitKind(kind === "none" ? "default" : kind);
    await mode("image");
    await waitKind("image");
    assert.equal(await page.$eval("[data-slide-page-background]", el => el.value), image);
  }
  await mode("color");
  await waitKind("color");
  await saved();
  assert.ok(!(await (await fetch(base + "/api/notes/deck-a")).json()).md.includes(image));
  await page.reload();
  await inspect(2);
  await waitKind("color");
  await mode("image");
  await waitKind("image");
  assert.equal(await page.$eval("[data-slide-page-background]", el => el.value), image);
  await saved();
  await inspect(3);
  await mode("image");
  assert.equal(await page.$eval("[data-slide-page-background]", el => el.value), "");
  await open("deck-b");
  await mode("gradient");
  await waitKind("gradient");
  const gradient = await page.$eval("[data-slide-page-background]", el => el.value);
  await mode("image");
  assert.equal(await page.$eval("[data-slide-page-background]", el => el.value), "");
  await page.$eval("[data-slide-page-background]", el => { el.focus(); el.blur(); });
  await mode("gradient");
  assert.equal(await page.$eval("[data-slide-page-background]", el => el.value), gradient);
  await mode("image");
  assert.equal(await page.$eval("[data-slide-page-background]", el => el.value), "");
  assert.equal(uploads, 1);
  assert.deepEqual(errors, []);
  console.log("PASS one upload, color/gradient/none, reload, page and document isolation");
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
