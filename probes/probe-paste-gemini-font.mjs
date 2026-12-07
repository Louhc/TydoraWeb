/**
 * 自清理 CDP 探针：验证
 * 1) 从 Gemini 等外部网页粘贴含 `font-family: "Google Sans Text", sans-serif !important` 与
 *    `color: rgb(31, 31, 31) !important` 及 `$2^{16} = 65,536$` 的 HTML 时，
 *    外部网页默认字体与颜色被剥离，源码不产生 `{{Font|...}}` / `{{Color|...}}` 垃圾，
 *    切到源码再切回富文本无任何 `[data-template-error]` 报错块；
 * 2) Tydora 内部 / 博客前台带 `data-font` / `data-color` 的 HTML 粘贴仍完整保留字体与颜色；
 * 3) 旧笔记里直接写 `<span style="font-family: ... !important">` / `<span style="color: ... !important">` /
 *    `<span style="font-family: var(--bad)">` 加载并往返源码/富文本时，自动剥离 `!important` 与非法值，
 *    绝不写出切回来会报错的非法模板。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3094;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_BASE = "http://127.0.0.1:9222";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-paste-"));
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

  const legacyMd = [
    '<span style="font-family: &quot;Google Sans Text&quot;, sans-serif !important;">$2^{16} = 65,536$</span>',
    "",
    '<span style="color: #e03131 !important;">强调</span> 与 <span style="font-family: var(--bad);">普通字</span>',
  ].join("\n");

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
    await sleep(250);
  };

  const dispatchPaste = async (html, plain) => {
    const info = await ev(`(() => {
      const pm = document.querySelector(".ProseMirror");
      pm.focus();
      const dt = new DataTransfer();
      dt.setData("text/html", ${JSON.stringify(html)});
      dt.setData("text/plain", ${JSON.stringify(plain)});
      const evt = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      const res = pm.dispatchEvent(evt);
      return {
        editable: pm.getAttribute("contenteditable"),
        htmlLen: evt.clipboardData?.getData("text/html")?.length ?? -1,
        plainLen: evt.clipboardData?.getData("text/plain")?.length ?? -1,
        defaultPrevented: evt.defaultPrevented,
        dispatchRes: res,
      };
    })()`);
    await sleep(350);
    return info;
  };

  await send("Page.enable");
  await send("Runtime.enable");

  // 先打开工作台建立 demo 会话 cookie，再用同会话创建可编辑测试笔记
  await send("Page.navigate", { url: `${BASE_URL}/edit/?cb=${Date.now()}` });
  await waitFor(`Boolean(document.querySelector("header"))`, "workbench shell loaded");
  await ev(`(async () => {
    const h = { "content-type": "application/json", "x-client-version": ${JSON.stringify(buildId)} };
    const r1 = await fetch("/api/notes/paste-empty", {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ title: "粘贴测试", md: "起行" }),
    });
    if (!r1.ok) throw new Error("create paste-empty failed: " + r1.status);
    const r2 = await fetch("/api/notes/legacy-important", {
      method: "PUT",
      headers: h,
      body: JSON.stringify({ title: "旧笔记兼容", md: ${JSON.stringify(legacyMd)} }),
    });
    if (!r2.ok) throw new Error("create legacy-important failed: " + r2.status);
  })()`);

  // ── 场景 1：粘贴 Gemini 网页 HTML（带 !important 字体/颜色 + 行内数学公式） ──
  await send("Page.navigate", { url: `${BASE_URL}/edit/?file=paste-empty&cb=${Date.now()}` });
  await waitFor(
    `document.querySelector(".ProseMirror")?.getAttribute("contenteditable") === "true" && Boolean(document.querySelector(".ProseMirror p"))`,
    "editable editor loaded",
  );

  await ev(`(() => {
    const p = document.querySelector(".ProseMirror p");
    const r = document.createRange();
    r.selectNodeContents(p);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  })()`);

  const geminiHtml =
    '<p><span style="font-family: &quot;Google Sans Text&quot;, sans-serif !important; color: rgb(31, 31, 31) !important;">结果是 $2^{16} = 65,536$</span></p>';
  const pasteInfo1 = await dispatchPaste(geminiHtml, "结果是 $2^{16} = 65,536$");

  const afterGeminiPaste = await ev(`(() => ({
    html: document.querySelector(".ProseMirror").innerHTML,
    hasFontSpan: Boolean(document.querySelector(".ProseMirror span[data-font]")),
    hasColorSpan: Boolean(document.querySelector(".ProseMirror span[data-color]")),
    mathCount: document.querySelectorAll('.ProseMirror [data-type="inline-math"]').length,
    errCount: document.querySelectorAll(".ProseMirror [data-template-error]").length,
  }))()`);
  assert.equal(afterGeminiPaste.hasFontSpan, false, `unexpected font span: ${afterGeminiPaste.html}`);
  assert.equal(afterGeminiPaste.hasColorSpan, false, `unexpected color span: ${afterGeminiPaste.html}`);
  assert.equal(afterGeminiPaste.mathCount, 1, `expected 1 inline math (pasteInfo=${JSON.stringify(pasteInfo1)}): ${afterGeminiPaste.html}`);
  assert.equal(afterGeminiPaste.errCount, 0, `unexpected template error: ${afterGeminiPaste.html}`);

  await switchMode("源码");
  await waitFor(`Boolean(document.querySelector(".cm-content"))`, "source editor visible");
  const geminiSource = await ev(`document.querySelector(".cm-content").textContent.trim()`);
  assert.ok(!geminiSource.includes("{{Font|"), `source should not contain {{Font|: ${geminiSource}`);
  assert.ok(!geminiSource.includes("!important"), `source should not contain !important: ${geminiSource}`);
  assert.ok(!geminiSource.includes("{{Color|"), `source should not contain {{Color|: ${geminiSource}`);
  assert.ok(geminiSource.includes("$2^{16} = 65,536$"), `source missing math: ${geminiSource}`);

  await switchMode("即时");
  await waitFor(`Boolean(document.querySelector(".ProseMirror"))`, "wysiwyg restored");
  const afterRoundtrip = await ev(`(() => ({
    errCount: document.querySelectorAll(".ProseMirror [data-template-error]").length,
    mathCount: document.querySelectorAll('.ProseMirror [data-type="inline-math"]').length,
  }))()`);
  assert.equal(afterRoundtrip.errCount, 0, "expected 0 template errors after switching back");
  assert.equal(afterRoundtrip.mathCount, 1, "expected inline math preserved after switching back");
  console.log("[PASS] 1. Gemini HTML paste strips external font/color and roundtrips math cleanly");

  // ── 场景 2：粘贴 Tydora 内部带 data-font / data-color 的 HTML 完整保留 ──
  await ev(`(() => {
    const ps = document.querySelectorAll(".ProseMirror p");
    const p = ps[ps.length - 1];
    const r = document.createRange();
    r.selectNodeContents(p);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  })()`);
  const internalHtml =
    '<p><span data-font="LiSu" style="font-family: LiSu">隶书</span>与<span data-color="#e03131" style="color: #e03131">红字</span></p>';
  await dispatchPaste(internalHtml, "隶书与红字");

  const afterInternalPaste = await ev(`(() => ({
    fontText: document.querySelector('.ProseMirror span[data-font="LiSu"]')?.textContent || null,
    colorText: document.querySelector('.ProseMirror span[data-color="#e03131"]')?.textContent || null,
  }))()`);
  assert.equal(afterInternalPaste.fontText, "隶书");
  assert.equal(afterInternalPaste.colorText, "红字");

  await switchMode("源码");
  await waitFor(`Boolean(document.querySelector(".cm-content"))`, "source visible for internal paste");
  const internalSource = await ev(`document.querySelector(".cm-content").textContent.trim()`);
  assert.ok(internalSource.includes("{{Font|LiSu|隶书}}"), `expected {{Font|LiSu|隶书}}: ${internalSource}`);
  assert.ok(internalSource.includes("{{Color|red|红字}}"), `expected {{Color|red|红字}}: ${internalSource}`);
  console.log("[PASS] 2. Tydora internal HTML paste preserves data-font and data-color");

  // ── 场景 3：旧笔记内联 HTML 含 !important / var(--bad) 往返不报错 ──
  await send("Page.navigate", { url: `${BASE_URL}/edit/?file=legacy-important&cb=${Date.now()}` });
  await waitFor(
    `document.querySelector(".ProseMirror")?.getAttribute("contenteditable") === "true" && document.querySelectorAll(".ProseMirror p").length >= 2`,
    "legacy editable editor loaded",
  );
  await sleep(300);

  const legacyDom = await ev(`(() => ({
    fontAttr: document.querySelector(".ProseMirror span[data-font]")?.getAttribute("data-font") || null,
    colorAttr: document.querySelector(".ProseMirror span[data-color]")?.getAttribute("data-color") || null,
    fontCount: document.querySelectorAll(".ProseMirror span[data-font]").length,
    errCount: document.querySelectorAll(".ProseMirror [data-template-error]").length,
  }))()`);
  assert.equal(legacyDom.fontAttr, '"Google Sans Text", sans-serif');
  assert.equal(legacyDom.fontCount, 1, "var(--bad) should not become FontFamily mark");
  assert.equal(legacyDom.colorAttr, "#e03131");
  assert.equal(legacyDom.errCount, 0);

  // 触发一次真实编辑以走 Markdown 序列化路径（未编辑时不主动改写原源码）
  await ev(`(() => {
    const ps = document.querySelectorAll(".ProseMirror p");
    const p = ps[ps.length - 1];
    const r = document.createRange();
    r.selectNodeContents(p);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    document.querySelector(".ProseMirror").focus();
  })()`);
  await send("Input.insertText", { text: "!" });
  await sleep(250);

  await switchMode("源码");
  await waitFor(`Boolean(document.querySelector(".cm-content"))`, "legacy source visible");
  const legacySource = await ev(`document.querySelector(".cm-content").textContent.trim()`);
  assert.ok(!legacySource.includes("!important"), `legacy source should strip !important: ${legacySource}`);
  assert.ok(!legacySource.includes("var(--bad)"), `legacy source should drop invalid font var: ${legacySource}`);
  assert.ok(
    legacySource.includes('{{Font|"Google Sans Text", sans-serif|$2^{16} = 65,536$}}'),
    `expected normalized Font template: ${legacySource}`,
  );
  assert.ok(legacySource.includes("{{Color|red|强调}}"), `expected normalized {{Color|red|强调}}: ${legacySource}`);

  await switchMode("即时");
  await waitFor(`Boolean(document.querySelector(".ProseMirror"))`, "legacy wysiwyg restored");
  const legacyAfter = await ev(`(() => ({
    errCount: document.querySelectorAll(".ProseMirror [data-template-error]").length,
    mathCount: document.querySelectorAll('.ProseMirror [data-type="inline-math"]').length,
    redText: document.querySelector('.ProseMirror span[data-color="#e03131"]')?.textContent || null,
  }))()`);
  assert.equal(legacyAfter.errCount, 0, "expected 0 template errors on legacy note roundtrip");
  assert.equal(legacyAfter.mathCount, 1, "expected inline math on legacy note roundtrip");
  assert.equal(legacyAfter.redText, "强调");
  console.log("[PASS] 3. Legacy inline HTML with !important and invalid CSS roundtrips without errors");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  console.log("\nALL 3 GEMINI-PASTE & TEMPLATE-SANITIZE CHECKS PASSED!");
} finally {
  ws?.close();
  if (targetId) await fetch(`${CDP_BASE}/json/close/${targetId}`).catch(() => {});
  serverProc.kill();
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
