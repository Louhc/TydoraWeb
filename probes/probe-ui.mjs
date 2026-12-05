const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nav = async () => { await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() }); await sleep(8000); };
await send("Page.enable"); await send("Runtime.enable");
await nav();
const guest = await ev(`localStorage.getItem("tydora-dev-guest")`);
// XHS in more-menu above export; header no XHS
console.log("header-xhs", await ev(`!![...document.querySelectorAll("header button")].find(b => b.textContent.includes("小红书"))`));
await ev(`[...document.querySelectorAll("header button")].find(b => b.title === "更多操作")?.click()`);
await sleep(500);
console.log("menu-order", await ev(`[...document.querySelectorAll(".absolute.right-0 button")].map(b => b.textContent.trim()).join("|")`));
await ev(`[...document.querySelectorAll(".absolute.right-0 button")].find(b => b.textContent.includes("小红书卡片"))?.click()`);
await sleep(2500);
console.log("xhs-panel", await ev(`!!document.querySelector(".xhs-panel")`));
await ev(`document.querySelector(".xhs-panel button")?.click()`);
await sleep(500);
// mode icons + hover tooltip
console.log("mode-svgs", await ev(`document.querySelectorAll("button[title='即时渲染'] svg, button[title='源码'] svg").length`));
const box = await ev(`(() => { const b = [...document.querySelectorAll("button")].find(x => x.title === "源码"); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
await sleep(600);
console.log("tooltip-opacity", await ev(`(() => { const b = [...document.querySelectorAll("button")].find(x => x.title === "源码"); return getComputedStyle(b.querySelector("span")).opacity; })()`));
// tree persistence tested on prod (has real folders); position memory on .tiptap-editor scroller
// position memory on .tiptap-editor scroller
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("日语与排版示例"))?.click()`);
await sleep(2000);
console.log("set-now", await ev(`(() => { const ed = document.querySelector(".ProseMirror").editor; ed.commands.setTextSelection(120); const sc = document.querySelector(".tiptap-editor"); sc.scrollTop = 200; return JSON.stringify({ head: ed.state.selection.head, scroll: sc.scrollTop, sh: sc.scrollHeight, ch: sc.clientHeight }); })()`));
await sleep(700);
console.log("live-before-switch", await ev(`JSON.stringify({ head: document.querySelector(".ProseMirror").editor.state.selection.head, scroll: document.querySelector(".tiptap-editor").scrollTop })`));
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("格式总览"))?.click()`);
await sleep(1500);
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("日语与排版示例"))?.click()`);
await sleep(2000);
console.log("restored", await ev(`JSON.stringify({ head: document.querySelector(".ProseMirror").editor.state.selection.head, scroll: document.querySelector(".tiptap-editor").scrollTop })`));
console.log("errs", JSON.stringify(errs.slice(0, 3)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
