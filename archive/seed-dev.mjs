// dev 庫重置：清空 dev notes → 写入三篇展示/说明 .tydora（prod 不动）
import { readFile } from "node:fs/promises";
const B = "http://120.77.70.138:3081";
const H = { "content-type": "application/json" };
const dir = process.env.TEMP + "\\tydora-web-demo\\dev-seed\\";
const files = ["格式总览.md", "日语与排版示例.md", "tydora格式与dev工作流.md"];
const list = await (await fetch(B + "/dev/api/notes")).json();
for (const n of list) await fetch(B + encodeURI("/dev/api/notes/" + n.slug), { method: "DELETE", headers: H });
const put = [];
for (const f of files) {
  const md = await readFile(dir + f, "utf8");
  const slug = f.slice(0, -3);
  const r = await fetch(B + encodeURI("/dev/api/notes/" + slug), { method: "PUT", headers: H, body: JSON.stringify({ title: slug, md }) });
  put.push({ slug, status: r.status });
}
const after = await (await fetch(B + "/dev/api/notes")).json();
const prod = await (await fetch(B + "/api/notes", { headers: { authorization: "Bearer 4354e6aca8fe744a2849239079f8ab0476748e016ba95b2f" } })).json();
console.log(JSON.stringify({ deleted: list.length, put, devNow: after.map((n) => n.slug), prodCount: prod.length }));
