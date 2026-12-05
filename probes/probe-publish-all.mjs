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
for (const t of ["格式总览", "日语与排版示例", "tydora格式与dev工作流"]) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes(${JSON.stringify(t)}))?.click()`);
    await sleep(2000);
    await ev(`[...document.querySelectorAll("main header button")].find(b => b.textContent.includes("发布"))?.click()`);
    await sleep(6000);
    const toast = await ev(`[...document.querySelectorAll("div.fixed")].map(d => d.textContent).join("|")`);
    console.log(t, "attempt", attempt, toast.includes("已构建并发布") ? "OK" : toast.slice(0, 120));
    if (toast.includes("已构建并发布")) break;
  }
}
for (const s of ["格式总览", "日语与排版示例", "tydora格式与dev工作流"]) {
  const h = await (await fetch("http://120.77.70.138:3081/dev/" + encodeURIComponent(s) + ".html?cb=" + Date.now())).text();
  console.log("static", s, h.length, "katex", (h.match(/katex/g) || []).length > 0, "v2", (h.match(/tydora-blog-content/g) || []).length);
}
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
