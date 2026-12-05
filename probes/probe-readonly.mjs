import { writeFileSync } from "node:fs";
const ts = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const p = ts.find((t) => t.type === "page");
const ws = new WebSocket(p.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => {
  const m = JSON.parse(d.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.removeItem("tydora-blog-token");` });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(8000);
await ev(`[...document.querySelectorAll("aside button")].find(x => x.textContent.includes("格式总览"))?.click()`);
await sleep(1200);
console.log("readonly-ui", await ev(`(() => { const pm = document.querySelector(".ProseMirror"); const pub = [...document.querySelectorAll("main header button")].find(b => b.textContent.includes("发布")); const banner = [...document.querySelectorAll("main div")].find(d => d.textContent.startsWith("只读展示篇")); const locks = document.querySelectorAll("aside svg.lucide-lock").length; return JSON.stringify({ contenteditable: pm && pm.getAttribute("contenteditable"), banner: !!banner, publishDisabled: pub && pub.disabled, locks }); })()`));
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\dev-readonly.png", Buffer.from(shot.result.data, "base64"));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
process.exit(0);
