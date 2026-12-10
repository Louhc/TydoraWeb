import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

async function bundleModule(entryRelPath) {
  const cacheRoot = path.join(REPO_ROOT, "node_modules", ".cache");
  await mkdir(cacheRoot, { recursive: true });
  const tmp = await mkdtemp(path.join(cacheRoot, "tydora-p02-ui-"));
  const outfile = path.join(tmp, "bundle.mjs");
  await build({
    entryPoints: [path.join(REPO_ROOT, entryRelPath)],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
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

test("P02: display title helper prefers H1-derived API title and retains legacy fallbacks", async () => {
  const { tmp, mod } = await bundleModule("web/api/notesApi.ts");
  try {
    const { getNoteDisplayTitle } = mod;
    assert.equal(
      getNoteDisplayTitle({ slug: "folder/file", title: "元数据", displayTitle: "正文 H1" }),
      "正文 H1",
    );
    assert.equal(getNoteDisplayTitle({ slug: "folder/file", title: "元数据" }), "元数据");
    assert.equal(getNoteDisplayTitle({ slug: "folder/file", title: "  " }), "file");
    assert.equal(getNoteDisplayTitle({ slug: "", title: "" }), "未命名文章");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P02: HeaderBar and Sidebar render display titles while keeping metadata editing explicit", async () => {
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  const header = await bundleModule("web/features/toolbar/HeaderBar.tsx");
  const sidebar = await bundleModule("web/features/sidebar/Sidebar.tsx");
  try {
    const headerHtml = renderToStaticMarkup(
      React.createElement(header.mod.default, {
        leftOpen: true,
        rightOpen: true,
        mode: "source",
        activeSlug: "folder/file",
        title: "备用元数据",
        displayTitle: "正文 H1",
        saveStatus: "saved",
        lastSaved: "12:00:00",
        readOnly: false,
        hasActiveNote: true,
        publishing: false,
        onToggleLeft: () => {},
        onToggleRight: () => {},
        onChangeMode: () => {},
        onTitleChange: () => {},
        onPublish: () => {},
      }),
    );
    assert.match(headerHtml, /data-display-title="true"[^>]*>正文 H1</);
    assert.match(headerHtml, /aria-label="备用标题（元数据）"[^>]*value="备用元数据"/);
    assert.match(headerHtml, /这是备用标题。正文存在 H1 时，博客优先显示 H1/);

    const readOnlyHtml = renderToStaticMarkup(
      React.createElement(header.mod.default, {
        leftOpen: true,
        rightOpen: true,
        mode: "source",
        activeSlug: "folder/file",
        title: "备用元数据",
        displayTitle: "正文 H1",
        saveStatus: "saved",
        lastSaved: "12:00:00",
        readOnly: true,
        hasActiveNote: true,
        publishing: false,
        onToggleLeft: () => {},
        onToggleRight: () => {},
        onChangeMode: () => {},
        onTitleChange: () => {},
        onPublish: () => {},
      }),
    );
    assert.match(readOnlyHtml, /data-display-title="true"[^>]*>正文 H1</);
    assert.doesNotMatch(readOnlyHtml, /aria-label="备用标题（元数据）"/);

    const noop = () => {};
    const noopAsync = async () => true;
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(sidebar.mod.default, {
        notes: [{
          slug: "file",
          title: "备用元数据",
          displayTitle: "正文 H1",
          updated: 1,
          published: false,
          canEdit: true,
        }],
        folders: [],
        activeSlug: "file",
        open: true,
        isMobile: true,
        width: 280,
        pulling: null,
        pullWidth: 280,
        onStartPull: noop,
        onCloseMobile: noop,
        onSelectNote: noop,
        onCreateNote: noop,
        onCreateFolder: noopAsync,
        onRenameNote: noopAsync,
        onRenameFolder: noopAsync,
        onDuplicateNote: async () => {},
        onDeleteSelection: noop,
        onPublishNote: async () => {},
        onUnpublishNote: async () => {},
        onTogglePinNote: noopAsync,
        onEnableProtection: async () => ({ ok: true }),
        onOpenSettings: noop,
        onToast: noop,
      }),
    );
    assert.match(sidebarHtml, /aria-label="打开文章：正文 H1"/);
    assert.match(sidebarHtml, /class="tree-name[^>]*>正文 H1</);
    assert.doesNotMatch(sidebarHtml, /aria-label="打开文章：备用元数据"/);
  } finally {
    await rm(header.tmp, { recursive: true, force: true });
    await rm(sidebar.tmp, { recursive: true, force: true });
  }
});


test("P04: NewArticleView explains title precedence and previews the metadata fallback", async () => {
  const { tmp, mod } = await bundleModule("web/features/composer/NewArticleView.tsx");
  try {
    const html = renderToStaticMarkup(
      React.createElement(mod.default, {
        notes: [],
        folders: [],
        initialDir: "",
        initialTitle: "备用输入",
        canCancel: false,
        templates: [{ id: "fixture", label: "测试模板", md: "# 模板展示标题\n\n正文 {{title}}" }],
        onCreateTemplate: async () => null,
        onOpenTemplateManager: () => {},
        onCancel: () => {},
        onCreate: async () => true,
      }),
    );
    assert.match(html, /正文第一个一级标题（H1）优先作为博客展示标题/);
    assert.match(html, /aria-label="备用标题（新建文章）"/);
    assert.match(html, /data-title-preview="1" data-title-source="metadata"/);
    assert.match(html, /data-preview-display-title="1"[^>]*>备用输入</);
    assert.match(html, /来源：备用标题/);
    assert.match(html, /文章路径只决定 URL/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
