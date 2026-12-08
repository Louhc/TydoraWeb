/**
 * 自清理 CDP 探针：博客壳/meta/双链/资源簇 bug 审计（不动 app 代码）。
 * 用例：[[双链]]存在与缺失双模式、meta description 是否混入 ruby 读音/模板字面、
 * archive/about/404/atom/sitemap/robots 可达、主题切换持久化、搜索浮层命中、
 * 图片资源 serving、setext 标题双模式。
 */
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3090;
const BASE = `http://127.0.0.1:${PORT}`;
const MD = `# 壳审计

双链存在：[[wiki-target]] 与缺失：[[wiki-missing]]

setext标题
===

![probe-img](/assets/probe-img.png)

ruby描述：{{Ruby|満喫|まんきつ}} 正文句子。
`;
const root = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-sh-"));
const staticDir = path.join(root, "static");
await mkdir(path.join(staticDir, "assets"), { recursive: true });
// 1x1 透明 png
await writeFile(path.join(staticDir, "assets", "probe-img.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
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
const H = { "content-type": "application/json", "x-client-version": buildId };
let cookie = "";
const jar = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), ...(cookie ? { cookie } : {}) } });
  const sc = r.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  return r;
};
await jar(`${BASE}/api/notes`, { method: "POST", headers: H, body: JSON.stringify({ slug: "wiki-target", title: "wiki目标", md: "# wiki目标\n" }) });
await jar(`${BASE}/api/notes`, { method: "POST", headers: H, body: JSON.stringify({ slug: "shell-audit", title: "壳审计", md: MD }) });
await jar(`${BASE}/api/publish`, { method: "POST", headers: H, body: JSON.stringify({ slug: "wiki-target" }) });
await jar(`${BASE}/api/publish`, { method: "POST", headers: H, body: JSON.stringify({ slug: "shell-audit" }) });
await jar(`${BASE}/api/rebuild`, { method: "POST", headers: H });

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
const status = async (u) => (await fetch(u)).status;

await send("Page.navigate", { url: `${BASE}/shell-audit.html?cb=${Date.now()}` });
await sleep(2500);
const b = await ev(`(() => {
  const prose = document.querySelector(".prose");
  const links = [...prose.querySelectorAll("a")].map((a) => ({ href: a.getAttribute("href"), text: a.textContent.slice(0, 20), cls: a.className }));
  return {
    links,
    wikiRaw: prose.textContent.includes("[["),
    metaDesc: document.querySelector('meta[name="description"]')?.content || null,
    img: prose.querySelector("img")?.getAttribute("src") || null,
    setext: [...prose.querySelectorAll("h1,h2")].map((h) => h.tagName + ":" + h.textContent.slice(0, 12)),
    wikiEls: [...prose.querySelectorAll("[class*=wiki]")].map((el) => ({ tag: el.tagName, cls: el.className, href: el.getAttribute("href"), text: el.textContent.slice(0, 16) })),
    theme: document.documentElement.dataset.theme,
  };
})()`);
check("B 双链存在解析为链接", b.links.some((l) => (l.href || "").includes("wiki-target")), JSON.stringify(b.links.slice(0, 4)));
check("B 双链缺失不留字面[[", !b.wikiRaw, JSON.stringify(b.links.slice(0, 4)));
check("B meta描述无模板字面/读音混入", b.metaDesc !== null && !b.metaDesc.includes("{{") && !b.metaDesc.includes("まんきつ"), String(b.metaDesc).slice(0, 60));
check("B meta描述无setext下划线泄漏(bug确认)", !String(b.metaDesc).includes("==="), String(b.metaDesc).slice(0, 80));
console.log("INFO:博客wiki元素=", JSON.stringify(b.wikiEls));
check("B 图片src正确", b.img === "/assets/probe-img.png", String(b.img));
check("B setext标题渲染", b.setext.some((s) => s.startsWith("H1:setext") || s.startsWith("H2:setext")), JSON.stringify(b.setext));
check("B 图片资源200", (await status(`${BASE}/assets/probe-img.png`)) === 200);
for (const [name, u] of [["archive", "/archive.html"], ["about", "/about.html"], ["atom", "/atom.xml"], ["sitemap", "/sitemap.xml"], ["robots", "/robots.txt"]]) {
  console.log(`INFO:${name}=${await status(BASE + u)}`);
}
check("B 404状态", (await status(`${BASE}/no-such-page.html`)) === 404);
// 主题持久化
await ev(`(() => { const btn = document.querySelector("#theme-toggle"); if (btn) btn.click(); return !!btn; })()`);
await sleep(400);
const t1 = await ev(`(() => ({ theme: document.documentElement.dataset.theme, ls: localStorage.getItem("blog-theme") }))()`);
await send("Page.navigate", { url: `${BASE}/shell-audit.html?cb=${Date.now() + 1}` });
await sleep(1500);
const t2 = await ev(`(() => document.documentElement.dataset.theme)()`);
check("B 主题切换持久化", t1.ls === t1.theme && t2 === t1.theme, JSON.stringify({ t1, t2 }));
// 搜索浮层
await ev(`(() => { const btn = document.querySelector("[data-open-search]"); if (btn) btn.click(); return !!btn; })()`);
await sleep(600);
const sr = await ev(`(() => {
  const input = document.querySelector(".search-overlay input, .search-dialog input, input[type=search]");
  if (!input) return { open: false };
  input.value = "満喫";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return { open: true };
})()`);
await sleep(800);
const sr2 = await ev(`(() => { const ov = document.querySelector(".search-overlay, .search-dialog, [class*=search]"); return ov ? ov.textContent.slice(0, 200) : null; })()`);
check("B 搜索浮层命中ruby本体", sr.open && (sr2 || "").includes("壳审计"), String(sr2).slice(0, 80));

