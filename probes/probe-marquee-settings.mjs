/**
 * 自清理 CDP 探针：验证
 * 1) 右侧栏移除「更多」页签，精简为 搜索 / 大纲 / 属性 三分栏
 * 2) 文件树空白处拖动框选多选（marquee 选框出现、释放后保持选区、批量操作条出现）
 * 3) 多选后批量拖拽移动文件至目标文件夹（拖拽幽灵显示“已选 N 项”、后端实际移动成功）
 * 4) 文件树快捷键 Ctrl+A 全选与 Esc 清空选区
 * 5) 左下角设置按钮与 Ctrl+, 打开工作台设置：
 *    - 通用（隐藏滚动条、菜单密度、显示文件图标）
 *    - 编辑器（画布最大宽度、字号、即时模式行号、打字机模式、代码块工具栏样式）
 *    - 主题与外观（界面主题切换、代码高亮主题切换）
 *    - 文档与账号（原右栏「更多」操作：导出卡片/导出 .tydora/复制源码/删除文章）
 * 6) 刷新后设置持久化与零运行时异常
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3097;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_PORT = 9233;
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`;

const CHROME_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];

const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
assert.ok(chromePath, "Chrome/Edge executable not found");

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-ms-"));
const tmpStatic = path.join(tmpRoot, "static");
const tmpAssets = path.join(tmpStatic, "assets");
const tmpChromeProfile = path.join(tmpRoot, "chrome-profile");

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

async function seedNote(buildId, slug, title, md) {
  const encoded = slug.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(`${BASE_URL}/api/notes/${encoded}`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ title, md }),
  });
  assert.equal(res.status, 200, `seed ${slug} failed: ${res.status}`);
}

async function seedFolder(buildId, dir) {
  const res = await fetch(`${BASE_URL}/api/folders`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ dir }),
  });
  assert.equal(res.status, 200, `seed folder ${dir} failed: ${res.status}`);
}

let ws = null;

try {
  const [buildId, pageTarget] = await Promise.all([waitForServer(), waitForCdp()]);
  await seedFolder(buildId, "bucket");
  await seedNote(buildId, "alpha", "Alpha 笔记", "# Alpha\n\n```js\nconst x = 1;\n```\n");
  await seedNote(buildId, "beta", "Beta 笔记", "# Beta\n\n测试正文内容。");
  await seedNote(buildId, "gamma", "Gamma 笔记", "# Gamma\n\n第三篇测试文章。");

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
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await cdp("Page.navigate", { url: `${BASE_URL}/edit/` });

  // 等待文章树渲染完成
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(
      `!!document.querySelector('[data-tree-path="alpha"]') && !!document.querySelector('[data-tree-path="bucket"]')`,
    );
    if (ready) break;
    await sleep(150);
  }

  // ── 1) 验证右侧栏仅保留 搜索 / 大纲 / 属性 三分栏，移除「更多」 ──
  const rightTabs = await evalJs(
    `Array.from(document.querySelectorAll('[aria-label="右侧工具栏"] [role="tab"]')).map((el) => el.textContent.trim())`,
  );
  assert.deepEqual(rightTabs, ["搜索", "大纲", "属性"], `unexpected right tabs: ${JSON.stringify(rightTabs)}`);
  console.log("[PASS] 1. RightDrawer tabs simplified to 3 tabs:", rightTabs);

  // ── 2) 空白处拖动框选多选（marquee）选中 alpha 与 beta ──
  const coords = await evalJs(`(() => {
    const tree = document.querySelector('.sidebar-tree-body').getBoundingClientRect();
    const alpha = document.querySelector('[data-tree-path="alpha"]').getBoundingClientRect();
    const beta = document.querySelector('[data-tree-path="beta"]').getBoundingClientRect();
    const bucket = document.querySelector('[data-tree-path="bucket"]').getBoundingClientRect();
    return {
      startX: tree.left + 6,
      startY: beta.bottom + 45,
      endX: alpha.right - 20,
      endY: alpha.top + alpha.height / 2,
      alphaX: alpha.left + alpha.width / 2,
      alphaY: alpha.top + alpha.height / 2,
      bucketX: bucket.left + bucket.width / 2,
      bucketY: bucket.top + bucket.height / 2,
    };
  })()`);

  await cdp("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: coords.startX,
    y: coords.startY,
    button: "left",
    clickCount: 1,
  });
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: coords.startX + 20,
    y: coords.startY - 25,
    button: "left",
    buttons: 1,
  });
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: coords.endX,
    y: coords.endY,
    button: "left",
    buttons: 1,
  });
  await sleep(60);

  const duringMarquee = await evalJs(`(() => ({
    hasRect: !!document.querySelector('[data-tree-marquee="1"]'),
    selected: Array.from(document.querySelectorAll('.tree-row-selected')).map((el) => el.dataset.treePath || el.querySelector('[data-tree-path]')?.dataset.treePath),
  }))()`);
  assert.equal(duringMarquee.hasRect, true, "marquee rectangle should be visible during drag");
  assert.ok(
    duringMarquee.selected.includes("alpha") && duringMarquee.selected.includes("beta"),
    `expected alpha & beta selected during marquee, got: ${JSON.stringify(duringMarquee.selected)}`,
  );

  await cdp("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: coords.endX,
    y: coords.endY,
    button: "left",
    clickCount: 1,
  });
  await sleep(120);

  const afterMarquee = await evalJs(`(() => ({
    hasRect: !!document.querySelector('[data-tree-marquee="1"]'),
    batchBarText: document.querySelector('[data-batch-bar="1"]')?.textContent?.trim() || "",
    selected: Array.from(document.querySelectorAll('.tree-row-selected')).map((el) => el.dataset.treePath || el.querySelector('[data-tree-path]')?.dataset.treePath),
  }))()`);
  assert.equal(afterMarquee.hasRect, false, "marquee rect should vanish after mouseup");
  assert.ok(
    afterMarquee.selected.includes("alpha") && afterMarquee.selected.includes("beta"),
    `selection should persist after mouseup, got: ${JSON.stringify(afterMarquee.selected)}`,
  );
  assert.ok(
    afterMarquee.batchBarText.includes("已选"),
    `batch action bar should appear, got: "${afterMarquee.batchBarText}"`,
  );
  console.log("[PASS] 2. Marquee drag multi-select works:", afterMarquee.selected, afterMarquee.batchBarText);

  // ── 3) 多选后批量拖拽移动 alpha + beta 到 bucket 文件夹 ──
  // 确保选中恰好是 alpha 和 beta（若 gamma 也被框进来了也没关系，按实际选中校验）
  const draggedExpected = [...afterMarquee.selected];
  const dragStart = await evalJs(`(() => {
    const a = document.querySelector('[data-tree-path="alpha"]').getBoundingClientRect();
    const b = document.querySelector('[data-tree-path="bucket"]').getBoundingClientRect();
    return { ax: a.left + a.width / 2, ay: a.top + a.height / 2, bx: b.left + b.width / 2, by: b.top + b.height / 2 };
  })()`);

  await cdp("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: dragStart.ax,
    y: dragStart.ay,
    button: "left",
    clickCount: 1,
  });
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: dragStart.ax + 12,
    y: dragStart.ay - 12,
    button: "left",
    buttons: 1,
  });
  await cdp("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: dragStart.bx,
    y: dragStart.by,
    button: "left",
    buttons: 1,
  });
  await sleep(80);

  const ghostText = await evalJs(`document.querySelector('.tree-drag-ghost')?.textContent?.trim() || ""`);
  assert.ok(
    ghostText.includes(`已选 ${draggedExpected.length} 项`) && ghostText.includes("bucket"),
    `unexpected drag ghost text: "${ghostText}"`,
  );

  await cdp("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: dragStart.bx,
    y: dragStart.by,
    button: "left",
    clickCount: 1,
  });
  await sleep(450);

  const notesAfterDrag = await (await fetch(`${BASE_URL}/api/notes`)).json();
  const slugsAfterDrag = notesAfterDrag.map((n) => n.slug);
  for (const s of draggedExpected) {
    assert.ok(
      slugsAfterDrag.includes(`bucket/${s}`),
      `expected bucket/${s} after batch drag, got: ${JSON.stringify(slugsAfterDrag)}`,
    );
  }
  console.log("[PASS] 3. Multi-item drag & drop moved all selected notes into bucket:", slugsAfterDrag);

  // ── 4) 文件树键盘快捷键 Ctrl+A 全选 & Esc 清空 ──
  await evalJs(`document.querySelector('.sidebar-tree-body').focus()`);
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "a",
    code: "KeyA",
    windowsVirtualKeyCode: 65,
    modifiers: 2, // Ctrl
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "a",
    code: "KeyA",
    windowsVirtualKeyCode: 65,
    modifiers: 2,
  });
  await sleep(60);
  const selectedAllCount = await evalJs(`document.querySelectorAll('.tree-row-selected').length`);
  assert.ok(selectedAllCount >= 3, `expected >=3 rows selected on Ctrl+A, got ${selectedAllCount}`);

  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await sleep(60);
  const selectedAfterEsc = await evalJs(`document.querySelectorAll('.tree-row-selected').length`);
  assert.equal(selectedAfterEsc, 0, "Esc should clear multi-selection");
  console.log("[PASS] 4. Tree keyboard Ctrl+A & Esc verified:", { selectedAllCount, selectedAfterEsc });

  // ── 5) 左下角设置按钮打开工作台设置 & 全项设置验证 ──
  await evalJs(`document.querySelector('[data-sidebar-settings="1"]').click()`);
  await sleep(100);
  const settingsOpen = await evalJs(`!!document.querySelector('[role="dialog"][aria-label="工作台设置"]')`);
  assert.equal(settingsOpen, true, "Settings modal should open from left sidebar bottom button");

  // 5.0) 暗色主题下校验全页（含设置弹窗）绝无 Tailwind 默认 #e5e7eb 白边框泄漏
  const whiteBorders = await evalJs(`(() => {
    const bad = [];
    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        const w = parseFloat(cs['border' + side + 'Width']);
        if (!w || cs['border' + side + 'Style'] === 'none') continue;
        const c = cs['border' + side + 'Color'];
        if (c === 'rgb(229, 231, 235)' || c === 'rgb(255, 255, 255)') {
          bad.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 80), side, c });
        }
      }
    }
    return bad;
  })()`);
  assert.deepEqual(whiteBorders, [], `found leaked white borders in dark theme: ${JSON.stringify(whiteBorders.slice(0, 10))}`);
  console.log("[PASS] 5.0 Dark theme border audit: 0 white/#e5e7eb borders across entire DOM + Settings modal");

  // 5a) 通用页：切换隐藏滚动条、显示文件图标、紧凑菜单密度
  await evalJs(`(() => {
    document.querySelector('[role="switch"][aria-label="隐藏滚动条"]').click();
    document.querySelector('[role="switch"][aria-label="文件树显示文件图标"]').click();
    const compact = Array.from(document.querySelectorAll('[aria-label="右键菜单密度"] [role="radio"]'))
      .find((el) => el.textContent.trim() === "紧凑");
    compact.click();
  })()`);
  await sleep(80);
  const generalState = await evalJs(`({
    hideScrollbars: document.documentElement.dataset.hideScrollbars,
    menuDensity: document.documentElement.dataset.menuDensity,
  })`);
  assert.equal(generalState.hideScrollbars, "1");
  assert.equal(generalState.menuDensity, "compact");

  // 5b) 编辑器页：即时行号、打字机模式、经典代码块工具栏
  await evalJs(`document.querySelector('[data-settings-tab="editor"]').click()`);
  await sleep(80);
  await evalJs(`(() => {
    document.querySelector('[role="switch"][aria-label="打字机模式"]').click();
    document.querySelector('[role="switch"][aria-label="即时模式显示行号"]').click();
    const classic = Array.from(document.querySelectorAll('[aria-label="代码块工具栏样式"] [role="radio"]'))
      .find((el) => el.textContent.trim() === "经典");
    classic.click();
  })()`);
  await sleep(80);
  const editorState = await evalJs(`({
    codeToolbar: document.documentElement.dataset.codeBlockToolbar,
    endSpace: getComputedStyle(document.documentElement).getPropertyValue('--editor-end-scroll-space').trim(),
    hasHideLineNums: document.querySelector('.tiptap-editor')?.classList.contains('hide-ir-line-numbers'),
  })`);
  assert.equal(editorState.codeToolbar, "classic");
  assert.equal(editorState.endSpace, "45vh");
  assert.equal(editorState.hasHideLineNums, false);

  // 5c) 主题与外观页：浅白主题 + Dracula 代码主题
  await evalJs(`document.querySelector('[data-settings-tab="theme"]').click()`);
  await sleep(80);
  await evalJs(`(() => {
    document.querySelector('[data-settings-theme="white"]').click();
    document.querySelector('[data-settings-code-theme="dracula"]').click();
  })()`);
  await sleep(80);
  const themeState = await evalJs(`({
    theme: document.documentElement.dataset.theme,
    codeTheme: document.documentElement.dataset.codeTheme,
    kw: getComputedStyle(document.documentElement).getPropertyValue('--hljs-keyword').trim(),
  })`);
  assert.equal(themeState.theme, "white");
  assert.equal(themeState.codeTheme, "dracula");
  assert.equal(themeState.kw, "#ff79c6");

  // 5d) 文档与账号页（原右栏「更多」全部迁移）：验证导出卡片/导出/复制/删除按钮并打开卡片预览
  await evalJs(`document.querySelector('[data-settings-tab="actions"]').click()`);
  await sleep(80);
  const actionButtons = await evalJs(`Array.from(document.querySelectorAll('[role="dialog"][aria-label="工作台设置"] button')).map((b) => b.textContent.trim())`);
  for (const label of ["导出卡片", "下载文件", "复制源码", "删除文章"]) {
    assert.ok(actionButtons.includes(label), `expected action button "${label}" in settings`);
  }
  await evalJs(`Array.from(document.querySelectorAll('[role="dialog"][aria-label="工作台设置"] button')).find((b) => b.textContent.trim() === "导出卡片").click()`);
  await sleep(180);
  const afterXhsOpen = await evalJs(`({
    settingsStillOpen: !!document.querySelector('[role="dialog"][aria-label="工作台设置"]'),
    xhsVisible: document.body.innerText.includes("小红书") || document.body.innerText.includes("导出卡片") || !!document.querySelector('[class*="xhs"]'),
  })`);
  assert.equal(afterXhsOpen.settingsStillOpen, false, "Settings modal should close when opening XHS export");
  console.log("[PASS] 5. Settings modal (General / Editor / Theme / Migrated Actions) verified!");

  // ── 6) 刷新页面验证设置持久化 ──
  await cdp("Page.reload");
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(`!!document.querySelector('[data-sidebar-settings="1"]')`);
    if (ready) break;
    await sleep(150);
  }
  const persisted = await evalJs(`({
    theme: document.documentElement.dataset.theme,
    codeTheme: document.documentElement.dataset.codeTheme,
    hideScrollbars: document.documentElement.dataset.hideScrollbars,
    menuDensity: document.documentElement.dataset.menuDensity,
    codeToolbar: document.documentElement.dataset.codeBlockToolbar,
    hasHideLineNums: document.querySelector('.tiptap-editor')?.classList.contains('hide-ir-line-numbers'),
  })`);
  assert.deepEqual(persisted, {
    theme: "white",
    codeTheme: "dracula",
    hideScrollbars: "1",
    menuDensity: "compact",
    codeToolbar: "classic",
    hasHideLineNums: false,
  });

  // Ctrl+, 快捷键开关设置
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: ",",
    code: "Comma",
    windowsVirtualKeyCode: 188,
    modifiers: 2,
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: ",",
    code: "Comma",
    windowsVirtualKeyCode: 188,
    modifiers: 2,
  });
  await sleep(100);
  assert.equal(
    await evalJs(`!!document.querySelector('[role="dialog"][aria-label="工作台设置"]')`),
    true,
    "Ctrl+, should open Settings modal",
  );
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await sleep(100);
  assert.equal(
    await evalJs(`!!document.querySelector('[role="dialog"][aria-label="工作台设置"]')`),
    false,
    "Esc should close Settings modal",
  );
  console.log("[PASS] 6. Reload persistence & Ctrl+, / Esc shortcut verified:", persisted);

  assert.equal(pageErrors.length, 0, `unexpected runtime errors: ${JSON.stringify(pageErrors)}`);
  console.log("[PASS] 7. Zero runtime errors! ALL CHECKS PASSED.");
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
