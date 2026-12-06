/**
 * 自清理 CDP 探针：左右侧栏底栏与编辑区背景区分度。
 * 断言：两底栏计算色 === 主题 --bg-tertiary（全不透明），且 !== --bg-primary（编辑区）与侧栏 --bg-secondary。
 * 三主题（默认暗 / black-yellow / white）各测一轮；截图存 archive/shots/footer-contrast-*.png。
 */
import { mkdtemp, rm } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3099;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-fc-"));
const tmpStatic = path.join(tmpRoot, "static");

const serverProc = spawn(process.execPath, ["server/blog-server.mjs"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    BLOG_ROOT: tmpRoot,
    BLOG_STATIC: tmpStatic,
    BLOG_ASSETS: path.join(tmpStatic, "assets"),
    BLOG_PORT: String(PORT),
    BLOG_HOST: "127.0.0.1",
    BLOG_NO_AUTH: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let buildId = "dev";
for (let i = 0; i < 40; i++) {
  try {
    const res = await fetch(`${BASE}/api/version`);
    if (res.ok) { buildId = (await res.json()).buildId || "dev"; break; }
  } catch {}
  await sleep(200);
}
await fetch(`${BASE}/api/notes/contrast-demo`, {
  method: "PUT",
  headers: { "content-type": "application/json", "x-client-version": buildId },
  body: JSON.stringify({ title: "底栏对比验证", md: "# 底栏对比验证\n\n正文一行。\n\n#测试\n" }),
});

const mk = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(mk.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (d) => { const m = JSON.parse(d.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 600)); return r.result?.result?.value; };
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: `${BASE}/edit/?file=contrast-demo&cb=${Date.now()}` });
await sleep(7000);

const extract = `(() => {
  const hex2rgb = (h) => { const m = h.trim().replace("#", ""); const n = parseInt(m.length === 3 ? m.split("").map(c => c + c).join("") : m, 16); return "rgb(" + [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(", ") + ")"; };
  const cs = (el) => el ? getComputedStyle(el).backgroundColor : null;
  const norm = (c) => { if (!c) return null; const m = c.match(/color\\(srgb ([\\d.]+) ([\\d.]+) ([\\d.]+)/); if (m) return "rgb(" + m.slice(1, 4).map((v) => Math.round(parseFloat(v) * 255)).join(", ") + ")"; return c.replace(/\\s+/g, " "); };
  const root = getComputedStyle(document.documentElement);
  const footerL = document.querySelector('[data-sidebar-settings="1"]')?.parentElement;
  const footerR = document.querySelector("aside.side-right kbd")?.parentElement;
  return {
    theme: document.documentElement.dataset.theme || "default",
    primary: hex2rgb(root.getPropertyValue("--bg-primary")),
    secondary: hex2rgb(root.getPropertyValue("--bg-secondary")),
    tertiary: hex2rgb(root.getPropertyValue("--bg-tertiary")),
    footerL: norm(cs(footerL)), footerR: norm(cs(footerR)),
    asideL: norm(cs(document.querySelector("aside.side-left"))),
    asideR: norm(cs(document.querySelector("aside.side-right"))),
    footerLText: footerL?.textContent?.slice(0, 20) || null,
    footerRText: footerR?.textContent?.slice(0, 20) || null,
  };
})()`;

let fail = 0;
for (const theme of ["default", "black-yellow", "white"]) {
  await ev(`(() => { ${theme === "default" ? "delete document.documentElement.dataset.theme" : `document.documentElement.dataset.theme = ${JSON.stringify(theme)}`}; return true; })()`);
  await sleep(400);
  const g = await ev(extract);
  const checks = [
    ["底栏存在", g.footerL && g.footerR],
    ["左底栏=tertiary", g.footerL === g.tertiary],
    ["右底栏=tertiary", g.footerR === g.tertiary],
    ["左底栏≠编辑区primary", g.footerL !== g.primary],
    ["右底栏≠编辑区primary", g.footerR !== g.primary],
    ["左底栏≠侧栏secondary", g.footerL !== g.secondary],
    ["右底栏≠侧栏secondary", g.footerR !== g.secondary],
  ];
  for (const [name, pass] of checks) if (!pass) fail++;
  console.log(`[${theme}] ` + checks.map(([n, p]) => `${p ? "PASS" : "FAIL"}:${n}`).join(" "));
  console.log(`  footerL=${g.footerL} footerR=${g.footerR} primary=${g.primary} secondary=${g.secondary} tertiary=${g.tertiary}`);
  if (theme !== "white") {
    const shot = await send("Page.captureScreenshot", { format: "png" });
    if (shot.result?.data) writeFileSync(`D:\\workspace\\TydoraWeb\\archive\\shots\\footer-contrast-${theme}.png`, Buffer.from(shot.result.data, "base64"));
  }
}

await fetch(`http://127.0.0.1:9222/json/close/${mk.id}`).catch(() => {});
ws.close();
serverProc.kill();
await rm(tmpRoot, { recursive: true, force: true });
console.log(fail ? `SUMMARY fail=${fail}` : "SUMMARY all PASS");
process.exit(fail ? 1 : 0);
