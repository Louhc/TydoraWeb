// 只读：dev 编辑器内 mermaid _fence 解析为何节点
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?file=" + encodeURIComponent("格式总览") + "&cb=" + Date.now() });
await sleep(9000);
console.log(JSON.stringify(await ev(`(() => ({
  mermaidNode: document.querySelectorAll('.tiptap-editor [data-type="mermaid"]').length,
  mermaidSvg: document.querySelectorAll(".tiptap-editor .mermaid-preview svg").length,
  codeMermaid: document.querySelectorAll('.tiptap-editor .code-block-toolbar-wrapper[data-language="mermaid"]').length,
  wrappers: [...document.querySelectorAll(".tiptap-editor .code-block-toolbar-wrapper")].map(w => w.dataset.language),
}))()`)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
