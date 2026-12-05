const ts = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const p = ts.find((t) => t.type === "page");
const ws = new WebSocket(p.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
const logs = [];
ws.addEventListener("message", (d) => {
  const m = JSON.parse(d.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.consoleAPICalled") logs.push(m.params.type + ": " + (m.params.args?.map((a) => a.value ?? a.description).join(" ") ?? "").slice(0, 200));
  if (m.method === "Runtime.exceptionThrown") logs.push("EXC: " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300));
  if (m.method === "Log.entryAdded") logs.push("log: " + m.params.entry.text.slice(0, 200));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
  const m = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (m.result?.exceptionDetails) return { err: String(m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.text).slice(0, 300) };
  return m.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Page.navigate", { url: "http://120.77.70.138:3081/edit/" });
for (let i = 0; i < 10; i++) {
  await sleep(3000);
  const st = await ev(`JSON.stringify({ rs: document.readyState, root: (document.getElementById("root")?.innerHTML ?? "").length, pm: !!document.querySelector(".ProseMirror"), scripts: [...document.scripts].map((s) => s.src) })`);
  console.log(i, st);
  if (JSON.parse(st).pm) break;
}
console.log("logs", JSON.stringify(logs.slice(0, 12), null, 1));
process.exit(0);
