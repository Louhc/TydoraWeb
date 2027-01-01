// 只读＋自清理：站名改名（Tydora Blog → LOUHC's BLOG）本地验证探针。
// 前置：本地 3090（BLOG_NO_AUTH=1，已注入并发布 rename-demo）与 3091（带鉴权）两实例，
//       以及 127.0.0.1:9222 的 CDP 浏览器。截图证据存 archive/shots/rename-*.png。
import { writeFileSync } from "node:fs";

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

const results = [];
async function probePage(name, url, waitMs, extractExpr, checks) {
  await send("Page.navigate", { url: url + (url.includes("?") ? "&" : "?") + "cb=" + Date.now() });
  await sleep(waitMs);
  const got = await ev(extractExpr);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  if (shot.result?.data) writeFileSync(`D:\\workspace\\TydoraWeb\\archive\\shots\\rename-${name}.png`, Buffer.from(shot.result.data, "base64"));
  const evaluated = checks.map((c) => ({ name: c.name, pass: c.test(got), detail: c.detail ? c.detail(got) : undefined }));
  results.push({ page: name, url, got, checks: evaluated });
  console.log(`[${name}] ` + evaluated.map((c) => `${c.pass ? "PASS" : "FAIL"}:${c.name}`).join(" "));
}

const shellExtract = `(() => ({
  title: document.title,
  brand: document.querySelector(".site-brand span:last-child")?.textContent?.trim() || null,
  hero: document.querySelector(".hero-title")?.textContent?.trim() || null,
  footer: document.querySelector(".site-footer-inner span")?.textContent?.trim() || null,
  hasOldName: document.body.innerText.includes("Tydora Blog"),
}))()`;

await probePage("home", "http://127.0.0.1:3090/", 2500, shellExtract, [
  { name: "title=LOUHC's BLOG", test: (g) => g.title === "LOUHC's BLOG", detail: (g) => g.title },
  { name: "页头品牌", test: (g) => g.brand === "LOUHC's BLOG", detail: (g) => g.brand },
  { name: "首页hero", test: (g) => g.hero === "LOUHC's BLOG", detail: (g) => g.hero },
  { name: "页脚含新站名", test: (g) => !!g.footer && g.footer.includes("LOUHC's BLOG") && g.footer.includes(".tydora"), detail: (g) => g.footer },
  { name: "无旧站名残留", test: (g) => g.hasOldName === false },
]);

await probePage("archive", "http://127.0.0.1:3090/archive.html", 2000, shellExtract, [
  { name: "title=归档 · LOUHC's BLOG", test: (g) => g.title === "归档 · LOUHC's BLOG", detail: (g) => g.title },
  { name: "页头品牌", test: (g) => g.brand === "LOUHC's BLOG" },
  { name: "无旧站名残留", test: (g) => g.hasOldName === false },
]);

await probePage("about", "http://127.0.0.1:3090/about.html", 2000, `(() => ({
  title: document.title,
  brand: document.querySelector(".site-brand span:last-child")?.textContent?.trim() || null,
  hero: document.querySelector(".hero-title")?.textContent?.trim() || null,
  engineKept: (document.querySelector(".about-card")?.textContent || "").includes("自研的 Tydora"),
  hasOldName: document.body.innerText.includes("Tydora Blog"),
}))()`, [
  { name: "title=关于 · LOUHC's BLOG", test: (g) => g.title === "关于 · LOUHC's BLOG", detail: (g) => g.title },
  { name: "hero=关于 LOUHC's BLOG", test: (g) => g.hero === "关于 LOUHC's BLOG", detail: (g) => g.hero },
  { name: "引擎描述保留", test: (g) => g.engineKept === true },
  { name: "无旧站名残留", test: (g) => g.hasOldName === false },
]);

await probePage("article", "http://127.0.0.1:3090/rename-demo.html", 2000, `(() => ({
  title: document.title,
  brand: document.querySelector(".site-brand span:last-child")?.textContent?.trim() || null,
  colophon: document.querySelector(".colophon-pill")?.textContent?.trim() || null,
  hasOldName: document.body.innerText.includes("Tydora Blog"),
}))()`, [
  { name: "title=文章 · LOUHC's BLOG", test: (g) => g.title === "改名验证文章 · LOUHC's BLOG", detail: (g) => g.title },
  { name: "colophon引擎名保留", test: (g) => g.colophon === "创作于 Tydora · 静态构建", detail: (g) => g.colophon },
  { name: "无旧站名残留", test: (g) => g.hasOldName === false },
]);

await probePage("editor", "http://127.0.0.1:3090/edit/", 8000, `(() => ({
  title: document.title,
  activeLeaf: document.querySelector('[data-is-dir="0"][data-active="1"] button[aria-label^="打开文章："]')?.getAttribute("aria-label")?.slice("打开文章：".length).trim() || null,
  loginH1: document.querySelector("h1")?.textContent?.trim() || null,
  bodyHead: document.body.innerText.slice(0, 120),
}))()`, [
  { name: "编辑器title=当前文件名 · Tydora Web", test: (g) => Boolean(g.activeLeaf) && g.title === `${g.activeLeaf} · Tydora Web`, detail: (g) => `${g.title} (activeLeaf=${g.activeLeaf})` },
]);

await probePage("login", "http://127.0.0.1:3091/edit/", 8000, `(() => ({
  title: document.title,
  loginH1: document.querySelector("h1")?.textContent?.trim() || null,
}))()`, [
  { name: "登录页title=Tydora Web", test: (g) => g.title === "Tydora Web", detail: (g) => g.title },
  { name: "登录品牌=LOUHC's BLOG · 写作台", test: (g) => g.loginH1 === "LOUHC's BLOG · 写作台", detail: (g) => g.loginH1 },
]);

const flat = results.flatMap((r) => r.checks);
const failed = flat.filter((c) => !c.pass);
console.log(`SUMMARY total=${flat.length} pass=${flat.length - failed.length} fail=${failed.length}`);
if (failed.length) console.log("FAILED: " + JSON.stringify(failed));
await fetch("http://127.0.0.1:9222/json/close/" + mk.id);
process.exit(failed.length ? 1 : 0);
