/**
 * 自清理 CDP 探针：端到端验证两项修复
 * 1) 创建新文件期间（即使 GET /api/notes/:slug 存在网络延迟），NewArticleView 绝不闪现
 *    “已存在同名路径”红色警告或红色输入框边框；而输入真正重名路径时仍正常提示红色错误；
 * 2) 从 ChatGPT 复制 LaTeX（纯文本 Copy 按钮、KaTeX HTML 拖选、HTML 字面 \[ \] \( \) 混排）
 *    粘贴到即时模式时均自动转为 blockMath / inlineMath 节点，且代码段与代码块内粘贴保持原样，
 *    源码 ↔ 即时往返完全一致且零模板报错。
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3095;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_BASE = "http://127.0.0.1:9222";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-math-create-"));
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
  await waitForServer();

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
      await sleep(80);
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
    await ev(`(() => {
      const pm = document.querySelector(".ProseMirror");
      pm.focus();
      const dt = new DataTransfer();
      if (${JSON.stringify(html !== null)}) dt.setData("text/html", ${JSON.stringify(html ?? "")});
      dt.setData("text/plain", ${JSON.stringify(plain)});
      const evt = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      pm.dispatchEvent(evt);
    })()`);
    await sleep(300);
  };

  const placeCaretAtEnd = async () => {
    await ev(`(() => {
      const pm = document.querySelector(".ProseMirror");
      const r = document.createRange();
      r.selectNodeContents(pm);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      pm.focus();
    })()`);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: `${BASE_URL}/edit/?cb=${Date.now()}` });
  await waitFor(`Boolean(document.querySelector("header"))`, "workbench loaded");

  // ── 场景 1：新建文章期间注入 GET /api/notes/ 延迟并用 MutationObserver 捕捉任何瞬态红字 ──
  await ev(`(() => {
    const origFetch = window.fetch.bind(window);
    window.__origFetch = origFetch;
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input?.url || "";
      const method = (init?.method || "GET").toUpperCase();
      if (method === "GET" && url.includes("/api/notes/")) {
        await new Promise((r) => setTimeout(r, 220));
      }
      return origFetch(input, init);
    };
  })()`);

  // 打开新建文章视图
  await ev(`(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("新建") || b.textContent?.includes("新建文章")
    );
    btn?.click();
  })()`);
  await waitFor(`Boolean(document.querySelector("#tydora-new-slug"))`, "NewArticleView opened");

  // 启动 MutationObserver 监听整个提交流程中是否出现“已存在同名路径”或红色边框
  await ev(`(() => {
    window.__redFlashes = [];
    const check = () => {
      const text = document.body.innerText || "";
      if (text.includes("已存在同名路径")) {
        window.__redFlashes.push("duplicate-text");
      }
      if (document.querySelector('[class*="border-t-danger"]')) {
        window.__redFlashes.push("danger-border");
      }
    };
    window.__flashObserver = new MutationObserver(check);
    window.__flashObserver.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class"],
    });
  })()`);

  // 输入标题并点击“创建并开始写作”
  await ev(`(() => {
    const input = document.querySelector('input[placeholder="输入文章标题..."]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "新建无闪烁测试");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(80);
  await ev(`(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("创建并开始写作")
    );
    btn?.click();
  })()`);

  await waitFor(
    `!document.querySelector("#tydora-new-slug") && document.querySelector(".ProseMirror")?.getAttribute("contenteditable") === "true"`,
    "navigated to newly created article",
  );
  const redFlashes = await ev(`(() => {
    window.__flashObserver?.disconnect();
    window.fetch = window.__origFetch;
    return window.__redFlashes;
  })()`);
  assert.deepEqual(redFlashes, [], `Unexpected red warning flash during create: ${JSON.stringify(redFlashes)}`);

  // 验证真实重名时依然正常报错
  await ev(`(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("新建") || b.textContent?.includes("新建文章")
    );
    btn?.click();
  })()`);
  await waitFor(`Boolean(document.querySelector("#tydora-new-slug"))`, "NewArticleView reopened");
  await ev(`(() => {
    const input = document.querySelector('input[placeholder="输入文章标题..."]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "新建无闪烁测试");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await sleep(80);
  const dupVisible = await ev(`document.body.innerText.includes("已存在同名路径")`);
  assert.equal(dupVisible, true, "Duplicate slug warning should still display before submitting");

  // 返回刚创建的文章
  await ev(`(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("返回"));
    btn?.click();
  })()`);
  await waitFor(`Boolean(document.querySelector(".ProseMirror"))`, "returned to editor");
  console.log("[PASS] 1. Creating a new file never flashes the duplicate red warning");

  // ── 场景 2：ChatGPT 纯文本粘贴（Copy 按钮：仅 text/plain，含 \(...\) 与 \[...\] 与代码守卫） ──
  const chatgptPlain = [
    "设函数 \\( f(x) = (a + b)^2 \\) 且满足 \\( x \\)2 种情况，代码 `\\(raw\\)` 不变：",
    "",
    "\\[",
    "E = mc^2",
    "\\]",
    "",
    "区间约束 \\[ x \\in [0, 1] \\]",
  ].join("\n");

  await placeCaretAtEnd();
  await dispatchPaste(null, chatgptPlain);

  const plainRes = await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    return {
      inlineLatex: [...pm.querySelectorAll('[data-type="inline-math"]')].map((e) => e.getAttribute("data-latex")),
      blockLatex: [...pm.querySelectorAll('[data-type="block-math"]')].map((e) => e.getAttribute("data-latex")),
      codeText: [...pm.querySelectorAll("code")].map((e) => e.textContent),
      text: pm.textContent,
      errCount: pm.querySelectorAll("[data-template-error]").length,
    };
  })()`);
  assert.deepEqual(plainRes.inlineLatex, ["f(x) = (a + b)^2", "x"]);
  assert.equal(plainRes.blockLatex.length, 2, `Expected 2 blockMath nodes: ${JSON.stringify(plainRes)}`);
  assert.equal(plainRes.blockLatex[0].trim(), "E = mc^2");
  assert.equal(plainRes.blockLatex[1].trim(), "x \\in [0, 1]");
  assert.ok(plainRes.codeText.includes("\\(raw\\)"), `Inline code should preserve \\(raw\\): ${JSON.stringify(plainRes.codeText)}`);
  assert.equal(plainRes.errCount, 0);

  await switchMode("源码");
  await waitFor(`Boolean(document.querySelector(".cm-content"))`, "source editor visible");
  const plainSource = await ev(`document.querySelector(".cm-content").textContent`);
  assert.ok(plainSource.includes("$f(x) = (a + b)^2$"), `source missing inline math: ${plainSource}`);
  assert.ok(plainSource.includes("E = mc^2"), `source missing block math: ${plainSource}`);
  assert.ok(plainSource.includes("$$x \\in [0, 1]$$"), `source missing bracket block math: ${plainSource}`);
  assert.ok(!plainSource.includes("\\[") && !plainSource.includes("\\(") || plainSource.includes("`\\(raw\\)`"));

  await switchMode("即时");
  await waitFor(`Boolean(document.querySelector(".ProseMirror"))`, "wysiwyg restored");
  const afterPlainRoundtrip = await ev(`({
    inlineCount: document.querySelectorAll('.ProseMirror [data-type="inline-math"]').length,
    blockCount: document.querySelectorAll('.ProseMirror [data-type="block-math"]').length,
    errCount: document.querySelectorAll(".ProseMirror [data-template-error]").length,
  })`);
  assert.equal(afterPlainRoundtrip.inlineCount, 2);
  assert.equal(afterPlainRoundtrip.blockCount, 2);
  assert.equal(afterPlainRoundtrip.errCount, 0);
  console.log("[PASS] 2. ChatGPT plain-text paste converts \\(...\\) and \\[...\\] and roundtrips cleanly");

  // ── 场景 3：ChatGPT 网页拖选 HTML（KaTeX DOM + 外部字体样式） ──
  const katexHtml = [
    '<p><span style="font-family: ui-sans-serif, system-ui !important; color: rgb(13, 13, 13);">行内公式 ',
    '<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><mi>α</mi></mrow><annotation encoding="application/x-tex">\\alpha + \\beta</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">α+β</span></span>',
    " 如下：</span></p>",
    '<p><span class="katex-display"><span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><semantics><mrow><mi>S</mi></mrow><annotation encoding="application/x-tex">\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">∑i=n(n+1)/2</span></span></span></p>',
  ].join("");

  await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    const r = document.createRange();
    r.selectNodeContents(pm);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    pm.focus();
  })()`);
  await dispatchPaste(katexHtml, "行内公式 α+β 如下：\n∑i=n(n+1)/2");

  const katexRes = await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    const children = [...pm.children];
    const blockIdx = children.findIndex((c) => c.matches('[data-type="block-math"]'));
    const prevEl = blockIdx > 0 ? children[blockIdx - 1] : null;
    return {
      html: pm.innerHTML,
      inlineLatex: [...pm.querySelectorAll('[data-type="inline-math"]')].map((e) => e.getAttribute("data-latex")),
      blockLatex: [...pm.querySelectorAll('[data-type="block-math"]')].map((e) => e.getAttribute("data-latex")),
      hasFont: Boolean(pm.querySelector("span[data-font]")),
      hasColor: Boolean(pm.querySelector("span[data-color]")),
      prevText: prevEl ? prevEl.textContent : "",
      errCount: pm.querySelectorAll("[data-template-error]").length,
    };
  })()`);
  assert.deepEqual(katexRes.inlineLatex, ["\\alpha + \\beta"]);
  assert.deepEqual(katexRes.blockLatex, ["\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}"]);
  assert.equal(katexRes.hasFont, false, "External font should be stripped");
  assert.equal(katexRes.hasColor, false, "External color should be stripped");
  assert.ok(katexRes.prevText.includes("如下："), `Should not insert empty paragraph before blockMath: ${katexRes.html}`);
  assert.equal(katexRes.errCount, 0);
  console.log("[PASS] 3. ChatGPT KaTeX HTML paste extracts TeX annotations cleanly");

  // ── 场景 4：HTML 字面量 \[...\]（含 <br> 与跨块）及 \(...\) 混排 ──
  const htmlLiteral = [
    "<p>混排 \\( a_n \\) 与 \\[ b_n = c_n \\] 结尾</p>",
    "<p>\\[<br>\\int_0^1 x\\,dx = \\frac{1}{2}<br>\\]</p>",
    "<p>\\[</p><p>x^2 + y^2 = 1</p><p>\\]</p>",
  ].join("");

  await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    const r = document.createRange();
    r.selectNodeContents(pm);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    pm.focus();
  })()`);
  await dispatchPaste(htmlLiteral, "fallback");

  const htmlLitRes = await ev(`(() => {
    const pm = document.querySelector(".ProseMirror");
    return {
      inlineLatex: [...pm.querySelectorAll('[data-type="inline-math"]')].map((e) => e.getAttribute("data-latex")),
      blockLatex: [...pm.querySelectorAll('[data-type="block-math"]')].map((e) => e.getAttribute("data-latex")),
      errCount: pm.querySelectorAll("[data-template-error]").length,
    };
  })()`);
  assert.deepEqual(htmlLitRes.inlineLatex, ["a_n"]);
  assert.deepEqual(htmlLitRes.blockLatex, [
    "b_n = c_n",
    "\\int_0^1 x\\,dx = \\frac{1}{2}",
    "x^2 + y^2 = 1",
  ]);
  assert.equal(htmlLitRes.errCount, 0);
  console.log("[PASS] 4. HTML literal \\[...\\] (<br>/cross-block/inline) and \\(...\\) convert cleanly");

  // ── 场景 5：代码块内粘贴 \(...\) 与 \[...\] 保持字面量不改写 ──
  await switchMode("源码");
  await waitFor(`Boolean(document.querySelector(".cm-content"))`, "source visible for codeblock setup");
  await ev(`(() => {
    const cm = document.querySelector(".cm-content");
    cm.focus();
  })()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", modifiers: 2, key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 2, key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
  await send("Input.insertText", { text: "```tex\ninit\n```" });
  await sleep(250);
  await switchMode("即时");
  await waitFor(`Boolean(document.querySelector(".ProseMirror pre code"))`, "codeBlock rendered");
  await ev(`(() => {
    const code = document.querySelector(".ProseMirror pre code");
    const r = document.createRange();
    r.selectNodeContents(code);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    document.querySelector(".ProseMirror").focus();
  })()`);
  await dispatchPaste(null, "\n\\(a+b\\) and \\[c+d\\]");
  const codeBlockText = await ev(`document.querySelector(".ProseMirror pre code")?.textContent || ""`);
  assert.ok(codeBlockText.includes("\\(a+b\\)"), `CodeBlock should keep \\(a+b\\): ${codeBlockText}`);
  assert.ok(codeBlockText.includes("\\[c+d\\]"), `CodeBlock should keep \\[c+d\\]: ${codeBlockText}`);
  console.log("[PASS] 5. Pasting inside a codeBlock preserves \\(...\\) and \\[...\\] literally");

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${JSON.stringify(pageErrors)}`);
  console.log("\nALL 5 CREATE-NO-FLASH & CHATGPT-LATEX-PASTE CHECKS PASSED!");
} finally {
  ws?.close();
  if (targetId) await fetch(`${CDP_BASE}/json/close/${targetId}`).catch(() => {});
  serverProc.kill();
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
