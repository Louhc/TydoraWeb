/**
 * 将 `shared/`（纯 TS 领域层与渲染器）打包为 Node ESM 模块 `server/dist/shared.mjs`，
 * 并写入 `server/dist/build-id.json` 供后端校验前端版本（防旧标签页写入）。
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const outDir = path.join(root, "server", "dist");
const outFile = path.join(outDir, "shared.mjs");
const buildIdFile = path.join(outDir, "build-id.json");

await mkdir(outDir, { recursive: true });

await build({
  entryPoints: [path.join(root, "shared", "index.ts")],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node18",
  packages: "external",
  sourcemap: false,
  logLevel: "info",
});

const buildId = process.env.TYDORA_BUILD_ID || "dev";
await writeFile(
  buildIdFile,
  JSON.stringify({ buildId, builtAt: Date.now() }, null, 2) + "\n",
  "utf8",
);

// 同步生成 src/themes.css，确保工作台内置主题表与 shared/themes.ts 始终单一真相源一致
const sharedMod = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
const themesCssOut = path.join(root, "src", "themes.css");
await writeFile(themesCssOut, sharedMod.generateThemesCss(sharedMod.BUILTIN_THEMES), "utf8");

console.log(`[build-server-shared] built ${path.relative(root, outFile)} + synced ${path.relative(root, themesCssOut)} (buildId=${buildId})`);
