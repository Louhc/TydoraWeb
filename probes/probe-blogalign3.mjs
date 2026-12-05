// 只读：root font-size / header max-width 计算值 / 公式块 markup（dev 日语与排版示例 或 prod sumcheck）。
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
await send("Page.navigate", { url: "http://120.77.70.138:3081/dev/" + encodeURIComponent("日语与排版示例") + ".html?cb=" + Date.now() });
await sleep(6000);
console.log(JSON.stringify(await ev(`(() => {
  const hd = document.querySelector("header > div");
  const art = document.querySelector("article");
  const mw = document.querySelector(".block-math-inner");
  const mr = mw ? mw.closest(".tiptap-mathematics-render") : null;
  return {
    rootFs: getComputedStyle(document.documentElement).fontSize,
    bodyFs: getComputedStyle(document.body).fontSize,
    headerMaxW: hd ? getComputedStyle(hd).maxWidth : null,
    headerW: hd ? Math.round(hd.getBoundingClientRect().width) : null,
    artMaxW: art ? getComputedStyle(art).maxWidth : null,
    tocW: (() => { const t = document.querySelector(".blog-toc"); return t ? getComputedStyle(t).width : null; })(),
    math: mr ? { cls: mr.className, attrs: [...mr.attributes].map(a => a.name + "=" + a.value.slice(0, 50)), html: mr.outerHTML.slice(0, 400), align: getComputedStyle(mw).textAlign, display: getComputedStyle(mw).display } : null,
    katexDisplay: !!document.querySelector(".katex-display"),
  };
})()`), null, 1));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
