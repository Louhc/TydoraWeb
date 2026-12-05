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
const G = await ev(`localStorage.getItem("tydora-dev-guest")`);
const api = async (m, p, b) => (await fetch("http://120.77.70.138:3081/dev/api" + p, { method: m, headers: { "content-type": "application/json", "x-guest-id": G }, body: b ? JSON.stringify(b) : undefined })).status;
const md = "![image.png](/assets/image-20261109-002954.png)\n\n```js\nconst x = 1; // hi\nfunction f() { return \"s\"; }\n```\n\n- 甲\n- 乙\n  - 丙\n\n1. 一\n2. 二\n";
console.log("put", await api("PUT", "/notes/probe-fixes", { title: "probe-fixes", md }));
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("probe-fixes"))?.click()`);
await sleep(2500);
console.log("img", await ev(`(() => { const i = document.querySelector(".ProseMirror img"); if (!i) return "none"; return JSON.stringify({ src: i.getAttribute("src"), ok: i.naturalWidth > 0, w: i.naturalWidth }); })()`));
console.log("code", await ev(`(() => { const c = document.querySelector(".ProseMirror pre code"); if (!c) return "none"; const sp = c.querySelector("span[class*=hljs]"); return JSON.stringify({ spans: c.querySelectorAll("span[class*=hljs]").length, kw: sp && getComputedStyle(sp).color, cls: sp && sp.className }); })()`));
console.log("list", await ev(`(() => { const ul = document.querySelector(".ProseMirror ul:not([data-type=taskList])"); const li = ul && ul.querySelector("li"); const ol = document.querySelector(".ProseMirror ol"); const oli = ol && ol.querySelector("li"); const h2 = document.querySelector(".ProseMirror h2") || document.querySelector(".ProseMirror h1"); return JSON.stringify({ ul: ul && getComputedStyle(ul).listStyleType, pl: ul && getComputedStyle(ul).paddingLeft, li: li && getComputedStyle(li).listStyleType, ol: oli && getComputedStyle(oli).listStyleType, hBorder: h2 && getComputedStyle(h2).borderBottomWidth }); })()`));
// 空白區 hover 不应变亮
const bg0 = await ev(`getComputedStyle(document.querySelector(".tiptap-editor")).backgroundColor`);
const eb = JSON.parse(await ev(`(() => { const b = document.querySelector(".tiptap-editor").getBoundingClientRect(); return JSON.stringify({ x: b.x + b.width / 2, y: b.bottom - 60 }); })()`));
await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: eb.x, y: eb.y });
await sleep(400);
const bg1 = await ev(`getComputedStyle(document.querySelector(".tiptap-editor")).backgroundColor`);
console.log("hover-bg", JSON.stringify({ bg0, bg1, same: bg0 === bg1 }));
const shot = await send("Page.captureScreenshot", { format: "png" });
const { writeFileSync } = await import("node:fs");
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\dev-fixes.png", Buffer.from(shot.result.data, "base64"));
// 源碼模式 Ctrl+Z
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 2 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 2 });
await sleep(800);
const tb = JSON.parse(await ev(`(() => { const b = document.querySelector("textarea").getBoundingClientRect(); return JSON.stringify({ x: b.x + 40, y: b.y + 20 }); })()`));
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: tb.x, y: tb.y, button: "left", buttons: 1, clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: tb.x, y: tb.y, button: "left", buttons: 0, clickCount: 1 });
await sleep(300);
const v0 = await ev(`document.querySelector("textarea").value`);
console.log("ta-state", await ev(`(() => { const t = document.querySelector("textarea"); return JSON.stringify({ active: document.activeElement && document.activeElement.tagName, ro: t.readOnly, sel: t.selectionStart }); })()`));
for (let i = 0; i < 3; i++) {
  await send("Input.dispatchKeyEvent", { type: "char", text: "Z", windowsVirtualKeyCode: 90 });
}
await sleep(400);
const v1 = await ev(`document.querySelector("textarea").value`);
for (let i = 0; i < 3; i++) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
  await sleep(200);
}
await sleep(300);
const v2 = await ev(`document.querySelector("textarea").value`);
console.log("src-undo", JSON.stringify({ typed: v1.includes("ZZZ"), reverted: v2 === v0 }));
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 10 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 10 });
await sleep(300);
const v3 = await ev(`document.querySelector("textarea").value`);
console.log("src-redo", v3 === v0 + "Z", JSON.stringify({ tail: v3.slice(-6), wantTail: (v0 + "Z").slice(-6) }));
console.log("dbg-cdp", await ev(`JSON.stringify(window.__undoDbg)`));
await ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Z", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`);
await sleep(300);
console.log("redo-synthetic", (await ev(`document.querySelector("textarea").value`)) === v0 + "Z");
console.log("dbg", await ev(`JSON.stringify(window.__undoDbg)`));
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "y", code: "KeyY", windowsVirtualKeyCode: 89, modifiers: 2 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "y", code: "KeyY", windowsVirtualKeyCode: 89, modifiers: 2 });
await sleep(300);
console.log("redo-ctrlY", (await ev(`document.querySelector("textarea").value`)).endsWith("Z"));
// 最新標題樣式：無底線（舊 live-block-view 已撤）
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 2 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "/", code: "Slash", windowsVirtualKeyCode: 191, modifiers: 2 });
await sleep(800);
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("格式总览"))?.click()`);
await sleep(2000);
console.log("heading-style", await ev(`(() => { const h1 = document.querySelector(".ProseMirror h1"); const h2 = document.querySelector(".ProseMirror h2"); const g = (e) => e && getComputedStyle(e); return JSON.stringify({ h1bb: g(h1) && g(h1).borderBottomWidth, h2bb: g(h2) && g(h2).borderBottomWidth, h2fs: g(h2) && g(h2).fontSize, h2fw: g(h2) && g(h2).fontWeight }); })()`));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
console.log("del", await api("DELETE", "/notes/probe-fixes"));
process.exit(0);
