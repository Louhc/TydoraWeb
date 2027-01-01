import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { startBlogServer } from "../server/index.mjs";
import { syncBlogStaticAssets } from "../server/ssg/assets.mjs";
import {
  BUILTIN_THEMES,
  MAX_CUSTOM_THEMES,
  mergeGuestFrontendThemeConfig,
  normalizeSiteThemeConfig,
} from "../server/dist/shared.mjs";

function makeLightCustom(id, label, bg = "#fff8ee") {
  return {
    id,
    label,
    desc: "测试浅色主题",
    mode: "light",
    colors: {
      bgPrimary: bg,
      bgSecondary: "#f3ece1",
      bgSurface: "#fffdf8",
      textPrimary: "#2b241d",
      textSecondary: "#5c5043",
      accent: "#9a4b12",
    },
  };
}

function createMockStorage(initial = {}) {
  return {
    data: { ...initial },
    getItem(key) {
      return Object.hasOwn(this.data, key) ? this.data[key] : null;
    },
    setItem(key, value) {
      this.data[key] = String(value);
    },
  };
}

function runThemeScript(code, { pathname, storage }) {
  const root = { dataset: {}, style: { props: {}, setProperty(k, v) { this.props[k] = v; } } };
  const sandbox = {
    document: { documentElement: root },
    location: { pathname },
    localStorage: storage,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);
  return root.dataset.theme;
}

test("mergeGuestFrontendThemeConfig only accepts frontend, additively merges custom themes, and validates ids", () => {
  const serverThemeA = makeLightCustom("custom-server-a", "服务端 A", "#f4efe6");
  const current = normalizeSiteThemeConfig({
    customThemes: [serverThemeA],
    workbench: { lightThemeId: "latte", darkThemeId: "black-yellow" },
    frontend: { lightThemeId: "white", darkThemeId: "black-yellow" },
  });

  const merged = mergeGuestFrontendThemeConfig(current, {
    workbench: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" },
    frontend: { lightThemeId: "custom-guest-new", darkThemeId: "nord-dark" },
    customThemes: [
      makeLightCustom("custom-guest-new", "访客新增浅色", "#fdf6e3"),
      makeLightCustom("custom-server-a", "篡改已有主题", "#ff0000"),
      { id: "white", label: "覆盖内置", mode: "light", colors: serverThemeA.colors },
      { id: "empty-label", label: "   ", mode: "light" },
      { ...makeLightCustom("bad-hex", "非法色值"), colors: { bgPrimary: "url(javascript:alert(1))" } },
    ],
  });

  assert.deepEqual(merged.workbench, { lightThemeId: "latte", darkThemeId: "black-yellow" });
  assert.equal(merged.frontend.lightThemeId, "custom-guest-new");
  assert.equal(merged.frontend.darkThemeId, "nord-dark");
  const keptServer = merged.customThemes.find((t) => t.id === "custom-server-a");
  assert.equal(keptServer.colors.bgPrimary, serverThemeA.colors.bgPrimary);
  assert.equal(keptServer.label, "服务端 A");
  assert.ok(merged.customThemes.some((t) => t.id === "custom-guest-new"));
  assert.equal(merged.customThemes.filter((t) => t.id === "white").length, 0);
  assert.ok(!merged.customThemes.some((t) => t.id === "empty-label"));
  const badHexNormalized = merged.customThemes.find((t) => t.id === "bad-hex");
  assert.match(badHexNormalized.colors.bgPrimary, /^#[0-9a-f]{6}$/);

  const invalidIds = mergeGuestFrontendThemeConfig(current, {
    frontend: { lightThemeId: "black-yellow", darkThemeId: "paper-warm" },
  });
  assert.deepEqual(invalidIds.frontend, { lightThemeId: "white", darkThemeId: "black-yellow" });

  const fullLibrary = Array.from({ length: MAX_CUSTOM_THEMES }, (_, i) =>
    makeLightCustom(`custom-full-${i}`, `主题 ${i}`),
  );
  const capped = mergeGuestFrontendThemeConfig(
    normalizeSiteThemeConfig({ customThemes: fullLibrary }),
    {
      customThemes: [makeLightCustom("custom-overflow", "超出上限")],
      frontend: { lightThemeId: "custom-overflow", darkThemeId: "black-yellow" },
    },
  );
  assert.equal(capped.customThemes.length, MAX_CUSTOM_THEMES);
  assert.ok(!capped.customThemes.some((t) => t.id === "custom-overflow"));
  assert.equal(capped.frontend.lightThemeId, "white");
});

test("static theme-init scripts read instance-scoped keys on demo and prod", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-theme-assets-test-"));
  try {
    const demoThemes = {
      customThemes: [],
      workbench: { lightThemeId: "white", darkThemeId: "black-yellow" },
      frontend: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" },
    };
    await syncBlogStaticAssets(path.join(tmp, "demo"), demoThemes, null, { basePath: "/demo" });
    await syncBlogStaticAssets(path.join(tmp, "prod"), demoThemes, null, { basePath: "" });

    const demoCode = await readFile(path.join(tmp, "demo", "static", "theme-init.js"), "utf8");
    const prodCode = await readFile(path.join(tmp, "prod", "static", "theme-init.js"), "utf8");
    assert.ok(demoCode.startsWith('window.__TYDORA_THEME_INSTANCE__="demo";\n'));
    assert.ok(prodCode.startsWith('window.__TYDORA_THEME_INSTANCE__="prod";\n'));

    const sharedPref = {
      frontendManualScheme: "dark",
      workbenchManualScheme: "dark",
      workbench: { lightThemeId: "sage-light", darkThemeId: "nord-dark" },
      frontend: { lightThemeId: "latte", darkThemeId: "black-yellow" },
    };
    const demoPref = {
      frontendManualScheme: "light",
      workbenchManualScheme: "light",
      workbench: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" },
      frontend: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" },
    };
    const storage = createMockStorage({
      "tydora-theme-v2": JSON.stringify(sharedPref),
      "tydora-demo-theme-v2": JSON.stringify(demoPref),
    });

    assert.equal(runThemeScript(demoCode, { pathname: "/demo/", storage }), "paper-warm");
    assert.equal(runThemeScript(prodCode, { pathname: "/", storage }), "black-yellow");

    const editorInitCode = await readFile(path.resolve("web/public/theme-init.js"), "utf8");
    assert.equal(runThemeScript(editorInitCode, { pathname: "/demo/edit/", storage }), "paper-warm");
    assert.equal(runThemeScript(editorInitCode, { pathname: "/edit/", storage }), "nord-dark");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

async function startDemoThemeServer(t, { rateLimit, token = "demo-theme-admin-token" } = {}) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-demo-theme-http-"));
  const rootDir = path.join(tmp, "blog");
  const staticDir = path.join(tmp, "static");
  await mkdir(rootDir, { recursive: true });
  await writeFile(path.join(rootDir, "token"), token + "\n", "utf8");

  const server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    host: "127.0.0.1",
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    rateLimit,
  });
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    await rm(tmp, { recursive: true, force: true });
  });
  return { server, base: `http://127.0.0.1:${server.address().port}`, staticDir, token };
}

