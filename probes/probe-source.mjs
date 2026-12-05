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
const key = (k, code, vk, mod = 0) => send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers: mod });
const keyup = (k, code, vk, mod = 0) => send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers: mod });
await send("Page.enable"); await send("Runtime.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("格式总览"))?.click()`);
await sleep(2000);
await key("/", "Slash", 191, 2); await keyup("/", "Slash", 191, 2);
await sleep(1200);
console.log("cm", await ev(`(() => { const c = document.querySelector(".cm-content"); const spans = [...document.querySelectorAll(".cm-content span[class]")]; const colored = spans.filter(s => { const col = getComputedStyle(s).color; return col !== getComputedStyle(c).color; }); return JSON.stringify({ cm: !!c, textarea: !!document.querySelector("textarea"), lines: document.querySelectorAll(".cm-line").length, spans: spans.length, colored: colored.length, sample: colored.slice(0, 3).map(s => getComputedStyle(s).color), gutter: !!document.querySelector(".cm-gutters") }); })()`));
// focus CM then type
await ev(`document.querySelector(".cm-content")?.focus()`);
await sleep(300);
const before = await ev(`document.querySelector(".cm-content").textContent.length`);
for (const ch of "ZQ") await send("Input.dispatchKeyEvent", { type: "char", text: ch });
await sleep(600);
const typed = await ev(`document.querySelector(".cm-content").textContent.length`);
await key("z", "KeyZ", 90, 2); await keyup("z", "KeyZ", 90, 2);
await sleep(400); await key("z", "KeyZ", 90, 2); await keyup("z", "KeyZ", 90, 2);
await sleep(600);
const undone = await ev(`document.querySelector(".cm-content").textContent.length`);
await key("z", "KeyZ", 90, 10); await keyup("z", "KeyZ", 90, 10);
await sleep(400); await key("z", "KeyZ", 90, 10); await keyup("z", "KeyZ", 90, 10);
await sleep(600);
const redone = await ev(`document.querySelector(".cm-content").textContent.length`);
let redoneY = redone;
if (redone !== typed) { await key("y", "KeyY", 89, 2); await keyup("y", "KeyY", 89, 2); await sleep(400); await key("y", "KeyY", 89, 2); await keyup("y", "KeyY", 89, 2); await sleep(600); redoneY = await ev(`document.querySelector(".cm-content").textContent.length`); }
console.log("undo", JSON.stringify({ before, typed, undone, redone, redoneY, undoOk: undone === before, redoOk: redone === typed || redoneY === typed }));
// 復原笔记（僅當探針输入仍在時撤掉）
const curLen = await ev(`document.querySelector(".cm-content").textContent.length`);
if (curLen === typed) {
  await key("z", "KeyZ", 90, 2); await keyup("z", "KeyZ", 90, 2);
  await sleep(300); await key("z", "KeyZ", 90, 2); await keyup("z", "KeyZ", 90, 2);
  await sleep(900);
}
console.log("restored", await ev(`document.querySelector(".cm-content").textContent.length`) === before);
const shot = await send("Page.captureScreenshot", { format: "png" });
const { writeFileSync } = await import("node:fs");
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\dev-source.png", Buffer.from(shot.result.data, "base64"));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
