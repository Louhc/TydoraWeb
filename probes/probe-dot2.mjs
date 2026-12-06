// 只读：侧栏内微小/绝对定位/圆点元素清单＋宽侧栏复现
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
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/edit/?cb=" + Date.now() });
await sleep(8000);
// 宽侧栏复现用户布局（prod key tydora-side-v2；毕复原）
const origSide = await ev(`localStorage.getItem("tydora-side-v2")`);
await ev(`localStorage.setItem("tydora-side-v2", JSON.stringify({ lo: true, ro: false, lw: 480, rw: 280 })); location.reload()`);
await sleep(8000);
console.log("width", await ev(`document.querySelector("aside.side-left")?.getBoundingClientRect().width`));
console.log("tiny", JSON.stringify(await ev(`(() => {
  const sb = document.querySelector("aside.side-left");
  return [...sb.querySelectorAll("*")].map(e => {
    const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
    return { tag: e.tagName, cls: String(e.className.baseVal ?? e.className).slice(0, 60), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bg: st.backgroundColor, br: st.borderRadius, pos: st.position };
  }).filter(o => (o.w <= 10 && o.h <= 10 && o.w > 0) || o.br.includes("50%") || (o.pos === "absolute" && o.w < 40));
})()`)));
console.log("at-dot", JSON.stringify(await ev(`(() => {
  const out = [];
  for (const [x, y] of [[178, 17], [178, 16], [178, 18], [177, 17], [179, 17]]) {
    out.push({ x, y, els: document.elementsFromPoint(x, y).slice(0, 3).map(e => { const r = e.getBoundingClientRect(); return { tag: e.tagName, cls: String(e.className.baseVal ?? e.className).slice(0, 50), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }) });
  }
  return out;
})()`)));
const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 560, height: 120, scale: 1 } });
if (shot.result?.data) writeFileSync("D:\\workspace\\TydoraWeb\\archive\\shots\\dot-wide.png", Buffer.from(shot.result.data, "base64"));
if (origSide == null) await ev(`localStorage.removeItem("tydora-side-v2")`);
else await ev(`localStorage.setItem("tydora-side-v2", ${JSON.stringify(origSide)})`);
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
