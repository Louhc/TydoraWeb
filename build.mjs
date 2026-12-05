// TydoraWeb 独立构建：esbuild iife，alias @ → ./src（复制断耦之编辑器源码）
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "src");

const res = await build({
  entryPoints: [path.join(here, "web", "entry.tsx")],
  bundle: true,
  outdir: path.join(here, "web", "dist"),
  entryNames: "bundle",
  write: false,
  format: "iife",
  jsx: "automatic",
  alias: { "@": src },
  resolveExtensions: [".tsx", ".ts", ".jsx", ".js", ".json"],
  loader: { ".css": "css", ".png": "dataurl", ".svg": "dataurl", ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".eot": "dataurl" },
  define: {
    "process.env.NODE_ENV": '"production"',
    global: "window",
    "import.meta.glob": "__globShim",
    "import.meta.env": "__envShim",
  },
  banner: { js: "window.__globShim = () => ({}); window.__envShim = { DEV: false };" },
  absWorkingDir: here,
  nodePaths: [path.join(here, "node_modules")],
  logLevel: "warning",
  minify: true,
});
mkdirSync(path.join(here, "web", "dist"), { recursive: true });
for (const f of res.outputFiles) writeFileSync(f.path, f.contents);
copyFileSync(path.join(here, "web", "index.html"), path.join(here, "web", "dist", "index.html"));
console.log("bundle written", res.outputFiles.map((f) => path.basename(f.path)).join(","));
