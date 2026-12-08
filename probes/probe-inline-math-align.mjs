/**
 * 自清理 CDP 探针：验证行内 KaTeX 公式基线对齐（静态博客 + 编辑器），
 * 覆盖纯数字、算式、上下标、分式、根号、求和/积分等复杂行内公式，并确保块级公式居中不受影响。
 */
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

const browserBin = BROWSER_CANDIDATES.find((p) => existsSync(p));
assert(browserBin, "未找到可用的 Chrome/Edge 可执行文件");

const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-math-align-"));
const profileDir = path.join(tmp, "profile");

const server = await startBlogServer({
  rootDir: path.join(tmp, "root"),
  staticDir: path.join(tmp, "static"),
  assetsDir: path.join(tmp, "static", "assets"),
  port: 0,
  noAuth: true,
  basePath: "",
});

const port = server.address().port;
const BASE = `http://127.0.0.1:${port}`;

const browserProc = spawn(
  browserBin,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1280,900",
    "about:blank",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);

const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  const onData = (chunk) => {
    buf += chunk.toString();
    const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) {
      browserProc.stderr.off("data", onData);
      resolve(m[1]);
    }
  };
  browserProc.stderr.on("data", onData);
  setTimeout(() => reject(new Error("Browser CDP startup timeout")), 15000);
});

const debugOrigin = new URL(wsUrl).origin.replace(/^ws:/, "http:");

