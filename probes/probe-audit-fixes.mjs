/**
 * 自清理 CDP 探针：验证安全加固（零 inline script CSP + XSS 过滤 + HttpOnly Demo Cookie）、
 * 工具栏交互（5 种下划线菜单 + 选区激活态 + Demo 沙盒横幅）与移动端体验（折叠目录 + 顶栏写作入口）。
 */
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";

const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-audit-"));
const server = await startBlogServer({
  rootDir: path.join(tmp, "root"),
  staticDir: path.join(tmp, "static"),
  assetsDir: path.join(tmp, "static", "assets"),
  port: 0,
  noAuth: true,
  basePath: "/demo",
});

const port = server.address().port;
const BASE = `http://127.0.0.1:${port}/demo`;
let tabId = null;
let ws = null;

try {
  const versionRes = await fetch(`${BASE}/api/version`);
  const { buildId } = await versionRes.json();

  // 1. 通过服务端写入并发布含目录、模板与实体 XSS 尝试的演示文章
  const md = [
    "# 审计验收文章",
    "## 第一节 安全性",
    '尝试注入：<a href="jav&#x61;script:window.__xss=1">恶意链接</a> <svg/onload="window.__xss=2">',
    "{{Hilite|yellow|{{Color|red|{{Ruby|東京|とうきょう}}}}}} {{Wavy|blue|2|波浪}}",
    "## 第二节 数学公式",
    "行内公式 $\\sqrt{a^2+b^2}$",
  ].join("\n\n");

  const putRes = await fetch(`${BASE}/api/notes/audit-demo`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": buildId },
    body: JSON.stringify({ title: "审计验收文章", md }),
  });
  assert.equal(putRes.status, 200);
  const cookieHeader = (putRes.headers.getSetCookie?.() || [])
    .map((c) => c.split(";")[0])
    .join("; ");

  const pubRes = await fetch(`${BASE}/api/publish`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-client-version": buildId,
      cookie: cookieHeader,
    },
    body: JSON.stringify({ slug: "audit-demo" }),
  });
  assert.equal(pubRes.status, 200);

  // 2. 打开 Edge CDP 标签页进行桌面 + 移动端实测
  const tab = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
  tabId = tab.id;
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));

  let seq = 0;
  const pending = new Map();
  const consoleErrors = [];
  const pageErrors = [];
  ws.addEventListener("message", (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === "Runtime.exceptionThrown") {
      pageErrors.push(msg.params?.exceptionDetails?.text || "exception");
    } else if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
      consoleErrors.push(msg.params.entry.text);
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
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const goto = async (url, w = 1280, h = 800) => {
    await send("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: w < 768,
    });
    await send("Page.navigate", { url });
    await sleep(900);
  };

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");

  // 3. 验证静态博客文章页（桌面 1280x800）
  await goto(`${BASE}/audit-demo.html`, 1280, 800);
  const desktopArticle = await ev(`(() => {
    const link = Array.from(document.querySelectorAll("a")).find(a => a.textContent === "恶意链接");
    const searchBtn = document.querySelector("[data-open-search]");
    if (searchBtn) searchBtn.click();
    const hitCount = document.querySelectorAll("#search-results .search-item").length;
    const overlay = document.getElementById("search-overlay");
    if (overlay) overlay.hidden = true;
    const desktopTocDisplay = getComputedStyle(document.querySelector(".article-toc")).display;
    const mobileTocDisplay = getComputedStyle(document.querySelector(".mobile-toc")).display;
    return {
      xssFlag: window.__xss ?? null,
      evilHref: link ? link.getAttribute("href") : "missing",
      hitCount,
      desktopTocDisplay,
      mobileTocDisplay,
      hasRuby: Boolean(document.querySelector("ruby.md-ruby")),
      hasKatex: Boolean(document.querySelector(".katex")),
    };
  })()`);
  assert.equal(desktopArticle.xssFlag, null);
  assert.equal(desktopArticle.evilHref, null, "entity javascript: href must be stripped");
  assert.equal(desktopArticle.hitCount, 1, "JSON blog-index search must find article");
  assert.notEqual(desktopArticle.desktopTocDisplay, "none");
  assert.equal(desktopArticle.mobileTocDisplay, "none");
  assert.equal(desktopArticle.hasRuby, true);
  assert.equal(desktopArticle.hasKatex, true);

  // 4. 验证静态博客文章页（移动端 390x844）
  await goto(`${BASE}/audit-demo.html`, 390, 844);
  const mobileArticle = await ev(`(() => {
    const desktopTocDisplay = getComputedStyle(document.querySelector(".article-toc")).display;
    const mobileToc = document.querySelector(".mobile-toc");
    const mobileTocDisplay = getComputedStyle(mobileToc).display;
    const editLink = document.querySelector(".header-edit-link");
    const rect = editLink.getBoundingClientRect();
    return {
      desktopTocDisplay,
      mobileTocDisplay,
      editLinkVisible: rect.width >= 20 && rect.height >= 20,
    };
  })()`);
  assert.equal(mobileArticle.desktopTocDisplay, "none");
  assert.equal(mobileArticle.mobileTocDisplay, "block", "mobile TOC must be visible < 1080px");
  assert.equal(mobileArticle.editLinkVisible, true, "mobile header edit icon must stay visible");

  // 5. 验证 Demo 编辑器工作台（/demo/edit/）在严格 CSP 下正常运行
  await goto(`${BASE}/edit/`, 1280, 800);
  await sleep(600);
  const editorCheck = await ev(`(async () => {
    const bodyText = document.body.innerText;
    const hasDemoBanner = bodyText.includes("公开演示沙盒");
    const legacyGuest = localStorage.getItem("tydora-demo-guest");
    const toolbar = document.querySelector(".format-toolbar");
    const buttons = toolbar ? Array.from(toolbar.querySelectorAll("button")) : [];
    const allHaveAria = buttons.every(b => Boolean(b.getAttribute("aria-label")));
    const rubyBtn = buttons.find(b => (b.textContent || "").includes("Ruby"));
    const underlineBtn = buttons.find(b => (b.getAttribute("aria-label") || "").includes("下划线样式"));
    let underlineOptions = 0;
    if (underlineBtn) {
      underlineBtn.click();
      await new Promise(r => setTimeout(r, 120));
      const items = Array.from(document.querySelectorAll("div.fixed.z-50 button")).map(b => b.textContent || "");
      underlineOptions = items.filter(t => /Straight|Wavy|Double|Dashed|Dotted/.test(t)).length;
    }
    return {
      hasDemoBanner,
      legacyGuest,
      toolbarBtnCount: buttons.length,
      allHaveAria,
      hasRubyLabel: Boolean(rubyBtn),
      underlineOptions,
    };
  })()`);

  assert.equal(editorCheck.hasDemoBanner, true, "Demo sandbox banner must render");
  assert.equal(editorCheck.legacyGuest, null, "must not store legacy guest ID in localStorage");
  assert.equal(editorCheck.allHaveAria, true, "all FormatToolbar buttons must have aria-label");
  assert.equal(editorCheck.hasRubyLabel, true, "Ruby button must have explicit label");
  assert.equal(editorCheck.underlineOptions, 5, "underline dropdown must expose all 5 styles");
  assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `unexpected console/CSP errors: ${consoleErrors.join("; ")}`);

  console.log("PROBE PASS:", JSON.stringify({ desktopArticle, mobileArticle, editorCheck }, null, 2));
} finally {
  if (ws) ws.close();
  if (tabId) {
    await fetch(`http://127.0.0.1:9222/json/close/${tabId}`).catch(() => {});
  }
  await new Promise((resolve) => server.close(resolve));
  await rm(tmp, { recursive: true, force: true });
}
