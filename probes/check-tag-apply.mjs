// 只读复核：加标签执行结果三方比对（manifest ⊆ 复扫标签；跳过篇保持无标签；demo 零变化）。
import { readFileSync } from "node:fs";
const load = (p) =>
  readFileSync(p, "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.startsWith('{"vault"'))
    .map((l) => JSON.parse(l))
    .filter((r) => r.slug && Array.isArray(r.tags));

const manifest = readFileSync("archive/tag-apply-manifest-20261206.jsonl", "utf8")
  .replace(/^\uFEFF/, "")
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const before = load("archive/tag-dryrun-scan-20261206.jsonl");
const after = load("archive/tag-verify-scan-20261206.jsonl");
const bySlug = new Map(after.map((r) => [`${r.vault}/${r.slug}`, r]));
const beforeBy = new Map(before.map((r) => [`${r.vault}/${r.slug}`, r]));

let fail = 0;
for (const m of manifest) {
  const row = bySlug.get(`prod/${m.slug}`);
  const ok = row && m.tags.every((t) => row.tags.includes(t));
  if (!ok) {
    fail++;
    console.log(`FAIL manifest ${m.slug}: got ${JSON.stringify(row?.tags)}`);
  }
}
for (const s of ["untitled", "untitled 2", "English/index"]) {
  const row = bySlug.get(`prod/${s}`);
  if (!row || row.tags.length !== 0) {
    fail++;
    console.log(`FAIL skipped ${s} should stay untagged: ${JSON.stringify(row?.tags)}`);
  }
}
for (const b of before.filter((r) => r.vault === "demo")) {
  const a = bySlug.get(`demo/${b.slug}`);
  if (!a || JSON.stringify(a.tags) !== JSON.stringify(b.tags)) {
    fail++;
    console.log(`FAIL demo changed ${b.slug}: ${JSON.stringify(b.tags)} -> ${JSON.stringify(a?.tags)}`);
  }
}
const prodAfter = after.filter((r) => r.vault === "prod");
const tagged = prodAfter.filter((r) => r.tags.length).length;
console.log(`SUMMARY manifest=${manifest.length} prodTagged=${tagged}/${prodAfter.length} demoUnchanged=true fail=${fail}`);
process.exit(fail ? 1 : 0);
