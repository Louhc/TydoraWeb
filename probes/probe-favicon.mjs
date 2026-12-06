/**
 * 自清理探针：站点图标替换验证。
 * 双实例（3097 根路径 / 3096 BLOG_BASE=/demo）重建后断言：
 * head icon/manifest 链接、/static/ 与根 favicon.ico 可达且 magic 正确、
 * 各 PNG 尺寸（IHDR）与 apple-touch/android-chrome、manifest 名称与相对 src、编辑器壳 icon 链接。
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const instances = [];
async function start(port, base) {
  const root = await mkdtemp(path.join(os.tmpdir(), `tydora-probe-fav-${port}-`));
  const staticDir = path.join(root, "static");
  const proc = spawn(process.execPath, ["server/blog-server.mjs"], {
    cwd: process.cwd(),
    env: { ...process.env, BLOG_ROOT: root, BLOG_STATIC: staticDir, BLOG_ASSETS: path.join(staticDir, "assets"), BLOG_PORT: String(port), BLOG_HOST: "127.0.0.1", BLOG_NO_AUTH: "1", BLOG_BASE: base },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buildId = "dev";
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/version`); if (r.ok) { buildId = (await r.json()).buildId || "dev"; break; } } catch {}
    await sleep(200);
  }
  const rb = await fetch(`http://127.0.0.1:${port}/api/rebuild`, { method: "POST", headers: { "x-client-version": buildId } });
  if (!rb.ok) throw new Error(`rebuild failed ${port}: ${rb.status}`);
  instances.push({ proc, root });
  return { port, base };
}

const pngSize = (buf) => [buf.readUInt32BE(16), buf.readUInt32BE(20)];
let fail = 0;
const check = (name, pass, detail) => { if (!pass) fail++; console.log(`${pass ? "PASS" : "FAIL"}:${name}${detail ? ` (${detail})` : ""}`); };

for (const { port, base } of [await start(3097, ""), await start(3096, "/demo")]) {
  const B = `http://127.0.0.1:${port}${base}`;
  console.log(`== instance ${port} base="${base}"`);
  const home = await (await fetch(`${B}/`)).text();
  check("head icon ico 链接", home.includes(`rel="icon" href="${base}/static/favicon.ico" sizes="any"`));
  check("head png32/16 链接", home.includes(`${base}/static/favicon-32x32.png`) && home.includes(`${base}/static/favicon-16x16.png`));
  check("head apple-touch 链接", home.includes(`rel="apple-touch-icon" href="${base}/static/apple-touch-icon.png"`));
  check("head manifest 链接", home.includes(`rel="manifest" href="${base}/static/site.webmanifest"`));
  const ico = await fetch(`${B}/static/favicon.ico`);
  const icoBuf = Buffer.from(await ico.arrayBuffer());
  check("static favicon.ico 200+x-icon+magic", ico.status === 200 && (ico.headers.get("content-type") || "").includes("image/x-icon") && icoBuf.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])), `${ico.status} ${ico.headers.get("content-type")}`);
  const rootIco = await fetch(`${B}/favicon.ico`);
  check("根 favicon.ico 200", rootIco.status === 200, String(rootIco.status));
  for (const [name, w] of [["favicon-16x16.png", 16], ["favicon-32x32.png", 32], ["favicon-48x48.png", 48], ["favicon-96x96.png", 96], ["apple-touch-icon.png", 180], ["android-chrome-192x192.png", 192], ["android-chrome-512x512.png", 512]]) {
    const r = await fetch(`${B}/static/${name}`);
    const buf = Buffer.from(await r.arrayBuffer());
    const okPng = buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const [pw, ph] = okPng ? pngSize(buf) : [0, 0];
    check(`${name} 200+${w}x${w}`, r.status === 200 && okPng && pw === w && ph === w, `${r.status} ${pw}x${ph}`);
  }
  const mf = await fetch(`${B}/static/site.webmanifest`);
  const mfJson = await mf.json().catch(() => null);
  check("manifest 200+名称+相对src", mf.status === 200 && mfJson?.name === "LOUHC's BLOG" && mfJson?.icons?.every((i) => !i.src.startsWith("/")), mfJson?.name);
  const edit = await (await fetch(`${B}/edit/`)).text();
  check("编辑器壳 icon 链接", edit.includes('href="../favicon.ico"') && edit.includes("../static/favicon-32x32.png"));
}

for (const { proc, root } of instances) { proc.kill(); await rm(root, { recursive: true, force: true }); }
console.log(fail ? `SUMMARY fail=${fail}` : "SUMMARY all PASS");
process.exit(fail ? 1 : 0);
