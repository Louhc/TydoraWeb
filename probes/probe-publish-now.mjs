const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => {
  const m = JSON.parse(d.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 300));
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errs.push("console:" + JSON.stringify(m.params.args?.map((a) => a.value || a.description)).slice(0, 300));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
console.log("buttons", await ev(`JSON.stringify([...document.querySelectorAll("main header button")].map(b => ({ t: b.textContent.trim(), disabled: b.disabled })))`));
await ev(`[...document.querySelectorAll("main header button")].find(b => b.textContent.includes("发布"))?.click()`);
await sleep(1500);
const shot = await send("Page.captureScreenshot", { format: "png" });
const { writeFileSync } = await import("node:fs");
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\dev-toast.png", Buffer.from(shot.result.data, "base64"));
console.log("toast-visible", await ev(`(() => { const t = [...document.querySelectorAll("div.fixed")].map(d => d.querySelector("span")).find(s => s && s.textContent.includes("已构建")); if (!t) return "none"; const r = t.getBoundingClientRect(); const cs = getComputedStyle(t.closest("div.fixed")); return JSON.stringify({ x: r.x, y: r.y, w: r.width, h: r.height, z: cs.zIndex, op: cs.opacity, vis: cs.visibility }); })()`));
await sleep(2500);
console.log("toast", await ev(`[...document.querySelectorAll("div.fixed")].map(d => d.textContent).join("|").slice(0, 200)`));
console.log("errs", JSON.stringify(errs.slice(0, 6)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
