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
const cases = {
  plainThenLoose: "- 甲\n\n- [x] a\n",
  linksThenTight: "- [甲](/dev/a.html)：x\n- [x] a\n",
  linksThenLooseNoColon: "- [甲](/dev/a.html)\n\n- [x] a\n",
  bracketNoLink: "- [甲] x\n\n- [x] a\n",
  linksThenLoosePlainUrl: "- [甲](http://e.com/a)：x\n\n- [x] a\n",
  twoLinksThenLoose: "- [甲](/dev/a.html)：x\n- [乙](/dev/b.html)：y\n\n- [x] a\n",
};
for (const [k, v] of Object.entries(cases)) {
  console.log(k, await ev(`(() => { const { Editor, buildWebExtensions } = window.__dbg; const ed = new Editor({ extensions: buildWebExtensions(), content: ${JSON.stringify(v)} }); const o = (${outline})(ed); ed.destroy(); return o; })()`));
}
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
