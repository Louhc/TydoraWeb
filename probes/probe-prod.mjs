// 只读验证 prod 新壳（不建篇、不改 localStorage）
import { writeFileSync } from "node:fs";
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); const d = r.result?.data; if (d) writeFileSync(name, Buffer.from(d, "base64")); };
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://120.77.70.138:3081/crypto/Poseidon%20Hash.html?cb=" + Date.now() });
await sleep(500);
console.log("boot", JSON.stringify(await ev(`(() => { const b = document.getElementById("blog-boot"); return { boot: !!b, spin: b ? getComputedStyle(b.firstElementChild).animationName : null }; })()`)));
await sleep(6000);
console.log("geom", JSON.stringify(await ev(`(() => {
  const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; };
  const card = document.querySelector(".tydora-blog-content div.tiptap-mathematics-render");
  const kd = document.querySelector(".katex-display") || (card ? card.querySelector(".block-math-inner > *") : null);
  const cr = card ? card.getBoundingClientRect() : null; const kr = kd ? kd.getBoundingClientRect() : null;
  const h2 = document.querySelector(".tydora-blog-content h2");
  return {
    bootGone: !document.getElementById("blog-boot"),
    rootFs: getComputedStyle(document.documentElement).fontSize,
    header: r("header > div"), brandX: r("header > div > a")?.x, articleX: r("article")?.x, h1X: r("article h1")?.x, pX: r(".tydora-blog-content p")?.x,
    pad: (() => { const e = document.querySelector(".tydora-blog-content .export-page"); return e ? getComputedStyle(e).padding : null; })(),
    h2Bg: h2 ? getComputedStyle(h2).backgroundImage : null,
    mathCentered: cr && kr ? Math.abs((cr.x + cr.width / 2) - (kr.x + kr.width / 2)) <= 2 : null,
    crumbEdit: document.querySelector(".blog-crumb-edit")?.getAttribute("href"),
    tocLinks: document.querySelectorAll(".blog-toc-link").length,
    colophon: document.querySelector(".blog-colophon")?.textContent,
  };
})()`)));
await ev(`document.querySelector(".tydora-blog-content div.tiptap-mathematics-render")?.scrollIntoView({ block: "center" })`);
await sleep(600);
await shot("prod-article.png");
console.log("errs", JSON.stringify(errs.slice(0, 3)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
