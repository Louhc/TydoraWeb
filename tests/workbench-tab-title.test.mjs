import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

async function bundleModule(entryRelPath) {
  const cacheRoot = path.join(REPO_ROOT, "node_modules", ".cache");
  await mkdir(cacheRoot, { recursive: true });
  const tmp = await mkdtemp(path.join(cacheRoot, "tydora-tab-title-"));
  const outfile = path.join(tmp, "bundle.mjs");
  await build({
    entryPoints: [path.join(REPO_ROOT, entryRelPath)],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    define: { __TYDORA_BUILD_ID__: JSON.stringify("dev") },
    alias: {
      "@shared": path.join(REPO_ROOT, "shared"),
      "@": path.join(REPO_ROOT, "src"),
    },
    logLevel: "silent",
  });
  return { tmp, mod: await import(pathToFileURL(outfile).href) };
}

test("leafNameOf extracts the filename without folder prefix and matches sidebar naming", async () => {
  const { tmp, mod } = await bundleModule("web/utils/notePath.ts");
  try {
    assert.equal(mod.leafNameOf("hello-world"), "hello-world");
    assert.equal(mod.leafNameOf("papers/attention"), "attention");
    assert.equal(mod.leafNameOf("a/b/c/v1.2 论文笔记"), "v1.2 论文笔记");
    assert.equal(mod.leafNameOf(""), "");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("resolveWorkbenchTitle uses slug leaf for Plan A and handles creating and empty states", async () => {
  const { tmp, mod } = await bundleModule("web/state/useWorkbenchTitle.ts");
  try {
    const { resolveWorkbenchTitle, DEFAULT_WORKBENCH_TITLE } = mod;
    assert.equal(DEFAULT_WORKBENCH_TITLE, "Tydora Web");
    assert.equal(resolveWorkbenchTitle("hello-world", false), "hello-world · Tydora Web");
    assert.equal(resolveWorkbenchTitle("papers/attention", false), "attention · Tydora Web");
    assert.equal(resolveWorkbenchTitle("tech/v1.2 发布笔记", false), "v1.2 发布笔记 · Tydora Web");
    assert.equal(resolveWorkbenchTitle("folder/keep.me", false), "keep.me · Tydora Web");
    assert.equal(resolveWorkbenchTitle("folder/old-name", true), "新建文章 · Tydora Web");
    assert.equal(resolveWorkbenchTitle("", false), "Tydora Web");
    assert.equal(resolveWorkbenchTitle("", true), "新建文章 · Tydora Web");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
