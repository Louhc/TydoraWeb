// 只读：prod 公式卡滚动条与居中偏差之因
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/crypto/Poseidon%20Hash.html?cb=" + Date.now() });
await sleep(6000);
console.log(JSON.stringify(await ev(`(() => {
  const cards = [...document.querySelectorAll(".tydora-blog-content div.tiptap-mathematics-render")].slice(0, 3);
  return cards.map(c => {
    const inner = c.querySelector(".block-math-inner");
    const k = c.querySelector(".block-math-inner > *");
    const cr = c.getBoundingClientRect(); const kr = k ? k.getBoundingClientRect() : null;
    const cs = getComputedStyle(c); const is = inner ? getComputedStyle(inner) : null;
    return {
      card: { w: Math.round(cr.width), h: Math.round(cr.height), ch: c.clientHeight, sh: c.scrollHeight, ox: cs.overflowX, oy: cs.overflowY },
      inner: inner ? { ch: inner.clientHeight, sh: inner.scrollHeight, ox: is.overflowX, oy: is.overflowY, h: Math.round(inner.getBoundingClientRect().height) } : null,
      katex: kr ? { w: Math.round(kr.width), h: Math.round(kr.height), dx: Math.round((cr.x + cr.width / 2) - (kr.x + kr.width / 2)) } : null,
      kidCls: k ? k.className : null,
    };
  });
})()`), null, 1));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
