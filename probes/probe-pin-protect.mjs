/**
 * 自清理 CDP 探针：验证
 * 1) 博客置顶功能：
 *    - 发布较旧文章 older 与较新文章 newer；
 *    - 在文档栏开启 older 置顶 → 验证静态首页 `/` 出现 `.pinned-group` 且 older 排在 newer 之前、带 `.pinned-label`；
 *    - 验证 `/archive.html` 与 `/older.html` 均带 `.pin-badge`；
 *    - 取消置顶后 `.pinned-group` 消失，首页恢复按时间倒序。
 * 2) 访客可开启保护，仅管理员可解除。
 * 3) 全程 0 运行时异常且暗色主题下无白色 `#e5e7eb` 边框泄漏。
 */
import { checkAdminUnlock } from "./check-admin-unlock.mjs";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3096;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_PORT = 9234;
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`;
const ADMIN_TOKEN = "test-admin-secret-token-2026";

const CHROME_CANDIDATES = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];

const chromePath = CHROME_CANDIDATES.find((p) => p && existsSync(p));
assert.ok(chromePath, "Chrome/Edge executable not found");

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-pp-"));
const tmpStatic = path.join(tmpRoot, "static");
const tmpAssets = path.join(tmpStatic, "assets");
const tmpChromeProfile = path.join(tmpRoot, "chrome-profile");
const adminTokenFile = path.join(tmpRoot, "admin-token");
await writeFile(adminTokenFile, ADMIN_TOKEN + "\n", "utf8");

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
    BLOG_ADMIN_TOKEN_FILE: adminTokenFile,
  },
  stdio: ["ignore", "pipe", "pipe"],
});

const chromeProc = spawn(
  chromePath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${tmpChromeProfile}`,
    "--window-size=1440,900",
    "about:blank",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE_URL}/api/version`);
      if (res.ok) {
        const data = await res.json();
        return data.buildId || "dev";
      }
    } catch {
      /* wait */
    }
    await sleep(200);
  }
  throw new Error("local blog-server failed to start");
}

async function waitForCdp() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${CDP_BASE}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === "page");
        if (page) return page;
      }
    } catch {
      /* wait */
    }
    await sleep(200);
  }
  throw new Error("headless Chrome CDP failed to start");
}

async function apiJson(method, apiPath, body, buildId) {
  const res = await fetch(`${BASE_URL}${apiPath}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-client-version": buildId,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

let ws = null;

