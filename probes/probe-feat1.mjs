const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => {
  const m = JSON.parse(d.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 200));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
const guest = await ev(`localStorage.getItem("tydora-dev-guest")`);
const md = "# 探针\n\n## 甲\n\n[TOC]\n\n![p|466](/assets/probe-width.png)\n\n```js\nconst a = 1;\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
await ev(`fetch("/dev/api/notes/probe-feat1", { method: "PUT", headers: { "content-type": "application/json", "x-guest-id": ${JSON.stringify(guest)} }, body: JSON.stringify({ title: "probe-feat1", md: ${JSON.stringify(md)} }) }).then(r => r.status)`);
await sleep(1000);
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(8000);
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("probe-feat1"))?.click()`);
await sleep(2500);
console.log("img-width", await ev(`document.querySelector(".tiptap-editor img")?.getAttribute("width")`));
console.log("rt-width", await ev(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown().includes("|466")`));
console.log("toc", await ev(`(() => { const t = document.querySelector(".toc-block"); return t ? t.textContent.slice(0, 40) : "none"; })()`));
console.log("rt-toc", await ev(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown().includes("[TOC]")`));
// code toolbar: click into code block
await ev(`document.querySelector(".tiptap-editor pre code")?.closest("pre")?.click()`);
await sleep(800);
console.log("code-toolbar", await ev(`!!document.querySelector(".code-block-toolbar")`));
// table toolbar: click a cell
await ev(`document.querySelector(".tiptap-editor td")?.click()`);
await sleep(800);
console.log("table-toolbar", await ev(`!!document.querySelector(".table-floating-toolbar")`));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await ev(`fetch("/dev/api/notes/probe-feat1", { method: "DELETE", headers: { "x-guest-id": ${JSON.stringify(guest)} } }).then(r => r.status)`);
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
