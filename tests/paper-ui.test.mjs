import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MarkdownIt from "markdown-it";
import { BUILTIN_THEMES, DEFAULT_SITE_CONFIG, decodePaperRef, encodePaperRef, serializePaperRef } from "../server/dist/shared.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
await mkdir(path.join(ROOT, "node_modules", ".cache"), { recursive: true });

async function bundle(entry) {
  const tmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", "paper-ui-"));
  const outfile = path.join(tmp, "bundle.mjs");
  await build({
    entryPoints: [path.join(ROOT, entry)],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    packages: "external",
    define: { __TYDORA_BUILD_ID__: JSON.stringify("dev") },
    alias: { "@shared": path.join(ROOT, "shared"), "@": path.join(ROOT, "src") },
    logLevel: "silent",
  });
  return { tmp, mod: await import(pathToFileURL(outfile).href) };
}

function closeToRect(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-8));
}

const sampleAnchor = {
  anchorId: "paper-test-1",
  label: "第 2 页 · 多行 [公式]",
  kind: "text",
  pageIndex: 1,
  pdfHash: "ab".repeat(32),
  rects: [[30, 600, 500, 620], [30, 575, 420, 595]],
  quote: "第一行\n第二行",
  prefix: "前文",
  suffix: "后文",
};

test("PDF coordinates survive scale, rotation and client offset changes, and scrolling covers top/middle/bottom", async () => {
  const { tmp, mod } = await bundle("web/features/paper/pdfCoordinates.ts");
  try {
    for (const rotation of [0, 90, 180, 270]) {
      for (const scale of [0.5, 1, 1.75, 4]) {
        const toViewport = (x, y) => {
          if (rotation === 90) return [y * scale, x * scale];
          if (rotation === 180) return [(612 - x) * scale, y * scale];
          if (rotation === 270) return [(792 - y) * scale, (612 - x) * scale];
          return [x * scale, (792 - y) * scale];
        };
        const toPdf = (x, y) => {
          if (rotation === 90) return [y / scale, x / scale];
          if (rotation === 180) return [612 - x / scale, y / scale];
          if (rotation === 270) return [612 - y / scale, 792 - x / scale];
          return [x / scale, 792 - y / scale];
        };
        const viewport = {
          convertToPdfPoint: toPdf,
          convertToViewportRectangle: (rect) => [...toViewport(rect[0], rect[1]), ...toViewport(rect[2], rect[3])],
        };
        const original = [30, 120, 270, 145];
        const overlay = mod.pdfRectToOverlay(original, viewport);
        const pageRect = { left: 173, top: 281, right: 773, bottom: 1181 };
        const clientRect = {
          left: pageRect.left + overlay.left,
          top: pageRect.top + overlay.top,
          right: pageRect.left + overlay.left + overlay.width,
          bottom: pageRect.top + overlay.top + overlay.height,
        };
        closeToRect(mod.clientRectToPdfRect(clientRect, pageRect, viewport), original);
      }
    }
    assert.equal(mod.anchorScrollTop({ pageTop: 100, pageHeight: 900, overlay: null, viewportHeight: 300 }), 100);
    const middle = mod.anchorScrollTop({ pageTop: 100, pageHeight: 900, overlay: { left: 0, top: 420, width: 100, height: 20 }, viewportHeight: 300 });
    assert.equal(middle, 425);
    const bottom = mod.anchorScrollTop({ pageTop: 100, pageHeight: 900, overlay: { left: 0, top: 870, width: 100, height: 20 }, viewportHeight: 300 });
    assert.equal(bottom, 875);
    assert.equal(mod.clientRectToPdfRect({ left: 0, top: 0, right: 0, bottom: 10 }, { left: 0, top: 0, right: 1, bottom: 1 }, { convertToPdfPoint: (x, y) => [x, y] }), null);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("PDF zoom helpers step smoothly on wheel and preserve viewport center across scale changes", async () => {
  const { tmp, mod } = await bundle("web/features/paper/pdfZoom.ts");
  try {
    assert.ok(mod.nextScaleFromWheel(1, -120) > 1.09 && mod.nextScaleFromWheel(1, -120) < 1.11);
    assert.ok(mod.nextScaleFromWheel(1, 120) < 0.92 && mod.nextScaleFromWheel(1, 120) > 0.9);
    assert.ok(mod.nextScaleFromWheel(1, -10) > 1 && mod.nextScaleFromWheel(1, -10) < 1.08);
    assert.equal(mod.nextScaleFromWheel(5, -120), 5);
    assert.equal(mod.nextScaleFromWheel(0.25, 120), 0.25);

    const scroller = { scrollTop: 1628, clientHeight: 800, scrollHeight: 5000 };
    const pagesBefore = new Map([
      [0, { offsetTop: 16, offsetHeight: 792 }],
      [1, { offsetTop: 824, offsetHeight: 792 }],
      [2, { offsetTop: 1632, offsetHeight: 792 }],
    ]);
    const anchor = mod.capturePdfViewportCenter(scroller, pagesBefore, 3, 0);
    assert.equal(anchor.pageIndex, 2);
    assert.ok(Math.abs(anchor.ratio - 0.5) < 0.001);

    const pagesAfter = new Map([
      [0, { offsetTop: 16, offsetHeight: 1188 }],
      [1, { offsetTop: 1220, offsetHeight: 1188 }],
      [2, { offsetTop: 2424, offsetHeight: 1188 }],
    ]);
    scroller.scrollHeight = 7000;
    assert.equal(mod.restorePdfViewportCenter(scroller, pagesAfter, anchor), true);
    const newCenterY = scroller.scrollTop + scroller.clientHeight / 2;
    const newRatio = (newCenterY - 2424) / 1188;
    assert.ok(Math.abs(newRatio - anchor.ratio) < 0.001);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("PaperRef uses standard Markdown links and passes LinkDialog href validation", async () => {
  const { tmp, mod } = await bundle("web/features/overlays/LinkDialog.tsx");
  try {
    const markdown = new MarkdownIt({ html: true });
    const source = `前文 ${serializePaperRef(sampleAnchor)} 后文`;
    const html = markdown.render(source);
    const href = html.match(/<a href="(paperref:[A-Za-z0-9_-]+)">/)?.[1];
    assert.ok(href);
    assert.equal(href, `paperref:${encodePaperRef(sampleAnchor)}`);
    assert.deepEqual(decodePaperRef(href.slice("paperref:".length)), sampleAnchor);
    assert.equal(mod.isSafeNavigableHref(href), true);
    assert.equal(mod.isSafeNavigableHref("paperref:not-valid!"), false);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("frontmatter remains an atomic raw block instead of becoming a setext heading", async () => {
  const { tmp, mod } = await bundle("src/Editor/extensions/frontmatter.ts");
  try {
    const storage = mod.Frontmatter.config.addStorage();
    const markdown = new MarkdownIt({ html: true });
    storage.markdown.parse.setup(markdown);
    storage.markdown.parse.setup(markdown);
    const raw = `---\ntags: [paper, lattice]\ncustom: <保留> & 原文\npaper: {"schema":1}\n...`;
    const rendered = markdown.render(`${raw}\n\n正文`);
    assert.equal((rendered.match(/data-frontmatter=/g) || []).length, 1);
    assert.doesNotMatch(rendered, /<h2>/);
    const match = rendered.match(/<pre data-frontmatter="1">([\s\S]*?)<\/pre>/);
    assert.ok(match);
    assert.equal(match[1], raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
    let serialized = "";
    const state = {
      write: (value) => { serialized += value; },
      closeBlock: () => { serialized += "\n\n"; },
    };
    storage.markdown.serialize(state, { attrs: { raw } });
    assert.equal(serialized, `${raw}\n\n`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("creation view defaults to a normal blank document and lists only actual custom templates", async () => {
  const { tmp, mod } = await bundle("web/features/composer/NewArticleView.tsx");
  try {
    const NewArticleView = mod.default;
    const html = renderToStaticMarkup(React.createElement(NewArticleView, {
      notes: [],
      folders: [],
      initialDir: "",
      initialTitle: "",
      canCancel: false,
      templates: [
        { id: "custom-japanese", label: "我的日语模板", desc: "自定义", md: "## 单词" },
        { id: "custom-railgun", label: "我的 Railgun 模板", desc: "", md: "## 设计" },
      ],
      onCreateTemplate: async () => null,
      onOpenTemplateManager: () => {},
      onCancel: () => {},
      onCreate: async () => true,
    }));
    assert.equal((html.match(/name="document-type"/g) || []).length, 3);
    assert.match(html, /data-doc-type="normal"[^>]*data-active="1"/);
    assert.match(html, /data-doc-type="paper"[^>]*data-active="0"/);
    assert.match(html, /data-doc-type="slides"[^>]*data-active="0"/);
    assert.doesNotMatch(html, /data-pdf-input/);
    assert.match(html, /我的日语模板/);
    assert.match(html, /我的 Railgun 模板/);
    assert.doesNotMatch(html, /data-template-option="blank"/);
    assert.doesNotMatch(html, /data-template-option="outline"/);
    assert.match(html, /data-blank-document-hint="1"/);
    assert.doesNotMatch(html, /data-template-preview="1"/);
    assert.match(html, /新建模板/);
    assert.match(html, /管理模板/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("public reader manifest requires an immutable same-origin PDF version", async () => {
  const { tmp, mod } = await bundle("web/features/paper/reader/paperManifest.ts");
  try {
    const paperId = "00000000-0000-4000-8000-000000000001";
    const pdfHash = "ab".repeat(32);
    const valid = {
      schema: 1,
      paperId,
      pdfHash,
      pdfUrl: `/demo/assets/papers/${paperId}/${pdfHash}.pdf`,
      pageCount: 24,
    };
    assert.deepEqual(mod.parsePaperReaderManifest(valid), { ...valid, anchors: [], anchorConflicts: [] });
    const withAnchors = mod.parsePaperReaderManifest({
      ...valid,
      anchors: [sampleAnchor, { ...sampleAnchor, pageIndex: 4 }],
      anchorConflicts: [sampleAnchor.anchorId],
    });
    assert.equal(withAnchors.anchors.length, 1);
    assert.deepEqual(withAnchors.anchors[0], sampleAnchor);
    assert.deepEqual(withAnchors.anchorConflicts, [sampleAnchor.anchorId]);
    assert.throws(() => mod.parsePaperReaderManifest({ ...valid, anchors: [{ ...sampleAnchor, rects: [] }] }));
    for (const invalid of [
      { ...valid, pdfHash: "cd".repeat(32) },
      { ...valid, pdfUrl: `https://example.com/assets/papers/${paperId}/${pdfHash}.pdf` },
      { ...valid, pdfUrl: `//example.com/assets/papers/${paperId}/${pdfHash}.pdf` },
      { ...valid, pdfUrl: `/assets/papers/${paperId}/other.pdf` },
      { ...valid, pageCount: -1 },
      { ...valid, paperId: "not-a-uuid" },
    ]) {
      assert.throws(() => mod.parsePaperReaderManifest(invalid));
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("public reader local state is version-scoped, validated and mergeable", async () => {
  const { tmp, mod } = await bundle("web/features/paper/reader/paperReaderState.ts");
  try {
    const values = new Map();
    const storage = {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, value),
    };
    const paperId = "00000000-0000-4000-8000-000000000001";
    const pdfHash = "ab".repeat(32);
    assert.equal(mod.paperReaderStorageKey(paperId, pdfHash), `tydora:paper-reader:${paperId}:${pdfHash}`);
    assert.deepEqual(mod.readPaperReaderState(storage, paperId, pdfHash), {
      pageIndex: 0,
      scale: 1,
      scaleMode: "width",
      notesPercent: 44,
    });
    mod.updatePaperReaderState(storage, paperId, pdfHash, { pageIndex: 7, scale: 1.4, scaleMode: "custom" });
    mod.updatePaperReaderState(storage, paperId, pdfHash, { notesPercent: 51 });
    assert.deepEqual(mod.readPaperReaderState(storage, paperId, pdfHash), {
      pageIndex: 7,
      scale: 1.4,
      scaleMode: "custom",
      notesPercent: 51,
    });
    assert.deepEqual(mod.readPaperReaderState(storage, paperId, "cd".repeat(32)), mod.DEFAULT_PAPER_READER_STATE);
    values.set(mod.paperReaderStorageKey(paperId, pdfHash), JSON.stringify({ pageIndex: -4, scale: 99, scaleMode: "bad", notesPercent: 200 }));
    assert.deepEqual(mod.readPaperReaderState(storage, paperId, pdfHash), {
      pageIndex: 0,
      scale: 5,
      scaleMode: "width",
      notesPercent: 80,
    });
    values.set(mod.paperReaderStorageKey(paperId, pdfHash), "not-json");
    assert.deepEqual(mod.readPaperReaderState(storage, paperId, pdfHash), mod.DEFAULT_PAPER_READER_STATE);
    assert.doesNotThrow(() => mod.updatePaperReaderState({ getItem: () => null, setItem: () => { throw new Error("denied"); } }, paperId, pdfHash, { pageIndex: 2 }));
    assert.deepEqual(mod.readPaperReaderState({ getItem: () => { throw new Error("denied"); }, setItem: () => {} }, paperId, pdfHash), mod.DEFAULT_PAPER_READER_STATE);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("paper split constraints preserve readable panes and a recoverable default", async () => {
  const { tmp, mod } = await bundle("web/features/paper/reader/paperWorkspace.ts");
  try {
    assert.equal(mod.constrainPaperNotesPercent(44, 1200, 1440), 44);
    assert.equal(mod.constrainPaperNotesPercent(0, 1200, 1440), 30);
    assert.equal(mod.constrainPaperNotesPercent(100, 1200, 1440), 60);
    assert.equal(mod.constrainPaperNotesPercent(0, 800, 1024), 40);
    assert.equal(mod.constrainPaperNotesPercent(100, 800, 1024), 47.5);
    assert.equal(mod.constrainPaperNotesPercent(60, 600, 1440), 44);
    assert.equal(mod.constrainPaperNotesPercent(120, 360, 390), 80);
    assert.equal(mod.constrainPaperNotesPercent(Number.NaN, 1200, 1440), 44);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("public PaperRef URL hashes preserve encoded anchor IDs and ignore unrelated fragments", async () => {
  const { tmp, mod } = await bundle("web/features/paper/reader/PaperAnchorNavigator.ts");
  try {
    const anchorId = "paper-定位 /?&#";
    const hash = mod.paperAnchorHash(anchorId);
    assert.equal(mod.paperAnchorIdFromHash(hash), anchorId);
    assert.equal(mod.paperAnchorIdFromHash("#page=8"), "");
    assert.equal(mod.paperAnchorIdFromHash("#paperref="), "");
    assert.equal(mod.PAPER_READER_NAVIGATE_EVENT, "paper-reader:navigate");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("settings templates tab contains only custom template management", async () => {
  const { tmp, mod } = await bundle("web/features/settings/SettingsModal.tsx");
  try {
    const SettingsModal = mod.default;
    const pair = { lightThemeId: "white", darkThemeId: "black-yellow" };
    const html = renderToStaticMarkup(React.createElement(SettingsModal, {
      open: true,
      initialTab: "templates",
      settings: {},
      theme: "dark-yellow",
      themeManager: {
        savedTheme: BUILTIN_THEMES[0],
        workbench: { ...pair },
        frontend: { ...pair },
        customThemes: [],
        previewTheme: null,
        canSyncServer: true,
        savingSiteThemes: false,
        onPreviewTheme: () => {},
        onCommitThemeSettings: async () => ({ ok: true, syncedServer: false }),
      },
      typographyManager: {
        typography: DEFAULT_SITE_CONFIG.typography,
        saving: false,
        onPreview: () => {},
        onSave: async () => ({ ok: true, syncedServer: false }),
      },
      resolvedCodeTheme: { name: "GitHub Dark" },
      activeSlug: "note",
      activeTitle: "笔记",
      activeMd: "# 正文",
      hasActiveNote: true,
      showLogout: false,
      customTemplates: [{ id: "custom", label: "研究模板", desc: "自定义", md: "## 研究" }],
      onUpdateSettings: () => {},
      onResetSettings: () => {},
      onThemeChange: () => {},
      onCreateTemplate: async () => null,
      onUpdateTemplate: async () => true,
      onDeleteTemplate: async () => true,
      onLogout: () => {},
      onClose: () => {},
    }));
    assert.match(html, /自定义模板（1）/);
    assert.match(html, /研究模板/);
    assert.match(html, /当前文章存为模板/);
    assert.match(html, /新建模板/);
    assert.match(html, /编辑模板/);
    assert.match(html, /删除模板/);
    assert.doesNotMatch(html, /默认新建模板|设为默认|内置模板|data-default-template-select/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
