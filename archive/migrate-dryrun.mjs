// dry-run：本地 vault → 服务器 slug 映射表（不落盘）
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
const ROOT = "C:\\Users\\lenovo\\Documents\\tydora\\tydora";
const validSlug = (s) =>
  typeof s === "string" && s.length > 0 && s.length <= 200 &&
  !s.startsWith("/") && !s.endsWith("/") && !s.includes("//") &&
  !s.includes("\\") && !s.includes("..") && !/[\x00-\x1f]/.test(s);
async function walk(dir, base, out) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? base + "/" + e.name : e.name;
    if (e.isDirectory()) { if (e.name === "assets") continue; await walk(path.join(dir, e.name), rel, out); }
    else if (e.name.endsWith(".md")) out.push(rel);
  }
  return out;
}
const rels = await walk(ROOT, "", []);
const rows = [];
const bad = [];
for (const rel of rels) {
  const slug = rel.slice(0, -3);
  const st = await stat(path.join(ROOT, rel));
  if (!validSlug(slug)) bad.push(rel);
  rows.push({ rel, slug, bytes: st.size, ok: validSlug(slug) });
}
const byDir = {};
for (const r of rows) { const d = r.rel.includes("/") ? r.rel.split("/")[0] : "(root)"; byDir[d] = (byDir[d] || 0) + 1; }
console.log("total", rows.length, "bytes", rows.reduce((a, b) => a + b.bytes, 0));
console.log("byDir", JSON.stringify(byDir));
console.log("invalid", JSON.stringify(bad));
console.log("sample", JSON.stringify(rows.slice(0, 8).map((r) => r.slug)));
const { writeFileSync } = await import("node:fs");
writeFileSync(process.env.TEMP + "\\tydora-web-demo\\migrate-dryrun.json", JSON.stringify(rows, null, 2));
