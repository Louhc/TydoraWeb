import { writeFileSync } from "node:fs";
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
console.log("new-target", mk.id);
const ws = new WebSocket(mk.webSocketDebuggerUrl);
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
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("blog-theme","black-yellow");` });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
console.log("rows", await ev(`[...document.querySelectorAll("aside button")].filter(b => b.className.includes("text-left")).map(b => b.textContent.slice(0, 20))`));
for (const t of ["格式总览", "日语与排版示例", "tydora格式与dev工作流"]) {
  const clicked = await ev(`(() => { const b = [...document.querySelectorAll("aside button")].find(x => x.textContent.includes(${JSON.stringify(t)})); if (b) { b.click(); return true; } return false; })()`);
  await sleep(1500);
  await ev(`[...document.querySelectorAll("main header button")].find(b => b.textContent.includes("发布"))?.click()`);
  await sleep(4000);
  console.log("pub", t, clicked, await ev(`[...document.querySelectorAll("div.fixed")].map(d => d.textContent).join("|").slice(0, 120)`));
}
for (const s of ["格式总览", "日语与排版示例", "tydora格式与dev工作流"]) {
  const h = await (await fetch("http://120.77.70.138:3081/dev/" + encodeURIComponent(s) + ".html?cb=" + Date.now())).text();
  console.log("nested", s, (h.match(/tydora-blog-content/g) || []).length);
}
await send("Page.navigate", { url: "http://120.77.70.138:3081/?cb=" + Date.now() });
await sleep(3000);
let shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\prod-index.png", Buffer.from(shot.result.data, "base64"));
await send("Page.navigate", { url: "http://120.77.70.138:3081/hello.html?cb=" + Date.now() });
await sleep(6000);
shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\prod-post.png", Buffer.from(shot.result.data, "base64"));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
