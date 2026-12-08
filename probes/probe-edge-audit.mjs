/**
 * 自清理 CDP 探针：渲染边缘簇 bug 审计（不动 app 代码）。
 * 用例：标题内 ruby/重复标题锚点、表格单元格内 ruby（竖线冲突）、callout 内模板、
 * 标签豁免（纯数字/行内代码/围栏/URL fragment）、数学正常与坏公式双模式、链接文字内 ruby。
 * 三视图：博客 / 编辑器即时 / 源码逐字节往返。
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3093;
const BASE = `http://127.0.0.1:${PORT}`;
const MD = `# 边缘审计

## {{Ruby|見出|みだし}}

## 重复标题

## 重复标题

| 漢字 | 読み |
| --- | --- |
| {{Ruby|満喫|まんきつ}} | pipe |

> [!note] callout标题
> callout正文 {{Ruby|中|なか}}

#123 #code-tag-inline \`#code-tag\` #实标签 https://example.com/#frag

\`\`\`
#fence-tag
\`\`\`

行内数学 $E=mc^2$ 与块：

$$\\int_0^1 x\\,dx$$

坏数学 $\\frac{$

[{{Ruby|リンク|りんく}}](https://example.com)
`;

const root = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-ea-"));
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
await jar(`${BASE}/api/notes`, { method: "POST", headers: { "content-type": "application/json", "x-client-version": buildId }, body: JSON.stringify({ slug: "edge-audit", title: "边缘审计", md: MD }) });
await jar(`${BASE}/api/publish`, { method: "POST", headers: { "content-type": "application/json", "x-client-version": buildId }, body: JSON.stringify({ slug: "edge-audit" }) });
await jar(`${BASE}/api/rebuild`, { method: "POST", headers: { "x-client-version": buildId } });

const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400)); return r.result?.result?.value; };
await send("Page.enable"); await send("Runtime.enable");

let fail = 0;
const check = (name, pass, detail) => { if (!pass) fail++; console.log(`${pass ? "PASS" : "FAIL"}:${name}${detail ? ` (${detail})` : ""}`); };

const SNAP = `(() => {
  const root = document.querySelector(ROOTSEL);
  const tags = [...root.querySelectorAll(".md-tag")].map((t) => t.textContent.trim().replace(/^#/, ""));
  const row = root.querySelector("table tbody tr:last-child") || root.querySelector("table tr:last-child");
  const heads = [...root.querySelectorAll("h2")].map((h) => ({ id: h.id || h.querySelector("[id]")?.id || null, text: h.textContent.slice(0, 20), ruby: !!h.querySelector("ruby, .md-ruby") }));
  return {
    tags,
    tableCells: row ? row.children.length : 0,
    tableRuby: row ? !!row.querySelector("ruby, .md-ruby") : false,
    tableText: row ? row.textContent.slice(0, 40) : null,
    callout: !!root.querySelector(".callout"),
    calloutRuby: !!root.querySelector(".callout ruby, .callout .md-ruby"),
    heads,
    anchors: [...root.querySelectorAll(".heading-anchor")].map((a) => a.getAttribute("href")),
    mathOk: !!root.querySelector(".katex, .tiptap-mathematics-render"),
    mathErr: !!root.querySelector(".math-error, [data-math-error], .katex-error, [class*='mathematics-error'], .inline-math-error, [class*='math-error']"),
    linkRuby: !!root.querySelector('a[href="https://example.com"] ruby, a[href="https://example.com"] .md-ruby'),
    fenceTag: (root.querySelector("pre")?.textContent || "").includes("#fence-tag"),
    mathHtml: ([...root.querySelectorAll("p")].find((p) => p.textContent.includes("坏数学"))?.innerHTML || "").slice(0, 300),
  };
})()`;

await send("Page.navigate", { url: `${BASE}/edge-audit.html?cb=${Date.now()}` });
await sleep(2500);
const b = await ev(SNAP.replace("ROOTSEL", '".prose"'));
check("B 标题ruby+锚点", b.heads[0]?.ruby && b.anchors.length >= 3, JSON.stringify(b.heads));
check("B 重复标题锚点唯一", new Set(b.anchors).size === b.anchors.length, JSON.stringify(b.anchors));
check("B 表格单元格ruby不被竖线劈裂", b.tableCells === 2 && b.tableRuby, `cells=${b.tableCells} text=${b.tableText}`);
check("B callout内模板", b.callout && b.calloutRuby);
check("B 标签豁免集合", JSON.stringify(b.tags.sort()) === JSON.stringify(["code-tag-inline", "实标签"].sort()), JSON.stringify(b.tags));
check("B 数学正常+坏公式错误标记", b.mathOk && b.mathErr, `ok=${b.mathOk} err=${b.mathErr}`);
check("B 链接文字ruby", b.linkRuby);

await send("Page.navigate", { url: `${BASE}/edit/?file=edge-audit&cb=${Date.now()}` });
await sleep(7000);
const e = await ev(SNAP.replace("ROOTSEL", '".tiptap-editor"'));
check("E 表格单元格ruby不被竖线劈裂", e.tableCells === 2 && e.tableRuby, `cells=${e.tableCells} text=${e.tableText}`);
check("E callout内模板", e.callout && e.calloutRuby);
check("E 标签豁免集合与博客一致", JSON.stringify(e.tags.sort()) === JSON.stringify(b.tags.sort()), JSON.stringify(e.tags));
check("E 坏公式判据与博客一致", (e.mathErr ? 1 : 0) === (b.mathErr ? 1 : 0), `e=${e.mathErr} b=${b.mathErr} | edHtml=${e.mathHtml}`);
check("E 链接文字ruby", e.linkRuby);

await ev(`(() => { const btn = [...document.querySelectorAll("button")].find((x) => (x.title || "").includes("源码模式")); if (btn) btn.click(); return !!btn; })()`);
await sleep(1200);
const src = await ev(`(() => { const ls = [...document.querySelectorAll(".cm-content .cm-line")]; return ls.length ? ls.map((d) => d.textContent).join("\\n") : null; })()`);
const norm = (s) => (s || "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
check("S 序列化逐字节往返", norm(src) === norm(MD), norm(src) === norm(MD) ? `${norm(MD).length}B` : `len ${norm(src)?.length} vs ${norm(MD).length}`);

await fetch(`http://127.0.0.1:9222/json/close/${mk.id}`).catch(() => {});
ws.close();
proc.kill();
await rm(root, { recursive: true, force: true });
console.log(fail ? `SUMMARY fail=${fail}` : "SUMMARY all PASS");
process.exit(fail ? 1 : 0);
