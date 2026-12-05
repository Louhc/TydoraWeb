import { writeFileSync } from "node:fs";
const ts = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const pages = ts.filter((t) => t.type === "page");
const p = pages.find((t) => t.url.includes("/dev/edit/")) || pages.find((t) => t.url.startsWith("about:blank")) || pages[pages.length - 1];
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
const titles = ["格式总览", "日语与排版示例", "tydora格式与dev工作流"];
const results = [];
for (const t of titles) {
  const clicked = await ev(`(() => { const b = [...document.querySelectorAll("aside button")].find(x => x.textContent.includes(${JSON.stringify(t)})); if (b) { b.click(); return true; } return false; })()`);
  await sleep(1200);
  await ev(`[...document.querySelectorAll("main header button")].find(b => b.textContent.includes("发布"))?.click()`);
  await sleep(2500);
  results.push({ t, clicked });
}
console.log("publish-clicks", JSON.stringify(results));
const idx = await (await fetch("http://120.77.70.138:3081/dev/?cb=" + Date.now())).text();
const post = await (await fetch("http://120.77.70.138:3081/dev/" + encodeURIComponent("格式总览") + ".html?cb=" + Date.now())).text();
console.log("index-links", (idx.match(/<li><a href=/g) || []).length, "post-katex", (post.match(/katex/g) || []).length > 0, "post-ruby-or-tpl", post.includes("md-ruby") || post.includes("波浪") || post.includes("关键点"));
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/?cb=" + Date.now() });
await sleep(2500);
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\dev-index.png", Buffer.from(shot.result.data, "base64"));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
process.exit(0);
