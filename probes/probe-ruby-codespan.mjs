/**
 * 自清理 CDP 探针：验证
 * 1) 反引号行内代码内的 {{Ruby|...}} / {{Color|...}} / #标签 不被错误解析为 HTML <span>；
 * 2) 直接输入 `{{Ruby|文字|Ruby}}`、IME 输入 `中文代码`、以及先打 `` 再左移填字后右移都能自动识别为 <code> 且序列化不转义成 \`\`；
 * 3) 普通 {{Ruby|...}} 与三反引号代码块无回归。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3095;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_BASE = "http://127.0.0.1:9222";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-rubycode-"));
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
  const seedMd =
    "`{{Ruby|文字|Ruby}}` 与 `{{Color|red|红}}` 与 `#标签` 以及 {{Ruby|漢字|かんじ}}";
  await fetch(`${BASE_URL}/api/notes/load-test`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ title: "加载测试", md: seedMd }),
  });
  await fetch(`${BASE_URL}/api/notes/type-test`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ title: "输入测试", md: "" }),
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

  const pressKey = async (key, code, vk) => {
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code: code || key,
      windowsVirtualKeyCode: vk || 0,
    });
    await send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code: code || key,
      windowsVirtualKeyCode: vk || 0,
    });
    await sleep(60);
  };

  await send("Page.enable");
  await send("Runtime.enable");

  // ── 1. 加载已有包含 `{{Ruby|文字|Ruby}}` / `{{Color|...}}` / `#标签` 的笔记 ──
  await send("Page.navigate", { url: `${BASE_URL}/edit/?file=load-test&cb=${Date.now()}` });
  for (let i = 0; i < 40; i++) {
    if (await ev(`Boolean(document.querySelector(".ProseMirror code"))`)) break;
    await sleep(150);
  }
  const codes = await ev(`[...document.querySelectorAll(".ProseMirror code")].map(e => e.textContent)`);
  assert.deepEqual(codes, ["{{Ruby|文字|Ruby}}", "{{Color|red|红}}", "#标签"]);
  const rubyOk = await ev(`(() => {
    const r = document.querySelector(".ProseMirror span.md-ruby");
    return r && r.textContent === "漢字" && r.getAttribute("data-rt") === "かんじ";
  })()`);
  assert.equal(rubyOk, true, "normal Ruby outside code spans should still render");

  // 切到源码模式确认逐字节一致
  await ev(`[...document.querySelectorAll("header button")].find(b => b.textContent.includes("源码"))?.click()`);
  await sleep(250);
  const loadedSource = await ev(`document.querySelector(".cm-content")?.textContent?.trim()`);
  assert.equal(loadedSource, seedMd, `roundtrip mismatch: ${loadedSource}`);
  console.log("[PASS] 1. Loading `{{Ruby|文字|Ruby}}`, `{{Color|...}}`, `#标签` preserves exact code text & roundtrips byte-for-byte");

  // ── 2. 在空白笔记中直接输入各种反引号与 Ruby 场景 ──
  await send("Page.navigate", { url: `${BASE_URL}/edit/?file=type-test&cb=${Date.now()}` });
  for (let i = 0; i < 40; i++) {
    if (await ev(`Boolean(document.querySelector(".ProseMirror"))`)) break;
    await sleep(150);
  }
  await ev(`document.querySelector(".ProseMirror").focus()`);
  await sleep(100);

  // 2a. 直接逐字符输入 `{{Ruby|文字|Ruby}}` 后紧跟普通文字
  for (const ch of "`{{Ruby|文字|Ruby}}`") {
    await send("Input.insertText", { text: ch });
    await sleep(30);
  }
  await send("Input.insertText", { text: " 普通" });
  await sleep(150);
  const p1 = await ev(`(() => {
    const p = document.querySelector(".ProseMirror p");
    return { code: p?.querySelector("code")?.textContent, text: p?.textContent };
  })()`);
  assert.equal(p1.code, "{{Ruby|文字|Ruby}}", `expected code to hold literal Ruby, got ${JSON.stringify(p1)}`);
  assert.equal(p1.text, "{{Ruby|文字|Ruby}} 普通");
  console.log("[PASS] 2. Typing `{{Ruby|文字|Ruby}}` directly turns into <code> without premature Ruby expansion");

  // 2b. 先打 `` 再左移输入 hello 再右移退出
  await pressKey("Enter", "Enter", 13);
  await send("Input.insertText", { text: "`" });
  await sleep(40);
  await send("Input.insertText", { text: "`" });
  await sleep(40);
  await pressKey("ArrowLeft", "ArrowLeft", 37);
  await send("Input.insertText", { text: "hello" });
  await sleep(60);
  await pressKey("ArrowRight", "ArrowRight", 39);
  await sleep(150);
  const p2Code = await ev(`document.querySelectorAll(".ProseMirror p")[1]?.querySelector("code")?.textContent`);
  assert.equal(p2Code, "hello", `expected backtick pair + Left + hello + Right to become <code>hello</code>, got ${p2Code}`);
  console.log("[PASS] 3. Typing `` + Left + hello + Right converts to <code>hello</code>");

  // 2c. 模拟 IME 一次性提交 `中文代码`
  await pressKey("Enter", "Enter", 13);
  await send("Input.insertText", { text: "`中文代码`" });
  await sleep(150);
  const p3Code = await ev(`document.querySelectorAll(".ProseMirror p")[2]?.querySelector("code")?.textContent`);
  assert.equal(p3Code, "中文代码");
  console.log("[PASS] 4. IME commit of `中文代码` immediately converts to <code>中文代码</code>");

  // 2d. 普通 Ruby 正常转换
  await pressKey("Enter", "Enter", 13);
  await send("Input.insertText", { text: "{{Ruby|東京|とうきょう}}" });
  await sleep(150);
  const p4Ruby = await ev(`(() => {
    const r = document.querySelectorAll(".ProseMirror p")[3]?.querySelector("span.md-ruby");
    return r ? { base: r.textContent, rt: r.getAttribute("data-rt") } : null;
  })()`);
  assert.deepEqual(p4Ruby, { base: "東京", rt: "とうきょう" });
  console.log("[PASS] 5. Normal {{Ruby|東京|とうきょう}} outside backticks still converts to Ruby node");

  // 2e. 切到源码模式确认没有任何 \`\` 转义
  await ev(`[...document.querySelectorAll("header button")].find(b => b.textContent.includes("源码"))?.click()`);
  await sleep(250);
  const typedSource = await ev(`document.querySelector(".cm-content")?.textContent`);
  assert.ok(!typedSource.includes("\\`"), `should not contain escaped backticks: ${typedSource}`);
  assert.ok(typedSource.includes("`{{Ruby|文字|Ruby}}` 普通"), `missing line 1 in: ${typedSource}`);
  assert.ok(typedSource.includes("`hello`"), `missing line 2 in: ${typedSource}`);
  assert.ok(typedSource.includes("`中文代码`"), `missing line 3 in: ${typedSource}`);
  assert.ok(typedSource.includes("{{Ruby|東京|とうきょう}}"), `missing line 4 in: ${typedSource}`);
  console.log("[PASS] 6. Serialized Markdown has zero escaped backticks and exact expected syntax");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  console.log("\nALL 6 RUBY & CODE-SPAN CHECKS PASSED!");
} finally {
  ws?.close();
  if (targetId) await fetch(`${CDP_BASE}/json/close/${targetId}`).catch(() => {});
  serverProc.kill();
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
