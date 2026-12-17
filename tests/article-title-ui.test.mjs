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

test("P04: display title helper prefers the API display title and retains legacy fallbacks", async () => {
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

test("P02: HeaderBar renders the title and Sidebar renders the filename without a second title editor", async () => {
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
        displayTitle: "YAML 文档标题",
        saveStatus: "saved",
        lastSaved: "12:00:00",
        readOnly: false,
        hasActiveNote: true,
        publishing: false,
        onToggleLeft: () => {},
        onToggleRight: () => {},
        onChangeMode: () => {},
        onPublish: () => {},
      }),
    );
    assert.match(headerHtml, /data-display-title="true"[^>]*>YAML 文档标题</);
    assert.doesNotMatch(headerHtml, /备用标题|onTitleChange|header-title-editor/);
    assert.match(headerHtml, /文档路径：folder\/file\.tydora/);
    assert.match(headerHtml, /aria-label="前台查看已发布文章"|aria-label="打开博客前台主页"/);

    const readOnlyHtml = renderToStaticMarkup(
      React.createElement(header.mod.default, {
        leftOpen: true,
        rightOpen: true,
        mode: "source",
        activeSlug: "folder/file",
        displayTitle: "YAML 文档标题",
        saveStatus: "saved",
        lastSaved: "12:00:00",
        readOnly: true,
        hasActiveNote: true,
        publishing: false,
        onToggleLeft: () => {},
        onToggleRight: () => {},
        onChangeMode: () => {},
        onPublish: () => {},
      }),
    );
    assert.match(readOnlyHtml, /data-display-title="true"[^>]*>YAML 文档标题</);
    assert.doesNotMatch(readOnlyHtml, /备用标题|header-title-editor/);

    const noop = () => {};
    const noopAsync = async () => true;
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(sidebar.mod.default, {
        notes: [{
          slug: "z-last",
          title: "A",
          displayTitle: "A",
          updated: 1,
          published: false,
        }, {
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
    assert.match(sidebarHtml, /aria-label="打开文章：file"/);
    assert.deepEqual(
      [...sidebarHtml.matchAll(/class="tree-name[^>]*>([^<]+)</g)].map((match) => match[1]),
      ["file", "z-last"],
    );
    assert.doesNotMatch(sidebarHtml, /aria-label="打开文章：(备用元数据|正文 H1)"/);
  } finally {
    await rm(header.tmp, { recursive: true, force: true });
    await rm(sidebar.tmp, { recursive: true, force: true });
  }
});


test("P02: NewArticleView presents the creation title as the formal YAML document title", async () => {
  const { tmp, mod } = await bundleModule("web/features/composer/NewArticleView.tsx");
  try {
    const html = renderToStaticMarkup(
      React.createElement(mod.default, {
        notes: [],
        folders: [],
        initialDir: "",
        initialTitle: "正式文档名",
        canCancel: false,
        templates: [{ id: "fixture", label: "测试模板", md: "# 模板展示标题\n\n正文 {{title}}" }],
        onCreateTemplate: async () => null,
        onOpenTemplateManager: () => {},
        onCancel: () => {},
        onCreate: async () => true,
      }),
    );
    assert.match(html, /正式文档名称，将写入 YAML Frontmatter 的 title/);
    assert.match(html, /aria-label="文档标题（新建文章）"/);
    assert.match(html, /将写入 YAML title/);
    assert.match(html, /data-preview-display-title="1"[^>]*>正式文档名</);
    assert.match(html, /正文 H1 与文章路径不会随标题联动/);
    assert.doesNotMatch(html, /备用标题|正文第一个一级标题|data-title-source|来源：/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P04: WikiLink aliases follow display title updates without stale names", async () => {
  const { tmp, mod } = await bundleModule("src/wikilink/LinkIndexService.ts");
  const service = mod.LinkIndexService;
  try {
    service.clear();
    service.ensureFileByName("初始 YAML 标题", "nested/target");
    assert.equal(service.findFileByNoteName("初始 YAML 标题"), "nested/target");

    service.ensureFileByName("更新后 YAML 标题", "nested/target");
    assert.equal(service.findFileByNoteName("初始 YAML 标题"), undefined);
    assert.equal(service.findFileByNoteName("更新后 YAML 标题"), "nested/target");
    assert.deepEqual(service.searchNotes("更新后 YAML"), [
      { name: "更新后 YAML 标题", path: "nested/target" },
    ]);

    service.upsertNote("nested/target", "最终 YAML 标题", "[[linked-note]]");
    assert.equal(service.findFileByNoteName("更新后 YAML 标题"), undefined);
    assert.equal(service.resolveTargetPath("最终 YAML 标题"), "nested/target");
    assert.deepEqual(service.getOutlinks("nested/target"), ["linked-note"]);
  } finally {
    service.clear();
    await rm(tmp, { recursive: true, force: true });
  }
});
