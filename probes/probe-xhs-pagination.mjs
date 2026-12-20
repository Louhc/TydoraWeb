import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_PATHS = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
assert(browserPath, "未找到 Edge/Chrome");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-xhs-paginate-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "profile");

let server, browser, ws;
try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    siteOrigin: "http://127.0.0.1",
    buildId: "dev",
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const noHrMd = [
    "---",
    "title: 无分割线智能分页测试",
    "tags: [xhs]",
    "---",
    "",
    "# 无分割线智能分页测试",
    "",
    "## 第一章：背景与动机",
    "",
    "这是第一章的第一段内容，用来测试封面提取 H1 之后正文卡片是否从完整页高开始，并且不会丢失高度或产生多余留白。",
    "",
    "这是第一章的第二段内容，进一步填充第一张正文卡片，让第二章标题自然落在第一张卡片的下半区，触发章节优先换卡。",
    "",
    "- 要点一：章节标题优先换卡",
    "- 要点二：绝不把标题孤立在卡片底部",
    "",
    "## 第二章：公式与代码块保护",
    "",
    "下面是一段块级数学公式，不应在分页时被横向切穿：",
    "",
    "$$",
    "\\sum_{k=1}^{n} k^2 = \\frac{n(n+1)(2n+1)}{6}",
    "$$",
    "",
    "```js",
    "function paginate(blocks) {",
    "  return blocks.filter(Boolean);",
    "}",
    "```",
    "",
    "## 第三章：表格与结尾均衡",
    "",
    "| 指标 | 表现 |",
    "| --- | --- |",
    "| 防孤立标题 | 已启用 |",
    "| 尾页均衡 | 已启用 |",
    "",
    "最后一段总结文字，确保末尾不会出现仅有一行字的孤儿卡片。",
  ].join("\n");

  const withHrMd = [
    "---",
    "title: 分割线分页测试",
    "tags: [xhs]",
    "---",
    "",
    "## 卡片一",
    "",
    "第一张卡片内容。",
    "",
    "---",
    "",
    "## 卡片二",
    "",
    "第二张卡片内容。",
  ].join("\n");

  for (const [slug, title, md] of [
    ["xhs-no-hr", "无分割线智能分页测试", noHrMd],
    ["xhs-with-hr", "分割线分页测试", withHrMd],
  ]) {
    const res = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, title, md }),
    });
    assert.equal(res.status, 201);
  }

  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "about:blank",
  ], { stdio: "ignore" });

  let cdpPort;
  for (let i = 0; i < 80; i++) {
    const p = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(p)) {
      cdpPort = Number(fs.readFileSync(p, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, "CDP 未启动");
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => {
    const i = ++id;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

  await send("Runtime.enable");
  await send("Page.enable");

  async function inspectXhsFor(slug) {
    await send("Page.navigate", { url: `${base}/edit/?file=${slug}` });
    for (let i = 0; i < 60; i++) {
      if (await ev(`!!document.querySelector('.tiptap')`)) break;
      await sleep(100);
    }
    await ev(`(() => {
      const rightBtn = document.querySelector('button[aria-label="切换右侧栏"]');
      if (rightBtn && rightBtn.getAttribute('aria-expanded') !== 'true') rightBtn.click();
    })()`);
    await sleep(150);
    await ev(`document.querySelector('#right-tab-meta')?.click()`);
    await sleep(150);
    await ev(`(() => {
      const btn = Array.from(document.querySelectorAll('section.export-actions button')).find((b) => b.textContent?.includes('小红书卡片'));
      btn?.click();
    })()`);

    for (let i = 0; i < 60; i++) {
      const count = await ev(`document.querySelectorAll('.xhs-card-dom-host .xhs-card').length`);
      if (count > 0) break;
      await sleep(100);
    }
    await sleep(250);

    return ev(`(() => {
      const cards = Array.from(document.querySelectorAll('.xhs-card-dom-host .xhs-card'));
      return cards.map((card, idx) => {
        const isCover = !!card.querySelector('.xhs-card-cover');
        if (isCover) {
          return { idx, isCover: true, title: card.querySelector('.xhs-card-cover-title')?.textContent?.trim() };
        }
        const viewport = card.querySelector('div[style*="overflow:hidden"], div[style*="overflow: hidden"]');
        const vr = viewport.getBoundingClientRect();
        const blocks = Array.from(card.querySelectorAll('.tiptap > *')).filter((el) => {
          const r = el.getBoundingClientRect();
          return r.height > 0 && r.bottom > vr.top + 4 && r.top < vr.bottom - 4;
        });
        const visibleTags = blocks.map((el) => el.tagName);
        const lastVisibleTag = visibleTags[visibleTags.length - 1] || null;
        return {
          idx,
          isCover: false,
          viewportHeight: Math.round(vr.height),
          visibleCount: blocks.length,
          firstVisibleTag: visibleTags[0] || null,
          lastVisibleTag,
          firstText: blocks[0]?.textContent?.trim().slice(0, 30) || "",
          lastText: blocks[blocks.length - 1]?.textContent?.trim().slice(0, 30) || "",
        };
      });
    })()`);
  }

  const noHrCards = await inspectXhsFor("xhs-no-hr");
  console.log("[no-hr cards]", JSON.stringify(noHrCards, null, 2));
  assert.ok(noHrCards.length >= 3, `无分割线文档应切出封面+多张正文卡，实际=${noHrCards.length}`);
  assert.equal(noHrCards[0].isCover, true);
  assert.equal(noHrCards[0].title, "无分割线智能分页测试");
  const bodyCards = noHrCards.slice(1);
  for (const card of bodyCards) {
    assert.ok(card.visibleCount > 0, `第 ${card.idx} 张卡片为空`);
    assert.ok(
      !/^H[1-6]$/.test(card.lastVisibleTag || ""),
      `第 ${card.idx} 张卡片末尾出现孤立标题：${card.lastVisibleTag} (${card.lastText})`,
    );
  }
  console.log("[PASS] 无分割线文档智能分页无孤立标题、章节自然换卡、尾页无空卡");

  const withHrCards = await inspectXhsFor("xhs-with-hr");
  console.log("[with-hr cards]", JSON.stringify(withHrCards, null, 2));
  assert.equal(withHrCards.length, 2, `有分割线文档应严格按 --- 切为 2 张，实际=${withHrCards.length}`);
  assert.equal(withHrCards[0].isCover, false);
  console.log("[PASS] 有分割线文档仍严格按 --- 切分");
} finally {
  if (ws) try { ws.close(); } catch {}
  if (browser) { browser.kill(); await sleep(300); }
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
