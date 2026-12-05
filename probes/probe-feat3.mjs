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
const md = "# 链探针\n\n[[日语与排版示例]] 与 #demotag\n";
await ev(`fetch("/dev/api/notes/probe-feat3", { method: "PUT", headers: { "content-type": "application/json", "x-guest-id": ${JSON.stringify(guest)} }, body: JSON.stringify({ title: "probe-feat3", md: ${JSON.stringify(md)} }) }).then(r => r.status)`);
await sleep(800);
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("probe-feat3"))?.click()`);
await sleep(2500);
console.log("wiki-el", await ev(`document.querySelector(".tiptap-editor .wiki-link")?.textContent`));
console.log("tag-el", await ev(`document.querySelector(".tiptap-editor .md-tag")?.textContent`));
console.log("rt", await ev(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown()`));
// click wiki link -> navigate
await ev(`document.querySelector(".tiptap-editor .wiki-link")?.dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
await sleep(1500);
console.log("navigated-h1", await ev(`document.querySelector(".tiptap-editor h1")?.textContent`));
// ensure on target note then backlinks
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("日语与排版示例"))?.click()`);
await sleep(1500);
await ev(`[...document.querySelectorAll("header button")].find(b => b.title === "反向链接与出链")?.click()`);
await sleep(700);
console.log("backlinks", await ev(`[...document.querySelectorAll(".absolute.right-4 button")].map(b => b.textContent).filter(t => t.includes("probe-feat3")).join(",")`));
// tag panel
await ev(`[...document.querySelectorAll("header button")].find(b => b.title === "标签面板")?.click()`);
await sleep(700);
console.log("tags", await ev(`[...document.querySelectorAll(".absolute.right-4 button")].map(b => b.textContent).filter(t => t.includes("demotag")).join(",")`));
// split
await ev(`[...document.querySelectorAll("header button")].find(b => b.title?.startsWith("分屏"))?.click()`);
await sleep(1200);
console.log("split-cm", await ev(`document.querySelectorAll(".cm-editor").length`));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await ev(`fetch("/dev/api/notes/probe-feat3", { method: "DELETE", headers: { "x-guest-id": ${JSON.stringify(guest)} } }).then(r => r.status)`);
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
