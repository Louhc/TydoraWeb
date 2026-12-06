/**
 * 自清理 CDP 探针：验证
 * 1) {{Font|LiSu|隶书}} 在即时模式（加载 + 实时输入）、源码往返、反引号行内代码守卫以及静态博客 HTML 中全部生效；
 * 2) 点击顶栏「发布」按钮时同步打开前台对应文章页面（无弹窗拦截，返回 200 且含 LiSu 样式）；
 * 3) 折叠与标星状态持久化到服务端 /api/tree-markers，清空 localStorage 模拟新设备访问后自动恢复一致。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3093;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_BASE = "http://127.0.0.1:9222";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-fps-"));
const tmpStatic = path.join(tmpRoot, "static");
const tmpAssets = path.join(tmpStatic, "assets");

const serverProc = spawn(process.execPath, ["server/blog-server.mjs"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    BLOG_ROOT: tmpRoot,
    BLOG_STATIC: tmpStatic,
    BLOG_ASSETS: tmpAssets,
    BLOG_PORT: String(PORT),
    BLOG_HOST: "127.0.0.1",
    BLOG_NO_AUTH: "1",
  },
  stdio: "ignore",
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE_URL}/api/version`);
      if (res.ok) return (await res.json()).buildId || "dev";
    } catch {
      // wait
    }
    await sleep(150);
  }
  throw new Error("local blog-server failed to start");
}

let targetId = null;
let ws = null;

try {
  const buildId = await waitForServer();
  const seedMd = "{{Font|LiSu|隶书}} 与 `{{Font|LiSu|隶书}}`\n\n第二行";
  await fetch(`${BASE_URL}/api/notes/font-demo`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ title: "字体测试", md: seedMd }),
  });
  await fetch(`${BASE_URL}/api/notes/sync-a`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ title: "同步折叠", md: "A" }),
  });
  await fetch(`${BASE_URL}/api/notes/sync-b`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ title: "同步标星", md: "B" }),
  });

  const mk = await (await fetch(`${CDP_BASE}/json/new?about:blank`, { method: "PUT" })).json();
  targetId = mk.id;
  ws = new WebSocket(mk.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));

  let reqId = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener("message", (d) => {
    const m = JSON.parse(d.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown") {
      pageErrors.push(
        m.params?.exceptionDetails?.exception?.description ||
          m.params?.exceptionDetails?.text ||
          "Runtime exception",
      );
    }
  });

  const send = (method, params = {}) =>
    new Promise((r) => {
      const i = ++reqId;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });

  const ev = async (expression) => {
    const res = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.result?.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.result.exceptionDetails)}`);
    }
    return res.result?.result?.value;
  };

  const waitFor = async (expr, desc, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const v = await ev(expr);
      if (v) return v;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for: ${desc}`);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: `${BASE_URL}/edit/?file=font-demo&cb=${Date.now()}` });
  await waitFor(`Boolean(document.querySelector(".ProseMirror span[data-font='LiSu']"))`, "FontFamily rendered");

  // 1. 验证加载与反引号守卫 + 源码往返
  const fontCheck = await ev(`(() => {
    const span = document.querySelector(".ProseMirror span[data-font='LiSu']");
    const code = document.querySelector(".ProseMirror code");
    return {
      text: span?.textContent,
      fontFamily: span?.style.fontFamily,
      codeText: code?.textContent,
    };
  })()`);
  assert.equal(fontCheck.text, "隶书");
  assert.ok(fontCheck.fontFamily.includes("LiSu"), `expected LiSu font-family, got ${fontCheck.fontFamily}`);
  assert.equal(fontCheck.codeText, "{{Font|LiSu|隶书}}");
  console.log("[PASS] 1. {{Font|LiSu|隶书}} renders with font-family: LiSu while code span stays literal");

  // 2. 验证实时输入 {{Font|KaiTi|楷体}} 即时生效且源码往返逐字节正确
  await ev(`(() => {
    const p = document.querySelectorAll(".ProseMirror p")[1];
    const r = document.createRange();
    r.selectNodeContents(p);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    document.querySelector(".ProseMirror").focus();
  })()`);
  await sleep(80);
  await send("Input.insertText", { text: " {{Font|KaiTi|楷体}}" });
  await sleep(300);
  const liveHtml = await ev(`document.querySelector(".ProseMirror").innerHTML`);
  assert.ok(
    liveHtml.includes('data-font="KaiTi"'),
    `expected live FontFamily KaiTi, got HTML: ${liveHtml}`,
  );
  await ev(`[...document.querySelectorAll("header button")].find(b => b.textContent.includes("源码"))?.click()`);
  await sleep(250);
  const srcText = await ev(`document.querySelector(".cm-content")?.textContent?.trim()`);
  assert.ok(srcText.includes("{{Font|LiSu|隶书}} 与 `{{Font|LiSu|隶书}}`"), `line 1 mismatch: ${srcText}`);
  assert.ok(srcText.includes("第二行 {{Font|KaiTi|楷体}}"), `line 2 mismatch: ${srcText}`);
  console.log("[PASS] 2. Live typing {{Font|KaiTi|楷体}} renders immediately and roundtrips cleanly");

  // 3. 验证发布的同时自动打开前台博客页面
  await ev(`(() => {
    window.__opened = [];
    window.open = (url, target) => {
      const rec = { initialUrl: url, target, finalUrl: url, closed: false };
      window.__opened.push(rec);
      return {
        get closed() { return rec.closed; },
        close() { rec.closed = true; },
        location: { set href(v) { rec.finalUrl = v; }, get href() { return rec.finalUrl; } },
      };
    };
  })()`);
  await ev(`[...document.querySelectorAll("header button")].find(b => b.textContent.trim() === "发布")?.click()`);
  const opened = await waitFor(`window.__opened.length > 0 && window.__opened[0].finalUrl ? window.__opened[0] : null`, "publish opened frontend tab");
  assert.equal(opened.target, "_blank");
  assert.equal(opened.closed, false);
  assert.ok(opened.finalUrl.includes("font-demo.html"), `expected published URL, got ${opened.finalUrl}`);
  const pubRes = await fetch(`${BASE_URL}${opened.finalUrl}`);
  assert.equal(pubRes.status, 200);
  const pubHtml = await pubRes.text();
  assert.ok(pubHtml.includes('style="font-family: LiSu"') && pubHtml.includes("隶书"), "published HTML should render LiSu font");
  console.log("[PASS] 3. Publish automatically opens published blog post URL with LiSu rendered");

  // 4. 跨设备同步：折叠 sync-a、标星 sync-b → 等服务端落盘 → 清空 localStorage 模拟新设备 → 重载验证恢复
  const rightClick = async (sel) => {
    await ev(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + 15, clientY: r.top + 8 }));
    })()`);
    await waitFor(`Boolean(document.querySelector(".tree-context-menu"))`, "menu open");
  };
  const clickMenu = async (prefix) => {
    await ev(`[...document.querySelectorAll(".tree-context-menu-item")].find(e => e.textContent.trim().startsWith(${JSON.stringify(prefix)}))?.click()`);
  };

  await rightClick('[data-tree-path="sync-a"]');
  await clickMenu("折叠");
  await waitFor(`!document.querySelector('[data-tree-path="sync-a"]')`, "sync-a folded");

  await rightClick('[data-tree-path="sync-b"]');
  await clickMenu("标星");
  await waitFor(`Boolean(document.querySelector('[data-tree-path="sync-b"].starred'))`, "sync-b starred");

  // 等待 150ms 防抖同步至服务端
  await sleep(450);
  const serverMarkers = await (await fetch(`${BASE_URL}/api/tree-markers`)).json();
  assert.deepEqual(serverMarkers.folded, ["sync-a"]);
  assert.deepEqual(serverMarkers.starred, ["sync-b"]);
  assert.equal(serverMarkers.initialized, true);
  console.log("[PASS] 4. Folded & starred states persisted to server /api/tree-markers");

  // 模拟全新设备：清空所有 localStorage 并重新打开工作台
  await ev(`localStorage.clear()`);
  await send("Page.navigate", { url: `${BASE_URL}/edit/?cb=${Date.now()}` });
  await waitFor(
    `!document.querySelector('[data-tree-path="sync-a"]') && Boolean(document.querySelector('[data-folded-toggle="1"]')) && Boolean(document.querySelector('[data-tree-path="sync-b"].starred'))`,
    "cross-device markers hydrated from server",
  );
  console.log("[PASS] 5. Fresh device (cleared localStorage) automatically restores folded & starred states from server");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  console.log("\nALL 5 FONT / PUBLISH-OPEN / CROSS-DEVICE-SYNC CHECKS PASSED!");
} finally {
  ws?.close();
  if (targetId) await fetch(`${CDP_BASE}/json/close/${targetId}`).catch(() => {});
  serverProc.kill();
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
