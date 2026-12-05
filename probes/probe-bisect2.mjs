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
const outline = `(ed) => { const out = []; ed.state.doc.forEach((n) => { out.push(n.type.name + ":" + n.textContent.slice(0, 14)); }); return out.join(" | "); }`;
const cases = {
  linksOnly: "- [甲](/dev/a.html)：x\n- [乙](/dev/b.html)：y\n",
  tasksLoose: "- [x] a\n\n- [ ] b\n",
  tasksTight: "- [x] a\n- [ ] b\n",
  linksThenTasks: "- [甲](/dev/a.html)：x\n\n- [x] a\n\n- [ ] b\n",
  tasksThenLinks: "- [x] a\n\n- [甲](/dev/a.html)：x\n",
};
for (const [k, v] of Object.entries(cases)) {
  console.log(k, await ev(`(() => { const { Editor, buildWebExtensions } = window.__dbg; const ed = new Editor({ extensions: buildWebExtensions(), content: ${JSON.stringify(v)} }); const o = (${outline})(ed); const rt = ed.storage.markdown.getMarkdown(); ed.destroy(); return o + "  RT=" + JSON.stringify(rt); })()`));
}
// markdown-it 原始 HTML（看 taskList 标记从何而来）
console.log("html", await ev(`(() => { const { Editor, buildWebExtensions } = window.__dbg; const ed = new Editor({ extensions: buildWebExtensions(), content: ${JSON.stringify(cases.linksThenTasks)} }); const h = ed.getHTML(); ed.destroy(); return h; })()`));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
