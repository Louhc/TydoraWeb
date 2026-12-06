// 自清理端到端验证探针：验证以下 7 项改动
// 1) 前台博客渲染：{{Wavy|||... $w$ ...}} / $|x|>0$ / `{{Ruby}}` / {{Hilite|...|`code`}}
// 2) 超链接再次点击不收起而是移动光标，仅离开时收起
// 3) 点击 LaTeX 块级/行内公式弹出美化 MathDialog 并可编辑更新
// 4) 导出为卡片：改名、灰色图标、真实预览图可见（宽/高 > 150、opacity = 1）
// 5) 即时 ↔ 源码模式切换保持光标与视口滚动位置对应
// 6) 左侧栏已移除「取消全部折叠」按键
// 7) 移动端（390x844）Dashboard 适配与 <hr> 分隔线高度/底色修复

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const EDGE_PATHS = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

function findBrowser() {
  for (const p of EDGE_PATHS) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("未找到 Edge/Chrome 浏览器可执行文件");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error(`等待 ${url} 超时`);
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (e) => reject(e));
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.errors.push(msg.params?.exceptionDetails?.text || JSON.stringify(msg.params));
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }
  async clickAt(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left" });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

// ── 1. 验证静态博客 Markdown 渲染器（shared.mjs） ─────────────────────────
async function verifyBlogRenderer() {
  const { renderTydoraMarkdown } = await import(`file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`);

  const sample1 = "The ciphertext {{Wavy|||can be decrypted by **anyone** who possesses a valid witness $w$ satisfying an NP relation}}:";
  const r1 = renderTydoraMarkdown(sample1);
  assert(!r1.html.includes("data-template-error"), `Wavy+math 不应产生错误块，实际：${r1.html}`);
  assert(r1.html.includes('class="md-underline"'), "缺少 md-underline");
  assert(r1.html.includes('data-style="wavy"'), "缺少 wavy 样式");
  assert(r1.html.includes("<strong>anyone</strong>"), "缺少粗体 anyone");
  assert(r1.html.includes("tydora-math-inline") && r1.html.includes("katex"), "缺少 KaTeX 行内公式");
  assert(r1.hasMath === true, "hasMath 应为 true");

  const sample2 = "Check {{Wavy|||for $|x| > 0$ and $\\frac{{a}}{{b}}$}} end.";
  const r2 = renderTydoraMarkdown(sample2);
  assert(!r2.html.includes("data-template-error"), `Wavy+管道/双花括号公式不应报错：${r2.html}`);
  assert(r2.html.includes('data-style="wavy"') && r2.html.includes("tydora-math-inline"), "应正确渲染含管道公式");

  const sample3 = "Code: `{{Ruby|文字|Ruby}}` and {{Hilite|yellow|call `foo()` now}}";
  const r3 = renderTydoraMarkdown(sample3);
  assert(r3.html.includes("<code>{{Ruby|文字|Ruby}}</code>"), `代码段内模板不应被解析：${r3.html}`);
  assert(r3.html.includes("<mark") && r3.html.includes("<code>foo()</code>"), `模板内代码段应正常渲染：${r3.html}`);

  console.log("[PASS] 1. 前台博客渲染器：Wavy + 行内公式 / 管道公式 / 代码段保护全部通过");
}

// ── 2–7. 启动隔离测试服务器 + 无头 Edge 进行真实 DOM/CDP 探针验证 ────────────
async function main() {
  await verifyBlogRenderer();

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-probe-"));
  const blogDir = path.join(tmpRoot, "blog");
  const vaultDir = path.join(blogDir, "vault");
  const staticDir = path.join(tmpRoot, "static");
  const profileDir = path.join(tmpRoot, "edge-profile");
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(staticDir, { recursive: true });

  const { createTydoraDocument, serializeTydoraDocument } = await import(
    `file:///${path.join(ROOT, "server/dist/shared.mjs").replace(/\\/g, "/")}`
  );

  const longParagraphs = Array.from({ length: 28 }, (_, i) =>
    `## 第 ${i + 1} 节\n\n这是第 ${i + 1} 节测试段落，用于验证即时模式与源码模式切换时的光标与视口滚动同步锚点（ANCHOR_${i + 1}）。`,
  ).join("\n\n");

  const testMd = [
    "第一段普通文字，用于点击收起超链接。",
    "",
    "访问 [ExampleLinkText](https://example.com/path) 测试超链接点击不收起。",
    "",
    "行内公式 $a^2 + b^2 = c^2$ 与波浪线 {{Wavy|||witness $w$ satisfying}}。",
    "",
    "$$",
    "E = mc^2",
    "$$",
    "",
    "---",
    "",
    longParagraphs,
    "",
  ].join("\n");

  fs.writeFileSync(
    path.join(vaultDir, "probe-note.tydora"),
    serializeTydoraDocument(createTydoraDocument({ title: "探针测试笔记", body: testMd })),
    "utf8",
  );
  fs.writeFileSync(
    path.join(vaultDir, "second-note.tydora"),
    serializeTydoraDocument(createTydoraDocument({ title: "第二篇", body: "内容二\n" })),
    "utf8",
  );
  // 写入一个已折叠项，验证侧栏不再出现「取消全部折叠」按键
  fs.writeFileSync(
    path.join(blogDir, "tree-markers.json"),
    JSON.stringify({ folded: ["second-note"], starred: [] }),
    "utf8",
  );

  const serverPort = 39482;
  const cdpPort = 9342;

  const srv = spawn(process.execPath, [path.join(ROOT, "server/blog-server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      BLOG_PORT: String(serverPort),
      BLOG_ROOT: blogDir,
      BLOG_STATIC: staticDir,
      BLOG_NO_AUTH: "1",
      BLOG_BASE: "",
    },
    stdio: "pipe",
  });

  let browser = null;
  let cdp = null;

  try {
    await waitForHttp(`http://127.0.0.1:${serverPort}/api/version`);

    const browserExe = findBrowser();
    browser = spawn(
      browserExe,
      [
        "--headless=new",
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${profileDir}`,
        "--window-size=1280,820",
        "--no-first-run",
        "--no-default-browser-check",
        `http://127.0.0.1:${serverPort}/edit/?file=probe-note`,
      ],
      { stdio: "ignore" },
    );

    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`);
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === "page");
    assert(pageTarget?.webSocketDebuggerUrl, "未获取到 CDP 页面目标");

    cdp = new CDP(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");

    // 等待编辑器加载 probe-note 完成
    for (let i = 0; i < 40; i++) {
      const ready = await cdp.eval(`!!document.querySelector(".tiptap-editor a[href='https://example.com/path']")`);
      if (ready) break;
      await sleep(150);
    }
    const diag = await cdp.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 300), htmlLen: document.body?.innerHTML?.length })`);
    assert(
      await cdp.eval(`!!document.querySelector(".tiptap-editor a[href='https://example.com/path']")`),
      `编辑器未能渲染测试笔记: ${JSON.stringify(diag)} errors=${JSON.stringify(cdp.errors)}`,
    );

    // ── 验证 6：侧栏无「取消全部折叠」按键 ──
    const hasUnfoldAllBtn = await cdp.eval(`!!document.querySelector('button[title="取消全部折叠"]')`);
    assert.equal(hasUnfoldAllBtn, false, "侧栏工具栏仍存在「取消全部折叠」按键");
    console.log("[PASS] 6. 左侧栏工具栏已移除「取消全部折叠」按键");

    // ── 验证 2：超链接点击展开，再次点击不收起且移动光标，离开后收起 ──
    const linkRect = await cdp.eval(`(() => {
      const a = document.querySelector(".tiptap-editor a[href='https://example.com/path']");
      const r = a.getBoundingClientRect();
      return { x: r.left + r.width * 0.25, y: r.top + r.height / 2 };
    })()`);
    await cdp.clickAt(linkRect.x, linkRect.y);
    await sleep(120);

    const expanded1 = await cdp.eval(`(() => {
      const span = document.querySelector("[data-link-source]");
      if (!span) return null;
      const r = span.getBoundingClientRect();
      const sel = window.getSelection();
      return {
        text: span.textContent,
        offset1: sel?.anchorOffset ?? -1,
        rightClickX: r.left + r.width * 0.8,
        y: r.top + r.height / 2,
      };
    })()`);
    assert(expanded1 && expanded1.text.includes("ExampleLinkText"), "首次点击应展开超链接字面量");

    // 再次点击已展开超链接的不同位置（偏右）
    await cdp.clickAt(expanded1.rightClickX, expanded1.y);
    await sleep(120);

    const expanded2 = await cdp.eval(`(() => {
      const span = document.querySelector("[data-link-source]");
      const sel = window.getSelection();
      return {
        stillExpanded: !!span,
        offset2: sel?.anchorOffset ?? -1,
      };
    })()`);
    assert.equal(expanded2.stillExpanded, true, "再次点击已展开的超链接不应收起");
    assert(
      expanded2.offset2 > expanded1.offset1,
      `再次点击应移动光标到目标位置（offset1=${expanded1.offset1}, offset2=${expanded2.offset2}）`,
    );

    // 点击第一段普通文字（离开超链接）→ 自动收起回 <a>
    const paraRect = await cdp.eval(`(() => {
      const p = document.querySelector(".tiptap-editor .tiptap p");
      const r = p.getBoundingClientRect();
      return { x: r.left + 30, y: r.top + r.height / 2 };
    })()`);
    await cdp.clickAt(paraRect.x, paraRect.y);
    await sleep(120);

    const afterLeave = await cdp.eval(`({
      hasLiteral: !!document.querySelector("[data-link-source]"),
      hasAnchor: !!document.querySelector(".tiptap-editor a[href='https://example.com/path']"),
    })`);
    assert.equal(afterLeave.hasLiteral, false, "光标离开超链接后应自动收起");
    assert.equal(afterLeave.hasAnchor, true, "收起后应还原为 <a> 渲染态");
    console.log(
      `[PASS] 2. 超链接交互：展开 → 再点击不收起且光标从 ${expanded1.offset1} 移至 ${expanded2.offset2} → 离开后自动收起`,
    );

    // ── 验证 3：点击 LaTeX 块级 & 行内公式弹出美化弹窗并可编辑更新 ──
    const blockMathRect = await cdp.eval(`(() => {
      const el = document.querySelector(".tiptap-editor div.tiptap-mathematics-render");
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp.clickAt(blockMathRect.x, blockMathRect.y);
    await sleep(150);

    const dialogInfo = await cdp.eval(`(() => {
      const dlg = document.querySelector(".math-dialog");
      const ta = document.querySelector(".math-dialog-input");
      const katexEl = document.querySelector(".math-dialog-preview-render .katex");
      return { open: !!dlg, val: ta?.value ?? "", hasPreview: !!katexEl };
    })()`);
    assert.equal(dialogInfo.open, true, "点击块级公式应打开 MathDialog");
    assert.equal(dialogInfo.val.trim(), "E = mc^2", "MathDialog 应预填公式内容");
    assert.equal(dialogInfo.hasPreview, true, "MathDialog 应渲染实时 KaTeX 预览");

    // 修改公式并点击确认
    await cdp.eval(`(() => {
      const ta = document.querySelector(".math-dialog-input");
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(ta, "\\\\int_0^1 x^2 dx = \\\\frac{1}{3}");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(120);
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll(".math-dialog button"));
      const confirm = btns.find((b) => b.textContent?.trim() === "确认");
      confirm?.click();
    })()`);
    await sleep(180);

    const afterMathEdit = await cdp.eval(`(() => {
      const dlg = document.querySelector(".math-dialog");
      const el = document.querySelector(".tiptap-editor div.tiptap-mathematics-render");
      return {
        closed: !dlg,
        latex: el?.getAttribute("data-latex") || el?.textContent || "",
      };
    })()`);
    assert.equal(afterMathEdit.closed, true, "确认后 MathDialog 应关闭");
    assert(afterMathEdit.latex.includes("frac") || afterMathEdit.latex.includes("13"), `块级公式应已更新：${afterMathEdit.latex}`);

    // 点击行内公式也能弹出 MathDialog
    const inlineMathRect = await cdp.eval(`(() => {
      const el = document.querySelector(".tiptap-editor span.tiptap-mathematics-render");
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp.clickAt(inlineMathRect.x, inlineMathRect.y);
    await sleep(150);
    const inlineDialogOpen = await cdp.eval(`document.querySelector(".math-dialog-input")?.value?.includes("a^2")`);
    assert.equal(inlineDialogOpen, true, "点击行内公式也应弹出 MathDialog");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await sleep(100);
    assert.equal(await cdp.eval(`!!document.querySelector(".math-dialog")`), false, "按 Esc 应关闭 MathDialog");
    console.log("[PASS] 3. LaTeX 块级与行内公式点击编辑、实时预览与更新验证通过");

    // ── 验证 5：即时 ↔ 源码模式切换保持光标与视口滚动位置对应 ──
    const beforeSwitch = await cdp.eval(`(() => {
      const sc = document.querySelector(".tiptap-editor");
      const targetH = Array.from(sc.querySelectorAll("h2")).find((h) => h.textContent?.includes("第 15 节"));
      targetH.scrollIntoView({ block: "center" });
      const r = targetH.getBoundingClientRect();
      return { scrollTop: sc.scrollTop, x: r.left + 20, y: r.top + r.height / 2 };
    })()`);
    await cdp.clickAt(beforeSwitch.x, beforeSwitch.y);
    await sleep(120);

    // 切换到源码模式
    await cdp.eval(`document.querySelector('button[title="源码模式 (Ctrl+/)"]')?.click()`);
    await sleep(350);

    const sourcePos = await cdp.eval(`(() => {
      const sc = document.querySelector(".cm-scroller");
      return { scrollTop: sc?.scrollTop ?? 0 };
    })()`);
    assert(sourcePos.scrollTop > 300, `切到源码模式后视口应保持在中间附近而非回顶部，实际 scrollTop=${sourcePos.scrollTop}`);

    // 再切回即时模式
    await cdp.eval(`document.querySelector('button[title="即时渲染 (Ctrl+/)"]')?.click()`);
    await sleep(400);

    const backPos = await cdp.eval(`(() => {
      const sc = document.querySelector(".tiptap-editor");
      return { scrollTop: sc?.scrollTop ?? 0 };
    })()`);
    assert(backPos.scrollTop > 300, `切回即时模式后视口应保持在中间附近而非回顶部，实际 scrollTop=${backPos.scrollTop}`);
    console.log(
      `[PASS] 5. 模式切换位置同步：即时(${Math.round(beforeSwitch.scrollTop)}px) → 源码(${Math.round(sourcePos.scrollTop)}px) → 即时(${Math.round(backPos.scrollTop)}px)`,
    );

    // ── 验证 4：导出为卡片改名、灰色图标、真实预览图可见 ──
    await cdp.eval(`document.querySelector('button[aria-label="切换右侧栏"]')?.click()`);
    await sleep(200);
    await cdp.eval(`(() => {
      const tabs = Array.from(document.querySelectorAll('button[role="tab"]'));
      tabs.find((b) => b.textContent?.includes("更多"))?.click();
    })()`);
    await sleep(150);

    const cardBtnCheck = await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll(".side-right button"));
      const oldBtn = btns.find((b) => b.textContent?.includes("小红书"));
      const newBtn = btns.find((b) => b.textContent?.includes("导出为卡片"));
      const svg = newBtn?.querySelector("svg");
      const iconColor = svg ? getComputedStyle(svg).color : "";
      const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
      return { hasOld: !!oldBtn, hasNew: !!newBtn, iconColor, accent };
    })()`);
    assert.equal(cardBtnCheck.hasOld, false, "不应再出现「小红书」字样");
    assert.equal(cardBtnCheck.hasNew, true, "应改名为「导出为卡片」");
    assert(
      !cardBtnCheck.iconColor.includes("246, 214, 121"),
      `图标应为灰色而非暖黄强调色，实际：${cardBtnCheck.iconColor}`,
    );

    // 点击「导出为卡片」并等待预览构建
    await cdp.eval(`(() => {
      const btns = Array.from(document.querySelectorAll(".side-right button"));
      btns.find((b) => b.textContent?.includes("导出为卡片"))?.click();
    })()`);

    let cardPreview = null;
    for (let i = 0; i < 30; i++) {
      cardPreview = await cdp.eval(`(() => {
        const panel = document.querySelector(".xhs-panel");
        const title = panel?.querySelector(".xhs-panel-title")?.textContent?.trim();
        const hosts = Array.from(document.querySelectorAll(".xhs-card-dom-host"));
        if (!hosts.length) return null;
        const r = hosts[0].getBoundingClientRect();
        const cs = getComputedStyle(hosts[0]);
        return { title, count: hosts.length, w: r.width, h: r.height, opacity: cs.opacity };
      })()`);
      if (cardPreview && cardPreview.w > 100) break;
      await sleep(200);
    }
    assert(cardPreview && cardPreview.count >= 1, "导出为卡片应渲染出卡片预览");
    assert.equal(cardPreview.title, "导出为卡片", "面板标题应为「导出为卡片」");
    assert(cardPreview.w > 200 && cardPreview.h > 250, `卡片预览尺寸异常：${cardPreview.w}x${cardPreview.h}`);
    assert.equal(cardPreview.opacity, "1", "卡片预览应完全可见");
    console.log(
      `[PASS] 4. 导出为卡片：改名与灰色图标(${cardBtnCheck.iconColor})生效，共生成 ${cardPreview.count} 张真实可见预览（首张 ${Math.round(cardPreview.w)}×${Math.round(cardPreview.h)}px）`,
    );

    // 关闭卡片面板
    await cdp.eval(`document.querySelector('button[aria-label="关闭导出卡片面板"]')?.click()`);
    await sleep(150);

    // ── 验证 7：移动端（390×844）Dashboard 适配与 <hr> 分隔线修复 ──
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 3,
      mobile: true,
    });
    await cdp.send("Page.reload");
    for (let i = 0; i < 40; i++) {
      const ok = await cdp.eval(`!!document.querySelector(".tiptap-editor hr")`);
      if (ok) break;
      await sleep(150);
    }

    const mobileCheck = await cdp.eval(`(() => {
      const hr = document.querySelector(".tiptap-editor hr");
      const hrRect = hr.getBoundingClientRect();
      const hrStyle = getComputedStyle(hr);
      const tb = document.querySelector(".format-toolbar");
      const tbRect = tb.getBoundingClientRect();
      const leftAside = document.querySelector(".side-left");
      const rightAside = document.querySelector(".side-right");
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        hrHeight: hrRect.height,
        hrPadTop: hrStyle.paddingTop,
        hrPadBottom: hrStyle.paddingBottom,
        hrBgColor: hrStyle.backgroundColor,
        tbHeight: tbRect.height,
        leftIsMobile: leftAside?.classList.contains("side-mobile"),
        leftHidden: leftAside?.getAttribute("aria-hidden"),
        rightHidden: rightAside?.getAttribute("aria-hidden"),
      };
    })()`);

    assert(mobileCheck.scrollWidth <= mobileCheck.innerWidth, `移动端存在横向溢出：${mobileCheck.scrollWidth} > ${mobileCheck.innerWidth}`);
    assert(mobileCheck.hrHeight <= 4, `分隔线高度异常（不应为大灰框）：${mobileCheck.hrHeight}px`);
    assert.equal(mobileCheck.hrPadTop, "0px", "分隔线不应使用 padding-top");
    assert.equal(mobileCheck.hrPadBottom, "0px", "分隔线不应使用 padding-bottom");
    assert.equal(mobileCheck.hrBgColor, "rgba(0, 0, 0, 0)", "分隔线 backgroundColor 应为透明");
    assert(mobileCheck.tbHeight <= 44, `移动端格式工具栏应为单行横向滚动，实际高度=${mobileCheck.tbHeight}px`);
    assert.equal(mobileCheck.leftIsMobile, true, "移动端侧栏应切换为浮层抽屉模式");
    assert.equal(mobileCheck.leftHidden, "true", "移动端左侧栏默认应收起");
    assert.equal(mobileCheck.rightHidden, "true", "移动端右侧栏默认应收起");

    // 移动端点击打开左侧栏 → 弹出浮层且选择笔记后自动收起
    await cdp.eval(`document.querySelector('button[aria-label="切换左侧文章栏"]')?.click()`);
    await sleep(220);
    const leftOpened = await cdp.eval(`document.querySelector(".side-left")?.getAttribute("aria-hidden")`);
    assert.equal(leftOpened, null, "点击按钮后移动端左侧抽屉应展开");

    await cdp.eval(`document.querySelector('.side-left [data-tree-path="probe-note"]')?.click()`);
    await sleep(220);
    const leftClosedAfterPick = await cdp.eval(`document.querySelector(".side-left")?.getAttribute("aria-hidden")`);
    assert.equal(leftClosedAfterPick, "true", "移动端选中文章后左侧抽屉应自动收起");

    assert.equal(cdp.errors.length, 0, `页面存在运行时异常：${cdp.errors.join("; ")}`);
    console.log(
      `[PASS] 7. 移动端（390×844）：hr 高度=${mobileCheck.hrHeight}px/透明底、格式栏单行(${Math.round(mobileCheck.tbHeight)}px)、抽屉浮层默认收起且选文自动收起、零横向溢出、零异常`,
    );
    console.log("\nALL 7 CHECKS PASSED!");
  } finally {
    if (cdp) cdp.close();
    if (browser) {
      try { browser.kill("SIGKILL"); } catch { /* ignore */ }
    }
    try { srv.kill("SIGKILL"); } catch { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

main().catch((err) => {
  console.error("[FAIL]", err);
  process.exit(1);
});
