/**
 * 自清理 CDP 探针：Ruby 工具栏按键行为复现。
 * 流程：选词→点 Ruby→快照(字面/光标/错误块)→插读音→快照(ruby 渲染)→源码序列化；
 * 另测空选区点击是否立即错误块。留痕不预设修复。
 */
import { mkdtemp, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3089;
const BASE = `http://127.0.0.1:${PORT}`;
const root = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-rb-"));
const staticDir = path.join(root, "static");
const proc = spawn(process.execPath, ["server/blog-server.mjs"], {
  cwd: process.cwd(),
  env: { ...process.env, BLOG_ROOT: root, BLOG_STATIC: staticDir, BLOG_ASSETS: path.join(staticDir, "assets"), BLOG_PORT: String(PORT), BLOG_HOST: "127.0.0.1" },
  stdio: ["ignore", "pipe", "pipe"],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let buildId = "dev";
for (let i = 0; i < 40; i++) {
  try { const r = await fetch(`${BASE}/api/version`); if (r.ok) { buildId = (await r.json()).buildId || "dev"; break; } } catch {}
  await sleep(200);
}
const token = (await readFile(path.join(root, "token"), "utf8")).trim();
await fetch(`${BASE}/api/notes`, { method: "POST", headers: { "content-type": "application/json", "x-client-version": buildId, authorization: `Bearer ${token}` }, body: JSON.stringify({ slug: "ruby-btn", title: "Ruby按钮", md: "# Ruby按钮\n\n満喫 测试文本\n" }) });

const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400)); return r.result?.result?.value; };
await send("Page.enable"); await send("Runtime.enable");
await send("Page.bringToFront");
await send("Page.navigate", { url: `${BASE}/api/version` });
await sleep(800);
console.log("LOGIN:", await ev(`(async () => { const r = await fetch("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: ${JSON.stringify(token)} }) }); return r.status; })()`));
await send("Page.navigate", { url: `${BASE}/edit/?file=ruby-btn&cb=${Date.now()}` });
await sleep(7000);
await send("Page.bringToFront");
await sleep(300);
console.log("CE at load:", await ev(`(document.querySelector(".tiptap-editor[contenteditable]") || document.querySelector(".tiptap-editor [contenteditable]"))?.getAttribute("contenteditable")`));

const SNAP = `(() => {
  const p = [...document.querySelectorAll(".tiptap-editor p")].find((x) => x.textContent.includes("満喫") || x.textContent.includes("Ruby|"));
  const sel = window.getSelection();
  const an = sel.anchorNode;
  return {
    pText: p ? p.textContent.slice(0, 60) : null,
    pHtml: p ? p.innerHTML.slice(0, 300) : null,
    err: !!document.querySelector(".tiptap-editor [data-template-error]"),
    ruby: !!document.querySelector(".tiptap-editor .md-ruby"),
    rt: document.querySelector(".tiptap-editor .md-ruby")?.getAttribute("data-rt") || null,
    anchorText: an ? (an.textContent || "").slice(0, 60) : null,
    anchorOffset: sel.anchorOffset,
    collapsed: sel.isCollapsed,
    popover: !!document.querySelector(".ruby-edit-popover"),
    active: document.activeElement?.tagName + "." + String(document.activeElement?.className || "").slice(0, 40),
    ce: (document.querySelector(".tiptap-editor[contenteditable]") || document.querySelector(".tiptap-editor [contenteditable]"))?.getAttribute("contenteditable") || null,
  };
})()`;

let fail = 0;
const check = (name, pass, detail) => { if (!pass) fail++; console.log(`${pass ? "PASS" : "FAIL"}:${name}${detail ? ` (${detail})` : ""}`); };

