/**
 * 将 `shared/`（纯 TS 领域层与渲染器）打包为 Node ESM 模块 `server/dist/shared.mjs`，
 * 供后端 `server/vault.mjs` 与 `server/ssg/*` 直接引用（零 TS 运行时依赖，兼容 Node 18/20/22）。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const outDir = path.join(root, "server", "dist");
const outFile = path.join(outDir, "shared.mjs");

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

console.log(`[build-server-shared] built ${path.relative(root, outFile)}`);
