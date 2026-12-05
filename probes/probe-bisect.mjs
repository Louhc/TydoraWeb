const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
const md = await ev(`fetch("/dev/api/notes/" + encodeURIComponent("tydora格式与dev工作流")).then(r => r.json()).then(n => n.md)`);
const sec = "## 导览与快速上手\n" + md.split("导览与快速上手")[1].split("\n## ")[0];
const outline = `(ed) => { const out = []; ed.state.doc.forEach((n) => { out.push(n.type.name + (n.attrs && n.attrs.checked !== undefined ? "(" + n.attrs.checked + ")" : "") + ":" + n.textContent.slice(0, 18)); }); return out.join(" | "); }`;
console.log("full", await ev(`(() => { const { Editor, buildWebExtensions } = window.__dbg; const ed = new Editor({ extensions: buildWebExtensions(), content: ${JSON.stringify(sec)} }); const o = (${outline})(ed); ed.destroy(); return o; })()`));
for (const drop of [["taskList", "taskItem"], ["hardBreakCleanup"], ["stripStyle"], ["templateLive"], ["callout"], ["ruby", "rubyMeasure"]]) {
  console.log("drop-" + drop.join("+"), await ev(`(() => { const { Editor, buildWebExtensions } = window.__dbg; const exts = buildWebExtensions().filter(e => !${JSON.stringify(drop)}.includes(e.name)); const ed = new Editor({ extensions: exts, content: ${JSON.stringify(sec)} }); const o = (${outline})(ed); ed.destroy(); return o; })()`));
}
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
