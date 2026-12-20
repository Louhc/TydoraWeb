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
const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
assert(browserPath, "未找到 Edge/Chrome");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-img-switch-"));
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
  const slowImagesMd = [
    "---",
    "title: 含多张慢图",
    "tags: []",
    "---",
    "",
    ...Array.from({ length: 8 }, (_, i) => `![图 ${i + 1}](/assets/slow-${i + 1}.png)`),
  ].join("\n\n");
  const targetMd = "---\ntitle: 目标文章\ntags: []\n---\n\n已成功切换到目标文章！\n";

  for (const [slug, title, md] of [
    ["note-a", "含多张慢图", slowImagesMd],
    ["note-b", "目标文章", targetMd],
  ]) {
    const res = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, title, md }),
    });
    assert.equal(res.status, 201);
  }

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
  let stalledCount = 0;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === "Fetch.requestPaused") {
      // Intentionally stall all /assets/slow-*.png requests indefinitely!
      stalledCount++;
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
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/assets/slow-*.png" }] });
  await send("Page.navigate", { url: `${base}/edit/?file=note-a` });

  for (let i = 0; i < 60; i++) {
    if (await ev(`document.querySelector('[data-display-title]')?.textContent === '含多张慢图'`)) break;
    await sleep(100);
  }
  await sleep(250);

  const imgAttrs = await ev(`(() => {
    const img = document.querySelector('.tiptap img');
    if (!img) return null;
    return {
      loading: img.getAttribute('loading'),
      decoding: img.getAttribute('decoding'),
      fetchpriority: img.getAttribute('fetchpriority'),
      complete: img.complete,
    };
  })()`);
  assert.deepEqual(imgAttrs, { loading: "lazy", decoding: "async", fetchpriority: "low", complete: false });
  assert.ok(stalledCount >= 1, `应有正在挂起中的慢图请求，实际=${stalledCount}`);

  // Switch to note-b while note-a's 8 images are still stalled!
  const t0 = Date.now();
  await ev(`(() => {
    const items = Array.from(document.querySelectorAll('aside button, aside [role="treeitem"]'));
    const target = items.find((el) => el.textContent && el.textContent.includes('note-b'));
    if (target) target.click();
  })()`);

  let switched = false;
  for (let i = 0; i < 40; i++) {
    if (await ev(`document.querySelector('[data-display-title]')?.textContent === '目标文章' && document.querySelector('.tiptap')?.textContent?.includes('已成功切换到目标文章')`)) {
      switched = true;
      break;
    }
    await sleep(50);
  }
  const elapsed = Date.now() - t0;
  assert.equal(switched, true, "慢图未加载完成时未能切换到其他文章");
  assert.ok(elapsed < 2000, `切换耗时过长：${elapsed}ms`);
  console.log(`[PASS] ${stalledCount} 张图片挂起未完成时，${elapsed}ms 内成功切换到其他文章`);
} finally {
  if (ws) try { ws.close(); } catch {}
  if (browser) { browser.kill(); await sleep(300); }
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
