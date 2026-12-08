/**
 * 自清理 CDP 探针：高亮包裹 ruby 时注音一起高亮。
 * 博客路：mark 内 rt 计算底色 === mark 底色（多色）/ 默认底色（普通）；
 * 编辑器路：mark 内 .md-ruby::after 计算底色 === mark 底色（多色）/ 默认荧光色（普通）。
 * 截图存 archive/shots/hilite-ruby-{blog,editor}.png。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3095;
const BASE = `http://127.0.0.1:${PORT}`;
const root = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-hr-"));
const staticDir = path.join(root, "static");
const proc = spawn(process.execPath, ["server/blog-server.mjs"], {
  cwd: process.cwd(),
  env: { ...process.env, BLOG_ROOT: root, BLOG_STATIC: staticDir, BLOG_ASSETS: path.join(staticDir, "assets"), BLOG_PORT: String(PORT), BLOG_HOST: "127.0.0.1", BLOG_NO_AUTH: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let buildId = "dev";
for (let i = 0; i < 40; i++) {
  try { const r = await fetch(`${BASE}/api/version`); if (r.ok) { buildId = (await r.json()).buildId || "dev"; break; } } catch {}
  await sleep(200);
}
const md = "# 高亮Ruby\n\n多色：{{Hilite|yellow|{{Ruby|満喫|まんきつ}}}}\n\n普通：<mark>{{Ruby|制御|せいぎょ}}</mark>\n\n简写：=={{Ruby|普通|ふつう}}==\n";
let cookie = "";
const jar = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), ...(cookie ? { cookie } : {}) } });
  const sc = r.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  return r;
};
await jar(`${BASE}/api/notes`, { method: "POST", headers: { "content-type": "application/json", "x-client-version": buildId }, body: JSON.stringify({ slug: "hilite-ruby", title: "高亮Ruby", md }) });
await jar(`${BASE}/api/publish`, { method: "POST", headers: { "content-type": "application/json", "x-client-version": buildId }, body: JSON.stringify({ slug: "hilite-ruby" }) });
await jar(`${BASE}/api/rebuild`, { method: "POST", headers: { "x-client-version": buildId } });

const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400)); return r.result?.result?.value; };
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

let fail = 0;
const check = (name, pass, detail) => { if (!pass) fail++; console.log(`${pass ? "PASS" : "FAIL"}:${name}${detail ? ` (${detail})` : ""}`); };
const TRANSPARENT = "rgba(0, 0, 0, 0)";

// 博客路
await send("Page.navigate", { url: `${BASE}/hilite-ruby.html?cb=${Date.now()}` });
await sleep(2500);
const blog = await ev(`(() => {
  const bg = (el, pseudo) => el ? getComputedStyle(el, pseudo || null).backgroundColor : null;
  const multi = document.querySelector("mark.md-hilite[data-color]");
  const plains = [...document.querySelectorAll("mark:not([data-color])")];
  return {
    multiMark: bg(multi), multiRt: bg(multi?.querySelector("rt")),
    plainRts: plains.map((m) => bg(m.querySelector("rt"))),
    plainMark: bg(plains[0]),
    html: (document.querySelector(".prose") || document.body).innerHTML.slice(0, 700),
  };
})()`);
if (!blog.multiMark) console.log("BLOG HTML SNAPSHOT:", blog.html);
check("博客多色 rt=mark 底色", blog.multiRt && blog.multiRt === blog.multiMark && blog.multiRt !== TRANSPARENT, `${blog.multiRt} vs ${blog.multiMark}`);
check("博客普通 rt=默认底色", blog.plainRts.length >= 1 && blog.plainRts.every((c) => c === blog.plainMark && c !== TRANSPARENT), JSON.stringify(blog.plainRts));
let shot = await send("Page.captureScreenshot", { format: "png" });
if (shot.result?.data) writeFileSync("D:\\workspace\\TydoraWeb\\archive\\shots\\hilite-ruby-blog.png", Buffer.from(shot.result.data, "base64"));

// 编辑器路
await send("Page.navigate", { url: `${BASE}/edit/?file=hilite-ruby&cb=${Date.now()}` });
await sleep(7000);
const ed = await ev(`(() => {
  const bg = (el, pseudo) => el ? getComputedStyle(el, pseudo || null).backgroundColor : null;
  const multi = document.querySelector(".tiptap-editor mark[data-color]");
  const plain = document.querySelector(".tiptap-editor mark:not([data-color])");
  return {
    multiMark: bg(multi), multiAfter: bg(multi?.querySelector(".md-ruby"), "::after"),
    plainAfter: bg(plain?.querySelector(".md-ruby"), "::after"),
  };
})()`);
check("编辑器多色 ::after=mark 底色", ed.multiAfter && ed.multiAfter === ed.multiMark && ed.multiAfter !== TRANSPARENT, `${ed.multiAfter} vs ${ed.multiMark}`);
check("编辑器普通 ::after=默认荧光色", ed.plainAfter === "rgba(255, 243, 176, 0.38)", String(ed.plainAfter));
shot = await send("Page.captureScreenshot", { format: "png" });
if (shot.result?.data) writeFileSync("D:\\workspace\\TydoraWeb\\archive\\shots\\hilite-ruby-editor.png", Buffer.from(shot.result.data, "base64"));

await fetch(`http://127.0.0.1:9222/json/close/${mk.id}`).catch(() => {});
ws.close();
proc.kill();
await rm(root, { recursive: true, force: true });
console.log(fail ? `SUMMARY fail=${fail}` : "SUMMARY all PASS");
process.exit(fail ? 1 : 0);
