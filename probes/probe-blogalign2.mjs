// 只读测量：dev 格式总览 之 公式块/代码块 markup 与 标题-正文-顶栏 几何。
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
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/" + encodeURIComponent("格式总览") + ".html?cb=" + Date.now() });
await sleep(6000);
console.log(JSON.stringify(await ev(`(() => {
  const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width) }; };
  const kd = document.querySelector(".katex-display");
  const mw = kd ? kd.parentElement : null;
  const pre = document.querySelector(".tydora-blog-content pre");
  const h2 = document.querySelector(".tydora-blog-content h2");
  return {
    headerInner: r("header > div"), article: r("article"), h1: r("article h1"), firstP: r(".tydora-blog-content p"),
    exportPage: (() => { const e = document.querySelector(".tydora-blog-content .export-page"); if (!e) return null; const s = getComputedStyle(e); return { pad: s.padding, maxw: s.maxWidth }; })(),
    katex: kd ? { align: getComputedStyle(kd).textAlign, mar: getComputedStyle(kd).margin, parentCls: mw.className, parentAlign: getComputedStyle(mw).textAlign, parentHtml: mw.outerHTML.slice(0, 300) } : null,
    mathNode: (() => { const n = document.querySelector('[data-type="math-block"], .tiptap-mathematics-render'); return n ? { cls: n.className, attrs: [...n.attributes].map(a => a.name + "=" + a.value.slice(0, 40)), html: n.outerHTML.slice(0, 200) } : null; })(),
    pre: pre ? { cls: pre.className, codeCls: pre.firstElementChild?.className, parentCls: pre.parentElement.className, html: pre.outerHTML.slice(0, 160) } : null,
    h2: h2 ? { attrs: [...h2.attributes].map(a => a.name + "=" + a.value.slice(0, 30)), style: (() => { const s = getComputedStyle(h2); return { fs: s.fontSize, fw: s.fontWeight, bb: s.borderBottomWidth, mt: s.marginTop, mb: s.marginBottom }; })() } : null,
    toc: r(".blog-toc"),
  };
})()`), null, 1));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
