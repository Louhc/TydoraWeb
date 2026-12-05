// 只读诊断：dev edit 深链为何不开篇
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 200)); if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errs.push("console:" + JSON.stringify(m.params.args?.map(a => a.value || a.description)).slice(0, 200)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/edit/?file=" + encodeURIComponent("格式总览") + "&cb=" + Date.now() });
await sleep(2000);
const seq = [];
for (let i = 0; i < 14; i++) { seq.push(await ev(`document.querySelector(".tiptap-editor")?.innerText.slice(0, 10) || null`)); await sleep(500); }
console.log("seq", JSON.stringify(seq));
console.log(JSON.stringify(await ev(`(async () => ({
  search: location.search,
  boot: !!document.getElementById("boot"),
  rootKids: document.getElementById("root")?.children.length,
  inputs: [...document.querySelectorAll("input")].map(i => [i.className.slice(0, 50), i.value]),
  scripts: [...document.querySelectorAll("script[src]")].map(s => s.getAttribute("src")),
  bodyText: document.body.innerText.slice(0, 120),
  edText: document.querySelector(".tiptap-editor")?.innerText.slice(0, 30),
  slugs: await fetch("/dev/api/notes", { headers: { "x-guest-id": localStorage.getItem("tydora-dev-guest") } }).then(r => r.json()).then(l => l.map(n => n.slug)),
}))()`), null, 1));
console.log("errs", JSON.stringify(errs.slice(0, 5)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
