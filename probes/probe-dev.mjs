import { writeFileSync } from "node:fs";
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
// 清 token：dev 應免 token 直接進
await send("Page.addScriptToEvaluateOnNewDocument", { source: `localStorage.removeItem("tydora-blog-token");` });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?cb=" + Date.now() });
await sleep(9000);
console.log("dev-state", await ev(`(() => { const aside = document.querySelectorAll("aside"); const badge = aside[0] && aside[0].querySelector("span.font-mono"); const pm = document.querySelector(".ProseMirror"); const rows = aside[0] ? [...aside[0].querySelectorAll("button")].filter(b => b.className.includes("text-left")) : []; return JSON.stringify({ badge: badge && badge.textContent, token: localStorage.getItem("tydora-blog-token"), rows: rows.length, pm: !!pm, pmText: pm && pm.textContent.slice(0, 24) }); })()`));
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\dev-edit.png", Buffer.from(shot.result.data, "base64"));
// 寫隔离驗證：dev PUT 測試篇 → prod 不受影響
const H = { "content-type": "application/json" };
const B = "http://120.77.70.138:3081";
const before = (await (await fetch(B + "/api/notes", { headers: { authorization: "Bearer 4354e6aca8fe744a2849239079f8ab0476748e016ba95b2f" } })).json()).length;
const pr = await fetch(B + "/dev/api/notes/dev-isolation-probe", { method: "PUT", headers: H, body: JSON.stringify({ title: "dev-isolation-probe", md: "# probe\n" }) });
const devList = await (await fetch(B + "/dev/api/notes")).json();
const after = (await (await fetch(B + "/api/notes", { headers: { authorization: "Bearer 4354e6aca8fe744a2849239079f8ab0476748e016ba95b2f" } })).json()).length;
const dr = await fetch(B + "/dev/api/notes/dev-isolation-probe", { method: "DELETE", headers: H });
console.log("isolation", JSON.stringify({ put: pr.status, devHas: devList.some((n) => n.slug === "dev-isolation-probe"), prodBefore: before, prodAfter: after, del: dr.status }));
console.log("errs", JSON.stringify(errs.slice(0, 6)));
process.exit(0);
