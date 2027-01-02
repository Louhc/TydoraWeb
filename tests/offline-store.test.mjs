import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function loadOfflineModule() {
  const tmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", "offline-store-"));
  const outfile = path.join(tmp, "offlineStore.mjs");
  await build({
    entryPoints: [path.join(ROOT, "web/state/offlineStore.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    alias: { "@shared": path.join(ROOT, "shared"), "@": path.join(ROOT, "src") },
    define: { __TYDORA_BUILD_ID__: JSON.stringify("test") },
    logLevel: "silent",
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { tmp, ...mod };
}

test("isNetworkError distinguishes network failures from HTTP ApiErrors", async () => {
  const { tmp, isNetworkError } = await loadOfflineModule();
  try {
    assert.equal(isNetworkError(new TypeError("Failed to fetch")), true);
    assert.equal(isNetworkError(new Error("Load failed")), true);
    assert.equal(isNetworkError(new Error("Validation failed")), false);

    // HTTP 业务错误（如 409 / 426 / 401）绝不误判为断网
    const apiErrLike = Object.assign(new Error("Conflict"), { status: 409 });
    // Note: ApiError class check is instanceof ApiError, plain Error without offline message is also false
    assert.equal(isNetworkError(apiErrLike), false);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("mergeNotesWithOutbox overlays pending edits and prepends offline-created drafts without duplicates", async () => {
  const { tmp, mergeNotesWithOutbox } = await loadOfflineModule();
  try {
    const base = [
      { slug: "a", title: "Old A", displayTitle: "Old A", updated: 100 },
      { slug: "b", title: "B", displayTitle: "B", updated: 200 },
    ];
    const outbox = [
      { slug: "a", kind: "update", title: "New A", md: "# New A", updatedAt: 500 },
      { slug: "drafts/offline-1", kind: "create", title: "Offline Draft", md: "hello", updatedAt: 600 },
    ];
    const merged = mergeNotesWithOutbox(base, outbox);
    assert.equal(merged.length, 3);
    assert.equal(merged[0].slug, "drafts/offline-1");
    assert.equal(merged[0].title, "Offline Draft");
    assert.equal(merged[1].slug, "a");
    assert.equal(merged[1].title, "New A");
    assert.equal(merged[1].updated, 500);
    assert.equal(merged[2].slug, "b");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("production build emits PWA manifest.webmanifest and Service Worker sw.js with relative scope", async () => {
  const manifestPath = path.join(ROOT, "web", "dist", "manifest.webmanifest");
  const swPath = path.join(ROOT, "web", "dist", "sw.js");
  const [manifestRaw, swRaw] = await Promise.all([
    readFile(manifestPath, "utf8"),
    readFile(swPath, "utf8"),
  ]);
  const manifest = JSON.parse(manifestRaw);
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");
  assert.match(swRaw, /tydora-shell-/);
  assert.match(swRaw, /tydora-assets-v1/);
  assert.match(swRaw, /paper-format-/);
  assert.match(swRaw, /if \(url\.pathname\.includes\("\/api\/"\)\) return;/);
  assert.match(swRaw, /\.match\("\.\/index\.html"/);
});