test("demo PUT /themes lets guests update public frontend theme and rebuild static manifest without touching workbench", async (t) => {
  const { server, base, staticDir, token } = await startDemoThemeServer(t);
  const vault = server._services.vault;
  await vault.createDoc("theme-demo-note", { title: "主题测试", body: "# 主题测试\n\n正文\n" });
  await vault.setMetaEntry("theme-demo-note", { published: true });

  const serverCustom = makeLightCustom("custom-server-main", "服务端主色", "#f6f0e4");
  const adminPut = await fetch(`${base}/demo/api/themes`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": "dev", authorization: `Bearer ${token}` },
    body: JSON.stringify({
      customThemes: [serverCustom],
      workbench: { lightThemeId: "latte", darkThemeId: "black-yellow" },
      frontend: { lightThemeId: "white", darkThemeId: "black-yellow" },
    }),
  });
  assert.equal(adminPut.status, 200);
  const adminBody = await adminPut.json();
  assert.equal(adminBody.frontendOnlySync, undefined);

  const indexBefore = await readFile(path.join(staticDir, "index.html"), "utf8");
  const vBefore = indexBefore.match(/theme-init\.js\?v=([^"']+)/)?.[1];

  const guestRes = await fetch(`${base}/demo/api/themes`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": "dev" },
    body: JSON.stringify({
      customThemes: [],
      workbench: { lightThemeId: "sage-light", darkThemeId: "nord-dark" },
      frontend: { lightThemeId: "paper-warm", darkThemeId: "nord-dark" },
    }),
  });
  assert.equal(guestRes.status, 200, `访客保存前台主题应成功，实际 ${guestRes.status}`);
  const guestBody = await guestRes.json();
  assert.equal(guestBody.frontendOnlySync, true);
  assert.deepEqual(guestBody.frontend, { lightThemeId: "paper-warm", darkThemeId: "nord-dark" });
  assert.deepEqual(guestBody.workbench, { lightThemeId: "latte", darkThemeId: "black-yellow" });
  assert.ok(guestBody.customThemes.some((c) => c.id === "custom-server-main"));
  assert.equal(vault.getThemes().workbench.lightThemeId, "latte");

  const manifestJs = await readFile(path.join(staticDir, "static", "theme-init.js"), "utf8");
  const defaultsJson = manifestJs.match(/window\.__TYDORA_THEME_DEFAULTS__=(.*);/)[1];
  const defaults = JSON.parse(defaultsJson);
  assert.equal(defaults.frontend.lightThemeId, "paper-warm");
  assert.equal(defaults.frontend.darkThemeId, "nord-dark");
  assert.equal(defaults.workbench.lightThemeId, "latte");

  const indexAfter = await readFile(path.join(staticDir, "index.html"), "utf8");
  const vAfter = indexAfter.match(/theme-init\.js\?v=([^"']+)/)?.[1];
  assert.ok(vBefore && vAfter && vBefore !== vAfter, `保存后前台 assetVersion 应更新：${vBefore} -> ${vAfter}`);
  assert.ok(indexAfter.includes("/demo/static/theme-init.js?v="));

  const blogJs = await readFile(path.join(staticDir, "static", "blog.js"), "utf8");
  assert.ok(blogJs.includes("tydora-demo-theme-v2"));

  const httpThemeInit = await (await fetch(`${base}/demo/static/theme-init.js`)).text();
  assert.equal(httpThemeInit, manifestJs);

  const publicPage = await (await fetch(`${base}/demo/`)).text();
  assert.ok(publicPage.includes(`/demo/static/theme-init.js?v=${vAfter}`));

  const customLight = makeLightCustom("custom-guest-sky", "访客晴空", "#eef7ff");
  const guestCustomRes = await fetch(`${base}/demo/api/themes`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": "dev" },
    body: JSON.stringify({
      customThemes: [
        customLight,
        makeLightCustom("custom-server-main", "尝试覆盖", "#ff0000"),
      ],
      frontend: { lightThemeId: customLight.id, darkThemeId: "black-yellow" },
    }),
  });
  assert.equal(guestCustomRes.status, 200);
  const guestCustomBody = await guestCustomRes.json();
  assert.equal(guestCustomBody.frontend.lightThemeId, customLight.id);
  const keptOriginal = guestCustomBody.customThemes.find((c) => c.id === "custom-server-main");
  assert.equal(keptOriginal.label, "服务端主色");
  assert.ok(guestCustomBody.customThemes.some((c) => c.id === customLight.id));

  const publicCss = await readFile(path.join(staticDir, "static", "tokens.css"), "utf8");
  assert.ok(publicCss.includes('[data-theme="custom-guest-sky"]'));

  const adminFull = await fetch(`${base}/demo/api/themes`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": "dev", authorization: `Bearer ${token}` },
    body: JSON.stringify({
      customThemes: guestCustomBody.customThemes,
      workbench: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" },
      frontend: { lightThemeId: "sage-light", darkThemeId: "black-yellow" },
    }),
  });
  assert.equal(adminFull.status, 200);
  const adminFullBody = await adminFull.json();
  assert.equal(adminFullBody.frontendOnlySync, undefined);
  assert.equal(adminFullBody.workbench.lightThemeId, "paper-warm");
  assert.equal(adminFullBody.frontend.lightThemeId, "sage-light");

  assert.ok(BUILTIN_THEMES.some((b) => b.id === "paper-warm"));
});

test("demo PUT /themes applies demo rate limit and blocks over-budget guest saves before writing", async (t) => {
  const { server, base } = await startDemoThemeServer(t, {
    rateLimit: {
      windowMs: 60_000,
      ipMaxWrites: 45,
      guestMaxWrites: 45,
      globalMaxWrites: 1000,
      maxBuckets: 100,
    },
  });
  const vault = server._services.vault;
  const putOnce = (id) => fetch(`${base}/demo/api/themes`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": "dev" },
    body: JSON.stringify({ frontend: { lightThemeId: id, darkThemeId: "black-yellow" } }),
  });

  for (const id of ["paper-warm", "latte", "sage-light"]) {
    const res = await putOnce(id);
    assert.equal(res.status, 200, `预算内保存应成功：${id}`);
  }
  assert.equal(vault.getThemes().frontend.lightThemeId, "sage-light");

  const blocked = await putOnce("paper-warm");
  assert.equal(blocked.status, 429);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.error, "rate_limited");
  assert.equal(vault.getThemes().frontend.lightThemeId, "sage-light", "被限流的请求不得改写配置");
});


