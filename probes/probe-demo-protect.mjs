/**
 * 自清理 CDP 探针：验证 Demo 实例（/demo/edit/，IS_DEMO=true）的只读保护交互与 Prod 保持一致：
 * 1) 开启只读免管理密钥：
 *    - 右侧文档栏不展示 `[data-enable-protect-token="1"]`，`[data-enable-protect="1"]` 直接可点击；
 *    - 左侧文件树右键菜单展示「开启只读保护」，可直接点击开启；
 *    - 开启后编辑器立即切换为只读（contenteditable="false"），出现 `[data-banner-unlock="1"]` 横幅。
 * 2) 解除只读仍需管理密钥（防误触）：
 *    - 输入错误密钥点击解除 → 展示 `[data-unlock-error="1"]`，保持只读；
 *    - 输入正确管理密钥（验证 `BLOG_ADMIN_TOKEN_FILE`）→ 成功解除，恢复可编辑且横幅消失；
 *    - 再次通过右侧文档栏 `[data-enable-protect="1"]` 免密钥开启只读保护成功。
 * 3) 全程 0 运行时异常。
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3097;
const BASE_URL = `http://127.0.0.1:${PORT}/demo`;
const CDP_PORT = 9235;
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`;
const ADMIN_TOKEN = "demo-protect-admin-secret-2026";

const CHROME_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];

const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
assert.ok(chromePath, "Chrome/Edge executable not found");

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-demo-protect-"));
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
    BLOG_BASE: "/demo",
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
  throw new Error("local demo blog-server failed to start");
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

  // 预置一篇 Demo 文档
  assert.equal(
    (
      await apiJson(
        "POST",
        "/api/notes",
        { slug: "demo-doc", title: "演示只读文档", md: "# 演示只读文档\n\n测试正文。" },
        buildId,
      )
    ).status,
    201,
  );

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

  const ev = async (expression) => {
    const res = await cdp("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          "Eval exception",
      );
    }
    return res.result?.value;
  };

  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Page.navigate", { url: `${BASE_URL}/edit/?note=demo-doc` });

  // 等待编辑器与 Demo 横幅渲染完成
  for (let i = 0; i < 40; i++) {
    const ready = await ev(
      `Boolean(document.querySelector('.ProseMirror') && document.querySelector('[data-demo-notice="1"]'))`,
    );
    if (ready) break;
    await sleep(250);
  }

  const initialCheck = await ev(`(() => {
    const hasDemoBanner = Boolean(document.querySelector('[data-demo-notice="1"]'));
    const pmEditable = document.querySelector('.ProseMirror')?.getAttribute('contenteditable');
    // 打开右侧「文档」栏（若未展开先点右上角展开按钮）
    let metaTab = Array.from(document.querySelectorAll('aside.side-right [role="tab"]')).find(
      (b) => b.textContent?.trim() === '文档',
    );
    if (metaTab) metaTab.click();
    return { hasDemoBanner, pmEditable };
  })()`);
  assert.equal(initialCheck.hasDemoBanner, true, "应运行在 Demo 模式下");
  assert.equal(initialCheck.pmEditable, "true", "初始状态下文档应可编辑");
  await sleep(300);

  // 确保右侧栏打开并切到「文档」
  await ev(`(() => {
    const aside = document.querySelector('aside.side-right');
    if (aside && aside.getBoundingClientRect().width < 50) {
      const toggle = Array.from(document.querySelectorAll('header button')).find(
        (b) => (b.getAttribute('title') || b.getAttribute('aria-label') || '').includes('右侧'),
      );
      toggle?.click();
    }
  })()`);
  await sleep(250);
  await ev(`(() => {
    const metaTab = Array.from(document.querySelectorAll('aside.side-right [role="tab"]')).find(
      (b) => b.textContent?.trim() === '文档',
    );
    metaTab?.click();
  })()`);
  await sleep(250);

  // 1) 右侧文档栏不应要求输入 Token，开启保护按钮直接可用
  const drawerBefore = await ev(`(() => {
    const tokenInput = document.querySelector('[data-enable-protect-token="1"]');
    const enableBtn = document.querySelector('[data-enable-protect="1"]');
    return {
      hasEnableTokenInput: Boolean(tokenInput),
      hasEnableBtn: Boolean(enableBtn),
      enableBtnDisabled: enableBtn ? enableBtn.hasAttribute('disabled') : null,
    };
  })()`);
  assert.equal(drawerBefore.hasEnableTokenInput, false, "Demo 右侧栏开启只读不应再显示管理密钥输入框");
  assert.equal(drawerBefore.hasEnableBtn, true, "Demo 右侧栏应展示开启保护按钮");
  assert.equal(drawerBefore.enableBtnDisabled, false, "开启保护按钮应可直接点击，无需输入密钥");

  // 2) 左侧文件树右键菜单展示「开启只读保护」并可直接开启
  const ctxEnableRes = await ev(`(() => {
    const node = document.querySelector('[data-tree-path="demo-doc"]');
    if (!node) return { foundNode: false };
    const rect = node.getBoundingClientRect();
    node.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 20,
        clientY: rect.top + 10,
      }),
    );
    return { foundNode: true };
  })()`);
  assert.equal(ctxEnableRes.foundNode, true, "应在左侧文件树找到演示只读文档");
  await sleep(200);

  const clickedCtxProtect = await ev(`(() => {
    const btn = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
      (b) => b.textContent?.trim() === '开启只读保护',
    );
    if (!btn) return { found: false };
    const disabled = btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true';
    btn.click();
    return { found: true, disabled };
  })()`);
  assert.equal(clickedCtxProtect.found, true, "Demo 侧栏右键菜单应包含「开启只读保护」");
  assert.equal(clickedCtxProtect.disabled, false, "侧栏「开启只读保护」应可点击");
  await sleep(500);

  const afterCtxProtect = await ev(`(() => ({
    pmEditable: document.querySelector('.ProseMirror')?.getAttribute('contenteditable'),
    hasUnlockBanner: Boolean(document.querySelector('[data-banner-unlock="1"]')),
    hasUnlockInput: Boolean(document.querySelector('[data-unlock-token-input="1"]')),
  }))()`);
  assert.equal(afterCtxProtect.pmEditable, "false", "开启保护后编辑器应变为只读");
  assert.equal(afterCtxProtect.hasUnlockBanner, true, "开启保护后应展示只读横幅");
  assert.equal(afterCtxProtect.hasUnlockInput, true, "开启保护后右侧栏应展示管理密钥解除输入框");

  // 3) 输入错误密钥解除失败，保持只读
  await ev(`(() => {
    const input = document.querySelector('[data-unlock-token-input="1"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'wrong-secret');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(100);
  await ev(`document.querySelector('[data-unlock-submit="1"]').click()`);
  await sleep(500);

  const afterWrongUnlock = await ev(`(() => ({
    pmEditable: document.querySelector('.ProseMirror')?.getAttribute('contenteditable'),
    errorText: document.querySelector('[data-unlock-error="1"]')?.textContent?.trim() || '',
  }))()`);
  assert.equal(afterWrongUnlock.pmEditable, "false", "错误密钥不得解除只读保护");
  assert.ok(afterWrongUnlock.errorText.length > 0, "错误密钥应展示错误提示");

  // 4) 输入正确管理密钥解除成功
  await ev(`(() => {
    const input = document.querySelector('[data-unlock-token-input="1"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(ADMIN_TOKEN)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(100);
  await ev(`document.querySelector('[data-unlock-submit="1"]').click()`);
  await sleep(500);

  const afterValidUnlock = await ev(`(() => ({
    pmEditable: document.querySelector('.ProseMirror')?.getAttribute('contenteditable'),
    hasUnlockBanner: Boolean(document.querySelector('[data-banner-unlock="1"]')),
    hasEnableBtn: Boolean(document.querySelector('[data-enable-protect="1"]')),
  }))()`);
  assert.equal(afterValidUnlock.pmEditable, "true", "正确管理密钥应解除只读保护并恢复可编辑");
  assert.equal(afterValidUnlock.hasUnlockBanner, false, "解除保护后只读横幅应消失");
  assert.equal(afterValidUnlock.hasEnableBtn, true, "解除保护后右侧栏应恢复显示开启保护按钮");

  // 5) 通过右侧文档栏按钮直接免密钥再次开启保护
  await ev(`document.querySelector('[data-enable-protect="1"]').click()`);
  await sleep(500);

  const afterDrawerProtect = await ev(`(() => ({
    pmEditable: document.querySelector('.ProseMirror')?.getAttribute('contenteditable'),
    hasUnlockBanner: Boolean(document.querySelector('[data-banner-unlock="1"]')),
  }))()`);
  assert.equal(afterDrawerProtect.pmEditable, "false", "右侧栏点击开启保护后应再次变为只读");
  assert.equal(afterDrawerProtect.hasUnlockBanner, true, "右侧栏开启保护后应再次出现只读横幅");

  assert.deepEqual(pageErrors, [], `页面不应出现运行时异常: ${pageErrors.join("; ")}`);

  console.log("PASS probe-demo-protect", {
    ctxMenuEnableNoToken: true,
    wrongTokenRejected: afterWrongUnlock.errorText,
    validTokenUnlocked: true,
    rightDrawerEnableNoToken: true,
    pageErrors: pageErrors.length,
  });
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
  await sleep(400);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
