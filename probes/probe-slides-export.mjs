import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";
import { fileURLToPath } from "node:url";
import { Browser, computeExecutablePath, detectBrowserPlatform } from "@puppeteer/browsers";
import { startBlogServer } from "../server/index.mjs";
import { SLIDE_EXPORT_FIXTURES } from "../tests/fixtures/slides-export.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BROWSER_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];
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
    throw new Error(`Timed out: ${label}`);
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
  await benchmark(origin);
  await probeExports(origin);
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
      if (attempt === 19) console.error(`Temporary cleanup failed: ${error.message}`);
      else await sleep(250);
    }
  }
}

if (probeError) throw probeError;

// Operate on temporary notes only. The baseline above runs before any synthetic edits.
async function downloadPdf(label, expected, editAfterStart) {
  const count = metrics.downloads.length;
  const title = await cdp.eval("document.querySelector('[data-display-title]').textContent.trim()");
  const untouched = "document.querySelector('.ProseMirror')?.editor?.storage.markdown.getMarkdown() ?? document.querySelector('.cm-content').innerText";
  const before = await cdp.eval(untouched);
  await cdp.eval("document.querySelector('[data-slide-export]').click()");
  await cdp.waitFor("!!document.querySelector('[data-export-pdf]')", "PDF menu");
  const start = Date.now();
  await cdp.eval("document.querySelector('[data-export-pdf]').click()");
  if (editAfterStart) await editAfterStart();
  await cdp.waitFor("!document.querySelector('[data-slide-export]').disabled", "export result", 65000);
  const status = await cdp.eval("document.querySelector('[data-export-status]').textContent");
  assert(status.startsWith("已生成"), label + " " + status);
  const duration = Date.now() - start;
  for (let i = 0; i < 100 && metrics.downloads[count]?.state !== "completed"; i++) await sleep(50);
  assert.equal(metrics.downloads.length, count + 1);
  const download = metrics.downloads[count];
  assert.equal(download.state, "completed");
  assert.equal(download.name, title + ".pdf");
  if (!editAfterStart) assert.equal(await cdp.eval(untouched), before, "export changed the editor");
  assert.match(download.name, /^[^\\/:*?"<>|]+\.pdf$/);
  const filename = path.join(downloadDir, path.basename(download.name));
  const bytes = await fs.promises.readFile(filename);
  await fs.promises.unlink(filename);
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
      assert(!fnArray.some(op => [OPS.paintImageXObject, OPS.paintInlineImageXObject].includes(op)));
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

async function benchmark(origin) {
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
    assert.equal(await cdp.eval("!!document.querySelector('[data-slide-export]')"), slug === "bench");
  }
  await cdp.waitFor("document.querySelector('.ProseMirror')?.editor?.storage.markdown.getMarkdown().includes('slide-search-20')", "ready 20 pages");
  function expected(f) { return f.slides.map(s => [s.title.replace(/^#+ /, ""), ...s.searchStrings]); }
  for (let i = 1; i <= 5; i++) {
    const {duration} = await downloadPdf("twenty-" + i, expected(twenty));
    assert(duration <= 10000, "20-page deadline");
  }
  await cdp.switchMode("source");
  for (const [label, fixture] of Object.entries({single, emptyPages, fenced})) {
    await replaceSource(fixture.markdown);
    const {status} = await downloadPdf(label, expected(fixture));
    if (fixture.warnings.length) assert(status.includes(fixture.warnings.join("、")));
  }
  await cdp.switchMode("wysiwyg");
}
