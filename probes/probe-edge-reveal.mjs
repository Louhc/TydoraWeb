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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-edge-reveal-"));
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
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: `${base}/edit/` });

  for (let i = 0; i < 60; i++) {
    if (await ev(`!!document.querySelector('.workspace-header')`)) break;
    await sleep(100);
  }

  // Collapse both left and right sidebars if open
  await ev(`(() => {
    const leftBtn = document.querySelector('button[aria-label="切换左侧文章栏"]');
    if (leftBtn && leftBtn.getAttribute('aria-expanded') === 'true') leftBtn.click();
    const rightBtn = document.querySelector('button[aria-label="切换右侧栏"], button[aria-label="切换右侧检查器"]');
    if (rightBtn && rightBtn.getAttribute('aria-expanded') === 'true') rightBtn.click();
  })()`);
  await sleep(300);

  const check = await ev(`(() => {
    const left = document.querySelector('.edge-reveal.left');
    const right = document.querySelector('.edge-reveal.right');
    const header = document.querySelector('.workspace-header');
    if (!left || !right || !header) return { missing: true, hasLeft: !!left, hasRight: !!right, hasHeader: !!header };
    const lr = left.getBoundingClientRect();
    const rr = right.getBoundingClientRect();
    const hr = header.getBoundingClientRect();
    const topY = Math.round(hr.top + hr.height / 2);
    const botY = window.innerHeight - 10;
    return {
      headerHeight: hr.height,
      leftRect: { top: lr.top, bottom: lr.bottom, width: lr.width },
      rightRect: { top: rr.top, bottom: rr.bottom, width: rr.width },
      leftTopHit: document.elementFromPoint(1, topY)?.className || null,
      leftBotHit: document.elementFromPoint(1, botY)?.className || null,
      rightTopHit: document.elementFromPoint(window.innerWidth - 2, topY)?.className || null,
      rightBotHit: document.elementFromPoint(window.innerWidth - 2, botY)?.className || null,
      leftZ: getComputedStyle(left).zIndex,
      rightZ: getComputedStyle(right).zIndex,
      headerZ: getComputedStyle(header).zIndex,
    };
  })()`);
  console.log("[check]", JSON.stringify(check));
  assert(!check.missing, JSON.stringify(check));
  assert.equal(check.leftRect.top, 0);
  assert.equal(check.leftRect.bottom, 900);
  assert.equal(check.rightRect.top, 0);
  assert.equal(check.rightRect.bottom, 900);
  assert.equal(check.leftTopHit, "edge-reveal left");
  assert.equal(check.leftBotHit, "edge-reveal left");
  assert.equal(check.rightTopHit, "edge-reveal right");
  assert.equal(check.rightBotHit, "edge-reveal right");
  console.log("[PASS] 左右侧栏收起后，边界悬停高亮线从顶部（含顶栏）贯通至底部");
} finally {
  if (ws) try { ws.close(); } catch {}
  if (browser) { browser.kill(); await sleep(300); }
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
