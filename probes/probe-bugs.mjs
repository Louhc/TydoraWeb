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
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
// 列表 computed
console.log("list-css", await ev(`(() => { const ul = document.querySelector(".ProseMirror ul"); const li = ul && ul.querySelector("li"); const cs = ul && getComputedStyle(ul); const ls = li && getComputedStyle(li); const before = li && getComputedStyle(li, "::before"); return JSON.stringify({ ulListStyle: cs && cs.listStyleType, ulPadding: cs && cs.paddingLeft, liDisplay: ls && ls.display, liListStyle: ls && ls.listStyleType, beforeContent: before && before.content, ulClass: ul && ul.className, liClass: li && li.className }); })()`));
// undo 測試：光标入首段末、输入 XYZ、Ctrl+Z
await ev(`(() => { const ed = document.querySelector(".ProseMirror").editor; ed.commands.focus("end"); return true; })()`);
const md0 = await ev(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown()`);
await send("Input.insertText", { text: "ZZUNDO" });
await sleep(600);
const md1 = await ev(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown()`);
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
await sleep(600);
const md2 = await ev(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown()`);
console.log("undo", JSON.stringify({ typed: md1.includes("ZZUNDO"), reverted: !md2.includes("ZZUNDO"), sameAs0: md2 === md0 }));
console.log("history-ext", await ev(`(() => { const ed = document.querySelector(".ProseMirror").editor; return JSON.stringify({ hasUndoCmd: typeof ed.commands.undo === "function", canUndo: ed.can().undo(), exts: ed.extensionManager.extensions.map(e => e.name).filter(n => /history|undo/i.test(n)) }); })()`));
// 圖片 src 現狀
console.log("imgs", await ev(`JSON.stringify([...document.querySelectorAll(".ProseMirror img")].map(i => i.getAttribute("src")).slice(0, 5))`));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
