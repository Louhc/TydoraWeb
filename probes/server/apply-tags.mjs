// 服务器侧执行：按 manifest 给 prod 笔记正文末尾纯追加标签行。
// 安全约束：只追加不删改；幂等（已含全部拟加标签则跳过）；乐观锁 expectedUpdated；
// 每篇写后 GET 复核标签；任何非 200 记 FAIL 不_force；结束汇总并以退出码反映失败。
import { readFile } from "node:fs/promises";
import { extractFrontmatterTags, extractLegacyBodyTags } from "/opt/TydoraWeb/server/dist/shared.mjs";

// 此历史脚本校验追加的正文文本，不能用正式 YAML 索引判断写入是否成功。
function existingTags(md) {
  return [...extractFrontmatterTags(md), ...extractLegacyBodyTags(md)];
}

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error("usage: node apply-tags.mjs <manifest.jsonl>");
  process.exit(2);
}
const token = (await readFile("/root/blog/token", "utf8")).trim();
const BASE = "http://127.0.0.1:3082";
// Node fetch 自带 sec-fetch-mode 会被 426 防线视为浏览器请求，须带与服务器一致的构建号
const buildId = (await (await fetch(`${BASE}/api/version`)).json()).buildId;
const H = {
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
  "x-client-version": buildId,
};

const entries = (await readFile(manifestPath, "utf8"))
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l));

const results = [];
for (const e of entries) {
  const enc = e.slug.split("/").map(encodeURIComponent).join("/");
  try {
    const get = await fetch(`${BASE}/api/notes/${enc}`, { headers: H });
    if (!get.ok) {
      results.push({ slug: e.slug, status: "FAIL", detail: `GET ${get.status}` });
      continue;
    }
    const doc = await get.json();
    const md = doc.md || "";
    const existing = existingTags(md);
    if (e.tags.every((t) => existing.includes(t))) {
      results.push({ slug: e.slug, status: "SKIP", detail: "already tagged" });
      continue;
    }
    const newMd = md.length === 0 ? e.line : md + (md.endsWith("\n") ? "\n" : "\n\n") + e.line;
    const put = await fetch(`${BASE}/api/notes/${enc}`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ title: doc.title, md: newMd, expectedUpdated: doc.updated }),
    });
    if (!put.ok) {
      results.push({ slug: e.slug, status: "FAIL", detail: `PUT ${put.status} ${await put.text()}` });
      continue;
    }
    const verify = await (await fetch(`${BASE}/api/notes/${enc}`, { headers: H })).json();
    const after = existingTags(verify.md || "");
    const okTags = e.tags.every((t) => after.includes(t));
    const pureAppend = (verify.md || "").startsWith(md);
    results.push({
      slug: e.slug,
      status: okTags && pureAppend ? "OK" : "FAIL",
      detail: okTags ? (pureAppend ? "" : "not pure append") : `tags missing: ${e.tags.filter((t) => !after.includes(t)).join(",")}`,
    });
  } catch (err) {
    results.push({ slug: e.slug, status: "FAIL", detail: String(err?.message || err) });
  }
}

for (const r of results) console.log(JSON.stringify(r));
const ok = results.filter((r) => r.status === "OK").length;
const skip = results.filter((r) => r.status === "SKIP").length;
const fail = results.filter((r) => r.status === "FAIL").length;
console.log(`SUMMARY ok=${ok} skip=${skip} fail=${fail} total=${results.length}`);
process.exit(fail ? 1 : 0);
