// 只读：扫描 prod/demo 两库全部笔记的现有标签与正文摘要，供「加标签」dry-run 对比表。
// 复用线上 shared 解析器，保证标签口径与渲染一致；不写任何文件。
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parseTydoraDocument, extractTagsFromMarkdown } from "/opt/TydoraWeb/server/dist/shared.mjs";

const VAULTS = [
  ["prod", "/root/blog/vault"],
  ["demo", "/root/blog-demo/vault"],
];

async function walk(dir, out) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(full, out);
    else if (ent.name.endsWith(".tydora")) out.push(full);
  }
  return out;
}

for (const [vault, root] of VAULTS) {
  const files = (await walk(root, [])).sort();
  for (const f of files) {
    const slug = path.relative(root, f).slice(0, -".tydora".length).split(path.sep).join("/");
    const raw = await readFile(f, "utf8");
    let doc;
    try {
      doc = parseTydoraDocument(raw);
    } catch (e) {
      console.log(JSON.stringify({ vault, slug, error: String(e?.message || e) }));
      continue;
    }
    const body = doc.body || "";
    console.log(
      JSON.stringify({
        vault,
        slug,
        title: doc.title,
        dir: slug.includes("/") ? slug.slice(0, slug.lastIndexOf("/")) : "",
        tags: extractTagsFromMarkdown(body),
        head: body.replace(/\s+/g, " ").slice(0, 150),
      }),
    );
  }
}

for (const [vault, root] of [["prod", "/root/blog"], ["demo", "/root/blog-demo"]]) {
  try {
    const p = JSON.parse(await readFile(path.join(root, "protected.json"), "utf8"));
    console.log(JSON.stringify({ vault, protected: p }));
  } catch {
    console.log(JSON.stringify({ vault, protected: [] }));
  }
}
