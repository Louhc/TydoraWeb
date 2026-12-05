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
const outline = `(ed) => { const out = []; ed.state.doc.forEach((n) => { out.push(n.type.name + ":" + n.textContent.slice(0, 10)); }); return out.join(" | "); }`;
const md = "- 甲\n\n- [x] a\n";
const keeps = [
  ["paragraph", "bulletList", "listItem", "taskList", "taskItem", "markdown"],
  ["paragraph", "bulletList", "listItem", "taskList", "taskItem", "markdown", "hardBreak"],
  ["paragraph", "bulletList", "listItem", "markdown"],
];
for (const keep of keeps) {
  console.log("keep-" + keep.join(","), await ev(`(() => { const { Editor, buildWebExtensions } = window.__dbg; const exts = buildWebExtensions().filter(e => ${JSON.stringify(keep)}.includes(e.name)); const ed = new Editor({ extensions: exts, content: ${JSON.stringify(md)} }); const o = (${outline})(ed); ed.destroy(); return o; })()`));
}
// markdown-it 层面：直接看 tiptap-markdown 解析出的 HTML（绕过 PM）
console.log("names", await ev(`JSON.stringify(window.__dbg.buildWebExtensions().map(e => e.name))`));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
