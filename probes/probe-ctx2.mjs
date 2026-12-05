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
const mouse = (type, x, y, button = "left", clickCount = 1) => send("Input.dispatchMouseEvent", { type, x, y, button, clickCount, buttons: button === "left" ? 1 : 2 });
const md = () => ev(`document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown()`);
await send("Page.enable"); await send("Runtime.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
const r = JSON.parse(await ev(`(() => { const p = document.querySelector(".ProseMirror p"); const b = p.getBoundingClientRect(); return JSON.stringify({ x: b.x + 10, y: b.y + b.height / 2, x2: b.x + 70 }); })()`));
await mouse("mousePressed", r.x, r.y); await mouse("mouseMoved", r.x2, r.y); await mouse("mouseReleased", r.x2, r.y);
await sleep(300);
const openMenu = async () => { await mouse("mousePressed", r.x2, r.y, "right"); await mouse("mouseReleased", r.x2, r.y, "right"); await sleep(500); };
const hoverSub = async (label) => {
  const b = JSON.parse(await ev(`(() => { const w = [...document.querySelectorAll(".editor-context-menu .context-menu-item-wrapper")].find(x => x.textContent.includes(${JSON.stringify(label)})); const r = w.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); })()`));
  await mouse("mouseMoved", b.x, b.y);
  await sleep(400);
};
const clickSub = (label) => ev(`[...document.querySelectorAll(".context-menu-submenu .context-menu-item")].find(b => b.textContent.includes(${JSON.stringify(label)}))?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
await openMenu();
await hoverSub("标题");
console.log("heading-sub", await ev(`(() => { const s = document.querySelector(".context-menu-submenu"); return JSON.stringify({ open: !!s, items: s ? s.querySelectorAll(".context-menu-item").length : 0 }); })()`));
const before = await md();
await clickSub("2 级标题");
await sleep(700);
const after = await md();
console.log("heading-applied", before !== after, "first-line", JSON.stringify(after.split("\n")[0]));
// 下划线波浪
await mouse("mousePressed", r.x, r.y); await mouse("mouseMoved", r.x2, r.y); await mouse("mouseReleased", r.x2, r.y);
await openMenu(); await hoverSub("下划线");
console.log("ul-sub", await ev(`document.querySelectorAll(".context-menu-submenu .context-menu-item").length`));
await clickSub("波浪下划线");
await sleep(700);
console.log("wavy-md", (await md()).includes("{{Wavy"));
// 文字颜色红
await mouse("mousePressed", r.x, r.y); await mouse("mouseMoved", r.x2, r.y); await mouse("mouseReleased", r.x2, r.y);
await openMenu(); await hoverSub("文字颜色");
await clickSub("红");
await sleep(700);
console.log("color-md", (await md()).includes("{{Color|red"));
// 高亮黄
await mouse("mousePressed", r.x, r.y); await mouse("mouseMoved", r.x2, r.y); await mouse("mouseReleased", r.x2, r.y);
await openMenu(); await hoverSub("高亮");
await clickSub("黄");
await sleep(700);
console.log("hilite-md", (await md()).includes("{{Hilite|yellow"));
console.log("errs", JSON.stringify(errs.slice(0, 5)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
