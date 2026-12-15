import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { renderSlideDeck } from "../server/ssg/render-slides.mjs";
import { renderSlidesArticlePage } from "../server/ssg/templates.mjs";
import puppeteer from "puppeteer-core";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Browser, computeExecutablePath, detectBrowserPlatform } from "@puppeteer/browsers";
import { startBlogServer } from "../server/index.mjs";
import { activePrints } from "../server/slides/print-pdf.mjs";
import { SLIDE_EXPORT_FIXTURES } from "../tests/fixtures/slides-export.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BROWSER_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];
let fault;
let writes = 0;
let prodImages = 0;
let redirects = 0;
const requests = [];
let blockPrinting = false;
let printAttempts = 0;
let probeImage;
let delayRender = false;
const metrics = {
  pdf: [],
  browserVersion: "",
  instances: [],
  modes: [],
  exportControls: 0,
  downloads: [],
  requests: {},
  markdownByteDifference: 0,
  vaultDifference: 0,
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function recordRequest(method, url) {
  const pathname = new URL(url, "http://probe.invalid").pathname;
  const route = pathname.startsWith("/demo/api/")
    ? `/demo/api/${pathname.split("/")[3] || ""}`
    : pathname.startsWith("/api/")
      ? `/api/${pathname.split("/")[2] || ""}`
      : pathname.startsWith("/demo/edit/")
        ? "/demo/edit/"
        : pathname.startsWith("/edit/")
          ? "/edit/"
          : "static";
  const key = `${method} ${route}`;
  metrics.requests[key] = (metrics.requests[key] || 0) + 1;
}

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } else if (message.method === "Runtime.exceptionThrown") {
        this.errors.push("browser runtime exception");
      } else if (message.method === "Browser.downloadWillBegin") {
        metrics.downloads.push({ state: "started", name: message.params.suggestedFilename });
      } else if (message.method === "Browser.downloadProgress" && metrics.downloads.length) {
        metrics.downloads[metrics.downloads.length - 1].state = message.params.state;
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const timer = setTimeout(() => {
      this.pending.get(id)?.reject(Error("CDP timeout " + method));
      this.pending.delete(id);
    }, 12000);
    timer.unref();
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: err => { clearTimeout(timer); reject(err); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error("Browser evaluation failed " + result.exceptionDetails.exception?.description?.slice(0,180));
    return result.result?.value;
  }

  async waitFor(expression, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await this.eval(expression).catch(() => false)) return;
      await sleep(120);
    }
    const detail = await this.eval("document.body?.innerText.slice(-250)").catch(e => e.message);
    throw new Error(`Timed out: ${label} ${detail} ${this.errors.join(" ")}`);
  }

  async switchMode(mode) {
    const title = mode === "source" ? "源码模式 (Ctrl+/)" : "即时渲染 (Ctrl+/)";
    await this.eval(`document.querySelector('button[title=${JSON.stringify(title)}]').click()`);
    await this.waitFor(
      mode === "source" ? "!!document.querySelector('.cm-content')" : "!!document.querySelector('.ProseMirror')?.editor",
      `${mode} mode`,
    );
    await sleep(150);
  }

  close() {
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

function createPathProxy(targets) {
  return http.createServer((req, res) => {
    if (/\/slides\/(pdf|render)$/.test(req.url)) {
      const start = Date.now();
      const entry = { route: req.url.split("/").pop() };
      requests.push(entry);
      res.on("finish", () => Object.assign(entry, { ms: Date.now() - start, status: res.statusCode }));
    } else if (req.method !== "GET" && req.url.includes("/api/notes")) writes++;
    if (fault === "font" && req.url.endsWith(".woff2")) return res.writeHead(404).end();
    if (fault && req.url.endsWith("/slides/pdf")) {
      if (fault === "text") return res.writeHead(422).end(JSON.stringify({ diagnostics: [{
        code: "PDF_TEXT_MISMATCH", page: 1, severity: "error", reason: "文字校验失败。", remedy: "请检查字形与排版后重试。",
      }] }));
      if (typeof fault === "number") return res.writeHead(fault).end();
    }
    if (blockPrinting && req.url.endsWith("/slides/pdf")) {
      printAttempts++;
      res.writeHead(503);
      return res.end();
    }
    if (req.url === "/assets/shared.png") prodImages++;
    if (req.url === "/demo/assets/redirect.png") {
      redirects++;
      return res.writeHead(302, { location: "/assets/shared.png" }).end();
    }
    if (req.url.endsWith("/assets/probe.png")) {
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(probeImage);
    }
    if (req.url === "/reader") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end('<!doctype html><style>body{margin:0}.textLayer{position:absolute;inset:0;line-height:1}.textLayer span{position:absolute;white-space:pre;transform-origin:0 0}</style><body><script type="module">import * as pdf from "/pdf.mjs";import "/pdf.worker.mjs";pdf.GlobalWorkerOptions.workerSrc="/pdf.worker.mjs";window.viewer=await import("/viewer.mjs");window.pdf=pdf;</script>');
    }
    if (req.url === "/viewer.mjs") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return fs.createReadStream(path.join(ROOT, "node_modules/pdfjs-dist/web/pdf_viewer.mjs")).pipe(res);
    }
    if (["/pdf.mjs", "/pdf.worker.mjs"].includes(req.url)) {
      res.writeHead(200, { "content-type": "text/javascript" });
      return fs.createReadStream(path.join(ROOT, "node_modules/pdfjs-dist/build", req.url.slice(1))).pipe(res);
    }
    recordRequest(req.method || "GET", req.url || "/");
    const target = (req.url || "").startsWith("/demo/") || req.url === "/demo" ? targets.demo : targets.prod;
    const upstream = http.request({
      hostname: "127.0.0.1",
      port: target,
      path: req.url,
      method: req.method,
      headers: req.headers,
    }, (response) => {
      // Exercise the deployed nginx fallback MIME on demo and standard WOFF2 on prod.
      if (req.url.startsWith("/demo/edit/assets/fonts/") && req.url.endsWith(".woff2")) {
        response.headers["content-type"] = "application/octet-stream";
      }
      res.writeHead(response.statusCode || 500, response.headers);
      if (req.url.endsWith("/slides/render") && delayRender) setTimeout(() => response.pipe(res), 600);
      else response.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}

async function closeServer(server) {
  if (!server) return;
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

function resolveBrowserPath() {
  if (process.env.TYDORA_SLIDES_BROWSER) return process.env.TYDORA_SLIDES_BROWSER;
  const systemBrowser = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  if (systemBrowser) return systemBrowser;
  const platform = detectBrowserPlatform();
  if (platform) {
    const pinned = computeExecutablePath({
      browser: Browser.CHROME,
      buildId: "159.0.8154.59",
      cacheDir: path.join(ROOT, ".cache", "puppeteer"),
      platform,
    });
    if (fs.existsSync(pinned)) return pinned;
  }
  return undefined;
}

async function vaultHashes(rootDir) {
  const vaultDir = path.join(rootDir, "vault");
  const hashes = new Map();
  async function visit(directory, prefix = "") {
    for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
      const relative = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), `${relative}/`);
      else if (entry.isFile()) {
        const bytes = await fs.promises.readFile(path.join(directory, entry.name));
        hashes.set(relative, crypto.createHash("sha256").update(bytes).digest("hex"));
      }
    }
  }
  await visit(vaultDir);
  return hashes;
}

function hashDifference(before, after) {
  const keys = new Set([...before.keys(), ...after.keys()]);
  let changed = 0;
  for (const key of keys) if (before.get(key) !== after.get(key)) changed++;
  return changed;
}

async function createDeck(origin, instance, token = "") {
  const prefix = instance === "demo" ? "/demo" : "";
  const response = await fetch(`${origin}${prefix}/api/notes`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-client-version": "dev",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      slug: "probe-slides-export",
      title: "Probe Slides Export",
      md: SLIDE_EXPORT_FIXTURES.three.markdown,
    }),
  });
  assert.equal(response.status, 201, `${instance} fixture creation`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-slides-export-"));
const prodRoot = path.join(tmp, "prod-blog");
const demoRoot = path.join(tmp, "demo-blog");
const profileDir = path.join(tmp, "browser-profile");
const downloadDir = path.join(tmp, "downloads");
for (const directory of [prodRoot, demoRoot, downloadDir]) {
  fs.mkdirSync(path.join(directory, "vault"), { recursive: true });
}
fs.mkdirSync(path.join(tmp, "prod-static"), { recursive: true });
fs.mkdirSync(path.join(tmp, "demo-static"), { recursive: true });

let prod;
let demo;
let proxy;
let browser;
let cdp;
let probeError = null;
let browserErrors = "";

try {
  prod = await startBlogServer({
    rootDir: prodRoot,
    staticDir: path.join(tmp, "prod-static"),
    port: 0,
    noAuth: false,
    buildId: "dev",
  });
  demo = await startBlogServer({
    rootDir: demoRoot,
    staticDir: path.join(tmp, "demo-static"),
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });
  proxy = createPathProxy({ prod: prod.address().port, demo: demo.address().port });
  const proxyPort = await listen(proxy);
  const origin = `http://127.0.0.1:${proxyPort}`;
  const token = fs.readFileSync(path.join(prodRoot, "token"), "utf8").trim();
  await createDeck(origin, "prod", token);
  await createDeck(origin, "demo");
  metrics.instances = ["prod", "demo"];
  const browserPath = resolveBrowserPath();
  assert(browserPath, "No pinned Chrome, Edge, or Chrome executable found");
  browser = spawn(browserPath, [
    ...(await puppeteer.defaultArgs({headless:true})).filter(arg => arg.startsWith("--")),
    "--disable-background-networking",
    "--disable-extensions",
    "--disable-sync",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  browser.stderr.on("data", (chunk) => { browserErrors = (browserErrors + chunk).slice(-4000); });

  let cdpPort;
  for (let attempt = 0; attempt < 100; attempt++) {
    const activePort = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(activePort)) {
      cdpPort = Number(fs.readFileSync(activePort, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, `CDP startup failed: ${browserErrors.replace(/[\r\n]+/g, " ")}`);
  const version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
  metrics.browserVersion = version.Browser;
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  cdp = new CDP(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  console.log("CDP connected", metrics.browserVersion);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: downloadDir,
    eventsEnabled: true,
  });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `localStorage.setItem("tydora-blog-token", ${JSON.stringify(token)});`,
  });

  for (const instance of ["prod", "demo"]) {
    const prefix = instance === "demo" ? "/demo" : "";
    await cdp.send("Page.navigate", { url: `${origin}${prefix}/edit/?file=probe-slides-export` });
    await cdp.waitFor("document.querySelector('.ProseMirror')?.editor?.storage.markdown.getMarkdown().includes('## 结尾')", `${instance} editor`);
    await cdp.switchMode("source");
    await cdp.switchMode("wysiwyg");
    const before = await cdp.eval("document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()");
    assert(before.includes("# 开场") && before.includes("## 第二页") && before.includes("## 结尾"));

    await cdp.switchMode("source");
    assert.equal(await cdp.eval("document.querySelector('.cm-content').innerText.includes('## 第二页')"), true);
    metrics.modes.push(`${instance}:source`);
    await cdp.switchMode("wysiwyg");
    const after = await cdp.eval("document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()");
    metrics.markdownByteDifference += Buffer.byteLength(before) === Buffer.byteLength(after) && before === after ? 0 : 1;
    metrics.modes.push(`${instance}:wysiwyg`);

    metrics.exportControls += await cdp.eval(`Array.from(document.querySelectorAll('button, a')).filter((element) => /导出\\s*(?:PDF|独立 HTML)/.test(element.textContent || '')).length`);
  }

  await sleep(1200);
  const beforeVaults = new Map([
    ["prod", await vaultHashes(prodRoot)],
    ["demo", await vaultHashes(demoRoot)],
  ]);
  metrics.requests = {};
  for (const instance of ["prod", "demo"]) {
    const prefix = instance === "demo" ? "/demo" : "";
    await cdp.send("Page.navigate", { url: `${origin}${prefix}/edit/?file=probe-slides-export` });
    await cdp.waitFor("document.querySelector('.ProseMirror')?.editor?.storage.markdown.getMarkdown().includes('## 结尾')", `${instance} control editor`);
    const before = await cdp.eval("document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()");
    await cdp.switchMode("source");
    await cdp.switchMode("wysiwyg");
    const after = await cdp.eval("document.querySelector('.ProseMirror').editor.storage.markdown.getMarkdown()");
    metrics.markdownByteDifference += before === after ? 0 : 1;
  }

  await sleep(1200);
  assert.deepEqual(metrics.downloads, []);
  assert.deepEqual(cdp.errors, []);
  for (const [instance, rootDir] of [["prod", prodRoot], ["demo", demoRoot]]) {
    metrics.vaultDifference += hashDifference(beforeVaults.get(instance), await vaultHashes(rootDir));
  }
  assert.equal(metrics.markdownByteDifference, 0);
  assert.equal(metrics.vaultDifference, 0);
  assert.equal(metrics.exportControls, 0);
  assert.equal(Object.keys(metrics.requests).some((key) => /^(?:PUT|PATCH|DELETE) /.test(key)), false);
  console.log("[PASS] 双实例同源代理、两种编辑模式、独立下载捕获与无导出对照");
  const client = await puppeteer.connect({ browserWSEndpoint: version.webSocketDebuggerUrl, defaultViewport: null });
  if (process.argv.includes("--drawer")) {
    await openDocumentTab();
    await cdp.eval("document.querySelector('[data-export-html]').click()");
    const previewText = "document.querySelector('.export-canvas iframe')?.contentDocument?.body.innerText";
    await cdp.waitFor(previewText + "?.includes('开场')", "first preview");
    await cdp.eval("document.querySelector('.page-step button:last-child').click()");
    await cdp.waitFor(previewText + "?.includes('第二页')", "second preview");
    await closeExport();
    const pages = [["开场"], ["第二页", "日本語"], ["结尾"]];
    await offlineHtml(client, await download("drawer", "html"), pages);
    await cdp.eval("document.querySelector('[data-export-pdf]').click()");
    const frame = "document.querySelector('iframe.export-pdf-frame')";
    const bounds = "document.querySelector('dialog.export-dialog[open]')?.getBoundingClientRect().toJSON()";
    await cdp.waitFor("!!(" + bounds + ")", "PDF dialog");
    const initialBounds = await cdp.eval(bounds);
    await cdp.waitFor(frame + "?.src.startsWith('blob:')", "embedded PDF", 65000);
    assert.deepEqual(await cdp.eval(bounds), initialBounds, "PDF must fit the original dialog");
    const original = await cdp.eval(frame + ".src");
    assert(await cdp.eval(frame + ".clientHeight > 300 && !document.querySelector('.export-preview canvas')"));
    await cdp.eval(`(() => {
      const [range, theme] = document.querySelectorAll('.export-options select');
      range.value = "1";
      theme.value = "dark";
      for (const el of [range, theme]) el.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await cdp.eval("document.querySelector('[data-confirm-export]').click()");
    await cdp.waitFor(frame + "?.src.startsWith('blob:') && " + frame + ".src !== " + JSON.stringify(original)
      + " && document.querySelector('.export-options').innerText.includes('1 页 ·')", "single page", 65000);
    await closeExport();
    await downloadPdf("drawer", pages);
    const response = await fetch(origin + "/demo/api/notes", {
      method: "POST", headers: { "content-type": "application/json", "x-client-version": "dev" },
      body: JSON.stringify({ slug: "cards", title: "Cards", md: "# Cards\n\nCard preview sample" })
    });
    assert.equal(response.status, 201);
    await cdp.send("Page.navigate", { url: origin + "/demo/edit/?file=cards" });
    await cdp.waitFor("document.querySelector('.ProseMirror')?.innerText.includes('Card preview sample')", "article");
    await openDocumentTab();
    await cdp.eval("document.querySelector('.export-actions button').click()");
    await cdp.waitFor("[...document.querySelectorAll('dialog[open] .xhs-card-dom-host')].some(el => el.innerText.includes('Card preview sample') && el.getBoundingClientRect().width > 0)", "card preview");
    console.log("[PASS] 预览翻页、取消、离线 HTML、PDF、小红书卡片");
  } else if (process.argv.includes("--isolation")) {
    await isolationMatrix(client, origin, token);
  } else if (process.argv.includes("--faults")) {
    await faultMatrix();
  } else if (process.argv.includes("--controls")) {
    for (const mode of ["source", "wysiwyg"]) {
      for (const format of ["html", "pdf"]) await compareUndo(origin, mode, format);
    }
  } else if (process.argv.includes("--visual")) {
    await visualMatrix(client, origin);
  } else {
    await benchmark(origin, client);
    await probeExports(origin);
  }
  await client.disconnect();
  assert.deepEqual(cdp.errors, []);
  console.log(JSON.stringify(metrics, null, 2));
} catch (error) {
  probeError = error;
} finally {
  if (cdp) {
    await cdp.send("Browser.close").catch(() => {});
    cdp.close();
  }
  if (browser && browser.exitCode === null) {
    await Promise.race([new Promise((resolve) => browser.once("exit", resolve)), sleep(2000)]);
    if (browser.exitCode === null) browser.kill();
  }
  await closeServer(proxy);
  await closeServer(demo);
  await closeServer(prod);
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      break;
    } catch (error) {
      if (attempt === 19) throw error;
      else await sleep(250);
    }
  }
}

if (probeError) throw probeError;

// Use independent profiles so earlier downloads and editor histories cannot
// stall later CDP sessions or affect the undo controls.
if (process.argv.length === 2) for (const suite of ["--controls", "--faults", "--isolation", "--visual"]) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), suite], { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(Error(suite + " probe failed: " + code)));
  });
}

// Operate on temporary notes only. The baseline above runs before any synthetic edits.
async function download(label, format, editAfterStart) {
  const count = metrics.downloads.length;
  const title = await cdp.eval("document.querySelector('[data-display-title]').textContent.trim()");
  const untouched = "document.querySelector('.ProseMirror')?.editor?.storage.markdown.getMarkdown() ?? document.querySelector('.cm-content').innerText";
  const before = await cdp.eval(untouched);
  const start = await beginExport(format);
  if (editAfterStart) await editAfterStart();
  await cdp.waitFor("!document.querySelector('[data-confirm-export]:disabled')", "export result", 65000);
  const status = await cdp.eval("document.querySelector('[data-export-status]')?.textContent ?? document.body.innerText.split('\\n').find(line => line.startsWith('已生成')) ?? ''");
  assert(status.startsWith("已生成"), label + " " + status);
  const duration = Date.now() - start;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && !["completed","canceled"].includes(metrics.downloads[count]?.state)) await sleep(50);
  assert.equal(metrics.downloads.length, count + 1);
  const download = metrics.downloads[count];
  assert.equal(download.state, "completed");
  assert.equal(download.name, title + "." + format);
  if (!editAfterStart) assert.equal(await cdp.eval(untouched), before, "export changed the editor");
  assert.match(download.name, /^[^\\/:*?"<>|]+\.(pdf|html)$/);
  const filename = path.join(downloadDir, path.basename(download.name));
  const bytes = await fs.promises.readFile(filename);
  await fs.promises.unlink(filename);
  return { bytes, duration, status };
}

async function downloadPdf(label, expected, editAfterStart) {
  const { bytes, duration, status } = await download(label, "pdf", editAfterStart);
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: Uint8Array.from(bytes), isEvalSupported: false });
  try {
    const pdf = await task.promise;
    assert.equal(pdf.numPages, expected.length);
    for (let i = 0; i < expected.length; i++) {
      const page = await pdf.getPage(i + 1);
      const [, , w, h] = page.view;
      assert(Math.abs(w - 840) < 1 && Math.abs(h - 472.5) < 1);
      const text = (await page.getTextContent()).items.map(item => item.str).join("");
      for (const part of expected[i]) assert(text.includes(part), label + " missing text on page " + (i + 1));
      assert(!text.includes("后续编辑") && !text.includes("かんじ"));
      const { fnArray } = await page.getOperatorList();
      assert(fnArray.includes(OPS.showText));
      if (!label.startsWith("visual")) assert(!fnArray.some(op => [OPS.paintImageXObject, OPS.paintInlineImageXObject].includes(op)));
    }
    metrics.pdf.push({ label, expected: expected.length, actual: pdf.numPages, duration });
    console.log("[PDF]", label, pdf.numPages, duration);
    return { bytes, duration, status };
  } finally { await task.destroy(); }
}

async function replaceSource(text) {
  await cdp.eval("document.querySelector('.cm-content').focus()");
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
  await cdp.send("Input.insertText", { text });
  await sleep(80);
}

async function probeExports(origin) {
  const three = SLIDE_EXPORT_FIXTURES.three.markdown;
  for (const mode of ["source", "wysiwyg"]) {
    await cdp.send("Page.navigate", { url: origin + (mode === "source" ? "/demo" : "") + "/edit/?file=probe-slides-export" });
    await cdp.waitFor("document.querySelector('.ProseMirror')?.editor?.storage.markdown.getMarkdown().includes('## 结尾')", "three slides");
    await cdp.switchMode("source");
    const edited = three.replace("第二页", "草稿二");
    if (mode === "wysiwyg") await cdp.switchMode(mode);
    async function change(from, to) {
      if (mode === "source") return replaceSource(to === "草稿二" ? edited : edited.replace(from, to));
      await cdp.eval(`(() => {
        const e = document.querySelector('.ProseMirror').editor;
        let pos;
        e.state.doc.descendants((n, p) => { if (n.text === '${from}') pos = p; });
        if (pos == null) throw Error();
        e.commands.insertContentAt({ from: pos, to: pos + '${from}'.length }, '${to}');
      })()`);
      await sleep(60);
    }
    await change("第二页", "草稿二");
    delayRender = true;
    await downloadPdf(mode + "-draft", [["开场"], ["草稿二", "日本語"], ["结尾", "---"]], () => change("结尾", "后续编辑"));
    delayRender = false;
    assert(await cdp.eval("document.querySelector('.cm-content,.ProseMirror').innerText.includes('后续编辑')"));
    if (mode === "wysiwyg") await cdp.switchMode("source");
    await replaceSource(SLIDE_EXPORT_FIXTURES.mixed.markdown.replace("# 混合文字", "# 证明效率"));
    if (mode === "wysiwyg") await cdp.switchMode(mode);
    const result = await downloadPdf(mode + "-ruby", [SLIDE_EXPORT_FIXTURES.mixed.slides[0].searchStrings]);
    await offlineReader(result.bytes, mode);
  }
}

async function offlineReader(bytes, mode) {
  const origin = await cdp.eval("location.origin");
  await cdp.send("Page.navigate", { url: origin + "/reader" });
  await cdp.waitFor("!!window.pdf", "reader");
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  try {
    const result = await cdp.eval(`(async () => {
      const data = Uint8Array.from(atob("${bytes.toString("base64")}"), c => c.charCodeAt(0));
      const doc = await pdf.getDocument({ data, isEvalSupported:false }).promise;
      const page = await doc.getPage(1);
      const viewport = page.getViewport({scale:1.5});
      const layer = document.createElement('div');
      layer.className = 'textLayer';
      layer.style.setProperty('--scale-factor','1.5');
      document.body.append(layer);
      const text = await page.getTextContent();
      const textLayer = new pdf.TextLayer({textContentSource:text, container:layer,viewport});
      await textLayer.render();
      await document.fonts.ready;
      const draw = async skip => {
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        if(skip === 'image') ctx.drawImage = () => {};
        if(skip === 'text') ctx.fillText = ctx.strokeText = () => {};
        await page.render({canvasContext:ctx,viewport}).promise;
        return ctx;
      };
      const all = await draw('');
      const noImage = await draw('image');
      const noText = await draw('text');
      const samples = ${JSON.stringify(SLIDE_EXPORT_FIXTURES.mixed.slides[0].searchStrings)};
      const selected = [];
      for(const sample of samples){
        const bus = new viewer.EventBus();
        const finder = new viewer.PDFFindController({linkService:{page:1,pagesCount:1},eventBus:bus});
        finder.setDocument(doc);
        const done = new Promise(resolve => bus.on("updatefindcontrolstate", e => {if(e.state !== 3) resolve();}));
        bus.dispatch("find", {type:"again",query:sample,caseSensitive:true,highlightAll:true});
        await done;
        if (!finder.pageMatches[0]?.length) throw Error("search "+samples.indexOf(sample));
        const offset = layer.textContent.indexOf(sample);
        const range = document.createRange();
        let pos = 0;
        for(const span of textLayer.textDivs){
          const end = pos + span.textContent.length;
          if (pos <= offset && offset < end) range.setStart(span.firstChild,offset-pos);
          const stop = offset + sample.length;
          if (pos < stop && stop <= end) range.setEnd(span.firstChild,stop-pos);
          pos = end;
        }
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        const box = range.getBoundingClientRect();
        selected.push({ value:range.toString(), x:box.x, y:box.y, w:box.width,h:box.height });
      }
      const ruby = selected[0];
      const clip = document.createElement("canvas");
      clip.width = ruby.w + 16;
      clip.height = ruby.h * 2;
      clip.getContext("2d").drawImage(all.canvas,8-ruby.x,ruby.h-ruby.y);
      return { selected, clip:clip.toDataURL(), noImage:all.canvas.toDataURL() === noImage.canvas.toDataURL(),
        noText:all.canvas.toDataURL() !== noText.canvas.toDataURL() };
    })()`);
    if (process.env.SLIDES_INSPECT_RUBY) console.log(result.clip);
    assert(result.noImage && result.noText);
    const expected = SLIDE_EXPORT_FIXTURES.mixed.slides[0].searchStrings;
    assert.deepEqual(result.selected.map(s => s.value),expected);
    for (const {x,y,w,h,value} of result.selected) {
      const mouse = (type, X, buttons) => cdp.send("Input.dispatchMouseEvent", { type, x:X, y:y+h/2, button:"left", buttons, clickCount:1 });
      await mouse("mousePressed",x+1,1);
      await mouse("mouseMoved",x+w-1,1);
      await mouse("mouseReleased",x+w-1,0);
      const copied = await cdp.eval(`(() => {
        const transfer = new DataTransfer();
        document.addEventListener("copy", e => {
          e.preventDefault();
          transfer.setData("text/plain", getSelection().toString());
        }, {once:true});
        document.execCommand("copy");
        const editor = document.createElement("textarea");
        editor.value = transfer.getData("text/plain");
        return editor.value;
      })()`);
      assert.equal(copied, value);
    }
    console.log("[offline]", mode, expected.length, result.noImage, result.noText);
  } finally {
    await cdp.send("Network.emulateNetworkConditions",{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  }
}

async function benchmark(origin, client) {
  const demo = origin + "/demo";
  const { twenty, single, emptyPages, fenced } = SLIDE_EXPORT_FIXTURES;
  for (const [slug, md] of [["bench", twenty.markdown], ["normal", "ordinary article"], ["paper", "---\ntype: paper\n---\n# Paper"]]) {
    const response = await fetch(demo + "/api/notes", { method: "POST",
      headers: { "content-type": "application/json", "x-client-version": "dev" },
      body: JSON.stringify({ slug, title: slug, md }) });
    assert.equal(response.status, 201);
  }
  for (const slug of ["normal", "paper", "bench"]) {
    await cdp.send("Page.navigate", { url: demo + "/edit/?file=" + slug });
    await cdp.waitFor("document.querySelector('[data-display-title]') && location.search.includes('" + slug + "')", slug);
    await sleep(350);
    await openDocumentTab();
    assert.equal(await cdp.eval("!!document.querySelector('[data-export-pdf]')"), slug === "bench");
  }
  await cdp.waitFor("document.querySelector('.ProseMirror')?.editor?.storage.markdown.getMarkdown().includes('slide-search-20')", "ready 20 pages");
  function expected(f) { return f.slides.map(s => [s.title.replace(/^#+ /, ""), ...s.searchStrings]); }
  for (let i = 1; i <= 5; i++) {
    const {duration} = await downloadPdf("twenty-" + i, expected(twenty));
    assert(duration <= 10000, "20-page deadline");
    const result = await download("twenty-" + i, "html");
    assert(result.duration <= 10000);
    await offlineHtml(client, result, expected(twenty));
  }
  await cdp.switchMode("source");
  for (const [label, fixture] of Object.entries({single, emptyPages, fenced})) {
    await replaceSource(fixture.markdown);
    const {status} = await downloadPdf(label, expected(fixture));
    await offlineHtml(client, await download(label, "html"), expected(fixture));
    if (fixture.warnings.length) assert(status.includes(fixture.warnings.join("、")));
  }
  const long = SLIDE_EXPORT_FIXTURES.three.markdown.replace("## 第二页",
    "## 第二页\n\n" + "滚动内容\n\n".repeat(36) + "| " + "width".repeat(100) + " |\n| --- |\n| large |\n\n末行可见\n\n"
    + '<script>window.tainted=true</script>\n<meta http-equiv="refresh" content="0;url=https://example.org">\n'
    + '<p onclick="window.tainted=true">点击</p>\n\n[读者链接](https://example.org/read)\n');
  await replaceSource(long);
  blockPrinting = true;
  await offlineHtml(client, await download("long", "html"), [["开场"],["第二页","末行可见"],["结尾"]], true);
  assert.equal(printAttempts, 0);
  blockPrinting = false;
  await cdp.switchMode("wysiwyg");
}

async function visualMatrix(client, origin) {
  const base = origin + "/demo";
  probeImage = Buffer.from(await cdp.eval(`(() => {
    const c = document.createElement('canvas');
    c.width = 120; c.height = 68;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#008899'; ctx.fillRect(0,0,120,68);
    ctx.fillStyle = '#ff9933'; ctx.fillRect(60,0,60,68);
    return c.toDataURL().split(',')[1];
  })()`), "base64");
  const source = SLIDE_EXPORT_FIXTURES.fourLayouts.markdown
    .replace("# 封面", "# 封面\n\n{{Hilite|yellow|{{Color|red|{{Ruby|漢字|かんじ}}}}}} {{Double|red|6|中文双下划线}}")
    .replace('"#101827"', '"/assets/probe.png"')
    .replace("## 居中", "## 居中\n\n![图片](/assets/probe.png)")
    .replace('"#334155"', '"#708090"')
    .replace("## 章节", "## 章节\n\n```js\nconst n = 42;\nconsole.log(n);\n```")
    + '\n\n| $x$ | 标题 |\n| --- | --- |\n| $x^2$ | 日本語 |\n\n'
    + '<table><tr><td><span data-type="inline-math" data-latex="y^3"></span></td></tr></table>\n\n$$\n\\sqrt{x}\n$$';
  const response = await fetch(base + "/api/notes", { method: "POST",
    headers: { "content-type": "application/json", "x-client-version": "dev" },
    body: JSON.stringify({ slug: "visual", title: "visual", md: source }) });
  assert.equal(response.status, 201);
  await cdp.send("Page.navigate", { url: base + "/edit/?file=visual" });
  await cdp.waitFor("document.querySelector('.ProseMirror')?.editor?.storage.markdown.getMarkdown().includes('封面')", "visual");
  await cdp.switchMode("source");
  await cdp.eval(`(() => {
    const remove = HTMLIFrameElement.prototype.remove;
    HTMLIFrameElement.prototype.remove = function() {
      if (this.contentDocument?.querySelector('.slides-export-root'))
        window.sample = this.contentDocument.documentElement.outerHTML;
      remove.call(this);
    };
  })()`);
  const context = await client.createBrowserContext();
  try {
    const reader = await context.newPage();
    await reader.setViewport({ width: 1120, height: 630 });
    await reader.goto(origin + "/reader");
    await reader.waitForFunction(() => window.pdf);
    await reader.setOfflineMode(true);
    for (const [theme, current, mode] of [["light","dark","source"], ["dark","light","wysiwyg"],
      ["auto","light","source"], ["auto","dark","wysiwyg"]]) {
      const markdown = source.replace("theme: light", "theme: " + theme);
      await replaceSource(markdown);
      if (mode === "wysiwyg") await cdp.switchMode(mode);
      const resolved = theme === "auto" ? current : theme;
      const setTheme = dark => cdp.eval("document.documentElement.dataset.theme=" + JSON.stringify(dark ? "dark" : "white"));
      await setTheme(current === "dark");
      delayRender = true;
      const label = "visual-" + theme + "-" + current;
      const { bytes } = await downloadPdf(label, [["封面","漢字"],["居中"],["章节","const n"],["普通","日本語"]],
        () => setTheme(current !== "dark"));
      delayRender = false;
      const stage = await cdp.eval("window.sample");
      const { slides, meta } = renderSlideDeck(markdown);
      const html = renderSlidesArticlePage({ post: { slug: "visual", title: "visual", slides, slidesMeta: meta,
        tags: [], updated: 1 }, hasMath: true, searchIndex: [], basePath: "", assetVersion: "dev" });
      const baseline = await captureFrames(context, stage, resolved, html);
      const isolated = await captureFrames(context, stage, resolved);
      await setTheme(current === "dark");
      delayRender = true;
      const file = await download(label, "html", () => setTheme(current !== "dark"));
      delayRender = false;
      const playback = await offlineHtml(client, file, [["封面"],["居中"],["章节"],["普通"]], false, resolved);
      await comparePages(reader, baseline, isolated, bytes, label, playback);
      if (mode === "wysiwyg") await cdp.switchMode("source");
    }
  } finally { await context.close(); }
}

async function assertHiddenScrollbars(page) {
  const styles = await page.evaluate(() => [document.documentElement, document.body, ...document.querySelectorAll("*")]
    .filter((element, index, all) => all.indexOf(element) === index)
    .filter((element) => {
      if (element === document.documentElement || element === document.body) return true;
      const style = getComputedStyle(element);
      return /^(?:auto|scroll)$/.test(style.overflowX) || /^(?:auto|scroll)$/.test(style.overflowY);
    })
    .map((element) => ({
      name: element.localName + (element.className ? "." + String(element.className).replaceAll(" ", ".") : ""),
      standard: getComputedStyle(element).scrollbarWidth,
      webkit: getComputedStyle(element, "::-webkit-scrollbar").display,
    })));
  assert(styles.length > 0);
  for (const style of styles) {
    assert.equal(style.standard, "none", style.name);
    assert.equal(style.webkit, "none", style.name);
  }
}

async function captureFrames(context, stage, theme, presentation) {
  const page = await context.newPage();
  try {
    await page.setViewport({ width: 1120, height: 630 });
    await page.setOfflineMode(true);
    await page.setContent("<!doctype html>" + stage);
    if (presentation) await page.evaluate((markup, png) => {
      // Reuse the public template's actual frames, normalizing only assets and non-content UI.
      const t = document.createElement("template");
      t.innerHTML = markup;
      const frames = [...t.content.querySelectorAll(".slide-frame")];
      const shell = document.querySelector("main");
      shell.replaceChildren(...frames);
      shell.classList.add("is-presenting");
      // Use the SSG presentation rules at the same viewport, without export overrides.
      const style = document.querySelector("style");
      style.textContent = style.textContent.split("@page { size: 1120px")[0]
        + "body{margin:0}*,*::before,*::after{box-sizing:border-box}";
      frames[0].classList.add("is-presentation-current");
      document.querySelectorAll(".heading-anchor,.code-block-head").forEach(el => el.remove());
      document.querySelector("img").src = png;
      document.querySelector(".slide-has-image").style.backgroundImage = "url(" + png + ")";
      frames[2].firstElementChild.style.backgroundColor = "#708090";
    }, presentation, "data:image/png;base64," + probeImage.toString("base64"));
    await page.evaluate(async () => {
      await Promise.all([...document.images].map(i => i.decode()));
      await document.fonts.ready;
    });
    if (!presentation) await assertHiddenScrollbars(page);
    assert.equal(await page.$eval("main", el => el.dataset.slidesTheme), theme);
    assert.equal(await page.$$eval("button,nav,aside,.heading-anchor,.code-block-head,[data-template-error]", els => els.length), 0);
    for (const selector of [".slide-layout-cover mark .md-color ruby rt", ".slide-layout-center.slide-class-lead.slide-has-image img",
      ".slide-layout-section.slide-class-compact pre", ".slide-layout-default th .katex", "td .katex", ".katex-display svg"])
      assert(await page.$(selector), selector);
    assert.equal(await page.$$eval(".katex", els => els.length), 4);
    assert.equal(await page.$eval("pre", el => el.innerText.trim().split("\n").length), 2);
    const frames = await page.$$(".slide-frame");
    assert.equal(frames.length, 4);
    const pictures = [];
    for (const frame of frames) {
      if (presentation) await frame.evaluate(async el => {
        document.querySelector(".is-presentation-current").classList.remove("is-presentation-current");
        el.classList.add("is-presentation-current");
        void el.offsetHeight;
        await document.fonts.ready;
      });
      const intact = await frame.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        const nodes = el.querySelectorAll("th .katex,td .katex,.katex-display .katex,ruby,rt,img,pre,code,h1,h2");
        return [...nodes].every(node => {
          const r = node.getBoundingClientRect();
          return r.width && r.height && r.top >= bounds.top && r.left >= bounds.left
            && r.bottom <= bounds.bottom && r.right <= bounds.right;
        });
      });
      assert(intact, "clipped content");
      const box = await frame.boundingBox();
      assert.equal(box.width, 1120);
      assert.equal(box.height, 630);
      pictures.push(await frame.screenshot({ encoding: "base64" }));
    }
    return pictures;
  } finally { await page.close(); }
}

async function comparePages(reader, baseline, isolated, bytes, label, playback) {
  const differences = await reader.evaluate(async (reference, actual, data, html) => {
    const doc = await pdf.getDocument({data: Uint8Array.from(atob(data), c => c.charCodeAt(0)), isEvalSupported:false}).promise;
    const canvas = document.createElement("canvas");
    canvas.width = 1120; canvas.height = 630;
    const ctx = canvas.getContext("2d", {willReadFrequently:true});
    const pixels = () => ctx.getImageData(0,0,1120,630).data;
    const read = async src => {
      const img = new Image();
      img.src = "data:image/png;base64," + src;
      await img.decode();
      ctx.drawImage(img,0,0);
      return pixels();
    };
    const results = [];
    for (let i = 0; i < reference.length; i++) {
      const stage = await read(actual[i]);
      const difference = img => {
        let sum = 0;
        for (let j = 0; j < stage.length; j++) sum += Math.abs(img[j]-stage[j]);
        return +(sum / (1120*630*3)).toFixed(3);
      };
      const ssg = difference(await read(reference[i]));
      const player = html && difference(await read(html[i]));
      const page = await doc.getPage(i+1);
      await page.render({canvasContext:ctx,viewport:page.getViewport({scale:4/3})}).promise;
      const printed = pixels();
      if (i === 0) {
        // The cover's red text cannot span 80 consecutive pixels. Count separate line bands.
        let bands = 0, previous = false;
        for (let y = 0; y < canvas.height; y++) {
          let run = 0;
          for (let x = 0; x < canvas.width && run < 80; x++) {
            const p = (y * canvas.width + x) * 4;
            run = printed[p] > 190 && printed[p+1] < 90 && printed[p+2] < 90 ? run + 1 : 0;
          }
          if (run >= 80 && !previous) bands++;
          previous = run >= 80;
        }
        if (bands !== 2) throw new Error("PDF double underline bands: " + bands);
      }
      results.push({ssg, pdf:difference(printed), player});
    }
    await doc.destroy();
    return results;
  }, baseline, isolated, bytes.toString("base64"), playback);
  console.log(label, differences);
  for (const d of differences) assert(d.ssg < 10 && d.pdf < 2 && (!playback || d.player < 1));
}

async function offlineHtml(client, file, expected, long = false, theme) {
  const directory = fs.mkdtempSync(path.join(tmp, "offline-"));
  const filename = path.join(directory, "slides.html");
  fs.writeFileSync(filename, file.bytes);
  const url = pathToFileURL(filename).href;
  const context = await client.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.setViewport({ width: 1120, height: 690 });
    await page.setCacheEnabled(false);
    await page.setOfflineMode(true);
    const failures = [];
    page.on("request", r => {
      if (r.url() !== url && !r.url().startsWith("data:")) failures.push(r.resourceType());
    });
    page.on("pageerror", e => failures.push(e.message));
    page.on("console", msg => { if (msg.type() === "error") failures.push(msg.text().slice(0,100)); });
    await page.goto(url);
    await assertHiddenScrollbars(page);
    const frames = await page.$$("main > .slide-frame");
    assert.equal(frames.length, expected.length);
    const check = async n => {
      const state = await page.evaluate(() => [
        document.querySelector("output").textContent,
        ...Array.from(document.querySelectorAll("nav button"), b => b.disabled),
        ...Array.from(document.querySelectorAll("main > section"), (s,i) => s.offsetHeight ? i+1 : 0).filter(Boolean),
      ]);
      assert.deepEqual(state, [n + " / " + frames.length, n === 1, n === frames.length, n]);
    };
    const pictures = [];
    await check(1);
    for (let i = 0; i < frames.length; i++) {
      const text = await frames[i].evaluate(el => el.textContent);
      for (const part of expected[i]) assert(text.includes(part), part);
      if (theme) {
        if (i) await page.keyboard.press("ArrowRight");
        await check(i+1);
        assert.equal(await page.$eval("main", el => el.dataset.slidesTheme), theme);
        await page.evaluate(async () => {
          await Promise.all([...document.images].map(img => img.decode()));
          await document.fonts.ready;
        });
        pictures.push(await frames[i].screenshot({ encoding: "base64" }));
      }
    }
    if (frames.length === 1) {
      await page.setViewport({ width: 560, height: 480 });
      await page.waitForFunction(() => document.querySelector("main").getBoundingClientRect().width === 560);
      assert.equal((await frames[0].boundingBox()).height, 315);
      await page.keyboard.press("ArrowRight");
      await check(1);
    }
    if (long) {
      assert.equal(await page.$$eval("script", s => s.length), 1);
      assert.equal(await page.$$eval("[onclick],meta[http-equiv=refresh]", s => s.length), 0);
      for (const keyboard of [false, true]) {
        await page.keyboard.press("ArrowLeft");
        await check(1);
        for (const n of [2,3,2,1]) {
          const forward = n === 3 || n === 2 && await page.$eval("nav button", b => b.disabled);
          if (keyboard) await page.keyboard.press(forward ? "ArrowRight" : "ArrowLeft");
          else await page.click(forward ? "nav button:last-child" : "nav button:first-child");
          await check(n);
          if (n === 3) await page.keyboard.press("ArrowRight");
          if (n === 2) {
            const result = await page.evaluate(() => {
              document.dispatchEvent(new KeyboardEvent("keydown", { key:"ArrowRight", repeat:true, bubbles:true }));
              const view = document.querySelector(".player-view");
              const top = view.scrollTop;
              const table = document.querySelector(".table-scroll");
              table.scrollLeft = 100;
              view.scrollTop = view.scrollHeight;
              const line = [...document.querySelectorAll("p")].find(p => p.textContent === "末行可见").getBoundingClientRect();
              return [top, table.scrollLeft > 0, view.scrollTop > 0, line.top > 0 && line.bottom <= view.getBoundingClientRect().bottom];
            });
            assert.deepEqual(result,[0,true,true,true]);
            await page.mouse.move(500,300);
            await page.mouse.wheel({deltaY:200});
            await sleep(80);
          }
          await check(n);
        }
      }
      assert.equal(await page.evaluate(() => !!window.tainted), false);
    }
    assert.equal(page.url(), url);
    assert.deepEqual(failures, []);
    console.log("[HTML]", expected.length, file.duration, long ? "navigation OK" : "", "external requests 0");
    return pictures;
  } finally { await context.close(); }
}

async function openDocumentTab() {
  await cdp.eval(`document.querySelector('button[aria-label="切换右侧栏"][aria-expanded="false"]')?.click()`);
  await cdp.waitFor("!!document.querySelector('.side-right .side-handle')", "drawer");
  await cdp.eval("document.querySelector('#right-tab-meta').click()");
  await cdp.waitFor("!!document.querySelector('.export-actions')", "document tab");
}

async function closeExport() {
  await cdp.eval("document.querySelector('.export-options header button').click()");
  await cdp.waitFor("!document.querySelector('[data-confirm-export]')", "closed");
}

async function beginExport(format, race = false, cancel = false) {
  await openDocumentTab();
  await cdp.waitFor("!!document.querySelector('[data-export-pdf]')", "format menu");
  const start = Date.now();
  await cdp.eval(`(() => {
    document.querySelector('[data-export-${format}]').click();
  })()`);
  await cdp.waitFor("!!document.querySelector('[data-confirm-export]')", "dialog");
  if (cancel) return closeExport();
  await cdp.waitFor("!!document.querySelector('[data-confirm-export]:enabled')", "prepared", 65000);
  await cdp.eval(`if (document.querySelector('.export-canvas, .export-pdf-frame')) {
    const button = document.querySelector('[data-confirm-export]');
    button.click();
    if (${race}) button.click();
  }`);
  return start;
}

async function editorState() {
  return cdp.eval(`(() => {
    const e = document.querySelector('.ProseMirror')?.editor;
    const state = e?.state ?? document.querySelector('.cm-content').cmTile.root.view.state;
    const {anchor, head} = e ? state.selection : state.selection.main;
    return [!!e, anchor, head, e ? e.storage.markdown.getMarkdown() : state.doc.toString()];
  })()`);
}

async function expectFailure(format, pattern, simulation) {
  const before = await editorState();
  const count = metrics.downloads.length;
  fault = simulation;
  try {
    await beginExport(format, true);
    await cdp.waitFor("!!document.querySelector('[data-confirm-export]:enabled')", "failure", 65000);
    const status = await cdp.eval("document.querySelector('[data-export-status]').textContent");
    assert.match(status, pattern);
    await closeExport();
    assert.equal(metrics.downloads.length, count);
    assert.deepEqual(await editorState(), before);
    assert.equal(await cdp.eval("document.querySelectorAll('iframe[inert]').length"), 0);
    assert.equal(activePrints(), 0);
    console.log("[recoverable]", format, pattern.source, "downloads 0");
  } finally { fault = undefined; }
}

async function setDraft(md, mode) {
  if (await cdp.eval("!!document.querySelector('.ProseMirror')")) await cdp.switchMode("source");
  await replaceSource(md);
  if (mode === "wysiwyg") await cdp.switchMode(mode);
}

async function compareUndo(origin, mode, format) {
  const results = [];
  for (const run of [false, true]) {
    const slug = "undo-" + mode + "-" + format + "-" + Number(run);
    const response = await fetch(origin + "/demo/api/notes", { method: "POST",
      headers: { "content-type": "application/json", "x-client-version": "dev" },
      body: JSON.stringify({ slug, title: slug, md: SLIDE_EXPORT_FIXTURES.single.markdown }) });
    assert.equal(response.status, 201);
    await cdp.send("Page.navigate", { url: origin + "/demo/edit/?file=" + slug });
    await cdp.waitFor("location.search.includes('" + slug + "') && !!document.querySelector('[data-display-title]') && !!document.querySelector('.cm-content,.ProseMirror')", "undo copy");
    await sleep(350);
    if ((await editorState())[0] !== (mode === "wysiwyg")) await cdp.switchMode(mode);
    if (mode === "wysiwyg") {
      assert(await cdp.eval("document.querySelector('.ProseMirror').editor.chain().focus('end').insertContent('UndoMarker').run()"));
    } else {
      await cdp.eval("document.querySelector('.cm-content').focus()");
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "End", windowsVirtualKeyCode: 35, modifiers: 2 });
      await cdp.send("Input.insertText", { text: "UndoMarker" });
    }
    await sleep(1600);
    const before = await editorState();
    assert(before[3].includes("UndoMarker"));
    const hashes = await vaultHashes(demoRoot);
    const startWrites = writes;
    if (run) await download(slug, format);
    else await sleep(1000);
    assert.deepEqual(await editorState(), before);
    assert.equal(hashDifference(hashes, await vaultHashes(demoRoot)), 0);
    assert.equal(writes, startWrites);
    if (mode === "wysiwyg") {
      assert(await cdp.eval("document.querySelector('.ProseMirror').editor.commands.undo()"));
    } else {
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90 });
    }
    await sleep(150);
    const after = await editorState();
    assert(!after[3].includes("UndoMarker"));
    results.push([before, after]);
  }
  assert.deepEqual(results[0], results[1]);
  console.log("[control]", mode, format, "UTF-8 diff 0, selection/undo equal, writes/vault diff 0");
}

async function faultMatrix() {
  const f = SLIDE_EXPORT_FIXTURES;
  const good = f.single.markdown;
  await cdp.eval(`(() => {
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    const schedule = window.setTimeout;
    window.urls = new Set();
    URL.createObjectURL = blob => {
      const url = create(blob);
      if (/^(application\\/pdf|text\\/html)/.test(blob.type)) urls.add(url);
      return url;
    };
    URL.revokeObjectURL = url => { urls.delete(url); revoke(url); };
    window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 60000 && urls.size ? 500 : ms, ...args);
  })()`);
  const missing = f.three.markdown + "\n\n![missing](/assets/missing.png)";
  const part = "长页\n\n".repeat(6);
  const long = good + "\n\n" + part.repeat(4);
  probeImage = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  for (const mode of ["source", "wysiwyg"]) {
    console.log("[mode]", mode);
    for (const [md, pattern, simulation] of [
      [f.emptyDeck.markdown, /没有可导出/], [f.invalidConfig.markdown, null],
      [missing, /第 3 页图片/], [good, /字体无法读取/, "font"],
    ]) {
      await setDraft(md, mode);
      const expected = pattern ?? new RegExp("第 " + (await editorState())[3].split("layout: diagonal")[0].split("\n").length + " 行");
      if (simulation === "font") {
        // Only offline HTML needs the browser to fetch font files.
        fault = simulation;
        try { await download("server fonts", "pdf"); } finally { fault = undefined; }
        await expectFailure("html", expected, simulation);
      } else for (const format of ["pdf", "html"]) await expectFailure(format, expected, simulation);
      if (md === missing) {
        await setDraft(md.replace("missing.png", "probe.png"), mode);
        for (const format of ["pdf", "html"]) await download("repaired image", format);
      }
    }
    await setDraft(long, mode);
    await expectFailure("pdf", /第 1 页内容超出/);
    await download("long", "html");
    await setDraft(good + "\n\n" + Array(4).fill(part).join("---\n\n"), mode);
    await downloadPdf("split", Array(4).fill(["长页"]));
    await setDraft(good, mode);
    for (const [simulation, pattern] of [[503, /暂不可用/], [504, /打印超时/], ["text", /文字校验失败/]]) {
      await expectFailure("pdf", pattern, simulation);
    }
    const start = requests.length;
    await downloadPdf("recovered", [["证明效率"]]);
    assert.deepEqual(requests.slice(start).map(r => r.route), ["render", "pdf"]);
    assert.equal(activePrints(), 0);
    console.log("[recovered]", mode, requests.slice(start), "active prints", activePrints());
    await setDraft(good, "source");
    delayRender = true;
    const count = metrics.downloads.length;
    await beginExport("html", false, true);
    await replaceSource("ordinary text");
    await cdp.waitFor("!document.querySelector('[data-export-html]')", "unmounted");
    delayRender = false;
    await replaceSource(good);
    await download("new job", "html");
    await sleep(700);
    assert.equal(await cdp.eval("urls.size"), 0);
    assert.equal(metrics.downloads.length, count + 1);
  }
}

async function isolationMatrix(client, origin, token) {
  for (const route of ["render", "pdf"]) {
    const res = await fetch(origin + "/api/slides/" + route, { method: "POST",
      headers: { origin, "content-type": "application/json", "x-client-version": "dev" }, body: "{}" });
    assert.equal(res.status, 401);
  }
  const forbidden = [token, "Bearer ", "tydora-blog-token", origin, "/assets/shared.png"];
  for (const [name, color] of [["prod", "red"], ["demo", "blue"]]) {
    const marker = crypto.randomUUID();
    forbidden.push(marker);
    const res = await fetch(origin + (name === "demo" ? "/demo" : "") + "/api/notes", {
      method: "POST", headers: { "content-type": "application/json", "x-client-version": "dev",
        ...(name === "prod" ? { authorization: "Bearer " + token } : {}) },
      body: JSON.stringify({ slug: "hidden", title: marker, md: marker }),
    });
    assert.equal(res.status, 201);
    const png = await cdp.eval("(() => { const c = document.createElement('canvas'); const ctx = c.getContext('2d');" +
      "ctx.fillStyle = '" + color + "'; ctx.fillRect(0,0,300,150); return c.toDataURL().split(',')[1]; })()");
    fs.writeFileSync(path.join(tmp, name + "-static", "assets", "shared.png"), Buffer.from(png, "base64"));
    if (name === "prod") forbidden.push(png);
  }
  const templates = SLIDE_EXPORT_FIXTURES.single.markdown +
    "\n\n{{Hilite|yellow|{{Color|red|{{Ruby|漢字|かんじ}}}}}}\n\n{{Ruby|bad}}\n\n普通文本 {x}";
  for (const mode of ["source", "wysiwyg"]) {
    await setDraft(templates, mode);
    const file = await download("templates", "html");
    const markup = file.bytes.toString().split("<main").pop().split("</main>")[0];
    assert.equal((markup.match(/data-template-error/g) || []).length, 1);
    assert(/<mark[^>]*>.*md-color.*<ruby[^>]*>漢字.*<rt>かんじ<\/rt>/.test(markup), "nested Ruby");
    assert(markup.includes("普通文本 {x}") && markup.includes("{{Ruby|bad}}"));
    console.log("[templates]", mode, "nested ruby, one error, ordinary text");
  }
  await cdp.switchMode("source");
  const draft = src => SLIDE_EXPORT_FIXTURES.single.markdown + '\n\n<img src="' + src + '">';
  for (const src of [origin + "/assets/shared.png", "/demo/assets/../../assets/shared.png", "/assets/redirect.png"]) {
    await replaceSource(draft(src));
    for (const format of ["html", "pdf"]) await expectFailure(format, /第 1 页图片/);
  }
  assert.equal(redirects, 2);
  assert.equal(prodImages, 0);
  await replaceSource(draft("/assets/shared.png"));
  const html = (await download("isolated", "html")).bytes.toString();
  const pdf = (await download("isolated", "pdf")).bytes;
  function clean(data) {
    for (const secret of forbidden) assert(!data.includes(secret), "private value in artifact");
  }
  clean(html);
  clean(pdf);
  for (const match of html.matchAll(/data:[^,;"']+;base64,([\w+/=]+)/g)) clean(Buffer.from(match[1], "base64"));
  const page = await client.newPage();
  try {
    await page.goto(origin + "/reader");
    await page.waitForFunction(() => !!window.pdf);
    await page.setOfflineMode(true);
    const result = await page.evaluate(async (source, bytes) => {
      const doc = await window.pdf.getDocument({ data: Uint8Array.from(atob(bytes), c => c.charCodeAt(0)) }).promise;
      const slide = await doc.getPage(1);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const viewport = slide.getViewport({ scale: 1 });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      function pixels() {
        const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let red = 0, blue = 0;
        for (let i = 0; i < rgba.length; i += 4) {
          if (rgba[i] > 220 && rgba[i+1] < 30 && rgba[i+2] < 30) red++;
          if (rgba[i+2] > 220 && rgba[i+1] < 30 && rgba[i] < 30) blue++;
        }
        return { red, blue };
      }
      await slide.render({ canvasContext: ctx, viewport }).promise;
      const pdfPixels = pixels();
      const image = new Image();
      const template = document.createElement("template");
      template.innerHTML = source;
      image.src = template.content.querySelector("img").getAttribute("src");
      await image.decode();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0);
      const metadata = await doc.getMetadata();
      return { pdfPixels, htmlPixels: pixels(), metadata: JSON.stringify([metadata.info,
        metadata.metadata?.getRaw(), await slide.getTextContent(), await slide.getAnnotations()]) };
    }, html, pdf.toString("base64"));
    clean(result.metadata);
    for (const p of [result.pdfPixels, result.htmlPixels]) assert(p.red === 0 && p.blue > 100);
    assert.equal(prodImages, 0);
    console.log("[SC-005] denied 2, redirects", redirects, "prod requests", prodImages, result.pdfPixels, result.htmlPixels);
  } finally { await page.close(); }
}
