/**
 * 自清理 CDP 探针：验证文件树折叠（目录全部折叠/展开 + `...` 折叠组）与右键菜单全部操作。
 * 自动在临时目录启动隔离的本地 blog-server 实例，执行真实浏览器交互断言，完成后彻底清理。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3099;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_BASE = "http://127.0.0.1:9222";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-tree-"));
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
  await seedNote(buildId, "welcome", "欢迎", "# 欢迎\n\n测试首页");
  await seedNote(buildId, "guide/intro", "入门指南", "# 入门指南\n\n内容 A");
  await seedNote(buildId, "guide/tips", "实用技巧", "# 实用技巧\n\n内容 B");
  await seedNote(buildId, "notes/alpha", "阿尔法", "# 阿尔法");
  await seedNote(buildId, "notes/beta", "贝塔", "# 贝塔");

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
    assert.equal(ok, true, `rightClick failed to find ${selector}`);
    await waitFor(`Boolean(document.querySelector(".tree-context-menu"))`, "context menu open");
  };

  const clickMenuItem = async (labelPrefix) => {
    const clicked = await ev(`(() => {
      const items = [...document.querySelectorAll(".tree-context-menu-item")];
      const hit = items.find((el) => el.textContent?.trim().startsWith(${JSON.stringify(labelPrefix)}));
      if (!hit) return null;
      hit.click();
      return hit.textContent?.trim();
    })()`);
    assert.ok(clicked, `menu item starting with "${labelPrefix}" not found`);
    return clicked;
  };

  await send("Page.enable");
  await send("Runtime.enable");

  const openEditor = async () => {
    await send("Page.navigate", { url: `${BASE_URL}/edit/?cb=${Date.now()}` });
    await waitFor(`Boolean(document.querySelector('[data-tree-path="welcome"]')) || Boolean(document.querySelector('[data-folded-toggle="1"]'))`, "tree loaded");
  };

  await openEditor();
  // 清空旧测试状态
  await ev(`localStorage.removeItem("tydora-expanded"); localStorage.removeItem("tydora-folded-paths"); localStorage.removeItem("tydora-starred-paths");`);
  await openEditor();

  // 1. 展开全部 / 折叠全部
  await ev(`document.querySelector('button[aria-label="展开全部"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="guide/intro"]')) && Boolean(document.querySelector('[data-tree-path="notes/alpha"]'))`, "expand all");
  console.log("[PASS] 1. Expand all reveals nested notes");

  await ev(`document.querySelector('button[aria-label="折叠全部"]')?.click()`);
  await waitFor(`!document.querySelector('[data-tree-path="guide/intro"]') && !document.querySelector('[data-tree-path="notes/alpha"]')`, "collapse all");
  console.log("[PASS] 2. Collapse all hides nested notes");

  // 2. 根级折叠（`...` 占位行）+ 持久化 + 展开 + 取消折叠
  await rightClick('[data-tree-path="welcome"]');
  const fileMenuLabels = await ev(`[...document.querySelectorAll(".tree-context-menu-item")].map(e => e.textContent.trim())`);
  assert.ok(fileMenuLabels.some((l) => l.startsWith("折叠")), `expected 折叠 in ${JSON.stringify(fileMenuLabels)}`);
  assert.ok(fileMenuLabels.some((l) => l.startsWith("重命名")), `expected 重命名 in ${JSON.stringify(fileMenuLabels)}`);
  await clickMenuItem("折叠");

  await waitFor(`!document.querySelector('[data-tree-path="welcome"]') && document.querySelector('[data-folded-toggle="1"][data-folded-dir=""]')?.textContent?.includes("1")`, "root folded row visible");
  console.log("[PASS] 3. Fold note collapses it into root '...' row with count 1");

  // 刷新后验证持久化
  await openEditor();
  const stillFolded = await ev(`!document.querySelector('[data-tree-path="welcome"]') && Boolean(document.querySelector('[data-folded-toggle="1"][data-folded-dir=""]'))`);
  assert.equal(stillFolded, true, "folded state did not persist across reload");
  console.log("[PASS] 4. Folded state persists across page reload");

  // 点击 `...` 展开折叠组，并右键取消折叠
  await ev(`document.querySelector('[data-folded-toggle="1"][data-folded-dir=""]')?.click()`);
  await waitFor(`Boolean(document.querySelector('.tree-folded-group [data-tree-path="welcome"]'))`, "folded group expanded");
  await rightClick('.tree-folded-group [data-tree-path="welcome"]');
  await clickMenuItem("取消折叠");
  await waitFor(`Boolean(document.querySelector('[data-tree-path="welcome"]')) && !document.querySelector('[data-folded-toggle="1"][data-folded-dir=""]')`, "unfolded welcome");
  console.log("[PASS] 5. Expand folded group and unfold note restores it");

  // 3. 子目录内折叠 + `...` 行右键「全部取消折叠」
  await ev(`document.querySelector('[data-tree-path="guide"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="guide/tips"]'))`, "guide expanded");
  await rightClick('[data-tree-path="guide/tips"]');
  await clickMenuItem("折叠");
  await waitFor(`!document.querySelector('[data-tree-path="guide/tips"]') && Boolean(document.querySelector('[data-folded-toggle="1"][data-folded-dir="guide"]'))`, "folder folded row");
  await rightClick('[data-folded-toggle="1"][data-folded-dir="guide"]');
  await clickMenuItem("全部取消折叠");
  await waitFor(`Boolean(document.querySelector('[data-tree-path="guide/tips"]')) && !document.querySelector('[data-folded-toggle="1"][data-folded-dir="guide"]')`, "unfold all in folder");
  console.log("[PASS] 6. Subfolder folding & folded-row context menu unfold-all work");

  // 4. 标星 / 取消标星
  await rightClick('[data-tree-path="notes"]');
  await clickMenuItem("标星");
  await waitFor(`Boolean(document.querySelector('[data-tree-path="notes"]')?.closest('.starred'))`, "notes starred");
  await rightClick('[data-tree-path="notes"]');
  await clickMenuItem("取消标星");
  await waitFor(`!document.querySelector('[data-tree-path="notes"]')?.closest('.starred')`, "notes unstarred");
  console.log("[PASS] 7. Star and unstar folder via context menu");

  // 5. 内联重命名（文章 + 文件夹）
  await rightClick('[data-tree-path="welcome"]');
  await clickMenuItem("重命名");
  await waitFor(`Boolean(document.querySelector('.tree-name-input'))`, "rename input shown");
  await ev(`(() => {
    const inp = document.querySelector('.tree-name-input');
    inp.value = '欢迎首页';
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="欢迎首页"]'))`, "note renamed");
  console.log("[PASS] 8. Inline rename note updates slug & tree");

  await rightClick('[data-tree-path="notes"]');
  await clickMenuItem("重命名");
  await waitFor(`Boolean(document.querySelector('.tree-name-input'))`, "folder rename input");
  await ev(`(() => {
    const inp = document.querySelector('.tree-name-input');
    inp.value = 'archive';
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="archive"]')) && !document.querySelector('[data-tree-path="notes"]')`, "folder renamed");
  console.log("[PASS] 9. Inline rename folder moves all notes cleanly");

  // 6. 创建副本
  await rightClick('[data-tree-path="欢迎首页"]');
  await clickMenuItem("创建副本");
  await waitFor(`Boolean(document.querySelector('[data-tree-path="欢迎首页 副本"]'))`, "duplicate created");
  console.log("[PASS] 10. Duplicate note creates copy in tree");

  // 7. 移动到文件夹
  await rightClick('[data-tree-path="欢迎首页 副本"]');
  await clickMenuItem("移动到...");
  await waitFor(`Boolean(document.querySelector('[role="dialog"][aria-label="移动到文件夹"]'))`, "folder picker modal");
  await ev(`(() => {
    const btns = [...document.querySelectorAll('[role="dialog"] button')];
    btns.find(b => b.textContent?.trim() === 'guide')?.click();
  })()`);
  await sleep(100);
  await ev(`(() => {
    const btns = [...document.querySelectorAll('[role="dialog"] button')];
    btns.find(b => b.textContent?.trim() === '确认移动')?.click();
  })()`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="guide/欢迎首页 副本"]'))`, "moved to guide");
  console.log("[PASS] 11. Move note to folder via FolderPickerModal");

  // 8. 发布 / 取消发布
  await rightClick('[data-tree-path="guide/intro"]');
  await clickMenuItem("发布到博客");
  await waitFor(`document.querySelector('[data-tree-path="guide/intro"] span[title="已发布"]') !== null`, "note published");
  await rightClick('[data-tree-path="guide/intro"]');
  await clickMenuItem("取消发布");
  await waitFor(`document.querySelector('[data-tree-path="guide/intro"] span[title="草稿"]') !== null`, "note unpublished");
  console.log("[PASS] 12. Publish & unpublish note from context menu");

  // 9. 空白区右键菜单
  await ev(`(() => {
    const el = document.querySelector(".sidebar-tree-body");
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2,
      clientX: Math.round(r.left + 40),
      clientY: Math.round(r.bottom - 12),
    }));
  })()`);
  await waitFor(`Boolean(document.querySelector(".tree-context-menu"))`, "blank context menu");
  const blankLabels = await ev(`[...document.querySelectorAll(".tree-context-menu-item")].map(e => e.textContent.trim())`);
  assert.ok(blankLabels.includes("新建文章"), `expected 新建文章 in ${JSON.stringify(blankLabels)}`);
  await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await waitFor(`!document.querySelector(".tree-context-menu")`, "blank menu closed by Esc");
  console.log("[PASS] 13. Blank-area context menu opens and closes cleanly on Esc");

  // 10. 删除单篇 & 删除文件夹
  await rightClick('[data-tree-path="guide/欢迎首页 副本"]');
  await clickMenuItem("删除");
  await waitFor(`Boolean([...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "删除"))`, "delete modal");
  await ev(`[...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "删除")?.click()`);
  await waitFor(`!document.querySelector('[data-tree-path="guide/欢迎首页 副本"]')`, "note deleted");
  console.log("[PASS] 14. Delete note via context menu + confirm modal");

  await rightClick('[data-tree-path="archive"]');
  await clickMenuItem("删除文件夹");
  await waitFor(`Boolean([...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "删除"))`, "delete folder modal");
  await ev(`[...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "删除")?.click()`);
  await waitFor(`!document.querySelector('[data-tree-path="archive"]')`, "folder deleted");
  console.log("[PASS] 15. Delete folder via context menu + confirm modal");

  // 11. 定位当前文章（即使处于折叠文件夹+折叠组中）
  await ev(`document.querySelector('[data-tree-path="guide/intro"]')?.click()`);
  await sleep(200);
  await rightClick('[data-tree-path="guide/intro"]');
  await clickMenuItem("折叠");
  await waitFor(`!document.querySelector('[data-tree-path="guide/intro"]')`, "guide/intro folded");
  await ev(`document.querySelector('button[aria-label="折叠全部"]')?.click()`);
  await waitFor(`!document.querySelector('[data-folded-toggle="1"][data-folded-dir="guide"]')`, "guide collapsed");
  await ev(`document.querySelector('button[aria-label="定位当前文章"]')?.click()`);
  await waitFor(`Boolean(document.querySelector('[data-tree-path="guide/intro"]'))`, "revealed active note inside folded group");
  console.log("[PASS] 16. Reveal active note expands parent folder and folded group");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  console.log("\nALL 16 FILE-TREE FOLDING & CONTEXT MENU CHECKS PASSED!");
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
