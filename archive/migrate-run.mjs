// 遷移執行：本地 md → 服务器 .tydora（ PUT ），遷後逐篇 GET 逐字节比對。
import { readFile } from "node:fs/promises";
import path from "node:path";
const TOKEN = "4354e6aca8fe744a2849239079f8ab0476748e016ba95b2f";
const ROOT = "C:\\Users\\lenovo\\Documents\\tydora\\tydora";
const BASE = "http://120.77.70.138:3081";
const rows = JSON.parse(await readFile(process.env.TEMP + "\\tydora-web-demo\\migrate-dryrun.json", "utf8"));
const H = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
let putOk = 0, verifyOk = 0;
const fails = [];
for (const r of rows) {
  const md = await readFile(path.join(ROOT, r.rel), "utf8");
  const title = path.basename(r.rel).slice(0, -3);
  const url = BASE + encodeURI("/api/notes/" + r.slug);
  const pr = await fetch(url, { method: "PUT", headers: H, body: JSON.stringify({ title, md }) });
  if (!pr.ok) { fails.push({ slug: r.slug, stage: "put", status: pr.status }); continue; }
  putOk++;
  const gr = await fetch(url, { headers: H });
  const gj = await gr.json();
  if (gr.ok && gj.md === md) verifyOk++;
  else fails.push({ slug: r.slug, stage: "verify", status: gr.status, same: gj.md === md });
}
const list = await (await fetch(BASE + "/api/notes", { headers: H })).json();
console.log(JSON.stringify({ total: rows.length, putOk, verifyOk, fails: fails.slice(0, 10), failCount: fails.length, serverNotes: list.length }));
