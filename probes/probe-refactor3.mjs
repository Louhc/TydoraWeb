// 复核三：发布流（精确匹配「发布」按钮）＋标签链路＋清理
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
await send("Page.navigate", { url: B + "/dev/?cb=" + Date.now() });
await sleep(3000);
const md = "# tag-probe\n\n#甲标签 正文与 {{Hilite|yellow|高亮词}}。\n";
console.log("create", await ev(`fetch("/dev/api/notes/tag-probe", { method: "PUT", headers: { "content-type": "application/json", "x-guest-id": ${G} }, body: JSON.stringify({ title: "tag-probe", md: ${JSON.stringify(md)} }) }).then(r => r.status)`));
await send("Page.navigate", { url: B + "/dev/edit/?file=tag-probe&cb=" + Date.now() });
await sleep(6000);
console.log("btn", await ev(`[...document.querySelectorAll("button")].filter(b => b.textContent.trim() === "发布").length`));
await ev(`[...document.querySelectorAll("button")].find(b => b.textContent.trim() === "发布")?.click()`);
let toast = null;
for (let i = 0; i < 20 && !toast; i++) { await sleep(300); toast = await ev(`document.body.innerText.match(/《[^》]*》已发布|发布失败[^\\n]*/)?.[0] || null`); }
console.log("publish-toast", toast);
await sleep(1000);
console.log("static", JSON.stringify(await ev(`fetch("/dev/tag-probe.html?cb=" + Date.now()).then(r => r.text()).then(t => ({ ok: t.includes("tag-probe"), mark: /<mark[^>]*background-color[^>]*>/.test(t), tag: t.includes("甲标签"), inlineKB: Math.round((t.match(/<style[\\s\\S]*?<\\/style>/g) || []).join("").length / 1024) }))`)));
await send("Page.navigate", { url: B + "/dev/?cb=" + Date.now() });
await sleep(4000);
console.log("home-tags", JSON.stringify(await ev(`(() => ({
  chips: [...document.querySelectorAll("#tag-filter .post-tag-chip")].map(c => c.textContent),
  probeTags: [...document.querySelectorAll(".post-item")].find(i => i.textContent.includes("tag-probe"))?.querySelector(".post-tags")?.textContent || null,
}))()`)));
await ev(`[...document.querySelectorAll("#tag-filter .post-tag-chip")].find(c => c.textContent.includes("甲标签"))?.click()`);
await sleep(800);
console.log("filter", JSON.stringify(await ev(`[...document.querySelectorAll(".post-item")].filter(i => getComputedStyle(i).display !== "none").map(i => i.querySelector(".post-item-title")?.textContent)`)));
console.log("clean", await ev(`fetch("/dev/api/unpublish/tag-probe", { method: "POST", headers: { "x-guest-id": ${G} } }).then(r => r.status)`), await ev(`fetch("/dev/api/notes/tag-probe", { method: "DELETE", headers: { "x-guest-id": ${G} } }).then(r => r.status)`));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
