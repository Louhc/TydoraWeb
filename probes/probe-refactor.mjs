// 重构后 dev 复核：新 SSG 前台（高亮/注音摘要/字数口径/标签）＋新 Dashboard（深链/发布/自动保存跨文竞态）
import { writeFileSync } from "node:fs";
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); const d = r.result?.data; if (d) writeFileSync(new URL("../archive/shots/" + name, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), Buffer.from(d, "base64")); };
const B = "http://120.77.70.138:3081";
const G = `localStorage.getItem("tydora-dev-guest")`;
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

// A 首页
await send("Page.navigate", { url: B + "/dev/?cb=" + Date.now() });
await sleep(5000);
console.log("A-home", JSON.stringify(await ev(`(() => {
  const items = [...document.querySelectorAll(".post-item")];
  const fmt = items.find(i => i.textContent.includes("格式总览"));
  return {
    items: items.length,
    tagChips: document.querySelectorAll("#tag-filter .post-tag-chip").length,
    fmtExcerpt: fmt ? fmt.querySelector(".post-item-excerpt")?.textContent.slice(0, 60) : null,
    fmtRubyBase: fmt ? fmt.querySelector(".post-item-excerpt")?.textContent.includes("雰囲気") : null,
    fmtWords: fmt ? (fmt.querySelector(".post-item-meta")?.textContent.match(/(\\d+)\\s*字/) || [])[1] : null,
    cssLinks: [...document.querySelectorAll("link[rel=stylesheet]")].map(l => l.href.split("/").pop()),
  };
})()`)));
await shot("refactor-home.png");

// B 文章页
await ev(`[...document.querySelectorAll(".post-item-link")].find(a => a.textContent.includes("格式总览"))?.click()`);
await sleep(4000);
console.log("B-article", JSON.stringify(await ev(`(() => {
  const prose = document.querySelector(".prose");
  const mark = prose?.querySelector("mark");
  const ms = mark ? getComputedStyle(mark) : null;
  const katex = prose?.querySelector(".katex");
  const kr = katex?.getBoundingClientRect(); const pr = prose?.getBoundingClientRect();
  return {
    url: location.pathname,
    markBg: ms ? ms.backgroundColor : null,
    rubyRt: prose?.querySelector("ruby rt")?.textContent || null,
    mathCentered: kr && pr ? Math.abs((pr.x + pr.width / 2) - (kr.x + kr.width / 2)) <= 2 : null,
    codeLangs: [...prose?.querySelectorAll("pre code, .code-head, [data-language]")].slice(0, 4).map(e => e.className || e.dataset.language),
    tocLinks: document.querySelectorAll(".article-toc-nav a").length,
    words: (document.querySelector(".article-meta")?.textContent.match(/(\\d+)\\s*字/) || [])[1] || null,
    tags: [...document.querySelectorAll(".article-header .post-tag-chip")].map(t => t.textContent),
    cssExternal: [...document.querySelectorAll("link[rel=stylesheet]")].map(l => l.href.split("/").pop()),
    inlineStyleKB: Math.round(([...document.querySelectorAll("style")].reduce((a, s) => a + s.textContent.length, 0)) / 1024),
  };
})()`)));
await shot("refactor-article.png");

// C 编辑器深链＋发布
await send("Page.navigate", { url: B + "/dev/edit/?file=" + encodeURIComponent("格式总览") + "&cb=" + Date.now() });
await sleep(7000);
console.log("C-edit", JSON.stringify(await ev(`(() => ({
  edText: document.querySelector(".tiptap-editor")?.innerText.slice(0, 12),
  publishBtn: !![...document.querySelectorAll("button")].find(b => b.textContent.includes("发布")),
}))()`)));
await ev(`[...document.querySelectorAll("button")].find(b => b.textContent.trim().endsWith("发布"))?.click()`);
await sleep(4000);
console.log("C-publish-toast", await ev(`document.body.innerText.match(/《[^》]*》已发布/)?.[0] || null`));
await shot("refactor-editor.png");

// D 自动保存跨文竞态：tmp-a 插入字后立刻切 tmp-b，验 b 不被覆写
const put = (slug, md) => ev(`fetch("/dev/api/notes/" + encodeURIComponent(${JSON.stringify(slug)}), { method: "PUT", headers: { "content-type": "application/json", "x-guest-id": ${G} }, body: JSON.stringify({ title: ${JSON.stringify(slug)}, md: ${JSON.stringify(md)} }) }).then(r => r.status)`);
console.log("D-create", await put("race-tmp-a", "# race-tmp-a\n\n甲原文。\n"), await put("race-tmp-b", "# race-tmp-b\n\n乙原文。\n"));
await send("Page.navigate", { url: B + "/dev/edit/?file=race-tmp-a&cb=" + Date.now() });
await sleep(6000);
await ev(`document.querySelector(".tiptap-editor")?.focus()`);
await send("Input.insertText", { text: "RACE插入" });
await ev(`[...document.querySelectorAll("button")].find(b => b.textContent.includes("race-tmp-b"))?.click()`);
await sleep(1800);
const get = (slug) => ev(`fetch("/dev/api/notes/" + encodeURIComponent(${JSON.stringify(slug)}), { headers: { "x-guest-id": ${G} } }).then(r => r.json()).then(d => d.md)`);
const ma = await get("race-tmp-a"), mb = await get("race-tmp-b");
console.log("D-race", JSON.stringify({ aHasInsert: ma.includes("RACE插入"), bIntact: mb.includes("乙原文") && !mb.includes("RACE插入") && !mb.includes("甲原文") }));
console.log("D-clean", await ev(`fetch("/dev/api/notes/race-tmp-a", { method: "DELETE", headers: { "x-guest-id": ${G} } }).then(r => r.status)`), await ev(`fetch("/dev/api/notes/race-tmp-b", { method: "DELETE", headers: { "x-guest-id": ${G} } }).then(r => r.status)`));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
