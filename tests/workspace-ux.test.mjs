import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createPaperMeta, setPaperMeta } from "../server/dist/shared.mjs";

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

test("P04: HeaderBar hides saved status and exposes pending and failed saves and keeps mode/frontend semantics", async () => {
  const { tmp, mod } = await bundleModule("web/features/toolbar/HeaderBar.tsx");
  try {
    const expectations = [
      ["saved", null],
      ["saving", "保存中…"],
      ["dirty", "未保存 · 保存"],
      ["error", "保存失败 · 重试"],
    ];
    for (const [status, label] of expectations) {
      const html = renderToStaticMarkup(React.createElement(mod.default, headerProps(status)));
      assert.match(html, new RegExp(`data-save-status="${status}"`));
      assert.doesNotMatch(html, /已保存/);
      if (label) assert.ok(html.includes(label), `${status} must render ${label}`);
      assert.match(html, /class="header-mode workspace-mode-toggle[^"]*"/);
      assert.match(html, /aria-pressed="true"[^>]*data-mode="source"|data-mode="source"[^>]*aria-pressed="true"/);
      assert.match(html, />即时</);
      assert.match(html, />源码</);
      assert.match(html, /aria-label="前台查看已发布文章"/);
      assert.match(html, />前台</);
      assert.match(html, /data-display-title="true"[^>]*>YAML 文档标题</);
      assert.doesNotMatch(html, /备用标题|header-title-editor/);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("P04: FormatToolbar exposes all commands in one scrollable row", async () => {
  const { tmp, mod } = await bundleModule("web/features/toolbar/FormatToolbar.tsx");
  try {
    const html = renderToStaticMarkup(React.createElement(mod.default, {
      cmdCtx: { mode: "source", getEditor: () => null, getSource: () => null },
      disabled: false,
      activeSlug: "example",
    }));
    for (const label of ["加粗 (⌘B)", "斜体 (⌘I)", "标题级别", "无序列表", "有序列表", "任务列表", "引用块", "代码块", "超链接 (⌘K)", "插入注音（Ruby） (⌘G)"]) {
      assert.ok(html.includes(`aria-label="${label}"`), label);
    }
    assert.doesNotMatch(html, /更多格式/);
    assert.match(html, /flex-nowrap overflow-x-auto overflow-y-hidden no-scrollbar/);

    const source = await readFile(path.join(REPO_ROOT, "web/features/toolbar/FormatToolbar.tsx"), "utf8");
    for (const label of ["上传图片", "插入表格", "插入行内公式", "插入块级公式", "下划线样式", "文字颜色", "高亮底色"]) {
      assert.ok(html.includes(`aria-label="${label}"`), label);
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
      onHydrateIndexes: noop,
    }));
    const editable = renderDrawer("# 旧标题\n\n#old\n正文");
    assert.match(editable, /data-add-frontmatter="1"/);
    assert.match(editable, /添加 YAML 文档属性/);
    assert.doesNotMatch(editable, /data-add-frontmatter="1" disabled/);
    assert.match(renderDrawer("# 旧标题\n\n#old\n正文", true), /data-add-frontmatter="1" disabled/);
    assert.match(editable, /data-frontmatter-migration/);
    assert.doesNotMatch(editable, /data-tags-toggle-all|data-all-tag|点击从本篇|仅看本篇|本篇暂无标签/);
    for (const md of [
      "---\ntitle: 已有\n---\n正文",
      "---\ntitle: 已有\ntags: [yaml]\n---\n#old\n\n#yaml",
      "---\ntitle: 已有\ntags: plain\n---\n#old",
      "---\ntitle: 未闭合\n正文",
    ]) {
      for (const readOnly of [false, true]) {
        assert.doesNotMatch(renderDrawer(md, readOnly), /data-frontmatter-migration|YAML 文档属性|data-migrate-legacy-tags/);
      }
    }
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

test("RightDrawer hosts YAML frontmatter inspector across normal/paper/slides/invalid states and merges paper PDF action", async () => {
  const { tmp, mod } = await bundleModule("web/features/inspector/RightDrawer.tsx");
  try {
    const noop = () => {};
    const noopAsync = async () => {};
    const renderMeta = (md, extra = {}) => renderToStaticMarkup(React.createElement(mod.default, {
      open: true,
      isMobile: false,
      tab: "meta",
      searchQuery: "",
      searchFocusTrigger: 0,
      width: 280,
      pulling: null,
      pullWidth: 280,
      activeSlug: "demo-note",
      currentNote: { slug: "demo-note", title: "示例", updated: 1, published: false, canEdit: true },
      md,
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
      onUpdateFrontmatter: noop,
      onHydrateIndexes: noop,
      ...extra,
    }));

    const normalHtml = renderMeta("---\ntitle: 测试文档\ntags: [a, b]\n---\n正文");
    assert.match(normalHtml, /data-frontmatter="1"[^>]*data-dashboard-kind="normal"/);
    assert.match(normalHtml, /文档属性/);
    assert.match(normalHtml, /发布与权限/);
    assert.match(normalHtml, /data-latex-preamble-add="1"/);

    const paperMd = setPaperMeta("# 正文", {
      ...createPaperMeta("Lattice Paper"),
      authors: ["Alice"],
    });
    const paperHtml = renderMeta(
      paperMd,
      { isPaper: true, hasPaperPdf: true, onReplacePaperPdf: noopAsync },
    );
    assert.match(paperHtml, /data-dashboard-kind="paper"/);
    assert.match(paperHtml, /data-paper-pdf-section="1"/);
    assert.match(paperHtml, /替换论文 PDF/);

    const slidesHtml = renderMeta("---\ntype: slides\ntheme: dark\naspectRatio: 16:9\n---\n# 封面");
    assert.match(slidesHtml, /data-dashboard-kind="slides"/);
    assert.match(slidesHtml, /data-slide-theme="1"/);

    const invalidHtml = renderMeta("---\ntitle: [未闭合\n---\n正文");
    assert.match(invalidHtml, /YAML 语法解析失败/);

    const lockedHtml = renderMeta("---\ntitle: 秘密\n---\n正文", { locked: true });
    assert.doesNotMatch(lockedHtml, /data-frontmatter="1"/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
