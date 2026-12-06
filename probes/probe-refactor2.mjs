// 复核二：块级公式居中（.tydora-math-block）、标签链路（临时篇）、发布流（服务端渲染＋toast）、跨文竞态（真点击）
import { writeFileSync } from "node:fs";
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const B = "http://120.77.70.138:3081";
const G = `localStorage.getItem("tydora-dev-guest")`;
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

// B2 块级公式
await send("Page.navigate", { url: B + "/dev/" + encodeURIComponent("格式总览") + ".html?cb=" + Date.now() });
await sleep(4000);
console.log("B2-math", JSON.stringify(await ev(`(() => {
  const blocks = [...document.querySelectorAll(".tydora-math-block")];
  return blocks.slice(0, 2).map(b => {
    const k = b.querySelector(".katex-display") || b.querySelector(".katex");
    const br = b.getBoundingClientRect(), kr = k.getBoundingClientRect();
    const sc = b.querySelector(".tydora-math-scroll");
    return { dx: Math.round((br.x + br.width / 2) - (kr.x + kr.width / 2)), vScroll: sc ? sc.scrollHeight > sc.clientHeight : null, hScroll: sc ? sc.scrollWidth > sc.clientWidth : null };
  });
})()`)));

// 标签＋发布：临时篇
const md = "# tag-probe\n\n#甲标签 正文与 {{Hilite|yellow|高亮词}}。\n";
console.log("create", await ev(`fetch("/dev/api/notes/tag-probe", { method: "PUT", headers: { "content-type": "application/json", "x-guest-id": ${G} }, body: JSON.stringify({ title: "tag-probe", md: ${JSON.stringify(md)} }) }).then(r => r.status)`));
await send("Page.navigate", { url: B + "/dev/edit/?file=tag-probe&cb=" + Date.now() });
await sleep(6000);
await ev(`[...document.querySelectorAll("button")].find(b => b.textContent.trim().endsWith("发布"))?.click()`);
let toast = null;
for (let i = 0; i < 20 && !toast; i++) { await sleep(300); toast = await ev(`document.body.innerText.match(/《[^》]*》已发布|发布失败[^\\n]*/)?.[0] || null`); }
console.log("publish-toast", toast);
await sleep(1500);
console.log("static", JSON.stringify(await ev(`fetch("/dev/tag-probe.html?cb=" + Date.now()).then(r => r.text()).then(t => ({ ok: t.includes("tag-probe"), mark: /<mark[^>]*background-color[^>]*>/.test(t), tag: t.includes("甲标签") }))`)));
await send("Page.navigate", { url: B + "/dev/?cb=" + Date.now() });
await sleep(4000);
console.log("home-tags", JSON.stringify(await ev(`(() => {
  const chips = [...document.querySelectorAll("#tag-filter .post-tag-chip")].map(c => c.textContent);
  return { chips, probeTags: [...document.querySelectorAll(".post-item")].find(i => i.textContent.includes("tag-probe"))?.querySelector(".post-tags")?.textContent || null };
})()`)));
await ev(`[...document.querySelectorAll("#tag-filter .post-tag-chip")].find(c => c.textContent.includes("甲标签"))?.click()`);
await sleep(800);
console.log("filter", JSON.stringify(await ev(`(() => ({ visible: [...document.querySelectorAll(".post-item")].filter(i => getComputedStyle(i).display !== "none").map(i => i.querySelector(".post-item-title")?.textContent) }))()`)));

// 竞态：真点击落光标
const put = (slug, body) => ev(`fetch("/dev/api/notes/" + encodeURIComponent(${JSON.stringify(slug)}), { method: "PUT", headers: { "content-type": "application/json", "x-guest-id": ${G} }, body: JSON.stringify({ title: ${JSON.stringify(slug)}, md: ${JSON.stringify(body)} }) }).then(r => r.status)`);
console.log("race-create", await put("race-tmp-a", "# race-tmp-a\n\n甲原文。\n"), await put("race-tmp-b", "# race-tmp-b\n\n乙原文。\n"));
await send("Page.navigate", { url: B + "/dev/edit/?file=race-tmp-a&cb=" + Date.now() });
await sleep(6000);
const pt = await ev(`(() => { const p = document.querySelector(".tiptap-editor p"); const r = p.getBoundingClientRect(); return { x: r.x + 30, y: r.y + r.height / 2 }; })()`);
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
await sleep(300);
await send("Input.insertText", { text: "RACE插入" });
await ev(`[...document.querySelectorAll("button")].find(b => b.textContent.includes("race-tmp-b"))?.click()`);
await sleep(1800);
const get = (slug) => ev(`fetch("/dev/api/notes/" + encodeURIComponent(${JSON.stringify(slug)}), { headers: { "x-guest-id": ${G} } }).then(r => r.json()).then(d => d.md)`);
const ma = await get("race-tmp-a"), mb = await get("race-tmp-b");
console.log("race", JSON.stringify({ aHasInsert: ma.includes("RACE插入"), bIntact: mb.includes("乙原文") && !mb.includes("RACE插入") && !mb.includes("甲原文") }));
// 清理：tag-probe 先撤发布再删
console.log("clean", await ev(`fetch("/dev/api/notes/tag-probe/publish", { method: "DELETE", headers: { "x-guest-id": ${G} } }).then(r => r.status).catch(() => "na")`), await ev(`fetch("/dev/api/notes/tag-probe", { method: "DELETE", headers: { "x-guest-id": ${G} } }).then(r => r.status)`), await ev(`fetch("/dev/api/notes/race-tmp-a", { method: "DELETE", headers: { "x-guest-id": ${G} } }).then(r => r.status)`), await ev(`fetch("/dev/api/notes/race-tmp-b", { method: "DELETE", headers: { "x-guest-id": ${G} } }).then(r => r.status)`));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
