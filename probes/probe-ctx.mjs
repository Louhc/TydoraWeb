import { writeFileSync } from "node:fs";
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
await send("Page.enable"); await send("Runtime.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
// 選首段文字：mouse drag
const r = JSON.parse(await ev(`(() => { const p = document.querySelector(".ProseMirror p"); const b = p.getBoundingClientRect(); return JSON.stringify({ x: b.x + 10, y: b.y + b.height / 2, x2: b.x + 70 }); })()`));
await mouse("mousePressed", r.x, r.y); await mouse("mouseMoved", r.x2, r.y); await mouse("mouseReleased", r.x2, r.y);
await sleep(400);
await mouse("mousePressed", r.x2, r.y, "right"); await mouse("mouseReleased", r.x2, r.y, "right");
await sleep(600);
console.log("menu", await ev(`(() => { const m = document.querySelector(".editor-context-menu"); return JSON.stringify({ open: !!m, icons: m ? m.querySelectorAll(".context-menu-icon-btn").length : 0, subs: m ? m.querySelectorAll(".context-menu-item-wrapper").length : 0 }); })()`));
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\dev-ctx.png", Buffer.from(shot.result.data, "base64"));
// 點加粗（第一行第六個）
await ev(`document.querySelectorAll(".editor-context-menu .context-menu-icon-btn")[5].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
await sleep(800);
console.log("bold-md", await ev(`(() => { const ed = document.querySelector(".ProseMirror").editor; const md = ed.storage.markdown.getMarkdown(); return JSON.stringify({ hasBold: md.includes("**"), menuGone: !document.querySelector(".editor-context-menu") }); })()`));
// 子菜單：标题 → 2 级
await mouse("mousePressed", r.x2, r.y, "right"); await mouse("mouseReleased", r.x2, r.y, "right");
await sleep(500);
await ev(`document.querySelector(".editor-context-menu .context-menu-item-wrapper").dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }))`);
await sleep(400);
console.log("submenu", await ev(`(() => { const s = document.querySelector(".context-menu-submenu"); return JSON.stringify({ open: !!s, items: s ? s.querySelectorAll(".context-menu-item").length : 0 }); })()`));
await ev(`[...document.querySelectorAll(".context-menu-submenu .context-menu-item")].find(b => b.textContent.includes("2 级标题"))?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
await sleep(800);
console.log("h2-md", await ev(`(() => { const md = document.querySelector(".ProseMirror").editor.storage.markdown.getMarkdown(); return JSON.stringify({ hasH2: md.includes("## ") }); })()`));
// Ctrl+/ 切源碼再切回
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 2 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 2 });
await sleep(700);
console.log("mode-source", await ev(`!!document.querySelector("textarea")`));
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 2 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 2 });
await sleep(700);
console.log("mode-ir", await ev(`!!document.querySelector(".ProseMirror")`));
// 表格右鍵：光标入表格_cell
await ev(`(() => { const td = document.querySelector(".ProseMirror td"); const b = td.getBoundingClientRect(); window.__td = { x: b.x + 10, y: b.y + 8 }; const ed = document.querySelector(".ProseMirror").editor; ed.commands.focus(); ed.commands.setTextSelection(ed.state.doc.resolve(0).pos); return true; })()`);
const td = JSON.parse(await ev(`JSON.stringify(window.__td)`));
await mouse("mousePressed", td.x, td.y); await mouse("mouseReleased", td.x, td.y);
await sleep(300);
await mouse("mousePressed", td.x, td.y, "right"); await mouse("mouseReleased", td.x, td.y, "right");
await sleep(600);
console.log("table-menu", await ev(`(() => { const m = document.querySelector(".editor-context-menu"); return JSON.stringify({ open: !!m, icons: m ? m.querySelectorAll(".context-menu-icon-btn").length : 0, items: m ? [...m.querySelectorAll(".context-menu-item")].map(b => b.textContent).slice(0, 4) : [] }); })()`));
const rowsBefore = await ev(`document.querySelectorAll(".ProseMirror table tr").length`);
await ev(`[...document.querySelectorAll(".editor-context-menu .context-menu-item")].find(b => b.textContent.includes("下方插入行"))?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))`);
await sleep(700);
console.log("table-rows", rowsBefore, "->", await ev(`document.querySelectorAll(".ProseMirror table tr").length`));
console.log("errs", JSON.stringify(errs.slice(0, 5)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
