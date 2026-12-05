// 格式总览：落盘新正文 → 真发布流重 bake → 验静态页与序列化往返
import { readFileSync, writeFileSync } from "node:fs";
const md = readFileSync("fmt-overview-dryrun.md", "utf8");
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); const d = r.result?.data; if (d) writeFileSync(name, Buffer.from(d, "base64")); };
const B = "http://120.77.70.138:3081";
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: B + "/dev/edit/?cb=" + Date.now() });
await sleep(7000);
// PUT 新正文（用浏览器 profile 之 guest，合 owner 鉴权）
console.log("put", await ev(`fetch("/dev/api/notes/" + encodeURIComponent("格式总览"), { method: "PUT", headers: { "content-type": "application/json", "x-guest-id": localStorage.getItem("tydora-dev-guest") }, body: JSON.stringify({ title: "格式总览", md: ${JSON.stringify(md)} }) }).then(r => r.status)`));
console.log("roundtrip-after-put", await ev(`fetch("/dev/api/notes/" + encodeURIComponent("格式总览"), { headers: { "x-guest-id": localStorage.getItem("tydora-dev-guest") } }).then(r => r.json()).then(d => d.md === ${JSON.stringify(md)})`));
// 深链打开 → 真发布
await send("Page.navigate", { url: B + "/dev/edit/?file=" + encodeURIComponent("格式总览") + "&cb=" + Date.now() });
await sleep(7000);
console.log("opened", await ev(`document.querySelector(".tiptap-editor")?.innerText.slice(0, 20)`));
await ev(`[...document.querySelectorAll("header button")].find(b => b.textContent.includes("发布"))?.click()`);
await sleep(5000);
// 静态页验
await send("Page.navigate", { url: B + "/dev/" + encodeURIComponent("格式总览") + ".html?cb=" + Date.now() });
await sleep(6000);
console.log("page", JSON.stringify(await ev(`(() => {
  const h2s = [...document.querySelectorAll(".tydora-blog-content h2")].map(h => h.textContent.replace(/#$/, ""));
  const card = document.querySelector(".tydora-blog-content div.tiptap-mathematics-render");
  const kd = card ? card.querySelector(".block-math-inner > *") : null;
  const cr = card ? card.getBoundingClientRect() : null; const kr = kd ? kd.getBoundingClientRect() : null;
  return {
    h2s,
    codeHeads: [...document.querySelectorAll(".blog-code-head > span")].map(s => s.textContent),
    mermaidSvg: !!document.querySelector(".tydora-blog-content svg[id^='mermaid'], .tydora-blog-content .mermaid-preview svg, .tydora-blog-content img[src^='data:image/svg']"),
    callout: !!document.querySelector(".tydora-blog-content [data-callout], .tydora-blog-content .callout"),
    taskBoxes: document.querySelectorAll('.tydora-blog-content ul[data-type="taskList"] input, .tydora-blog-content li[data-type="taskItem"]').length,
    ruby: !!document.querySelector(".tydora-blog-content ruby"),
    mathCentered: cr && kr ? Math.abs((cr.x + cr.width / 2) - (kr.x + kr.width / 2)) <= 2 : null,
    hilite: !!document.querySelector(".tydora-blog-content mark, .tydora-blog-content [data-hilite]"),
  };
})()`)));
await shot("dev-fmt.png");
console.log("roundtrip-after-publish", await ev(`fetch("/dev/api/notes/" + encodeURIComponent("格式总览"), { headers: { "x-guest-id": localStorage.getItem("tydora-dev-guest") } }).then(r => r.json()).then(d => d.md === ${JSON.stringify(md)})`));
console.log("errs", JSON.stringify(errs.slice(0, 3)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
