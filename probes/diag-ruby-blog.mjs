/**
 * 诊断：inline-audit 博客侧全缺 + Ruby 读音键入 no-op 的根因留证。
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3088;
const BASE = `http://127.0.0.1:${PORT}`;
const root = await mkdtemp(path.join(os.tmpdir(), "tydora-diag-"));
const staticDir = path.join(root, "static");
const proc = spawn(process.execPath, ["server/blog-server.mjs"], {
  cwd: process.cwd(),
  env: { ...process.env, BLOG_ROOT: root, BLOG_STATIC: staticDir, BLOG_ASSETS: path.join(staticDir, "assets"), BLOG_PORT: String(PORT), BLOG_HOST: "127.0.0.1", BLOG_NO_AUTH: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
proc.stderr.on("data", (d) => { stderr += d.toString(); });
let stdout = "";
proc.stdout.on("data", (d) => { stdout += d.toString(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let buildId = "dev";
for (let i = 0; i < 40; i++) {
  try { const r = await fetch(`${BASE}/api/version`); if (r.ok) { buildId = (await r.json()).buildId || "dev"; break; } } catch {}
  await sleep(200);
}
const H = { "content-type": "application/json", "x-client-version": buildId };
let cookie = "";
const jar = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), ...(cookie ? { cookie } : {}) } });
  const sc = r.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  return r;
};
const md = "# 行内审计\n\n多色链：{{Hilite|yellow|{{Ruby|満喫|まんきつ}}}}\n\n简写ruby：=={{Ruby|普通|ふつう}}==\n";
const put = await jar(`${BASE}/api/notes`, { method: "POST", headers: H, body: JSON.stringify({ slug: "inline-audit", title: "行内审计", md }) });
console.log("PUT:", put.status);
const pub = await jar(`${BASE}/api/publish`, { method: "POST", headers: H, body: JSON.stringify({ slug: "inline-audit" }) });
console.log("PUBLISH:", pub.status, (await pub.text()).slice(0, 200));
const rb = await jar(`${BASE}/api/rebuild`, { method: "POST", headers: H });
console.log("REBUILD:", rb.status, (await rb.text()).slice(0, 200));
const page = await fetch(`${BASE}/inline-audit.html`);
console.log("PAGE:", page.status, (await page.text()).slice(0, 300));
console.log("SERVER STDERR tail:", stderr.slice(-600));
console.log("SERVER STDOUT tail:", stdout.slice(-600));

// 编辑器焦点诊断
const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result?.result?.value; };
await send("Page.enable"); await send("Runtime.enable");
await send("Page.navigate", { url: `${BASE}/edit/?file=inline-audit&cb=${Date.now()}` });
await sleep(7000);
await ev(`(() => {
  const p = [...document.querySelectorAll(".tiptap-editor p")].find((x) => x.textContent.includes("満喫"));
  if (!p) return "no-p";
  const tn = [...p.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes("満喫"));
  if (!tn) return "no-textnode:" + p.innerHTML.slice(0, 120);
  const r = document.createRange(); const i = tn.textContent.indexOf("満喫");
  r.setStart(tn, i); r.setEnd(tn, i + 2);
  const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  return "ok";
})()`).then((v) => console.log("SELECT:", v));
await sleep(300);
await ev(`(() => { const b = document.querySelector('button[aria-label="注音 (Ruby 振り仮名)"]'); if (b) b.click(); return !!b; })()`);
await sleep(800);
console.log("FOCUS before insert:", await ev(`(() => ({ active: document.activeElement?.className?.slice?.(0, 60) || document.activeElement?.tagName, inEditor: !!document.activeElement?.closest?.(".tiptap-editor"), hasFocus: document.hasFocus() }))()`));
await send("Input.insertText", { text: "かんじ" });
await sleep(600);
console.log("AFTER trusted insert:", await ev(`(() => [...document.querySelectorAll(".tiptap-editor p")].map((p) => p.textContent.slice(0, 50)))()`));
// 显式 focus 后再试
await ev(`(() => { const ed = document.querySelector(".tiptap-editor"); ed.focus(); return document.activeElement?.className?.slice?.(0, 40); })()`);
await sleep(300);
await send("Input.insertText", { text: "XYZ" });
await sleep(600);
console.log("AFTER explicit focus insert:", await ev(`(() => [...document.querySelectorAll(".tiptap-editor p")].map((p) => p.textContent.slice(0, 60)))()`));
await fetch(`http://127.0.0.1:9222/json/close/${mk.id}`).catch(() => {});
ws.close();
proc.kill();
await rm(root, { recursive: true, force: true });
console.log("DIAG DONE");
