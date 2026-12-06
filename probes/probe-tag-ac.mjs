/**
 * 自清理 CDP 探针：用真实键盘输入验证标签自动补全不干扰标题输入且能自然收起。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3097;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_BASE = "http://127.0.0.1:9222";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-tagac-"));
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
      if (res.ok) return (await res.json()).buildId || "dev";
    } catch {
      // wait
    }
    await sleep(200);
  }
  throw new Error("local blog-server failed to start");
}

let targetId = null;
let ws = null;

try {
  const buildId = await waitForServer();
  const seed = await fetch(`${BASE_URL}/api/notes/blank`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ title: "空白测试", md: "" }),
  });
  assert.equal(seed.status, 200);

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

  const pressKey = async (key, code, windowsVirtualKeyCode) => {
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code: code || key,
      windowsVirtualKeyCode: windowsVirtualKeyCode || 0,
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code: code || key,
      windowsVirtualKeyCode: windowsVirtualKeyCode || 0,
    });
    await sleep(80);
  };

  const typeChar = async (ch) => {
    await send("Input.insertText", { text: ch });
    await sleep(80);
  };

  const hasPopup = () => ev(`Boolean(document.querySelector(".tag-autocomplete"))`);

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: `${BASE_URL}/edit/?cb=${Date.now()}` });

  for (let i = 0; i < 40; i++) {
    if (await ev(`Boolean(document.querySelector(".ProseMirror"))`)) break;
    await sleep(150);
  }

  // 聚焦编辑器正文
  await ev(`document.querySelector(".ProseMirror").focus()`);
  await sleep(150);

  // 1. 行首输入 # / ## + 空格 → 标题，绝不弹出标签提示框
  await typeChar("#");
  assert.equal(await hasPopup(), false, "typing bare '#' at line start must NOT open tag popup");
  await typeChar("#");
  assert.equal(await hasPopup(), false, "typing '##' at line start must NOT open tag popup");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", text: " ", windowsVirtualKeyCode: 32 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
  await sleep(100);
  assert.equal(await hasPopup(), false, "typing '## ' must NOT open tag popup");
  await typeChar("二级标题");
  const hasH2 = await ev(`document.querySelector(".ProseMirror h2")?.textContent?.trim() === "二级标题"`);
  assert.equal(hasH2, true, "expected h2 heading '二级标题'");
  console.log("[PASS] 1. Typing '## 二级标题' at line start creates H2 with zero tag popup");

  // 换行到新段落
  await pressKey("Enter", "Enter", 13);

  // 2. 行首输入 #a → 弹出；退格回 # → 立刻收起
  await typeChar("#");
  assert.equal(await hasPopup(), false, "bare '#' at new line start must not pop up");
  await typeChar("a");
  assert.equal(await hasPopup(), true, "typing '#a' at line start should open tag popup");
  await pressKey("Backspace", "Backspace", 8);
  assert.equal(await hasPopup(), false, "backspacing '#a' back to '#' must auto-close tag popup");
  await pressKey("Backspace", "Backspace", 8);
  console.log("[PASS] 2. Line-start '#a' opens popup and Backspace to '#' immediately closes it");

  // 3. 行中空白后输入 # → 弹出；按空格（无已有标签时）→ 立刻关闭且空格正常输入
  await typeChar("hello ");
  await typeChar("#");
  assert.equal(await hasPopup(), true, "mid-line ' #' should open tag popup");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", text: " ", windowsVirtualKeyCode: 32 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
  await sleep(100);
  assert.equal(await hasPopup(), false, "Space must close tag popup even with 0 suggestions");
  console.log("[PASS] 3. Mid-line ' #' closes immediately on Space even when vault has no tags");

  // 4. 行中空白后输入 # → 弹出；退格删除 # → 立刻关闭
  await typeChar("world ");
  await typeChar("#");
  assert.equal(await hasPopup(), true, "mid-line ' #' should open tag popup");
  await pressKey("Backspace", "Backspace", 8);
  assert.equal(await hasPopup(), false, "Backspace deleting '#' must close tag popup");
  console.log("[PASS] 4. Backspace deleting '#' immediately closes tag popup");

  // 5. 点击外部区域立刻关闭
  await typeChar("#");
  assert.equal(await hasPopup(), true, "popup should open on '#'");
  await ev(`document.querySelector("header").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
  await sleep(100);
  assert.equal(await hasPopup(), false, "clicking outside must close tag popup");
  console.log("[PASS] 5. Clicking outside immediately closes tag popup");

  // 6. 选择/创建新标签：输入 #demo + Enter → 生成 Tag 节点并关闭提示框
  await ev(`document.querySelector(".ProseMirror").focus()`);
  await pressKey("Enter", "Enter", 13);
  await typeChar("#demo");
  assert.equal(await hasPopup(), true, "typing '#demo' opens tag popup");
  await pressKey("Enter", "Enter", 13);
  assert.equal(await hasPopup(), false, "Enter creates tag and closes popup");
  const hasTagNode = await ev(`Boolean(document.querySelector('.ProseMirror span.md-tag[data-tag="demo"]'))`);
  assert.equal(hasTagNode, true, "expected Tag node with data-tag='demo'");
  console.log("[PASS] 6. Enter creates real Tag node and closes popup");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  console.log("\nALL 6 TAG AUTOCOMPLETE CHECKS PASSED!");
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
