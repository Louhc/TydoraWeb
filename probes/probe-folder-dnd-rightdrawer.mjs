/**
 * 自清理 CDP 探针：验证
 * 1) 创建空文件夹与子文件夹 + 刷新持久化 + 删除空文件夹
 * 2) 鼠标拖拽文件入文件夹 / 拖回根目录（含拖拽幽灵与目标高亮）
 * 3) 顶栏移除主题与更多菜单，右侧栏四分栏新布局（无溢出）+ 主题切换 + 更多操作
 * 4) 全局搜索（Ctrl+Shift+F、T1 繁简/异体字折叠 冷凍=冷冻、Ruby 读音命中、#标签 关键字、点击跳转高亮与清空撤销）
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3098;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_BASE = "http://127.0.0.1:9222";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-fdr-"));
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
  stdio: ["ignore", "pipe", "pipe"],
});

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
      // wait
    }
    await sleep(200);
  }
  throw new Error("local blog-server failed to start");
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

let targetId = null;
let ws = null;

try {
  const buildId = await waitForServer();
  await seedNote("".length ? buildId : buildId, "welcome", "欢迎", "# 欢迎\n\n首页正文内容");
  await seedNote(
    buildId,
    "tech/variant",
    "字形与注音",
    "# 字形与注音\n\n这是一段包含冷凍食品的段落。\n\n支持 {{Ruby|漢字|かんじ}} 读音搜索。\n\n#前端 React 架构笔记",
  );
  await seedNote(
    buildId,
    "tech/other",
    "后端笔记",
    "# 后端笔记\n\n#后端 这里也提到了 React 但标签不同。",
  );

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
      pageErrors.push(m.params?.exceptionDetails?.text || "Runtime exception");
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

  const waitFor = async (predicateExpr, desc, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await ev(predicateExpr);
      if (val) return val;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for: ${desc}`);
  };

  const rightClick = async (selector) => {
    const ok = await ev(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, button: 2,
        clientX: Math.round(r.left + Math.min(20, r.width / 2)),
        clientY: Math.round(r.top + r.height / 2),
      }));
      return true;
    })()`);
    assert.equal(ok, true, `rightClick failed: ${selector}`);
    await waitFor(`Boolean(document.querySelector(".tree-context-menu"))`, "context menu open");
  };

  const clickMenuItem = async (prefix) => {
    const label = await ev(`(() => {
      const hit = [...document.querySelectorAll(".tree-context-menu-item")].find(e => e.textContent?.trim().startsWith(${JSON.stringify(prefix)}));
      if (!hit) return null;
      hit.click();
      return hit.textContent?.trim();
    })()`);
    assert.ok(label, `menu item "${prefix}" not found`);
  };

  await send("Page.enable");
  await send("Runtime.enable");

  const openEditor = async () => {
    await send("Page.navigate", { url: `${BASE_URL}/edit/?cb=${Date.now()}` });
    await waitFor(`Boolean(document.querySelector('[data-tree-path="welcome"]'))`, "tree ready");
  };

  await openEditor();
  await ev(`localStorage.clear()`);
  await openEditor();

  // 1. 工具栏新建空文件夹 + 内联重命名为 inbox + 刷新持久化
  await ev(`document.querySelector('button[aria-label="新建文件夹"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('.tree-name-input'))`, "new folder inline input");
  await ev(`(() => {
    const inp = document.querySelector('.tree-name-input');
    inp.value = 'inbox';
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="inbox"][data-is-dir="1"]'))`, "inbox created");
  await openEditor();
  const persisted = await ev(`Boolean(document.querySelector('[data-tree-path="inbox"][data-is-dir="1"]'))`);
  assert.equal(persisted, true, "empty folder inbox should persist across reload");
  console.log("[PASS] 1. Create empty folder via toolbar, rename inline, and persist across reload");

  // 2. 文件夹右键新建子文件夹 inbox/sub + 删除空文件夹
  await rightClick('[data-tree-path="inbox"]');
  await clickMenuItem("在此新建子文件夹");
  await waitFor(`Boolean(document.querySelector('.tree-name-input'))`, "subfolder inline input");
  await ev(`(() => {
    const inp = document.querySelector('.tree-name-input');
    inp.value = 'sub';
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="inbox/sub"][data-is-dir="1"]'))`, "inbox/sub created");
  await rightClick('[data-tree-path="inbox/sub"]');
  await clickMenuItem("删除空文件夹");
  await waitFor(`Boolean([...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "删除"))`, "confirm delete empty folder");
  await ev(`[...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "删除")?.click()`);
  await waitFor(`!document.querySelector('[data-tree-path="inbox/sub"]')`, "inbox/sub deleted");
  console.log("[PASS] 2. Create subfolder and delete empty folder via context menu");

  // 3. 鼠标拖拽 welcome 进入 inbox 文件夹
  const dragFeedback = await ev(`(() => {
    const src = document.querySelector('[data-tree-path="welcome"]');
    const dst = document.querySelector('[data-tree-path="inbox"]');
    const sr = src.getBoundingClientRect();
    const dr = dst.getBoundingClientRect();
    src.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: sr.left + 20, clientY: sr.top + sr.height / 2 }));
    window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: dr.left + 20, clientY: dr.top + dr.height / 2 }));
    return true;
  })()`);
  assert.equal(dragFeedback, true);
  await waitFor(`Boolean(document.querySelector('.tree-drag-ghost')) && Boolean(document.querySelector('.drag-over-branch'))`, "drag ghost & folder highlight");
  await ev(`window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="inbox/welcome"]')) && !document.querySelector('[data-tree-path="welcome"]')`, "welcome moved into inbox");
  console.log("[PASS] 3. Drag file into folder moves note with visual ghost & highlight");

  // 4. 鼠标拖拽 inbox/welcome 回到根目录空白区
  await ev(`(() => {
    const src = document.querySelector('[data-tree-path="inbox/welcome"]');
    const tree = document.querySelector('.sidebar-tree-body');
    const sr = src.getBoundingClientRect();
    const tr = tree.getBoundingClientRect();
    src.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: sr.left + 20, clientY: sr.top + sr.height / 2 }));
    window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: tr.left + 40, clientY: tr.bottom - 16 }));
  })()`);
  await waitFor(`Boolean(document.querySelector('.sidebar-tree-body.drag-over-root'))`, "drag over root highlight");
  await ev(`window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="welcome"]')) && !document.querySelector('[data-tree-path="inbox/welcome"]')`, "welcome moved back to root");
  console.log("[PASS] 4. Drag nested file back to root blank area");

  // 5. 验证顶栏已移除「切换主题」与「更多操作」
  const headerClean = await ev(`(() => {
    const header = document.querySelector('header');
    const btns = [...header.querySelectorAll('button')];
    return !btns.some(b => b.title?.includes('切换主题') || b.title?.includes('更多操作') || b.getAttribute('aria-label') === '切换主题');
  })()`);
  assert.equal(headerClean, true, "HeaderBar should no longer have theme or more buttons");
  console.log("[PASS] 5. HeaderBar no longer contains theme or more dropdown buttons");

  // 6. 打开右侧栏，验证四分栏无溢出 + 主题切换 + 更多操作
  await ev(`document.querySelector('button[aria-label="切换右侧栏"]')?.click()`);
  await waitFor(`document.querySelectorAll('.side-right [role="tab"]').length === 4`, "4 tabs in RightDrawer");
  await sleep(250);
  const tabLayoutOk = await ev(`(() => {
    const list = document.querySelector('.side-right [role="tablist"]');
    const tabs = [...list.querySelectorAll('[role="tab"]')].map(t => t.textContent.trim());
    return { tabs, noOverflow: list.scrollWidth <= list.clientWidth + 1 };
  })()`);
  assert.deepEqual(tabLayoutOk.tabs, ["搜索", "大纲", "属性", "更多"]);
  assert.equal(tabLayoutOk.noOverflow, true, "RightDrawer tablist should not overflow");
  console.log("[PASS] 6. RightDrawer 4-tab layout renders cleanly without overflow");

  // 切换到「更多」Tab 测试主题切换与文档操作
  await ev(`[...document.querySelectorAll('.side-right [role="tab"]')].find(t => t.textContent.trim() === '更多')?.click()`);
  await waitFor(`document.querySelectorAll('.side-right [role="radio"]').length === 3`, "theme cards rendered");
  const hasMoreActions = await ev(`(() => {
    const txt = document.querySelector('.side-right').textContent;
    return txt.includes('小红书卡片') && txt.includes('导出 .tydora') && txt.includes('复制源码') && txt.includes('删除文章');
  })()`);
  assert.equal(hasMoreActions, true, "More actions should live in RightDrawer");
  await ev(`[...document.querySelectorAll('.side-right [role="radio"]')].find(r => r.textContent.includes('浅白'))?.click()`);
  await waitFor(`document.documentElement.dataset.theme === "white"`, "switched to white theme");
  // 测试底部快捷色点切回黑黄
  await ev(`document.querySelector('.side-right button[aria-label="切换为黑黄主题"]')?.click()`);
  await waitFor(`document.documentElement.dataset.theme === "black-yellow"`, "switched back to black-yellow theme");
  console.log("[PASS] 7. Theme switcher (cards + footer swatches) and More actions work inside RightDrawer");

  // 7. 全局搜索：Ctrl+Shift+F 唤起 + T1 繁简折叠 + Ruby 读音 + #标签 关键字 + 跳转高亮 + 清空
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', ctrlKey: true, shiftKey: true, bubbles: true }))`);
  await waitFor(`document.activeElement?.getAttribute('aria-label') === '全局搜索'`, "Ctrl+Shift+F focuses global search");

  const setSearch = async (val) => {
    await ev(`(() => {
      const inp = document.querySelector('input[aria-label="全局搜索"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, ${JSON.stringify(val)});
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  };

  // 7a. 繁简/异体字折叠：搜「冷冻」命中「冷凍」
  await setSearch("冷冻");
  await waitFor(`document.querySelector('.side-right mark.search-result-mark')?.textContent === '冷凍'`, "variant fold highlight 冷凍");
  console.log("[PASS] 8. Global search T1 variant fold matches 冷凍 for query 冷冻 with <mark>");

  // 7b. Ruby 注音读音匹配：搜「かんじ」命中「字形与注音」
  await setSearch("かんじ");
  await waitFor(`document.querySelector('.side-right')?.textContent?.includes('字形与注音') && document.querySelector('.side-right')?.textContent?.includes('命中 1 篇')`, "ruby rt match");
  console.log("[PASS] 9. Global search matches {{Ruby|漢字|かんじ}} by reading");

  // 7c. #标签 关键字 范围筛选：搜「#前端 React」仅命中「字形与注音」，不命中「后端笔记」
  await setSearch("#前端 React");
  await waitFor(`(() => {
    const txt = document.querySelector('.side-right')?.textContent || '';
    return txt.includes('命中 1 篇') && txt.includes('字形与注音') && !txt.includes('后端笔记');
  })()`, "tag scoped search");
  console.log("[PASS] 10. Global search #tag + keyword scopes results accurately");

  // 7d. 点击搜索结果打开文章并在编辑器正文高亮，点击清空按钮撤销高亮
  await ev(`[...document.querySelectorAll('.side-right button')].find(b => b.textContent.includes('React 架构笔记'))?.click()`);
  await waitFor(`Boolean(document.querySelector('.ProseMirror .search-highlight'))`, "editor search highlight applied");
  await ev(`document.querySelector('.side-right button[aria-label="清空搜索"]')?.click()`);
  await waitFor(`!document.querySelector('.ProseMirror .search-highlight')`, "editor search highlight cleared");
  console.log("[PASS] 11. Clicking search result highlights in editor; clearing removes highlight");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  console.log("\nALL 11 FOLDER / DND / RIGHT-DRAWER / GLOBAL-SEARCH CHECKS PASSED!");
} finally {
  if (ws) {
    try { ws.close(); } catch { /* ignore */ }
  }
  if (targetId) {
    await fetch(`${CDP_BASE}/json/close/${targetId}`).catch(() => {});
  }
  serverProc.kill();
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
