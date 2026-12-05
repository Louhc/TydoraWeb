// 只读测量：prod Poseidon 页之 顶栏/标题/正文/公式块 几何与样式（不改任何东西）。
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
const geo = await ev(`(() => {
  const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width) }; };
  const chain = (el) => { const out = []; let n = el; while (n && n !== document.body) { const s = getComputedStyle(n); out.push({ tag: n.tagName, cls: String(n.className).slice(0, 60), pad: s.padding, mar: s.margin, maxw: s.maxWidth, w: s.width }); n = n.parentElement; } return out; };
  const p = document.querySelector(".tydora-blog-content p");
  const kd = document.querySelector(".katex-display");
  const mathWrap = kd ? kd.closest("div[class]") : null;
  return {
    headerInner: r("header > div"), article: r("article"), h1: r("article h1"), meta: r("article header > div"),
    firstP: r(".tydora-blog-content p"), h2: r(".tydora-blog-content h2"),
    katex: kd ? { rect: r(".katex-display"), align: getComputedStyle(kd).textAlign, parentCls: kd.parentElement.className, parentAlign: getComputedStyle(kd.parentElement).textAlign } : null,
    mathOuter: mathWrap ? { cls: mathWrap.className, html: mathWrap.outerHTML.slice(0, 220) } : null,
    pChain: p ? chain(p).slice(0, 5) : null,
    contentFirst: (() => { const c = document.querySelector(".tydora-blog-content"); return c ? { firstCls: c.firstElementChild?.className, firstTag: c.firstElementChild?.tagName } : null; })(),
    toc: r(".blog-toc"),
  };
})()`);
console.log(JSON.stringify(geo, null, 1));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