async function connectTab() {
  const targets = await (await fetch(`${debugOrigin}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page");
  assert(pageTarget, "No page target");
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.result?.exceptionDetails) {
      throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    }
    return r.result?.result?.value;
  };
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1200,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  return { ws, send, ev };
}

try {
  const { buildId } = await (await fetch(`${BASE}/api/version`)).json();
  const md = [
    "# 行内公式基线对齐验收",
    "",
    "1. 普通数字对比 3 + 1 + 117 + 6 = 127 字符的地址。",
    "2. 第二条对照。",
    "3. 最终拼出总长 $3 + 1 + 117 + 6 = 127$ 字符的地址。",
    "",
    "基线测试：123 vs $123$，abc vs $abc$，上下标 $x_i^2$ 与 $x^{2^3}$，分式 $\\frac{a}{b}$ 与 $\\frac{a+b}{c+d}$，根号 $\\sqrt{a^2+b^2}$ 与 $\\sqrt{\\frac{x_i^2+1}{y}}$，求和 $\\sum_{i=1}^n a_i$，积分 $\\int_0^\\infty e^{-x}\\,dx$ 结尾。",
    "",
    "$$",
    "E = mc^2 + \\frac{a}{b} + \\sqrt{x_i^2}",
    "$$",
  ].join("\n");

  const createRes = await fetch(`${BASE}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ slug: "math-align-verify", title: "行内公式基线对齐验收", md }),
  });
  assert.equal(createRes.status, 201);
  const cookieHeader = (createRes.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");

  const pubRes = await fetch(`${BASE}/api/publish`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-client-version": buildId, cookie: cookieHeader },
    body: JSON.stringify({ slug: "math-align-verify" }),
  });
  assert.equal(pubRes.status, 200);

  const { ws, send, ev } = await connectTab();

  // 1. 静态博客验证
  await send("Page.navigate", { url: `${BASE}/math-align-verify.html` });
  await new Promise((r) => setTimeout(r, 1000));
  await ev(`document.fonts.ready`);

  const blogResult = await ev(`(() => {
    const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((l) => l.getAttribute('href') || '');
    const katexIdx = links.findIndex((h) => h.includes('katex.min.css'));
    const proseIdx = links.findIndex((h) => h.includes('prose.css'));

    const measureRow = (container, selector) => {
      const items = Array.from(container.querySelectorAll(selector));
      return items.map((el) => {
        // 在公式紧邻前插入 0 高 baseline 探针，保证同行比较（跨折行依然准确）
        const probeBefore = document.createElement('span');
        probeBefore.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;';
        el.parentNode.insertBefore(probeBefore, el);
        const parentBaseY = probeBefore.getBoundingClientRect().bottom;
        probeBefore.remove();

        const base = el.querySelector('.katex-html .base');
        const probeIn = document.createElement('span');
        probeIn.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;';
        base.appendChild(probeIn);
        const mathBaseY = probeIn.getBoundingClientRect().bottom;
        probeIn.remove();

        const cs = getComputedStyle(el);
        return {
          tex: el.querySelector('annotation')?.textContent || '',
          display: cs.display,
          verticalAlign: cs.verticalAlign,
          overflowY: cs.overflowY,
          baselineDiffPx: +(mathBaseY - parentBaseY).toFixed(3),
        };
      });
    };

    const li3 = document.querySelectorAll('.prose li')[2];
    const pTest = Array.from(document.querySelectorAll('.prose p')).find((p) => p.textContent.includes('基线测试'));
    const block = document.querySelector('.prose .tydora-math-block');
    const blockCs = getComputedStyle(block);
    const blockDisplay = block.querySelector('.katex-display');
    const blockDisplayCs = getComputedStyle(blockDisplay);

    return {
      katexBeforeProse: katexIdx !== -1 && proseIdx !== -1 && katexIdx < proseIdx,
      li3Maths: measureRow(li3, '.tydora-math-inline'),
      pMaths: measureRow(pTest, '.tydora-math-inline'),
      block: {
        textAlign: blockCs.textAlign,
        borderTopWidth: blockCs.borderTopWidth,
        backgroundColor: blockCs.backgroundColor,
        displayMathTextAlign: blockDisplayCs.textAlign,
        displayMathDisplay: blockDisplayCs.display,
      },
    };
  })()`);

  assert.equal(blogResult.katexBeforeProse, true, "静态博客 katex.min.css 应在 prose.css 之前加载");
  assert.equal(blogResult.li3Maths.length, 1);
  assert.equal(blogResult.pMaths.length, 10);
  for (const m of [...blogResult.li3Maths, ...blogResult.pMaths]) {
    assert.equal(m.display, "inline", `静态博客行内公式应为 inline: ${m.tex}`);
    assert.equal(m.verticalAlign, "baseline", `静态博客行内公式应为 baseline: ${m.tex}`);
    assert.ok(Math.abs(m.baselineDiffPx) <= 0.25, `静态博客公式 ${m.tex} 基线偏移过大: ${m.baselineDiffPx}px`);
  }
  assert.equal(blogResult.block.textAlign, "center");
  assert.equal(blogResult.block.borderTopWidth, "0px", "静态博客块级公式应无边框");
  assert.equal(blogResult.block.backgroundColor, "rgba(0, 0, 0, 0)", "静态博客块级公式应无底色");
  assert.equal(blogResult.block.displayMathTextAlign, "center");
  assert.equal(blogResult.block.displayMathDisplay, "block");

  // 2. Web 编辑器验证
  await send("Page.navigate", { url: `${BASE}/edit/` });
  await new Promise((r) => setTimeout(r, 2000));
  await ev(`document.fonts.ready`);

  const editorResult = await ev(`(async () => {
    const item = Array.from(document.querySelectorAll('button, [role="treeitem"], .sidebar-item, li, div'))
      .find((el) => el.children.length === 0 && el.textContent?.trim() === '行内公式基线对齐验收');
    if (item) item.click();
    await new Promise((r) => setTimeout(r, 800));

    const ed = document.querySelector('.tiptap-editor');
    const measureRow = (container) => {
      const items = Array.from(container.querySelectorAll('span.tiptap-mathematics-render'));
      return items.map((el) => {
        const probeBefore = document.createElement('span');
        probeBefore.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;';
        el.parentNode.insertBefore(probeBefore, el);
        const parentBaseY = probeBefore.getBoundingClientRect().bottom;
        probeBefore.remove();

        const base = el.querySelector('.katex-html .base');
        const probeIn = document.createElement('span');
        probeIn.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;';
        base.appendChild(probeIn);
        const mathBaseY = probeIn.getBoundingClientRect().bottom;
        probeIn.remove();

        const cs = getComputedStyle(el);
        return {
          latex: el.getAttribute('data-latex') || '',
          display: cs.display,
          verticalAlign: cs.verticalAlign,
          overflow: cs.overflow,
          baselineDiffPx: +(mathBaseY - parentBaseY).toFixed(3),
        };
      });
    };

    const li3 = ed.querySelectorAll('li')[2];
    const pTest = Array.from(ed.querySelectorAll('p')).find((p) => p.textContent.includes('基线测试'));
    const block = ed.querySelector('div.tiptap-mathematics-render');
    const blockCs = getComputedStyle(block);
    const blockKatex = block.querySelector('.katex');
    const blockRect = block.getBoundingClientRect();
    const blockKatexRect = blockKatex.getBoundingClientRect();

    return {
      li3Maths: measureRow(li3),
      pMaths: measureRow(pTest),
      block: {
        display: blockCs.display,
        textAlign: blockCs.textAlign,
        centerOffsetPx: +Math.abs((blockKatexRect.left + blockKatexRect.width / 2) - (blockRect.left + blockRect.width / 2)).toFixed(2),
      },
    };
  })()`);

  assert.equal(editorResult.li3Maths.length, 1);
  assert.equal(editorResult.pMaths.length, 10);
  for (const m of [...editorResult.li3Maths, ...editorResult.pMaths]) {
    assert.equal(m.verticalAlign, "baseline", `编辑器行内公式应为 baseline: ${m.latex}`);
    assert.equal(m.overflow, "visible", `编辑器行内公式不应裁切: ${m.latex}`);
    assert.ok(Math.abs(m.baselineDiffPx) <= 0.25, `编辑器公式 ${m.latex} 基线偏移过大: ${m.baselineDiffPx}px`);
  }
  assert.equal(editorResult.block.display, "block");
  assert.equal(editorResult.block.textAlign, "center");
  assert.ok(editorResult.block.centerOffsetPx <= 2, `编辑器块级公式应居中: offset=${editorResult.block.centerOffsetPx}px`);

  console.log("PASS probe-inline-math-align", {
    blogChecked: blogResult.li3Maths.length + blogResult.pMaths.length,
    editorChecked: editorResult.li3Maths.length + editorResult.pMaths.length,
    maxBlogDiffPx: Math.max(...[...blogResult.li3Maths, ...blogResult.pMaths].map((m) => Math.abs(m.baselineDiffPx))),
    maxEditorDiffPx: Math.max(...[...editorResult.li3Maths, ...editorResult.pMaths].map((m) => Math.abs(m.baselineDiffPx))),
  });

  ws.close();
} catch (err) {
  console.error("FAIL probe-inline-math-align:", err);
  process.exitCode = 1;
} finally {
  try {
    browserProc.kill("SIGKILL");
  } catch {}
  await Promise.race([
    new Promise((r) => browserProc.once("exit", r)),
    new Promise((r) => setTimeout(r, 1000)),
  ]);
  await new Promise((r) => server.close(r));
  await new Promise((r) => setTimeout(r, 200));
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
  process.exit(process.exitCode || 0);
}