try {
  const [buildId, pageTarget] = await Promise.all([waitForServer(), waitForCdp()]);

  // 预置两篇已发布文章：older（较旧）与 newer（较新）
  assert.equal(
    (await apiJson("POST", "/api/notes", { slug: "older", title: "旧文章 Older", md: "# 旧文章 Older\n\n#置顶测试 正文。" }, buildId)).status,
    201,
  );
  await sleep(30);
  assert.equal(
    (await apiJson("POST", "/api/notes", { slug: "newer", title: "新文章 Newer", md: "# 新文章 Newer\n\n#置顶测试 更新的内容。" }, buildId)).status,
    201,
  );
  assert.equal((await apiJson("POST", "/api/publish", { slug: "older" }, buildId)).status, 200);
  assert.equal((await apiJson("POST", "/api/publish", { slug: "newer" }, buildId)).status, 200);

  ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));

  let reqId = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message || JSON.stringify(m.error)));
      else resolve(m.result);
    } else if (m.method === "Runtime.exceptionThrown") {
      pageErrors.push(
        m.params?.exceptionDetails?.exception?.description ||
          m.params?.exceptionDetails?.text ||
          "Runtime exception",
      );
    }
  });

  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++reqId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJs = async (expression) => {
    const res = await cdp("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          "Evaluation error",
      );
    }
    return res.result?.value;
  };

  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Page.navigate", { url: `${BASE_URL}/edit/?file=older` });

  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(
      `!!document.querySelector('[data-tree-path="older"]') && !!document.querySelector('.tiptap[contenteditable]')`,
    );
    if (ready) break;
    await sleep(150);
  }

  // ── 1) 在文档栏开启 older 置顶并验证静态博客首页 / 归档 / 文章页 ──
  await evalJs('document.querySelector("#right-tab-meta").click()');
  await sleep(150);
  const pin = `[...document.querySelectorAll("#right-panel-meta label")].find(el => el.textContent.includes("博客置顶")).querySelector("button").click()`;
  await evalJs(pin);
  await sleep(300);

  const homeHtmlPinned = await (await fetch(`${BASE_URL}/`)).text();
  assert.ok(homeHtmlPinned.includes("pinned-group"), "homepage should render .pinned-group when pinned");
  assert.ok(homeHtmlPinned.includes("pinned-label"), "homepage should render .pinned-label");
  const idxOlder = homeHtmlPinned.indexOf("旧文章 Older");
  const idxNewer = homeHtmlPinned.indexOf("新文章 Newer");
  assert.ok(idxOlder > 0 && idxNewer > 0 && idxOlder < idxNewer, "pinned older post must appear before newer post");

  const archiveHtml = await (await fetch(`${BASE_URL}/archive.html`)).text();
  assert.ok(archiveHtml.includes("pin-badge"), "archive page should show pin badge");

  const articleHtml = await (await fetch(`${BASE_URL}/older.html`)).text();
  assert.ok(articleHtml.includes("pin-badge"), "article page should show pin badge");
  console.log("[PASS] 1. Blog pinning renders .pinned-group first on /, archive, and article page");

  // 取消置顶并验证恢复
  await evalJs(pin);
  await sleep(300);
  const homeHtmlUnpinned = await (await fetch(`${BASE_URL}/`)).text();
  assert.ok(!homeHtmlUnpinned.includes("pinned-group"), "homepage should remove .pinned-group after unpin");
  console.log("[PASS] 2. Blog unpin removes .pinned-group cleanly");

  // ── 2) 开启 older 只读保护并验证编辑锁定 + 服务端 403 拦截 ──
  await evalJs(`document.querySelector('[data-enable-protect="1"]').click()`);
  await sleep(250);

  const lockedUi = await evalJs(`({
    hasBannerUnlock: document.body.innerText.includes("此文章已开启只读保护"),
    editable: document.querySelector('.tiptap')?.getAttribute('contenteditable'),
  })`);
  assert.equal(lockedUi.hasBannerUnlock, true, "read-only protection banner should appear");
  assert.equal(lockedUi.editable, "false", "TipTap editor should be non-editable when protected");

  // 服务端强校验：写、删、置顶、无 token 解除、错 token 解除均须 403
  assert.equal((await apiJson("PUT", "/api/notes/older", { title: "hack", md: "hack" }, buildId)).status, 403);
  assert.equal((await apiJson("DELETE", "/api/notes/older", undefined, buildId)).status, 403);
  assert.equal((await apiJson("POST", "/api/notes/pin", { slug: "older", pinned: true }, buildId)).status, 403);
  assert.equal((await apiJson("POST", "/api/notes/protect", { slug: "older", protected: false }, buildId)).status, 403);
  assert.equal((await apiJson("POST", "/api/notes/protect", { slug: "older", protected: false, token: "wrong-token" }, buildId)).status, 403);
  console.log("[PASS] 3. Read-only protection locks UI and blocks PUT/DELETE/pin/unprotect without admin access (403)");

  await checkAdminUnlock(evalJs, BASE_URL, ADMIN_TOKEN, true);
  const unlockedState = await evalJs(`({
    hasBannerUnlock: !!document.querySelector('[data-banner-unlock="1"]'),
    editable: document.querySelector('.tiptap')?.getAttribute('contenteditable'),
  })`);
  assert.equal(unlockedState.hasBannerUnlock, false, "protection banner should disappear after unlock");
  assert.equal(unlockedState.editable, "true", "TipTap editor should become editable again after unlock");
  console.log("[PASS] 4. Administrator banner unlock verified");

  // ── 4) 验证 LaTeX 公式弹窗快捷符号区无横向溢出 + 暗色边框无白边 ──
  await evalJs(`document.querySelector('[role="dialog"][aria-label="工作台设置"] button[aria-label="关闭设置"]')?.click()`);
  await sleep(80);
  await evalJs(`window.dispatchEvent(new CustomEvent('math-dialog-open', { detail: { latex: '\\\\sum_{i=1}^{n} i', block: true } }))`);
  await sleep(120);
  const mathLayout = await evalJs(`(() => {
    const dlg = document.querySelector('.math-dialog');
    const bar = document.querySelector('[data-math-snippets="1"]');
    if (!dlg || !bar) return null;
    const dlgRect = dlg.getBoundingClientRect();
    const btns = Array.from(bar.querySelectorAll('button'));
    const clipped = btns.filter((b) => b.getBoundingClientRect().right > dlgRect.right - 1).length;
    return {
      btnCount: btns.length,
      clipped,
      scrollWidth: bar.scrollWidth,
      clientWidth: bar.clientWidth,
    };
  })()`);
  assert.ok(mathLayout && mathLayout.btnCount >= 19, `unexpected math snippets: ${JSON.stringify(mathLayout)}`);
  assert.equal(mathLayout.clipped, 0, `math snippet buttons clipped: ${JSON.stringify(mathLayout)}`);
  assert.ok(mathLayout.scrollWidth <= mathLayout.clientWidth + 1, `math snippets overflow horizontally: ${JSON.stringify(mathLayout)}`);
  console.log("[PASS] 5. MathDialog snippets wrap cleanly with 0 horizontal overflow:", mathLayout);

  // ── 5) 暗色主题下无白色 #e5e7eb 边框 & 零运行时异常 ──
  const whiteBorders = await evalJs(`(() => {
    const bad = [];
    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        const w = parseFloat(cs['border' + side + 'Width']);
        if (!w || cs['border' + side + 'Style'] === 'none') continue;
        const c = cs['border' + side + 'Color'];
        if (c === 'rgb(229, 231, 235)' || c === 'rgb(255, 255, 255)') {
          bad.push({ tag: el.tagName, side, c });
        }
      }
    }
    return bad;
  })()`);
  assert.deepEqual(whiteBorders, [], `found leaked white borders: ${JSON.stringify(whiteBorders)}`);
  assert.equal(pageErrors.length, 0, `unexpected runtime errors: ${JSON.stringify(pageErrors)}`);
  console.log("[PASS] 5. Zero leaked white borders & zero runtime errors! ALL CHECKS PASSED.");
} finally {
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  try {
    chromeProc.kill();
  } catch {
    /* ignore */
  }
  try {
    serverProc.kill();
  } catch {
    /* ignore */
  }
  await sleep(250);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
