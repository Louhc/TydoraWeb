// 只读：prod /edit/ 侧栏搜索框上方小白点之元素归属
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
console.log("stack", JSON.stringify(await ev(`(() => {
  const out = [];
  for (const [x, y] of [[178, 17], [178, 15], [178, 20], [176, 17], [180, 17], [178, 12], [178, 25]]) {
    const els = document.elementsFromPoint(x, y).slice(0, 4).map(e => {
      const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
      return { tag: e.tagName, cls: String(e.className).slice(0, 60), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bg: s.backgroundColor, br: s.borderRadius, disp: s.display };
    });
    out.push({ x, y, els });
  }
  return out;
})()`)));
console.log("sidebar-head", await ev(`(() => {
  const sb = document.querySelector("aside") || document.querySelector("[class*=sidebar]");
  return sb ? sb.innerHTML.slice(0, 900) : null;
})()`));
const r = await send("Page.captureScreenshot", { format: "png" });
if (r.result?.data) writeFileSync("D:\\workspace\\TydoraWeb\\archive\\shots\\dot-full.png", Buffer.from(r.result.data, "base64"));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
