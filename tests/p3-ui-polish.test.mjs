import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

async function bundleModule(entryRelPath, cacheRoot) {
  const tmp = await mkdtemp(path.join(cacheRoot, "tydora-p3-"));
  const outfile = path.join(tmp, "bundle.mjs");
  await build({
    entryPoints: [path.join(REPO_ROOT, entryRelPath)],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    packages: "external",
    define: {
      __TYDORA_BUILD_ID__: JSON.stringify("dev"),
    },
    alias: {
      "@shared": path.join(REPO_ROOT, "shared"),
      "@": path.join(REPO_ROOT, "src"),
    },
    logLevel: "silent",
  });
  return { tmp, mod: await import(pathToFileURL(outfile).href) };
}

test("P3-1: DemoNoticeBanner renders full 30-day privacy copy without truncation and aligns with server guest cookie Max-Age", async () => {
  const cacheRoot = path.join(REPO_ROOT, "node_modules", ".cache");
  await mkdir(cacheRoot, { recursive: true });
  const { tmp, mod } = await bundleModule("web/features/toolbar/DemoNoticeBanner.tsx", cacheRoot);

  try {
    const DemoNoticeBanner = mod.default;
    const html = renderToStaticMarkup(
      React.createElement(DemoNoticeBanner, { onDismiss: () => {} }),
    );

    // 1. 完整隐私与 30 天有效期文案直接可见，禁止 truncate 截断或旧版“仅当前浏览器会话”误导文案
    assert.doesNotMatch(html, /\btruncate\b/, "Demo notice must allow wrapping on mobile and never use truncate");
    assert.match(html, /whitespace-normal\s+break-words/);
    assert.match(html, /公开演示沙盒：所有文章和草稿均对其他访客可见/);
    assert.match(html, /有效期为\s*30\s*天/);
    assert.match(html, /请勿存放密码、个人信息或其他敏感内容/);
    assert.doesNotMatch(html, /仅当前浏览器会话/);

    // 2. 与服务端 COOKIE_MAX_AGE (30 天) 保持一致
    const authSrc = await readFile(path.join(REPO_ROOT, "server", "auth.mjs"), "utf8");
    assert.match(authSrc, /COOKIE_MAX_AGE\s*=\s*60\s*\*\s*60\s*\*\s*24\s*\*\s*30/);

    // 3. 关闭按钮可点击且 dashboard 通过 sessionStorage 持久化关闭状态
    assert.match(html, /<button[^>]*type="button"[^>]*aria-label="关闭演示提示"/);
    const dashSrc = await readFile(path.join(REPO_ROOT, "web", "dashboard.tsx"), "utf8");
    assert.match(dashSrc, /sessionStorage\.getItem\(DEMO_NOTICE_STORAGE_KEY\)/);
    assert.match(dashSrc, /sessionStorage\.setItem\(DEMO_NOTICE_STORAGE_KEY,\s*"1"\)/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P3-2: FormatToolbar tracks relevant scroll containers without document scroll spam, cleans up listeners, and resets on article switch", async () => {
  const cacheRoot = path.join(REPO_ROOT, "node_modules", ".cache");
  await mkdir(cacheRoot, { recursive: true });
  const { tmp, mod } = await bundleModule("web/features/toolbar/FormatToolbar.tsx", cacheRoot);

  try {
    const { collectToolbarScrollTargets } = mod;

    // 1. 单元测试 collectToolbarScrollTargets：精准识别可滚动祖先与 <main> 工作区范围
    const fakeDoc = { body: {}, documentElement: {} };
    const fakeOuterScroll = {
      tagName: "DIV",
      parentElement: fakeDoc.body,
      _overflow: "auto",
    };
    const fakeMain = {
      tagName: "MAIN",
      parentElement: fakeOuterScroll,
      _overflow: "hidden",
    };
    const fakeBar = {
      tagName: "DIV",
      parentElement: fakeMain,
      closest: (sel) => (sel === "main" ? fakeMain : null),
    };

    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    globalThis.document = fakeDoc;
    globalThis.window = {
      getComputedStyle: (el) => ({
        overflow: el._overflow || "visible",
        overflowX: "visible",
        overflowY: el._overflow || "visible",
      }),
    };

    try {
      const { ancestorTargets, workspaceScope } = collectToolbarScrollTargets(fakeBar);
      assert.deepEqual(ancestorTargets, [fakeOuterScroll]);
      assert.equal(workspaceScope, fakeMain);
    } finally {
      globalThis.document = prevDocument;
      globalThis.window = prevWindow;
    }

    // 2. 验证 FormatToolbar 滚动/缩放/切文关闭与清理契约
    const toolbarSrc = await readFile(
      path.join(REPO_ROOT, "web", "features", "toolbar", "FormatToolbar.tsx"),
      "utf8",
    );
    const dashSrc = await readFile(path.join(REPO_ROOT, "web", "dashboard.tsx"), "utf8");

    assert.doesNotMatch(
      toolbarSrc,
      /document\.addEventListener\(\s*["']scroll["']/,
      "must not attach global document scroll listeners",
    );
    assert.match(toolbarSrc, /window\.addEventListener\("scroll",\s*onRelevantScroll/);
    assert.match(toolbarSrc, /window\.removeEventListener\("scroll",\s*onRelevantScroll\)/);
    assert.match(
      toolbarSrc,
      /workspaceScope\?\.addEventListener\("scroll",\s*onRelevantScroll,\s*\{\s*capture:\s*true,\s*passive:\s*true\s*\}\)/,
      "must listen to workspace scroll container in capture phase to catch editor internal scrollers",
    );
    assert.match(
      toolbarSrc,
      /workspaceScope\?\.removeEventListener\("scroll",\s*onRelevantScroll,\s*\{\s*capture:\s*true\s*\}\)/,
      "must remove capture scroll listener cleanly on close/unmount",
    );
    assert.match(toolbarSrc, /\[activeSlug,\s*cmdCtx\.mode,\s*disabled\]/, "must close popovers when switching articles or mode");
    assert.match(toolbarSrc, /\[popoverOpen\]/, "listener effect must depend on popoverOpen boolean to prevent duplicate listeners");
    assert.match(dashSrc, /<FormatToolbar[\s\S]*activeSlug=\{store\.activeSlug\}/, "dashboard must pass activeSlug to FormatToolbar");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