test("useTheme storage helpers isolate demo keys from prod keys and legacy prod keys", async () => {
  const { build } = await import("esbuild");
  const { fileURLToPath, pathToFileURL } = await import("node:url");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  async function loadForPath(pathname, initialStorage) {
    const cacheRoot = path.join(repoRoot, "node_modules", ".cache");
    await mkdir(cacheRoot, { recursive: true });
    const tmp = await mkdtemp(path.join(cacheRoot, "tydora-use-theme-"));
    const outfile = path.join(tmp, "bundle.mjs");
    await build({
      entryPoints: [path.join(repoRoot, "web/state/useTheme.ts")],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      define: { __TYDORA_BUILD_ID__: JSON.stringify("dev") },
      alias: {
        "@shared": path.join(repoRoot, "shared"),
        "@": path.join(repoRoot, "src"),
      },
      logLevel: "silent",
    });
    const storage = createMockStorage(initialStorage);
    async function withGlobals(fn) {
      const prevLocation = globalThis.location;
      const prevLocalStorage = globalThis.localStorage;
      const prevDocument = globalThis.document;
      globalThis.location = { pathname };
      globalThis.localStorage = storage;
      globalThis.document = { documentElement: { dataset: {}, style: { setProperty() {} } } };
      try {
        return await fn();
      } finally {
        if (prevLocation === undefined) delete globalThis.location; else globalThis.location = prevLocation;
        if (prevLocalStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = prevLocalStorage;
        if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument;
      }
    }
    const mod = await withGlobals(() => import(pathToFileURL(outfile).href));
    return {
      mod,
      storage,
      run: (fn) => withGlobals(fn),
      cleanup: async () => { await rm(tmp, { recursive: true, force: true }); },
    };
  }

  const sharedSeed = {
    "tydora-theme-v2": JSON.stringify({
      workbench: { lightThemeId: "sage-light", darkThemeId: "black-yellow" },
      frontend: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" },
      workbenchManualScheme: "light",
      frontendManualScheme: "light",
    }),
    "blog-theme": "latte",
  };

  const demoKeyPresent = await loadForPath("/demo/edit/", {
    ...sharedSeed,
    "tydora-demo-theme-v2": JSON.stringify({
      workbench: { lightThemeId: "white", darkThemeId: "black-yellow" },
      frontend: { lightThemeId: "latte", darkThemeId: "black-yellow" },
      workbenchManualScheme: "dark",
      frontendManualScheme: "dark",
    }),
  });
  try {
    assert.equal((await demoKeyPresent.run(() => demoKeyPresent.mod.loadStoredThemePreference())).frontend.lightThemeId, "latte");
  } finally {
    await demoKeyPresent.cleanup();
  }

  const demoFresh = await loadForPath("/demo/edit/", sharedSeed);
  try {
    assert.equal((await demoFresh.run(() => demoFresh.mod.loadStoredThemePreference())).frontend.lightThemeId, "white", "demo 不应回退读取主站 tydora-theme-v2 或旧 blog-theme");
    await demoFresh.run(() => demoFresh.mod.applyThemeToDocument("paper-warm"));
    assert.ok(demoFresh.storage.data["tydora-demo-theme-snapshot-edit"], "demo 快照应写入 demo 专属键");
    assert.equal(demoFresh.storage.data["tydora-theme-snapshot-edit"], undefined, "demo 快照不得写入主站键");
  } finally {
    await demoFresh.cleanup();
  }

  const prodLoaded = await loadForPath("/edit/", sharedSeed);
  try {
    assert.equal((await prodLoaded.run(() => prodLoaded.mod.loadStoredThemePreference())).frontend.lightThemeId, "paper-warm", "prod 继续读取原键");
    await prodLoaded.run(() => prodLoaded.mod.applyThemeToDocument("paper-warm"));
    assert.ok(prodLoaded.storage.data["tydora-theme-snapshot-edit"], "prod 快照继续写入原键");
  } finally {
    await prodLoaded.cleanup();
  }
});


test("prod (noAuth=false) still rejects unauthenticated theme writes", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-prod-theme-auth-"));
  const rootDir = path.join(tmp, "blog");
  const staticDir = path.join(tmp, "static");
  await mkdir(rootDir, { recursive: true });
  await writeFile(path.join(rootDir, "token"), "prod-theme-token-secret\n", "utf8");
  const server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    host: "127.0.0.1",
    noAuth: false,
    basePath: "",
    buildId: "dev",
  });
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    await rm(tmp, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  const before = server._services.vault.getThemes();
  const unauthPut = await fetch(`${base}/api/themes`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": "dev" },
    body: JSON.stringify({ frontend: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" } }),
  });
  assert.equal(unauthPut.status, 401);
  assert.deepEqual(server._services.vault.getThemes(), before);

  const adminPut = await fetch(`${base}/api/themes`, {
    method: "PUT",
    headers: { "content-type": "application/json", "x-client-version": "dev", authorization: "Bearer prod-theme-token-secret" },
    body: JSON.stringify({ frontend: { lightThemeId: "paper-warm", darkThemeId: "black-yellow" } }),
  });
  assert.equal(adminPut.status, 200);
  const adminBody = await adminPut.json();
  assert.equal(adminBody.frontendOnlySync, undefined);
  assert.equal(server._services.vault.getThemes().frontend.lightThemeId, "paper-warm");
});
