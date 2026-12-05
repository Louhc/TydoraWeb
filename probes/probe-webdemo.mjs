import { writeFileSync } from "node:fs";
const ts = await (await fetch("http://127.0.0.1:9222/json/list")).json();
let p = ts.find((t) => t.type === "page" && /8899\/page\.html/.test(t.url));
if (!p) p = ts.find((t) => t.type === "page");
const ws = new WebSocket(p.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
const errs = [];
ws.addEventListener("message", (d) => {
  const m = JSON.parse(d.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") errs.push((m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).split("\n")[0]);
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errs.push("console: " + (m.params.args?.[0]?.value ?? m.params.args?.[0]?.description ?? "").toString().split("\n")[0]);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
  const m = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (m.result?.exceptionDetails) return { err: String(m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.text).slice(0, 300) };
  return m.result?.result?.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Runtime.enable");
await send("Page.enable");
await send("Page.bringToFront");
await send("Page.navigate", { url: "http://120.77.70.138:3081/tydora/" });
await sleep(9000);
console.log("state", await ev(`JSON.stringify({
  pm: !!document.querySelector(".ProseMirror"),
  text: (document.querySelector(".ProseMirror")?.textContent ?? "").slice(0, 80),
  math: document.querySelectorAll(".tiptap-mathematics-render").length,
  underline: document.querySelectorAll(".md-underline").length,
  title: document.title,
})`));
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\webdemo.png", Buffer.from(shot.result.data, "base64"));
console.log("errs", JSON.stringify(errs.slice(0, 8)));
process.exit(0);
