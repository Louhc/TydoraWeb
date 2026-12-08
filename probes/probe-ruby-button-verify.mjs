/**
 * 自清理 CDP 探针：全面验证 Ruby 工具栏按键与错误块 reason 一致性：
 * 1) 选词「満喫」点 Ruby → 保持活字面量 `{{Ruby|満喫|}}`（无错误块），光标落在读音空位；
 * 2) 连续键入读音（先打 `か` 再打 `んじ`）过程中保持编辑态不被踢出，光标移出后立即渲染为 ruby；
 * 3) 切源码模式确认序列化为 `{{Ruby|満喫|かんじ}}`；
 * 4) 空选区点 Ruby → 插入 `{{Ruby||}}`（无错误块），光标落在本体空位；
 * 5) 光标离开未填完的 `{{Ruby||}}` 后转为错误块，且 `data-reason` 为「⚠ 错误：模板写法无法解析」，
 *    切源码再切回后 `data-reason` 保持完全一致不跳变；
 * 6) 手打/粘贴非法多参数 `{{Ruby|a|b|c}}` 与嵌套 `{{Ruby|{{Ruby|a|b}}|c}}` 各自立即报准确 reason。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3095;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_BASE = "http://127.0.0.1:9222";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-ruby-btn-"));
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

  const switchMode = async (label) => {
    await ev(
      `[...document.querySelectorAll("header button")].find(b => b.textContent.includes(${JSON.stringify(label)}))?.click()`,
    );
    await sleep(300);
  };

  await send("Page.enable");
  await send("Runtime.enable");

  // 建立同会话 demo cookie 并创建可编辑笔记
  await send("Page.navigate", { url: `${BASE_URL}/edit/?cb=${Date.now()}` });
  await waitFor(`Boolean(document.querySelector("header"))`, "workbench loaded");
  await ev(`(async () => {
    const res = await fetch("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-version": ${JSON.stringify(buildId)} },
      body: JSON.stringify({ slug: "ruby-btn", title: "Ruby按钮", md: "# Ruby按钮\\n\\n満喫 测试文本\\n" }),
    });
    if (!res.ok) throw new Error("create note failed: " + res.status);
  })()`);

  await send("Page.navigate", { url: `${BASE_URL}/edit/?file=ruby-btn&cb=${Date.now()}` });
  await waitFor(
    `document.querySelector(".ProseMirror")?.getAttribute("contenteditable") === "true" && document.querySelector(".ProseMirror")?.textContent?.includes("満喫")`,
    "editable ruby-btn loaded",
  );

  // 1) 选词「満喫」点击 Ruby 按钮
  await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const p = [...pm.querySelectorAll("p")].find((x) => x.textContent.includes("満喫"));
    const tn = [...p.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes("満喫"));
    const r = document.createRange();
    const i = tn.textContent.indexOf("満喫");
    r.setStart(tn, i);
    r.setEnd(tn, i + 2);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  })()`);
  await sleep(150);

  await ev(`document.querySelector('button[aria-label="注音 (Ruby 振り仮名)"]')?.click()`);
  await sleep(250);

  const s1 = await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    const p = [...pm.querySelectorAll("p")].find((x) => x.textContent.includes("Ruby|"));
    const sel = window.getSelection();
    return {
      pText: p?.textContent || "",
      errCount: pm.querySelectorAll("[data-template-error]").length,
      collapsed: sel.isCollapsed,
      anchorText: sel.anchorNode?.textContent || "",
      anchorOffset: sel.anchorOffset,
      activeIsPm: document.activeElement === pm,
    };
  })()`);
  assert.equal(s1.errCount, 0, `R1 unexpected error block: ${JSON.stringify(s1)}`);
  assert.equal(s1.collapsed, true);
  assert.equal(s1.anchorOffset, "{{Ruby|満喫|".length, `R2 caret mismatch: ${JSON.stringify(s1)}`);
  assert.equal(s1.activeIsPm, true, `R2 focus should stay in editor: ${JSON.stringify(s1)}`);
  console.log("[PASS] 1. Selecting '満喫' and clicking Ruby keeps live literal with caret in rt slot");

  // 2) 分两次键入读音（模拟逐字输入不被第一个字踢出），然后光标移出到末尾 → 自动收拢渲染为 ruby
  await send("Input.insertText", { text: "か" });
  await sleep(150);
  const mid = await ev(`(() => ({
    text: document.querySelector(".ProseMirror p")?.textContent || "",
    rubyCount: document.querySelectorAll(".ProseMirror .md-ruby").length,
    errCount: document.querySelectorAll(".ProseMirror [data-template-error]").length,
  }))()`);
  assert.equal(mid.errCount, 0);
  assert.ok(mid.text.includes("{{Ruby|満喫|か}}"), `expected mid-edit literal: ${JSON.stringify(mid)}`);
  assert.equal(mid.rubyCount, 0, "should stay editable while typing multi-char reading");

  await send("Input.insertText", { text: "んじ" });
  await sleep(150);
  // 将光标移到「测试文本」末尾（离开字面量闭区间）→ 自动渲染成 ruby
  await ev(`(() => {
    const p = document.querySelector(".ProseMirror p");
    const tn = p.lastChild;
    const r = document.createRange();
    r.setStart(tn, tn.textContent.length);
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  })()`);
  await sleep(350);

  const s2 = await ev(`(() => ({
    rubyText: document.querySelector(".ProseMirror .md-ruby")?.textContent || null,
    rubyRt: document.querySelector(".ProseMirror .md-ruby")?.getAttribute("data-rt") || null,
    errCount: document.querySelectorAll(".ProseMirror [data-template-error]").length,
  }))()`);
  assert.equal(s2.rubyText, "満喫", `R3 expected rendered ruby base: ${JSON.stringify(s2)}`);
  assert.equal(s2.rubyRt, "かんじ", `R3 expected rendered ruby rt: ${JSON.stringify(s2)}`);
  assert.equal(s2.errCount, 0);
  console.log("[PASS] 2. Multi-step typing 'かんじ' stays live during editing and renders ruby on exit");

  // 3) 切源码验证完整序列化
  await switchMode("源码");
  await waitFor(`Boolean(document.querySelector(".cm-content"))`, "source visible");
  const srcText = await ev(`document.querySelector(".cm-content").textContent`);
  assert.ok(srcText.includes("{{Ruby|満喫|かんじ}}"), `R4 source mismatch: ${srcText}`);
  console.log("[PASS] 3. Source serialization preserves {{Ruby|満喫|かんじ}}");

  // 4) 切回即时模式，空选区点击 Ruby → 保持活字面量 {{Ruby||}}，光标在本体空位
  await switchMode("即时");
  await waitFor(`Boolean(document.querySelector(".ProseMirror .md-ruby"))`, "wysiwyg restored");
  await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    pm.focus();
    const p = pm.querySelector("p");
    const tn = p.lastChild;
    const r = document.createRange();
    r.setStart(tn, tn.textContent.length);
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  })()`);
  await sleep(150);
  await ev(`document.querySelector('button[aria-label="注音 (Ruby 振り仮名)"]')?.click()`);
  await sleep(250);

  const s3 = await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    const sel = window.getSelection();
    const anchorText = sel.anchorNode?.textContent || "";
    return {
      pText: pm.querySelector("p")?.textContent || "",
      errCount: pm.querySelectorAll("[data-template-error]").length,
      anchorText,
      anchorOffset: sel.anchorOffset,
      expectedOffset: anchorText.indexOf("{{Ruby||}}") + "{{Ruby|".length,
    };
  })()`);
  assert.equal(s3.errCount, 0, `R5 empty click should not error immediately: ${JSON.stringify(s3)}`);
  assert.equal(s3.anchorOffset, s3.expectedOffset, `R5 caret should land in base slot: ${JSON.stringify(s3)}`);
  console.log("[PASS] 4. Empty-selection Ruby click stays editable with caret in base slot");

  // 5) 放弃填写直接将光标移到 H1 → 未完成 {{Ruby||}} 变为错误块，且 reason 准确且切源码往返不跳变
  await ev(`(() => {
    const h1 = document.querySelector(".ProseMirror h1");
    const r = document.createRange();
    r.setStart(h1.firstChild, 0);
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  })()`);
  await sleep(300);

  const errBefore = await ev(`(() => {
    const el = document.querySelector(".ProseMirror [data-template-error]");
    return el ? { text: el.textContent, reason: el.getAttribute("data-reason") } : null;
  })()`);
  assert.deepEqual(errBefore, { text: "{{Ruby||}}", reason: "⚠ 错误：模板写法无法解析" });

  await switchMode("源码");
  await waitFor(`Boolean(document.querySelector(".cm-content"))`, "source visible before roundtrip");
  await switchMode("即时");
  await waitFor(`Boolean(document.querySelector(".ProseMirror [data-template-error]"))`, "error restored");
  const errAfter = await ev(`(() => {
    const el = document.querySelector(".ProseMirror [data-template-error]");
    return el ? { text: el.textContent, reason: el.getAttribute("data-reason") } : null;
  })()`);
  assert.deepEqual(errAfter, errBefore, "error reason must stay identical across mode switches");
  console.log("[PASS] 5. Abandoned incomplete Ruby turns into error block with stable accurate reason");

  // 6) 完整键入坏参数 {{Ruby|a|b|c}} 与嵌套 {{Ruby|{{Ruby|a|b}}|c}} → 立即转错误块且 reason 区分正确
  await ev(`(() => {
    const h1 = document.querySelector(".ProseMirror h1");
    const r = document.createRange();
    r.selectNodeContents(h1);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    document.querySelector(".ProseMirror").focus();
  })()`);
  await send("Input.insertText", { text: " {{Ruby|a|b|c}} {{Ruby|{{Ruby|a|b}}|c}}" });
  await sleep(300);
  const badErrors = await ev(`[...document.querySelectorAll(".ProseMirror h1 [data-template-error]")].map(el => ({
    text: el.textContent,
    reason: el.getAttribute("data-reason"),
  }))`);
  assert.deepEqual(badErrors, [
    { text: "{{Ruby|a|b|c}}", reason: "⚠ 错误：模板写法无法解析" },
    { text: "{{Ruby|{{Ruby|a|b}}|c}}", reason: "⚠ 错误：本体里不能再放模板" },
  ]);
  console.log("[PASS] 6. Malformed {{Ruby|a|b|c}} and nested Ruby report distinct accurate reasons immediately");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  console.log("\nALL 6 RUBY-BUTTON & ERROR-REASON CHECKS PASSED!");
} finally {
  ws?.close();
  if (targetId) await fetch(`${CDP_BASE}/json/close/${targetId}`).catch(() => {});
  serverProc.kill();
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
