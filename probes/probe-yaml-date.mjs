import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_PATHS = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-yaml-date-probe-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "profile");

let server, browser, ws;
try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    siteOrigin: "http://127.0.0.1",
    buildId: "dev",
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const md = "---\ntitle: 日期测试\ntags: [demo]\n---\n\n正文内容。\n";
  const createRes = await fetch(`${base}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "date-demo", title: "日期测试", md }),
  });
  assert.equal(createRes.status, 201);

  const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "about:blank",
  ], { stdio: "ignore" });

  let cdpPort;
  for (let i = 0; i < 80; i++) {
    const p = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(p)) {
      cdpPort = Number(fs.readFileSync(p, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, "CDP 未启动");
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => {
    const i = ++id;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: `${base}/edit/?file=date-demo` });

  for (let i = 0; i < 60; i++) {
    if (await ev(`!!document.querySelector('[data-public-field="date"]')`)) break;
    await sleep(100);
  }
  assert(await ev(`!!document.querySelector('[data-public-field="date"]')`), "YAML 面板未渲染发布日期字段");

  // Expand dashboard and set date via input
  await ev(`document.querySelector('button[aria-label="展开文档属性"]')?.click()`);
  await sleep(150);
  const setOk = await ev(`(() => {
    const input = document.querySelector('[data-frontmatter-date="1"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '2024-06-18');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  assert.equal(setOk, true);
  await sleep(200);
  assert.equal(await ev(`document.querySelector('[data-frontmatter-date="1"]')?.value`), "2024-06-18");

  // Save and publish via UI/API
  await ev(`document.querySelector('button[data-save-status]')?.click()`);
  for (let i = 0; i < 40; i++) {
    const doc = await (await fetch(`${base}/api/notes/date-demo`)).json();
    if (doc.md?.includes("date: 2024-06-18")) break;
    await sleep(100);
  }
  const savedDoc = await (await fetch(`${base}/api/notes/date-demo`)).json();
  assert.match(savedDoc.md, /date: 2024-06-18/, savedDoc.md);

  const pubRes = await fetch(`${base}/api/publish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "date-demo" }),
  });
  assert.equal(pubRes.status, 200);

  const postHtml = await (await fetch(`${base}/date-demo.html`)).text();
  assert.match(postHtml, /datetime="2024-06-18">2024-06-18<\/time>/);
  const homeHtml = await (await fetch(`${base}/index.html`)).text();
  assert.match(homeHtml, /datetime="2024-06-18">2024-06-18<\/time>/);

  // Clear date via clear button
  await ev(`document.querySelector('[data-frontmatter-date-clear="1"]')?.click()`);
  await sleep(150);
  assert.equal(await ev(`document.querySelector('[data-frontmatter-date="1"]')?.value`), "");
  console.log("[PASS] YAML 发布日期编辑、保存、发布显示与清空全链路验证通过");
} finally {
  if (ws) try { ws.close(); } catch {}
  if (browser) { browser.kill(); await sleep(300); }
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
