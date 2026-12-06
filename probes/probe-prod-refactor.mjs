// prod 重构版只读复核：首页/文章/编辑器深链
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const B = "http://120.77.70.138:3081";
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: B + "/?cb=" + Date.now() });
await sleep(5000);
console.log("home", JSON.stringify(await ev(`(() => ({
  items: [...document.querySelectorAll(".post-item-title")].map(t => t.textContent),
  pills: [...document.querySelectorAll("#tag-filter .tag-pill")].map(p => p.textContent),
  css: [...document.querySelectorAll("link[rel=stylesheet]")].map(l => l.href.split("/").pop()),
}))()`)));
await ev(`[...document.querySelectorAll(".post-item-link")].find(a => a.textContent.includes("Poseidon"))?.click()`);
await sleep(4000);
console.log("article", JSON.stringify(await ev(`(() => {
  const prose = document.querySelector(".prose");
  const blocks = [...prose.querySelectorAll(".tydora-math-block")].slice(0, 2).map(b => {
    const k = b.querySelector(".katex-display") || b.querySelector(".katex");
    const br = b.getBoundingClientRect(), kr = k.getBoundingClientRect();
    return Math.round((br.x + br.width / 2) - (kr.x + kr.width / 2));
  });
  return {
    title: document.querySelector(".article-title")?.textContent,
    mathDx: blocks,
    toc: document.querySelectorAll(".article-toc-nav a").length,
    words: (document.querySelector(".article-meta")?.textContent.match(/(\\d+)\\s*字/) || [])[1] || null,
    css: [...document.querySelectorAll("link[rel=stylesheet]")].map(l => l.href.split("/").pop()),
    inlineKB: Math.round(([...document.querySelectorAll("style")].reduce((a, s) => a + s.textContent.length, 0)) / 1024),
    crumbEdit: document.querySelector(".article-crumb a[href*='/edit/']")?.getAttribute("href") || null,
  };
})()`)));
await send("Page.navigate", { url: B + "/edit/?file=" + encodeURIComponent("crypto/Poseidon Hash") + "&cb=" + Date.now() });
await sleep(8000);
console.log("edit", JSON.stringify(await ev(`(() => ({
  edText: document.querySelector(".tiptap-editor")?.innerText.slice(0, 16),
  rootFs: getComputedStyle(document.documentElement).fontSize,
}))()`)));
console.log("errs", JSON.stringify(errs.slice(0, 4)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
