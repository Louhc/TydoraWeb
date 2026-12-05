// 同步工具：把 package.json 之依赖 pin 到桌面仓库 node_modules 已验证之安装版（复制断耦之版本对齐）
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const root = path.join(here, "..");
const repo = process.env.TYDORA_REPO || "D:\\workspace\\Tydora";
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const ver = (base, p) => {
  const f = path.join(base, "node_modules", p, "package.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).version : null;
};
let changed = 0;
for (const section of ["dependencies", "devDependencies"]) {
  for (const p of Object.keys(pkg[section] || {})) {
    const v = ver(repo, p) || ver("C:\\Users\\lenovo\\AppData\\Local\\Temp\\tydora-web-demo", p);
    if (v && pkg[section][p] !== v) { pkg[section][p] = v; changed++; }
  }
}
writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
console.log("pinned", changed);
