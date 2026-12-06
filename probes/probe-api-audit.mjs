/**
 * 自清理探针：API/静态清理/安全簇 bug 审计（不动 app 代码）。
 * 发布→改名→旧静态页应 404／新页 200；重名 409；删除→静态页 404；
 * slug 穿越 400；旧客户端版本 426；无鉴权实例变更 401；搜索命中 ruby 本体/读音留痕。
 */
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const instances = [];
async function start(port, { noAuth = true, token = null } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), `tydora-probe-api-${port}-`));
  const staticDir = path.join(root, "static");
  if (token) await writeFile(path.join(root, "token"), token, "utf8");
  const proc = spawn(process.execPath, ["server/blog-server.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, BLOG_ROOT: root, BLOG_STATIC: staticDir, BLOG_ASSETS: path.join(staticDir, "assets"), BLOG_PORT: String(port), BLOG_HOST: "127.0.0.1", ...(noAuth ? { BLOG_NO_AUTH: "1" } : {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buildId = "dev";
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/version`); if (r.ok) { buildId = (await r.json()).buildId || "dev"; break; } } catch {}
    await sleep(200);
  }
  instances.push({ proc, root });
  return { port, buildId, root };
}
const H = (buildId) => ({ "content-type": "application/json", "x-client-version": buildId });
let fail = 0;
const check = (name, pass, detail) => { if (!pass) fail++; console.log(`${pass ? "PASS" : "FAIL"}:${name}${detail ? ` (${detail})` : ""}`); };
const status = async (url) => (await fetch(url)).status;

const A = await start(3092, {});
const B = `http://127.0.0.1:${A.port}`;
const put = (slug, md, title) => fetch(`${B}/api/notes/${slug}`, { method: "PUT", headers: H(A.buildId), body: JSON.stringify({ title: title || slug, md }) });
const pub = (slug) => fetch(`${B}/api/publish`, { method: "POST", headers: H(A.buildId), body: JSON.stringify({ slug }) });

await put("pub-a", "# PubA\n\n rename cleanup probe\n");
await pub("pub-a");
check("A1 发布后静态页200", (await status(`${B}/pub-a.html`)) === 200);
const rn = await fetch(`${B}/api/notes/rename`, { method: "POST", headers: H(A.buildId), body: JSON.stringify({ from: "pub-a", to: "pub-b" }) });
check("A2 rename 200", rn.status === 200, String(rn.status));
await fetch(`${B}/api/rebuild`, { method: "POST", headers: H(A.buildId) });
check("A3 改名后旧静态页404", (await status(`${B}/pub-a.html`)) === 404, String(await status(`${B}/pub-a.html`)));
check("A4 改名后新静态页200", (await status(`${B}/pub-b.html`)) === 200);
await put("pub-c", "# PubC\n");
const rn2 = await fetch(`${B}/api/notes/rename`, { method: "POST", headers: H(A.buildId), body: JSON.stringify({ from: "pub-b", to: "pub-c" }) });
check("A5 重名rename 409", rn2.status === 409, String(rn2.status));
const del = await fetch(`${B}/api/notes/pub-b`, { method: "DELETE", headers: H(A.buildId) });
check("A6 删除200", del.status === 200, String(del.status));
check("A7 删除后静态页404", (await status(`${B}/pub-b.html`)) === 404, String(await status(`${B}/pub-b.html`)));
const tr = await fetch(`${B}/api/notes/..%2Fevil`, { method: "PUT", headers: H(A.buildId), body: JSON.stringify({ title: "x", md: "x" }) });
check("A8 slug穿越PUT 400", tr.status === 400, String(tr.status));
const tr2 = await fetch(`${B}/api/notes/..%2F..%2Fetc%2Fpasswd`);
const tr2body = await tr2.text();
check("A9 slug穿越GET不泄文件", tr2.status >= 400 && !tr2body.includes("root:"), `${tr2.status}`);
const stale = await fetch(`${B}/api/notes/stale-x`, { method: "PUT", headers: { "content-type": "application/json", "x-client-version": "ancient" }, body: JSON.stringify({ title: "x", md: "x" }) });
check("A10 旧客户端426", stale.status === 426, String(stale.status));
await put("search-x", "# SearchX\n\n{{Ruby|満喫|まんきつ}} 正文\n");
const s1 = await (await fetch(`${B}/api/search?q=${encodeURIComponent("満喫")}`)).json();
const s2 = await (await fetch(`${B}/api/search?q=${encodeURIComponent("まんきつ")}`)).json();
const hit = (r) => JSON.stringify(r).includes("search-x");
check("A11 搜索命中ruby本体", hit(s1), JSON.stringify(s1).slice(0, 80));
console.log(`INFO:搜索读音命中=${hit(s2)}（留痕非断言）`);

const C = await start(3091, { noAuth: false, token: "probe-token-0123456789abcdef" });
const unauth = await fetch(`http://127.0.0.1:${C.port}/api/notes/nope`, { method: "PUT", headers: H(C.buildId), body: JSON.stringify({ title: "x", md: "x" }) });
check("A12 无鉴权变更401", unauth.status === 401, String(unauth.status));
const unauthRead = await fetch(`http://127.0.0.1:${C.port}/api/notes`);
console.log(`INFO:无鉴权读列表=${unauthRead.status}（留痕非断言）`);

for (const { proc, root } of instances) { proc.kill(); await rm(root, { recursive: true, force: true }); }
console.log(fail ? `SUMMARY fail=${fail}` : "SUMMARY all PASS");
process.exit(fail ? 1 : 0);
