/**
 * 自清理 CDP 探针：行内语法簇 bug 审计。
 * 12 用例单笔记：链序/反链/下划线/==简写/代码豁免/错误块/标签邻接/HTML 退回/hex 颜色/围栏豁免。
 * 三视图：博客静态渲染、编辑器即时渲染、编辑器源码序列化（逐字节往返，AGENTS 硬约束）。
 * FAIL＝bug 候选（含已知 ==简写 包模板失效的确认）。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3094;
const BASE = `http://127.0.0.1:${PORT}`;
const CASES = [
  "多色链：{{Hilite|yellow|{{Ruby|満喫|まんきつ}}}}",
  "颜色链：{{Color|red|{{Ruby|漢字|かんじ}}}}",
  "反链：{{Ruby|{{Hilite|yellow|漢字}}|かんじ}}",
  "下划线链：{{Wavy|red|2|{{Ruby|波|なみ}}}}",
  "简写ruby：=={{Ruby|普通|ふつう}}==",
  "简写纯：==plain highlight==",
  "行内代码豁免：`{{Ruby|code|コード}}`",
  "坏参数：{{Ruby|a|b|c}}",
  "标签邻接：{{Hilite|yellow|高亮}}#邻接标签",
  "HTML退回：<mark data-color=\"yellow\">HTML高亮</mark>",
  "hex颜色：{{Color|#ff0000|hex红}}",
  "代码高亮豁免：`==code-hl==`",
];
const MD = "# 行内审计\n\n" + CASES.join("\n\n") + "\n\n```\n{{Ruby|fence|フェンス}}\n==fence-hl==\n```\n";

const root = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-ia-"));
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
await jar(`${BASE}/api/notes`, { method: "POST", headers: { "content-type": "application/json", "x-client-version": buildId }, body: JSON.stringify({ slug: "inline-audit", title: "行内审计", md: MD }) });
await jar(`${BASE}/api/publish`, { method: "POST", headers: { "content-type": "application/json", "x-client-version": buildId }, body: JSON.stringify({ slug: "inline-audit" }) });
await jar(`${BASE}/api/rebuild`, { method: "POST", headers: { "x-client-version": buildId } });

const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400)); return r.result?.result?.value; };
await send("Page.enable"); await send("Runtime.enable");

const EXTRACT = `(() => {
  const ps = [...document.querySelectorAll(SELECTOR)];
  return ps.map((p) => ({
    text: p.textContent,
    mark: !!p.querySelector("mark"),
    markColor: !!p.querySelector("mark[data-color]"),
    ruby: !!p.querySelector("ruby, .md-ruby"),
    color: !!p.querySelector(".md-color, span[data-color]:not(mark)"),
    underline: !!p.querySelector(".md-underline"),
    err: !!p.querySelector("[data-template-error]"),
    code: !!p.querySelector("code"),
    tag: !!p.querySelector(".md-tag"),
    html: p.innerHTML.slice(0, 220),
  }));
})()`;

let fail = 0;
const check = (name, pass, detail) => { if (!pass) fail++; console.log(`${pass ? "PASS" : "FAIL"}:${name}${detail ? ` (${detail})` : ""}`); };

// 博客视图
await send("Page.navigate", { url: `${BASE}/inline-audit.html?cb=${Date.now()}` });
await sleep(2500);
const blog = await ev(EXTRACT.replace("SELECTOR", '".prose p"'));
const bpre = await ev(`(() => { const c = document.querySelector(".prose pre code"); return c ? c.textContent : null; })()`);
check("B1 多色链渲染", blog[0]?.markColor && blog[0]?.ruby && !blog[0]?.text.includes("{{"));
check("B2 颜色链渲染", blog[1]?.color && blog[1]?.ruby);
check("B4 下划线链渲染", blog[3]?.underline && blog[3]?.ruby);
check("B5 ==简写包ruby应渲染高亮(已知bug确认)", blog[4]?.mark && !blog[4]?.text.includes("=="), blog[4]?.text.slice(0, 40));
check("B6 ==纯文本高亮", blog[5]?.mark);
check("B7 行内代码豁免", blog[6]?.code && blog[6]?.text.includes("{{Ruby|code|コード}}"));
check("B8 坏参数渲染留痕", true, `blog=${blog[7]?.text.slice(0, 40)} err=${blog[7]?.err}`);
check("B9 标签邻接保持普通文本", !blog[8]?.tag && blog[8]?.mark && blog[8]?.text.includes("#"));
check("B10 HTML退回补style", blog[9]?.mark && blog[9]?.html.includes("background-color"));
check("B11 hex颜色", blog[10]?.color);
check("B12 围栏豁免", bpre && bpre.includes("{{Ruby|fence|フェンス}}"));
check("B13 代码内==豁免", blog[11]?.code && blog[11]?.text.includes("==code-hl=="), blog[11]?.text.slice(0, 40));
check("B14 围栏内==豁免", bpre && bpre.includes("==fence-hl=="));

// 编辑器即时视图
await send("Page.navigate", { url: `${BASE}/edit/?file=inline-audit&cb=${Date.now()}` });
await sleep(7000);
const ed = await ev(EXTRACT.replace("SELECTOR", '".tiptap-editor p"'));
const epre = await ev(`(() => { const c = document.querySelector(".tiptap-editor pre"); return c ? c.textContent : null; })()`);
check("E1 多色链渲染", ed[0]?.markColor && ed[0]?.ruby);
check("E3 反链两mode判据一致", (ed[2]?.err ? 1 : 0) === (blog[2]?.err ? 1 : 0), `editor err=${ed[2]?.err} blog err=${blog[2]?.err} | ed=${ed[2]?.text.slice(0, 30)} blog=${blog[2]?.text.slice(0, 30)}`);
check("E5 ==简写包ruby两mode一致", (ed[4]?.text.includes("==") ? 1 : 0) === (blog[4]?.text.includes("==") ? 1 : 0), `editor=${ed[4]?.text.slice(0, 30)}`);
check("E6 ==纯文本即时渲染高亮", ed[5]?.mark, ed[5]?.text.slice(0, 40));
check("E7 行内代码豁免", ed[6]?.code && ed[6]?.text.includes("{{Ruby|code|コード}}"));
check("E8 坏参数两mode判据一致", (ed[7]?.err ? 1 : 0) === (blog[7]?.err ? 1 : 0), `editor=${ed[7]?.text.slice(0, 40)} err=${ed[7]?.err} | blog=${blog[7]?.text.slice(0, 40)} blogHtml=${blog[7]?.html}`);
check("E12 围栏豁免", epre && epre.includes("{{Ruby|fence|フェンス}}"));
check("E13 代码内==豁免", ed[11]?.code && ed[11]?.text.includes("==code-hl=="), ed[11]?.text.slice(0, 40));
check("E14 围栏内==豁免", epre && epre.includes("==fence-hl=="));

// 源码序列化逐字节往返
await ev(`(() => { const b = [...document.querySelectorAll("button")].find((x) => (x.title || "").includes("源码模式")); if (b) b.click(); return !!b; })()`);
await sleep(1200);
const src = await ev(`(() => { const ls = [...document.querySelectorAll(".cm-content .cm-line")]; return ls.length ? ls.map((d) => d.textContent).join("\\n") : null; })()`);
const norm = (s) => (s || "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
check("S1 序列化逐字节往返", norm(src) === norm(MD), src ? `diff@${firstDiff(norm(src), norm(MD))}` : "no .cm-content");
function firstDiff(a, b) { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) if (a[i] !== b[i]) return `${i}: src=${JSON.stringify(a.slice(i - 20, i + 30))} md=${JSON.stringify(b.slice(i - 20, i + 30))}`; return `len ${a.length} vs ${b.length}`; }
if (norm(src) !== norm(MD)) { writeFileSync("D:\\workspace\\TydoraWeb\\archive\\shots\\inline-audit-src.txt", src || ""); console.log("SRC DUMP saved"); }

await fetch(`http://127.0.0.1:9222/json/close/${mk.id}`).catch(() => {});
ws.close();
proc.kill();
await rm(root, { recursive: true, force: true });
console.log(fail ? `SUMMARY fail=${fail}` : "SUMMARY all PASS");
process.exit(fail ? 1 : 0);
