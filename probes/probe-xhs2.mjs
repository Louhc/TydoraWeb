const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("日语与排版示例"))?.click()`);
await sleep(2500);
console.log("pm-before", await ev(`!!document.querySelector(".ProseMirror")`));
await ev(`[...document.querySelectorAll("main header button")].find(b => b.textContent.includes("小红书"))?.click()`);
for (let i = 0; i < 8; i++) {
  await sleep(700);
  console.log(i, await ev(`JSON.stringify({ pm: !!document.querySelector(".ProseMirror"), cards: document.querySelectorAll(".xhs-card-item").length, st: (document.querySelector(".xhs-status-count")||document.querySelector(".xhs-status-error")||document.querySelector(".xhs-status-building")||{}).textContent })`));
}
await ev(`[...document.querySelectorAll(".xhs-action-btn")].find(b => b.textContent.includes("重新生成"))?.click()`);
await sleep(4000);
console.log("regen", await ev(`JSON.stringify({ cards: document.querySelectorAll(".xhs-card-item").length, st: (document.querySelector(".xhs-status-count")||document.querySelector(".xhs-status-error")||{}).textContent })`));
console.log("pm-detail", await ev(`JSON.stringify([...document.querySelectorAll(".ProseMirror")].map(el => ({ cls: el.className, hasEd: !!el.editor, parent: el.parentElement?.className?.slice(0, 40), inRoot: !!el.closest("#root"), connected: el.isConnected })))`));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
