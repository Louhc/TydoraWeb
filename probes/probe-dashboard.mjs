import { writeFileSync } from "node:fs";
const TOKEN = "4354e6aca8fe744a2849239079f8ab0476748e016ba95b2f";
const ts = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const p = ts.find((t) => t.type === "page");
const ws = new WebSocket(p.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => {
  const m = JSON.parse(d.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 200) || m.params.exceptionDetails?.text);
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errs.push(m.params.args?.map((a) => a.value || a.description).join(" ").slice(0, 200));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.setItem("tydora-blog-token","${TOKEN}");` });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/edit/?cb=" + Date.now() });
await sleep(9000);
console.log("state", await ev(`(() => { const aside = document.querySelectorAll("aside"); const items = aside[0] ? [...aside[0].querySelectorAll("button")].filter(b => b.className.includes("text-left")) : []; const pm = document.querySelector(".ProseMirror"); const root = document.querySelector(".h-screen"); const cs = root ? getComputedStyle(root) : null; const pub = [...document.querySelectorAll("main header button")].find(b => b.textContent.includes("发布")); return JSON.stringify({ theme: document.documentElement.dataset.theme, bg: cs && cs.backgroundColor, accent: pub && getComputedStyle(pub).backgroundColor, notes: items.length, first: items[0] && items[0].textContent.slice(0, 40), pm: !!pm, pmText: pm && pm.textContent.slice(0, 30), caret: !!document.querySelector(".tydora-caret"), drawerBtns: aside[1] ? aside[1].querySelectorAll("button").length : 0 }); })()`));
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\dashboard.png", Buffer.from(shot.result.data, "base64"));
// 切源码模式
await ev(`[...document.querySelectorAll("main header button")].find(b => b.textContent === "源码")?.click()`);
await sleep(800);
console.log("source", await ev(`(() => { const ta = document.querySelector("textarea"); return JSON.stringify({ ta: !!ta, len: ta?.value?.length, head: ta?.value?.slice(0, 40) }); })()`));
await ev(`[...document.querySelectorAll("main header button")].find(b => b.textContent === "即时渲染")?.click()`);
await sleep(1200);
console.log("back", await ev(`!!document.querySelector(".ProseMirror")`));
console.log("errs", JSON.stringify(errs.slice(0, 6)));
process.exit(0);
