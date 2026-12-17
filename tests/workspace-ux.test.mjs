import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function bundleModule(entryRelPath) {
  const cacheRoot = path.join(REPO_ROOT, "node_modules", ".cache");
  await mkdir(cacheRoot, { recursive: true });
  const tmp = await mkdtemp(path.join(cacheRoot, "tydora-p04-ui-"));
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

function headerProps(saveStatus) {
  return {
    leftOpen: true,
    rightOpen: false,
    mode: "source",
    activeSlug: "notes/example",
    displayTitle: "YAML 文档标题",
    saveStatus,
    lastSaved: "12:00:00",
    readOnly: false,
    hasActiveNote: true,
    published: true,
    publishing: false,
    onToggleLeft: () => {},
    onToggleRight: () => {},
    onChangeMode: () => {},
    onSaveNow: () => {},
    onPublish: () => {},
  };
}

test("P04: HeaderBar exposes every save state as readable text and keeps mode/frontend semantics", async () => {
  const { tmp, mod } = await bundleModule("web/features/toolbar/HeaderBar.tsx");
  try {
    const expectations = [
      ["saved", "已保存"],
      ["saving", "保存中…"],
      ["dirty", "未保存 · 保存"],
      ["error", "保存失败 · 重试"],
    ];
    for (const [status, label] of expectations) {
      const html = renderToStaticMarkup(React.createElement(mod.default, headerProps(status)));
      assert.match(html, new RegExp(`data-save-status="${status}"`));
      assert.ok(html.includes(label), `${status} must render ${label}`);
      assert.match(html, /aria-pressed="true"[^>]*title="源码模式 \(Ctrl\+\/\)"|title="源码模式 \(Ctrl\+\/\)"[^>]*aria-pressed="true"/);
      assert.match(html, /aria-label="前台查看已发布文章"/);
      assert.match(html, />前台</);
      assert.match(html, /data-display-title="true"[^>]*>YAML 文档标题</);
      assert.doesNotMatch(html, /备用标题|header-title-editor/);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P04: FormatToolbar keeps common tools direct and preserves all low-frequency commands in More", async () => {
  const { tmp, mod } = await bundleModule("web/features/toolbar/FormatToolbar.tsx");
  try {
    const html = renderToStaticMarkup(React.createElement(mod.default, {
      cmdCtx: { mode: "source", getEditor: () => null, getSource: () => null },
      disabled: false,
      activeSlug: "example",
    }));
    for (const label of ["加粗 (⌘B)", "斜体 (⌘I)", "标题级别", "无序列表", "有序列表", "任务列表", "引用块", "代码块", "超链接 (⌘K)"]) {
      assert.ok(html.includes(`aria-label="${label}"`), label);
    }
    assert.match(html, /aria-label="更多格式：图片、表格、公式、颜色与注音"/);
    assert.match(html, /flex-wrap overflow-visible/);
    assert.doesNotMatch(html, /aria-label="插入表格"/);

    const source = await readFile(path.join(REPO_ROOT, "web/features/toolbar/FormatToolbar.tsx"), "utf8");
    for (const label of ["上传图片", "插入表格", "插入行内公式", "插入块级公式", "下划线样式", "文字颜色", "高亮底色", "插入注音（Ruby）"]) {
      assert.ok(source.includes(`label="${label}"`), label);
    }
    assert.match(source, /window\.innerWidth - rect\.width - gap/);
    assert.match(source, /popover\.triggerTop - rect\.height - 6/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P04: mobile Sidebar exposes current note and visible folder actions", async () => {
  globalThis.localStorage = {
    getItem: (key) => key === "tydora-expanded" ? JSON.stringify(["notes"]) : null,
    setItem: () => {},
    removeItem: () => {},
  };
  const { tmp, mod } = await bundleModule("web/features/sidebar/Sidebar.tsx");
  try {
    const noop = () => {};
    const noopAsync = async () => true;
    const html = renderToStaticMarkup(React.createElement(mod.default, {
      notes: [{ slug: "notes/example", title: "当前文章", updated: 1, published: false, canEdit: true }],
      folders: ["notes", "empty"],
      activeSlug: "notes/example",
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
    }));
    assert.match(html, /data-active="1"[^>]*class="tree-row w-full[^>]*tree-row-active/);
    assert.match(html, /aria-label="打开文章：example" aria-current="page"/);
    assert.match(html, /data-mobile-folder-more="notes"/);
    assert.match(html, /data-mobile-folder-create="notes"/);
    assert.match(html, /aria-label="收起文件夹：notes" aria-expanded="true"/);
  } finally {
    delete globalThis.localStorage;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P04: RightDrawer has linked roving tabs and an accessible active panel", async () => {
  const { tmp, mod } = await bundleModule("web/features/inspector/RightDrawer.tsx");
  try {
    const noop = () => {};
    const note = { slug: "example", title: "示例", updated: 1, published: false, canEdit: true };
    const html = renderToStaticMarkup(React.createElement(mod.default, {
      open: true,
      isMobile: true,
      tab: "toc",
      searchQuery: "",
      searchFocusTrigger: 0,
      width: 280,
      pulling: null,
      pullWidth: 280,
      activeSlug: "example",
      currentNote: note,
      md: "# 第一章\n\n## 小节",
      hasActiveNote: true,
      readOnly: false,
      onCloseMobile: noop,
      onTabChange: noop,
      onSearchQueryChange: noop,
      onClearSearchHighlight: noop,
      onSelectSearchResult: noop,
      onStartPull: noop,
      onJumpHeading: noop,
      onAddFrontmatter: noop,
      onMigrateLegacyTags: noop,
      onHydrateIndexes: noop,
    }));
    assert.match(html, /id="right-tab-toc" aria-selected="true" aria-controls="right-panel-toc" tabindex="0"/);
    assert.match(html, /id="right-tab-search" aria-selected="false" aria-controls="right-panel-search" tabindex="-1"/);
    assert.match(html, /role="tabpanel" id="right-panel-toc" aria-labelledby="right-tab-toc"/);
    assert.match(html, /data-toc-heading="1:0"/);
    assert.match(html, /aria-label="关闭右侧栏" class="[^"]*h-11 w-11/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P02: RightDrawer offers explicit frontmatter migration only for editable legacy documents", async () => {
  const { tmp, mod } = await bundleModule("web/features/inspector/RightDrawer.tsx");
  try {
    const noop = () => {};
    const renderDrawer = (md, readOnly = false) => renderToStaticMarkup(React.createElement(mod.default, {
      open: true,
      isMobile: true,
      tab: "meta",
      searchQuery: "",
      searchFocusTrigger: 0,
      width: 280,
      pulling: null,
      pullWidth: 280,
      activeSlug: "legacy",
      currentNote: { slug: "legacy", title: "旧标题", updated: 1, published: false, canEdit: !readOnly },
      md,
      hasActiveNote: true,
      readOnly,
      onCloseMobile: noop,
      onTabChange: noop,
      onSearchQueryChange: noop,
      onClearSearchHighlight: noop,
      onSelectSearchResult: noop,
      onStartPull: noop,
      onJumpHeading: noop,
      onAddFrontmatter: noop,
      onMigrateLegacyTags: noop,
      onHydrateIndexes: noop,
    }));
    const editable = renderDrawer("# 旧标题\n\n#old\n正文");
    assert.match(editable, /data-add-frontmatter="1"/);
    assert.match(editable, /添加 YAML 文档属性/);
    assert.doesNotMatch(editable, /data-add-frontmatter="1" disabled/);
    assert.match(renderDrawer("# 旧标题\n\n#old\n正文", true), /data-add-frontmatter="1" disabled/);
    assert.doesNotMatch(renderDrawer("---\ntitle: 已有\n---\n正文"), /data-add-frontmatter/);
    assert.doesNotMatch(renderDrawer("---\ntitle: 未闭合\n正文"), /data-add-frontmatter/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P03: RightDrawer removes body-tag controls and exposes only explicit legacy-tag migration", async () => {
  const { tmp, mod } = await bundleModule("web/features/inspector/RightDrawer.tsx");
  try {
    const noop = () => {};
    const renderDrawer = (md, readOnly = false) => renderToStaticMarkup(React.createElement(mod.default, {
      open: true,
      isMobile: true,
      tab: "meta",
      searchQuery: "",
      searchFocusTrigger: 0,
      width: 280,
      pulling: null,
      pullWidth: 280,
      activeSlug: "legacy",
      currentNote: { slug: "legacy", title: "旧标题", updated: 1, published: false, canEdit: !readOnly },
      md,
      hasActiveNote: true,
      readOnly,
      onCloseMobile: noop,
      onTabChange: noop,
      onSearchQueryChange: noop,
      onClearSearchHighlight: noop,
      onSelectSearchResult: noop,
      onStartPull: noop,
      onJumpHeading: noop,
      onAddFrontmatter: noop,
      onMigrateLegacyTags: noop,
      onHydrateIndexes: noop,
    }));
    const editable = renderDrawer("---\ntitle: 已有\ntags: [yaml]\n---\n#old\n\n#yaml\n正文");
    assert.match(editable, /data-migrate-legacy-tags="1"/);
    assert.match(editable, /迁移 1 个旧正文标签到 YAML/);
    assert.match(editable, /正文 #tag 仅作为普通文本保留/);
    assert.doesNotMatch(editable, /data-migrate-legacy-tags="1" disabled/);
    assert.doesNotMatch(editable, /data-tags-toggle-all|data-all-tag|点击从本篇|仅看本篇|本篇暂无标签/);
    assert.match(renderDrawer("---\ntitle: 已有\ntags: [yaml]\n---\n#old", true), /data-migrate-legacy-tags="1" disabled/);
    assert.doesNotMatch(renderDrawer("---\ntitle: 已有\ntags: [old, yaml]\n---\n#old\n\n#yaml"), /data-migrate-legacy-tags/);
    const unsafe = renderDrawer("---\ntitle: 已有\ntags: plain\n---\n#old");
    assert.match(unsafe, /data-migrate-legacy-tags="1" disabled/);
    assert.match(unsafe, /tags 结构不支持自动合并/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P04: NewArticleView uses explicit blank default and does not duplicate nested directory paths", async () => {
  const { tmp, mod } = await bundleModule("web/features/composer/NewArticleView.tsx");
  try {
    const html = renderToStaticMarkup(React.createElement(mod.default, {
      notes: [{ slug: "notes/deep/old", title: "旧文章", updated: 1, published: false, canEdit: true }],
      folders: ["notes", "notes/deep"],
      initialDir: "notes",
      initialTitle: "新文章",
      canCancel: true,
      templates: [{ id: "custom", label: "自定义模板", md: "正文" }],
      onCreateTemplate: async () => null,
      onOpenTemplateManager: () => {},
      onCancel: () => {},
      onCreate: async () => true,
    }));
    assert.match(html, /data-blank-template="1" aria-pressed="true"/);
    assert.match(html, /<option value="notes\/deep">deep<\/option>/);
    assert.doesNotMatch(html, /value="notes\/notes\/deep"/);
    assert.match(html, /data-doc-type="normal"[^>]*data-active="1"/);
    assert.doesNotMatch(html, /data-template-option="blank"/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
