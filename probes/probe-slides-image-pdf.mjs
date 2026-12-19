import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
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

const NGINX_EDITOR_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-slides-img-pdf-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

let server;
let proxy;
let imgHost;
let browser;
let ws;

try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    siteOrigin: "http://127.0.0.1",
    buildId: "dev",
  });
  const backendPort = server.address().port;

  // 模拟线上 Nginx：对 /edit/ 下包括 external.worker-*.js 在内的所有响应附加 connect-src 'self' CSP
  proxy = http.createServer((req, res) => {
    const upstream = http.request(
      {
        hostname: "127.0.0.1",
        port: backendPort,
        path: req.url,
        method: req.method,
        headers: req.headers,
      },
      (upRes) => {
        const headers = { ...upRes.headers };
        if ((req.url || "").startsWith("/edit/")) {
          headers["content-security-policy"] = NGINX_EDITOR_CSP;
        }
        res.writeHead(upRes.statusCode || 500, headers);
        upRes.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const proxyBase = `http://127.0.0.1:${proxy.address().port}`;

  // 模拟外部图床（支持匿名 CORS）
  const samplePng = fs.readFileSync("server/ssg/favicon/android-chrome-512x512.png");
  imgHost = http.createServer((req, res) => {
    res.writeHead(200, {
      "content-type": "image/png",
      "access-control-allow-origin": "*",
    });
    res.end(samplePng);
  });
  await new Promise((resolve) => imgHost.listen(0, "127.0.0.1", resolve));
  const imgBase = `http://127.0.0.1:${imgHost.address().port}`;

  // 上传本地图片
  const up = await fetch(`${proxyBase}/api/assets`, {
    method: "POST",
    headers: { "content-type": "image/png", "x-filename": "local.png" },
    body: samplePng,
  });
  assert.equal(up.status, 200);
  const upJson = await up.json();

  const md = [
    "---",
    "type: slides",
    "title: 含图片导出实测",
    "---",
    "",
    "# 本地上传图片页",
    "",
    `![本地图](${upJson.url})`,
    "",
    "---",
    "layout: default",
    "---",
    "",
    "# 外链图片页",
    "",
    "| 能力 | 实现方式 | 状态 |",
    "| --- | --- | --- |",
    "| 表格 | 标准 Markdown | 已支持 |",
    "| 代码高亮 | 共享渲染器 | 已支持 |",
    "| 数学公式 | KaTeX 静态渲染 | 已支持 |",
    "",
    `![外链图](${imgBase}/photo.png)`,
    "",
    "*图片与表格同页时应自动缩放适配，不触发溢出。*",
    "",
    "---",
    "layout: cover",
    `background: "${imgBase}/bg.png"`,
    "class: lead",
    "---",
    "",
    "# 外链背景图页",
    "",
    "正文说明。",
  ].join("\n");

  const cr = await fetch(`${proxyBase}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "img-pdf-check", title: "含图片导出实测", md }),
  });
  assert.equal(cr.status, 201);

  const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
  assert(browserPath, "未找到 Edge/Chrome");
  browser = spawn(
    browserPath,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--window-size=1280,800",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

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
  await new Promise((resolve) => (ws.onopen = resolve));
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const ev = async (expression) =>
    (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))
      .result?.result?.value;

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.navigate", { url: `${proxyBase}/edit/?file=img-pdf-check` });

  for (let i = 0; i < 60; i++) {
    if (await ev(`Boolean(document.querySelector(".ProseMirror"))`)) break;
    await sleep(150);
  }
  await sleep(300);

  await ev(`(() => {
    if (!document.querySelector("[data-export-pdf]")) {
      const tab = Array.from(document.querySelectorAll("button")).find(b => (b.textContent || "").trim() === "文档" || (b.getAttribute("title") || "").includes("右侧"));
      if (tab) tab.click();
    }
  })()`);
  await sleep(300);
  await ev(`(() => {
    const docTab = Array.from(document.querySelectorAll("button")).find(b => (b.textContent || "").trim() === "文档");
    if (docTab) docTab.click();
  })()`);
  await sleep(250);
  assert.equal(await ev(`(() => { const b = document.querySelector("[data-export-pdf]"); if (b) { b.click(); return true; } return false; })()`), true);

  let finalState = null;
  for (let i = 0; i < 60; i++) {
    await sleep(400);
    finalState = await ev(`(() => {
      const d = document.querySelector("dialog.export-dialog[open]");
      const frame = document.querySelector("iframe.export-pdf-frame");
      return { text: d ? d.innerText : "", frameSrc: frame ? frame.src : "" };
    })()`);
    if (finalState.frameSrc.startsWith("blob:") || finalState.text.includes("失败")) break;
  }

  console.log("[result]", JSON.stringify({
    frameSrc: finalState?.frameSrc,
    summary: finalState?.text?.replace(/\s+/g, " ").slice(0, 180),
  }));
  assert(
    finalState?.frameSrc?.startsWith("blob:"),
    `导出 PDF 应成功生成 blob 预览，实际: ${finalState?.text}`,
  );
  assert(finalState.text.includes("3 页"), `应包含 3 页，实际: ${finalState.text}`);
  console.log("[PASS] 模拟线上 Nginx CSP 下含本地图片/外链图片/外链背景图 Slides 导出 PDF 全部通过");
} finally {
  if (ws) try { ws.close(); } catch {}
  if (browser) {
    browser.kill();
    await sleep(300);
  }
  if (proxy) await new Promise((resolve) => proxy.close(resolve));
  if (imgHost) await new Promise((resolve) => imgHost.close(resolve));
  if (server) await new Promise((resolve) => server.close(resolve));
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  } catch {}
}
