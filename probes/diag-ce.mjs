/**
 * 诊断：编辑器 contenteditable=false 归因（会话 cookie vs 应用锁）。
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3087;
const BASE = `http://127.0.0.1:${PORT}`;
const root = await mkdtemp(path.join(os.tmpdir(), "tydora-diag2-"));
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
let cookie = "";
const jar = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), ...(cookie ? { cookie } : {}) } });
  const sc = r.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  return r;
};
await jar(`${BASE}/api/notes`, { method: "POST", headers: { "content-type": "application/json", "x-client-version": buildId }, body: JSON.stringify({ slug: "ce-diag", title: "ce诊断", md: "# ce诊断\n\n満喫 测试文本\n" }) });

const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result?.result?.value; };
await send("Page.enable"); await send("Runtime.enable");
await send("Page.bringToFront");
const CE = `(() => ({ ce: (document.querySelector(".tiptap-editor[contenteditable]") || document.querySelector(".tiptap-editor [contenteditable]"))?.getAttribute("contenteditable") || null, banner: document.body.innerText.match(/只读|锁定|readonly|locked/i)?.[0] || null, cookie: document.cookie.slice(0, 80) }))()`;
await send("Page.navigate", { url: `${BASE}/edit/?file=ce-diag&cb=${Date.now()}` });
await sleep(7000);
console.log("AT LOAD:", await ev(CE));
// 建立会话后重载
await send("Page.navigate", { url: `${BASE}/api/auth/status` });
await sleep(1500);
console.log("AUTH STATUS PAGE cookie:", await ev(`document.cookie.slice(0, 120)`));
await send("Page.navigate", { url: `${BASE}/edit/?file=ce-diag&cb=${Date.now()}` });
await sleep(7000);
console.log("AFTER SESSION:", await ev(CE));
await fetch(`http://127.0.0.1:9222/json/close/${mk.id}`).catch(() => {});
ws.close();
proc.kill();
await rm(root, { recursive: true, force: true });
console.log("DIAG2 DONE");