// 编辑器双链 parity + setext
await send("Page.navigate", { url: `${BASE}/edit/?file=shell-audit&cb=${Date.now()}` });
await sleep(7000);
const e = await ev(`(() => {
  const ed = document.querySelector(".tiptap-editor");
  return {
    wikiRaw: ed.textContent.includes("[["),
    links: [...ed.querySelectorAll("a")].map((a) => ({ href: a.getAttribute("href"), text: a.textContent.slice(0, 20) })),
    setext: [...ed.querySelectorAll("h1,h2")].map((h) => h.tagName + ":" + h.textContent.slice(0, 12)),
    wikiEls: [...ed.querySelectorAll("[class*=wiki]")].map((el) => ({ tag: el.tagName, cls: el.className, href: el.getAttribute("href"), text: el.textContent.slice(0, 16) })),
    img: !!ed.querySelector("img"),
  };
})()`);
check("E 双链判据与博客一致", (e.wikiRaw ? 1 : 0) === (b.wikiRaw ? 1 : 0), `e=${JSON.stringify(e.wikiEls)} b=${JSON.stringify(b.wikiEls)}`);
check("E setext与博客一致(剔除标题节点)", JSON.stringify(e.setext.filter((s) => s.includes("setext"))) === JSON.stringify(b.setext.filter((s) => s.includes("setext"))), JSON.stringify(e.setext));
// 编辑器双链点击行为留证
await ev(`(() => { const a = [...document.querySelectorAll(".tiptap-editor a")].find((x) => x.textContent.includes("wiki-target")); if (a) a.click(); return !!a; })()`);
await sleep(1500);
const nav = await ev(`(() => ({ url: location.href, title: document.querySelector(".tiptap-editor h1")?.textContent || null }))()`);
console.log(`INFO:编辑器点击wiki-target后=${JSON.stringify(nav)}`);
check("E 点击wiki链打开目标笔记", (nav.url || "").includes("wiki-target") || (nav.title || "").includes("wiki目标"), JSON.stringify(nav));
check("E 图片节点", e.img);

await fetch(`http://127.0.0.1:9222/json/close/${mk.id}`).catch(() => {});
ws.close();
proc.kill();
await rm(root, { recursive: true, force: true });
console.log(fail ? `SUMMARY fail=${fail}` : "SUMMARY all PASS");
process.exit(fail ? 1 : 0);
