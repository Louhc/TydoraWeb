const ts = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const p = ts.find((t) => t.type === "page");
const ws = new WebSocket(p.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable");
await send("Page.navigate", { url: "http://120.77.70.138:3081/hello.html?cb=" + Date.now() });
await sleep(4000);
console.log(await ev(`(() => {
  const ep = document.querySelector(".export-page");
  const pm = document.querySelector(".ProseMirror");
  const ec = document.querySelector(".tiptap-export-content");
  const cs = (el) => el ? getComputedStyle(el) : null;
  return JSON.stringify({
    bodyChildren: [...document.body.children].map((c) => c.className || c.tagName),
    ep: ep ? { display: cs(ep).display, pos: cs(ep).position, left: cs(ep).left, w: ep.getBoundingClientRect().width, h: ep.getBoundingClientRect().height } : null,
    pm: pm ? { display: cs(pm).display, pos: cs(pm).position, left: cs(pm).left, h: pm.getBoundingClientRect().height, text: pm.textContent.slice(0, 60) } : null,
    ec: ec ? { display: cs(ec).display, pos: cs(ec).position, left: cs(ec).left } : null,
    math: document.querySelectorAll(".tiptap-mathematics-render").length,
    underline: document.querySelectorAll(".md-underline").length,
    literalTemplate: (document.body.textContent.match(/\{\{(Color|Hilite|Wavy|Ruby)/g) || []).length,
    colorSpan: document.querySelectorAll("[style*='color']").length,
    hiliteSpan: document.querySelectorAll("mark, [style*='background']").length,
    blockMathText: (document.querySelector(".tiptap-mathematics-render[data-type='block'], .block-math, [class*=blockMath]")?.textContent ?? "").slice(0, 40),
  });
})()`));
process.exit(0);
