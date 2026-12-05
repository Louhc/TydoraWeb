// 同步工具：overrides 钉死 @tiptap/* 与 prosemirror-* 全族至桌面仓库安装版，
// 免 starter-kit 间接依赖漂移到新版造成嵌套双 core（bundle 膨胀＋双 ExtensionManager 隐患）。
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const root = path.join(here, "..");
const repo = process.env.TYDORA_REPO || "D:\\workspace\\Tydora";
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const overrides = {};
const families = [path.join(repo, "node_modules", "@tiptap"), path.join(repo, "node_modules")];
for (const dir of families) {
  for (const name of readdirSync(dir)) {
    const full = dir.endsWith("@tiptap") ? "@tiptap/" + name : name;
    if (!dir.endsWith("@tiptap") && !name.startsWith("prosemirror-")) continue;
    const pj = path.join(dir, name, "package.json");
    if (existsSync(pj)) overrides[full] = JSON.parse(readFileSync(pj, "utf8")).version;
  }
}
pkg.overrides = overrides;
writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
console.log("overrides", Object.keys(overrides).length);
