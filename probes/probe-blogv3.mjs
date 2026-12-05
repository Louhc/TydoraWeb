// 验证 dev 博客新壳：几何对齐 / 公式居中 / 代码卡 / 目录 scrollspy / 编辑此文深链。
// 自建临时篇 probe-align-tmp，验毕 unpublish + delete，不留 residue。
import { writeFileSync } from "node:fs";
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map(); const errs = [];
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails?.exception?.description?.slice(0, 160)); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nav = async (u) => { await send("Page.navigate", { url: u }); await sleep(6000); };
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); const d = r.result?.data; if (!d) { console.log("shot-err", name, JSON.stringify(r).slice(0, 200)); return; } writeFileSync(name, Buffer.from(d, "base64")); };
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Browser.grantPermissions", { permissions: ["clipboard-read", "clipboard-write"], origin: "http://120.77.70.138:3081" });
const B = "http://120.77.70.138:3081";

// A. 既有 dev 篇重 wrap 后之几何；先於 load 前驗 boot 转圈与图标尺寸
await send("Page.navigate", { url: B + "/dev/" + encodeURIComponent("格式总览") + ".html?cb=" + Date.now() });
await sleep(500);
await shot("dev-boot.png");
console.log("A-boot", JSON.stringify(await ev(`(() => { const b = document.getElementById("blog-boot"); const s = document.querySelector(".blog-crumb a svg"); return { boot: !!b, spinAnim: b ? getComputedStyle(b.firstElementChild).animationName : null, crumbSvgW: s ? Math.round(s.getBoundingClientRect().width) : null }; })()`)));
await sleep(5500);
console.log("A-boot-gone", await ev(`!document.getElementById("blog-boot")`));
console.log("A-geometry", JSON.stringify(await ev(`(() => {
  const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; };
  const ep = document.querySelector(".tydora-blog-content .export-page");
  return { rootFs: getComputedStyle(document.documentElement).fontSize, header: r("header > div"), brand: r("header > div > a"), article: r("article"), h1: r("article h1"), firstP: r(".tydora-blog-content p"), pad: ep ? getComputedStyle(ep).padding : null, toc: r(".blog-toc") };
})()`)));
await shot("dev-blog-article.png");

// B. 深链 ?file= 打开指定篇
await nav(B + "/dev/edit/?file=" + encodeURIComponent("格式总览") + "&cb=" + Date.now());
console.log("B-deeplink", await ev(`document.querySelector(".tiptap-editor")?.innerText.slice(0, 40)`));

// C. 建临时篇（含公式/代码/表格/引用/列表）
const md = "# probe-align-tmp\n\n引段落一。\n\n## 甲节\n\n- 项一\n- 项二\n\n$$\nE = mc^2\n$$\n\n### 子甲\n\n> 引用一行\n\n```rust\nfn main() { println!(\"hi\"); }\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
console.log("C-create", await ev(`fetch("/dev/api/notes/probe-align-tmp", { method: "PUT", headers: { "content-type": "application/json", "x-guest-id": localStorage.getItem("tydora-dev-guest") }, body: JSON.stringify({ title: "probe-align-tmp", md: ${JSON.stringify(md)} }) }).then(r => r.status)`));
await nav(B + "/dev/edit/?file=probe-align-tmp&cb=" + Date.now());
await ev(`[...document.querySelectorAll("header button")].find(b => b.textContent.includes("发布"))?.click()`);
await sleep(4000);

// D. 博客页验证
await nav(B + "/dev/probe-align-tmp.html?cb=" + Date.now());
console.log("D-article", JSON.stringify(await ev(`(() => {
  const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width) }; };
  const card = document.querySelector(".tydora-blog-content div.tiptap-mathematics-render");
  const kd = document.querySelector(".katex-display") || (card ? card.querySelector(".block-math-inner > *") : null);
  const cr = card ? card.getBoundingClientRect() : null; const kr = kd ? kd.getBoundingClientRect() : null;
  return {
    rootFs: getComputedStyle(document.documentElement).fontSize,
    brandX: r("header > div > a")?.x, articleX: r("article")?.x, h1X: r("article h1")?.x, pX: r(".tydora-blog-content p")?.x, h2X: r(".tydora-blog-content h2")?.x,
    mathCard: card ? { align: getComputedStyle(card).textAlign, radius: getComputedStyle(card).borderRadius, bg: getComputedStyle(card).backgroundColor } : null,
    mathCentered: cr && kr ? Math.abs((cr.x + cr.width / 2) - (kr.x + kr.width / 2)) <= 2 : null,
    codeHead: document.querySelector(".blog-code-head > span")?.textContent, copyBtn: !!document.querySelector(".blog-code-copy"),
    codeHtml: document.querySelector(".blog-code pre")?.outerHTML.slice(0, 160),
    nestedCode: document.querySelectorAll(".blog-code .blog-code").length,
    tableRadius: (() => { const t = document.querySelector(".tydora-blog-content table"); return t ? getComputedStyle(t).borderRadius : null; })(),
    tocLinks: document.querySelectorAll(".blog-toc-link").length,
    crumbEdit: document.querySelector(".blog-crumb-edit")?.getAttribute("href"),
    h2Border: (() => { const h = document.querySelector(".tydora-blog-content h2"); return h ? getComputedStyle(h).borderBottomWidth : null; })(),
    h2Bg: (() => { const h = document.querySelector(".tydora-blog-content h2"); return h ? getComputedStyle(h).backgroundImage : null; })(),
    bullet: (() => { const li = document.querySelector('.tydora-blog-content ul:not([data-type="taskList"]) > li'); return li ? getComputedStyle(li, "::before").backgroundColor : null; })(),
  };
})()`)));
await ev(`document.querySelector(".tydora-blog-content div.tiptap-mathematics-render")?.scrollIntoView({ block: "center" })`);
await sleep(600);
await shot("dev-blog-math.png");
// scrollspy + 进度条
console.log("D-scroll", JSON.stringify(await ev(`(() => { window.scrollTo(0, document.documentElement.scrollHeight); return null; })()`)));
await sleep(600);
console.log("D-spy", JSON.stringify(await ev(`(() => ({ active: document.querySelector(".blog-toc-link.active")?.textContent || null, progress: document.getElementById("blog-progress-bar")?.style.width }))()`)));
// 复制按钮
await ev(`document.querySelector(".blog-code-copy")?.scrollIntoView({ block: "center" })`);
await sleep(300);
await ev(`document.querySelector(".blog-code-copy")?.click()`);
await sleep(600);
console.log("D-copy", await ev(`document.querySelector(".blog-code-copy")?.textContent`));
// E. 编辑此文 → 深链回编辑器
await ev(`document.querySelector(".blog-crumb-edit")?.click()`);
await sleep(6000);
console.log("E-editlink", JSON.stringify({ url: await ev(`location.pathname + location.search`), edText: await ev(`document.querySelector(".tiptap-editor")?.innerText.slice(0, 40)`) }));
// F. 清理
console.log("F-clean", JSON.stringify(await ev(`(async () => {
  const h = { "content-type": "application/json", "x-guest-id": localStorage.getItem("tydora-dev-guest") };
  const a = await fetch("/dev/api/unpublish/probe-align-tmp", { method: "POST", headers: h });
  const b = await fetch("/dev/api/notes/probe-align-tmp", { method: "DELETE", headers: h });
  return { unpublish: a.status, del: b.status };
})()`)));
console.log("errs", JSON.stringify(errs.slice(0, 3)));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(0);