// 选词 満喫（DOM Range；真实用户由 mousedown preventDefault 保持编辑器焦点）
await ev(`(() => {
  const p = [...document.querySelectorAll(".tiptap-editor p")].find((x) => x.textContent.includes("満喫"));
  const tn = [...p.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes("満喫"));
  const r = document.createRange(); const i = tn.textContent.indexOf("満喫");
  r.setStart(tn, i); r.setEnd(tn, i + 2);
  const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  return true;
})()`);
await sleep(300);
await ev(`(() => { const b = document.querySelector('button[aria-label="注音 (Ruby 振り仮名)"]'); if (b) b.click(); return !!b; })()`);
await sleep(800);
const s1 = await ev(SNAP);
console.log("SNAP1 after click:", JSON.stringify(s1));
check("R1 点击后无立即错误块", !s1.err, s1.pText);
check("R2 光标落在读音空位(}}前)", s1.collapsed && s1.anchorText && s1.anchorText.includes("{{Ruby|満喫|") && s1.anchorOffset === s1.anchorText.indexOf("{{Ruby|満喫|") + "{{Ruby|満喫|".length, `off=${s1.anchorOffset} text=${s1.anchorText}`);
// 插读音：显式焦点＋execCommand（app 层 beforeinput 路径；真实用户焦点由 mousedown preventDefault 保持）
console.log("FOCUS before insert:", await ev(`(() => { const ed = document.querySelector(".tiptap-editor[contenteditable]") || document.querySelector(".tiptap-editor [contenteditable]") || document.querySelector(".tiptap-editor"); ed.focus(); return { active: document.activeElement?.tagName + "." + String(document.activeElement?.className || "").slice(0, 40), inEditor: !!document.activeElement?.closest?.(".tiptap-editor"), hasFocus: document.hasFocus() }; })()`));
await ev(`(() => { document.execCommand("insertText", false, "かんじ"); return true; })()`);
await sleep(800);
const s2 = await ev(SNAP);
console.log("SNAP2 after typing:", JSON.stringify(s2));
// 光标离开模板后才收拢为 ruby（设计行为）：移光标到段尾再断言
await ev(`(() => {
  const p = [...document.querySelectorAll(".tiptap-editor p")].find((x) => x.textContent.includes("测试文本"));
  const tn = [...p.childNodes].filter((n) => n.nodeType === 3).pop();
  const r = document.createRange(); r.setStart(tn, tn.textContent.length); r.collapse(true);
  const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  return true;
})()`);
await sleep(800);
const s2b = await ev(SNAP);
check("R3 读音完成+光标离开后渲染ruby", s2b.ruby && s2b.rt === "かんじ", `ruby=${s2b.ruby} rt=${s2b.rt} err=${s2b.err} text=${s2b.pText}`);
// 源码序列化
await ev(`(() => { const b = [...document.querySelectorAll("button")].find((x) => (x.title || "").includes("源码模式")); if (b) b.click(); return !!b; })()`);
await sleep(1200);
const src = await ev(`(() => { const ls = [...document.querySelectorAll(".cm-content .cm-line")]; return ls.length ? ls.map((d) => d.textContent).join("\\n") : null; })()`);
check("R4 序列化含完整ruby模板", (src || "").includes("{{Ruby|満喫|かんじ}}"), (src || "").slice(0, 120));
// 空选区点击
await ev(`(() => { const b = [...document.querySelectorAll("button")].find((x) => (x.title || "").includes("即时")); if (b) b.click(); return !!b; })()`);
await sleep(1000);
await ev(`(() => {
  const p = [...document.querySelectorAll(".tiptap-editor p")].find((x) => x.textContent.includes("测试文本"));
  const tn = [...p.childNodes].find((n) => n.nodeType === 3 && n.textContent.includes("测试文本")) || p.lastChild;
  const r = document.createRange();
  const off = tn.nodeType === 3 ? tn.textContent.length : tn.childNodes.length;
  r.setStart(tn, off); r.collapse(true);
  const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
  return true;
})()`);
await sleep(300);
await ev(`(() => { const b = document.querySelector('button[aria-label="注音 (Ruby 振り仮名)"]'); if (b) b.click(); return !!b; })()`);
await sleep(800);
const s3 = await ev(SNAP);
console.log("SNAP3 empty-selection click:", JSON.stringify(s3));
check("R5 空选区新字面量活文本+光标在本体槽", !s3.pHtml.includes('data-template-error="{{Ruby||}}"') && !s3.pHtml.includes('>{{Ruby||}}</span>') && s3.collapsed && (s3.anchorText || "").endsWith("{{Ruby||}}") && s3.anchorOffset === (s3.anchorText || "").length - "{{Ruby||}}".length + "{{Ruby|".length, `text=${s3.pText} off=${s3.anchorOffset}`);

await fetch(`http://127.0.0.1:9222/json/close/${mk.id}`).catch(() => {});
ws.close();
proc.kill();
await rm(root, { recursive: true, force: true });
console.log(fail ? `SUMMARY fail=${fail}` : "SUMMARY all PASS");
process.exit(fail ? 1 : 0);
