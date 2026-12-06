// 只读：lw=347＋DSF1.5 复现用户截图比例；察 (119,11) 与侧栏顶带
import { writeFileSync } from "node:fs";
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1000, height: 700, deviceScaleFactor: 1.5, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/edit/?cb=" + Date.now() });
await sleep(8000);
const orig = await ev(`localStorage.getItem("tydora-side-v2")`);
await ev(`localStorage.setItem("tydora-side-v2", JSON.stringify({ lo: true, ro: false, lw: 347, rw: 280 })); location.reload()`);
await sleep(8000);
console.log("at", JSON.stringify(await ev(`(() => {
  const out = [];
  for (const [x, y] of [[119, 11], [119, 10], [119, 8], [119, 5], [100, 11], [140, 11]]) {
    out.push({ x, y, els: document.elementsFromPoint(x, y).slice(0, 3).map(e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return { tag: e.tagName, cls: String(e.className.baseVal ?? e.className).slice(0, 40), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bg: s.backgroundColor }; }) });
  }
  return out;
})()`)));
const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 374, height: 80, scale: 1.5 } });
if (shot.result?.data) writeFileSync("D:\\workspace\\TydoraWeb\\archive\\shots\\dot-347.png", Buffer.from(shot.result.data, "base64"));
if (orig == null) await ev(`localStorage.removeItem("tydora-side-v2")`);
else await ev(`localStorage.setItem("tydora-side-v2", ${JSON.stringify(orig)})`);
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
