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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-slides-theme-iso-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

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

  for (const [slug, theme] of [["light-deck", "light"], ["dark-deck", "dark"]]) {
    const md = `---\ntype: slides\ntheme: ${theme}\ntitle: ${slug}\n---\n\n# ${slug}\n\n正文内容。\n`;
    const r = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, title: slug, md }),
    });
    assert.equal(r.status, 201);
    const p = await fetch(`${base}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug }),
    });
    assert.equal(p.status, 200);
  }

  const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(browserPath, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--window-size=1280,800", "about:blank",
  ], { stdio: "ignore" });

  let cdpPort;
  for (let i = 0; i < 80; i++) {
    const p = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(p)) { cdpPort = Number(fs.readFileSync(p, "utf8").split("\n")[0]); if (cdpPort) break; }
    await sleep(100);
  }
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

  await send("Runtime.enable"); await send("Page.enable");

  const measure = async (slug, pageTheme, width = 1440, height = 900, mobile = false) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    await send("Page.navigate", { url: `${base}/${slug}.html` });
    await sleep(400);
    await ev(`document.documentElement.dataset.theme = ${JSON.stringify(pageTheme)}`);
    await sleep(100);
    return ev(`(() => {
      const bg = sel => getComputedStyle(document.querySelector(sel)).backgroundColor;
      const fg = sel => getComputedStyle(document.querySelector(sel)).color;
      const slideRect = document.querySelector(".slide").getBoundingClientRect();
      const contentStyle = getComputedStyle(document.querySelector(".slide-content"));
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        shellBg: bg(".slides-shell"),
        toolbarBg: bg(".slides-toolbar"),
        statusBg: bg(".slides-status"),
        slideBg: bg(".slide"),
        slideFg: fg(".slide"),
        slideWidth: Math.round(slideRect.width),
        slideHeight: Math.round(slideRect.height),
        bodyFontSize: parseFloat(contentStyle.fontSize),
        contentPaddingTop: parseFloat(contentStyle.paddingTop),
      };
    })()`);
  };

  const darkPageLightSlide = await measure("light-deck", "black-yellow", 1440, 900, false);
  console.log("[1440x900 black-yellow + light slide]", JSON.stringify(darkPageLightSlide));
  assert.equal(darkPageLightSlide.shellBg, "rgb(26, 27, 30)");
  assert.equal(darkPageLightSlide.toolbarBg, "rgb(34, 35, 39)");
  assert.equal(darkPageLightSlide.slideBg, "rgb(255, 255, 255)");
  assert.equal(darkPageLightSlide.slideFg, "rgb(24, 26, 31)");
  assert.equal(darkPageLightSlide.slideWidth, 1120);
  assert.equal(darkPageLightSlide.slideHeight, 630);
  assert(Math.abs(darkPageLightSlide.bodyFontSize - 22) < 0.2);
  assert(Math.abs(darkPageLightSlide.contentPaddingTop - 61) < 0.5);

  const laptop = await measure("light-deck", "black-yellow", 1280, 720, false);
  console.log("[1280x720 laptop]", JSON.stringify(laptop));
  assert(laptop.slideWidth < 1120 && laptop.slideHeight <= 490, "小屏笔记本应自动缩小以适应单屏高度");
  assert(Math.abs(laptop.slideWidth / laptop.slideHeight - 16 / 9) < 0.03, "应保持 16:9 比例");
  const expectedFont = (22 * laptop.slideWidth) / 1120;
  assert(Math.abs(laptop.bodyFontSize - expectedFont) < 0.4, `字号应严格等比缩放: got=${laptop.bodyFontSize}, want=${expectedFont}`);

  const mobileView = await measure("light-deck", "black-yellow", 375, 812, true);
  console.log("[375x812 mobile]", JSON.stringify(mobileView));
  assert(mobileView.docScrollWidth <= mobileView.innerWidth, "手机端整页不应横向溢出");
  assert.equal(mobileView.bodyFontSize, 16, "手机端正文应保持清晰可读的 16px");

  const lightPageDarkSlide = await measure("dark-deck", "white", 1440, 900, false);
  console.log("[1440x900 white + dark slide]", JSON.stringify(lightPageDarkSlide));
  assert.equal(lightPageDarkSlide.shellBg, "rgb(242, 243, 246)");
  assert.equal(lightPageDarkSlide.toolbarBg, "rgb(244, 245, 247)");
  assert.equal(lightPageDarkSlide.slideBg, "rgb(34, 35, 39)");
  assert.equal(lightPageDarkSlide.slideFg, "rgb(228, 229, 233)");

  console.log("[PASS] Slides 主题隔离、桌面端等比缩放与手机端适配全部通过");
} finally {
  if (ws) try { ws.close(); } catch {}
  if (browser) { browser.kill(); await sleep(300); }
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
