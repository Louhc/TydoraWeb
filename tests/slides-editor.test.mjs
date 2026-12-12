import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { parseSlideDeck } from "../server/dist/shared.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SLIDES_RAW = '---\ntype: slides\ntheme: auto\naspectRatio: "16:9"\n---';

async function loadWebExtensions() {
  const tmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", "slides-editor-"));
  const outfile = path.join(tmp, "bundle.mjs");
  const modelOutfile = path.join(tmp, "model.mjs");
  await Promise.all([
    build({
      entryPoints: [path.join(ROOT, "web/web-editor.tsx")],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      alias: { "@shared": path.join(ROOT, "shared"), "@": path.join(ROOT, "src") },
      define: { __TYDORA_BUILD_ID__: JSON.stringify("test") },
      logLevel: "silent",
    }),
    build({
      entryPoints: [path.join(ROOT, "src/Editor/extensions/slide-editor-model.ts")],
      outfile: modelOutfile,
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      alias: { "@shared": path.join(ROOT, "shared"), "@": path.join(ROOT, "src") },
      define: { __TYDORA_BUILD_ID__: JSON.stringify("test") },
      logLevel: "silent",
    }),
  ]);
  const [mod, model] = await Promise.all([
    import(pathToFileURL(outfile).href),
    import(pathToFileURL(modelOutfile).href),
  ]);
  return { tmp, buildWebExtensions: mod.buildWebExtensions, model };
}

function paragraph(text) {
  return { type: "paragraph", content: text ? [{ type: "text", text }] : [] };
}

function heading(text) {
  return { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text }] };
}

function horizontalRule(marker = "---") {
  return { type: "horizontalRule", attrs: { marker } };
}

test("slides serialization preserves separators, alternate rules, page metadata and body", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    const pageRaw = 'layout: center\nbackground: "#101827"\nclass: lead\n---';
    editor = new Editor({
      element: null,
      extensions: buildWebExtensions(),
      content: {
        type: "doc",
        content: [
          { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
          heading("One"),
          horizontalRule(),
          { type: "slideFrontmatter", attrs: { raw: pageRaw } },
          heading("Two"),
          horizontalRule("***"),
          paragraph("Ordinary horizontal rule"),
          horizontalRule("___"),
          paragraph("Last"),
        ],
      },
    });
    assert.equal(
      editor.storage.markdown.getMarkdown(),
      `${SLIDES_RAW}\n\n# One\n\n---\n${pageRaw}\n\n# Two\n\n***\n\nOrdinary horizontal rule\n\n___\n\nLast`,
    );
    assert.equal(editor.state.doc.child(3).type.name, "slideFrontmatter");
    assert.equal(editor.state.doc.child(3).attrs.raw, pageRaw);
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("horizontal rule insertion and deletion use standard markdown without changing normal documents", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let slides;
  let normal;
  try {
    slides = new Editor({
      element: null,
      extensions: buildWebExtensions(),
      content: {
        type: "doc",
        content: [
          { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
          paragraph("Before"),
          horizontalRule(),
          paragraph("After"),
        ],
      },
    });
    const initial = slides.storage.markdown.getMarkdown();
    assert.equal(initial, `${SLIDES_RAW}\n\nBefore\n\n---\n\nAfter`);
    let separatorPos = -1;
    slides.state.doc.forEach((node, offset) => {
      if (node.type.name === "horizontalRule") separatorPos = offset;
    });
    assert.ok(separatorPos >= 0);
    slides.view.dispatch(slides.state.tr.setSelection(NodeSelection.create(slides.state.doc, separatorPos)));
    assert.equal(slides.commands.deleteSelection(), true);
    assert.equal(slides.storage.markdown.getMarkdown(), `${SLIDES_RAW}\n\nBefore\n\nAfter`);
    assert.equal(slides.commands.setHorizontalRule(), true);
    assert.equal(slides.state.doc.childCount, 4);
    assert.equal(slides.storage.markdown.getMarkdown(), initial);

    normal = new Editor({
      element: null,
      extensions: buildWebExtensions(),
      content: {
        type: "doc",
        content: [paragraph("Before"), horizontalRule("***"), paragraph("After")],
      },
    });
    assert.equal(normal.storage.markdown.getMarkdown(), "Before\n\n---\n\nAfter");
  } finally {
    slides?.destroy();
    normal?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("slide selection and page-meta transactions isolate pages and support explicit first-page config", async () => {
  const { tmp, buildWebExtensions, model } = await loadWebExtensions();
  let editor;
  try {
    const secondRaw = "layout: center # keep page comment\nbackground: \"#101827\"\ncustom: keep-me\nnested:\n  keep: true\n---";
    editor = new Editor({
      element: null,
      extensions: buildWebExtensions(),
      content: {
        type: "doc",
        content: [
          { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
          heading("One"),
          horizontalRule(),
          { type: "slideFrontmatter", attrs: { raw: secondRaw } },
          heading("Two"),
          horizontalRule(),
          paragraph("Untitled"),
        ],
      },
    });
    const positions = {};
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === "heading") positions[node.textContent] = offset;
      if (node.type.name === "horizontalRule") {
        const boundary = model.getSlidePages(editor.state.doc).find((page) => page.boundaryPos === offset);
        if (boundary) positions[`boundary${boundary.index}`] = offset;
      }
    });
    assert.equal(model.getSlidePages(editor.state.doc).length, 3);
    assert.deepEqual(model.readSlideSelection(editor.state.doc, positions.One + 1), {
      pageIndex: 0,
      pageCount: 3,
      raw: "---",
      defaultLayout: "cover",
      editable: true,
      headingText: "One",
      headingOccurrence: 0,
    });
    assert.equal(model.readSlideSelection(editor.state.doc, positions.Two + 1).pageIndex, 1);
    assert.equal(model.readSlideSelection(editor.state.doc, positions.Two + 1).raw, secondRaw);
    assert.equal(model.readSlideSelection(editor.state.doc, positions.boundary2).pageIndex, 2);
    assert.equal(model.readSlideSelection(editor.state.doc, positions.boundary2).headingText, null);

    assert.equal(model.updateSlidePageMeta(editor, 1, { layout: "cover", background: "#0f172a", className: "lead" }), true);
    const secondPosition = model.getSlidePages(editor.state.doc)[1].frontmatterPos;
    const updatedSecond = editor.state.doc.nodeAt(secondPosition).attrs.raw;
    assert.match(updatedSecond, /^layout: cover # keep page comment/);
    assert.match(updatedSecond, /background: "#0f172a"/);
    assert.match(updatedSecond, /class: lead/);
    assert.match(updatedSecond, /custom: keep-me\nnested:\n  keep: true/);

    assert.equal(model.updateSlidePageMeta(editor, 2, { className: "compact" }), true);
    assert.equal(model.updateSlidePageMeta(editor, 0, { layout: "default", background: "rebeccapurple" }), true);
    const pages = model.getSlidePages(editor.state.doc);
    assert.equal(pages.length, 3);
    assert.notEqual(pages[0].frontmatterPos, null);
    assert.equal(model.readSlideSelection(editor.state.doc, positions.One).pageIndex, 0);
    assert.equal(model.readSlideSelection(editor.state.doc, positions.One).defaultLayout, "cover");
    const markdown = editor.storage.markdown.getMarkdown();
    assert.match(markdown, /---\nlayout: default\nbackground: rebeccapurple\n---\n\n# One/);
    assert.match(markdown, /class: compact\n---\n\nUntitled/);
    assert.deepEqual(parseSlideDeck(markdown).errors.map((error) => error.message), ["不支持的单页字段 custom", "不支持的单页字段 nested"]);
    assert.deepEqual(parseSlideDeck(markdown).slides.map((slide) => slide.layout), ["default", "cover", "default"]);
    assert.equal(parseSlideDeck(markdown).slides[0].background, "rebeccapurple");
    assert.equal(parseSlideDeck(markdown).slides[2].className, "compact");

    const beforeReadOnly = editor.storage.markdown.getMarkdown();
    editor.setEditable(false);
    assert.equal(model.updateSlidePageMeta(editor, 1, { layout: "center" }), false);
    assert.equal(editor.storage.markdown.getMarkdown(), beforeReadOnly);
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Mod+Enter inserts a slide only in slides prose and leaves normal documents and code unchanged", async () => {
  const { tmp, buildWebExtensions, model } = await loadWebExtensions();
  let slides;
  let codeSlides;
  let normal;
  const shortcutExtensions = buildWebExtensions();
  const horizontalRuleExtension = shortcutExtensions.find((extension) => extension.name === "horizontalRule");
  const shortcuts = horizontalRuleExtension.config.addKeyboardShortcuts.call(horizontalRuleExtension);
  try {
    slides = new Editor({
      element: null,
      extensions: buildWebExtensions(),
      content: {
        type: "doc",
        content: [
          { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
          paragraph("Before"),
        ],
      },
    });
    const before = slides.storage.markdown.getMarkdown();
    let cursor = 0;
    slides.state.doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.textContent === "Before") cursor = pos + node.nodeSize - 1;
    });
    slides.commands.setTextSelection(cursor);
    assert.equal(shortcuts["Mod-Enter"]({ editor: slides }), true);
    assert.equal(model.readSlideSelection(slides.state.doc, slides.state.selection.head).pageIndex, 1);
    assert.equal(slides.state.selection.$from.parent.type.name, "paragraph");
    assert.notEqual(slides.storage.markdown.getMarkdown(), before);
    assert.match(slides.storage.markdown.getMarkdown(), /Before\n\n---/);

    codeSlides = new Editor({
      element: null,
      extensions: buildWebExtensions(),
      content: {
        type: "doc",
        content: [
          { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
          { type: "codeBlock", attrs: { language: "text" }, content: [{ type: "text", text: "Before" }] },
        ],
      },
    });
    codeSlides.commands.setTextSelection(codeSlides.state.doc.content.size - 1);
    const beforeCode = codeSlides.storage.markdown.getMarkdown();
    assert.equal(shortcuts["Mod-Enter"]({ editor: codeSlides }), false);
    assert.equal(codeSlides.storage.markdown.getMarkdown(), beforeCode);

    normal = new Editor({
      element: null,
      extensions: buildWebExtensions(),
      content: { type: "doc", content: [paragraph("Normal")] },
    });
    normal.commands.setTextSelection(normal.state.doc.content.size);
    const normalBefore = normal.storage.markdown.getMarkdown();
    assert.equal(shortcuts["Mod-Enter"]({ editor: normal }), false);
    assert.equal(normal.storage.markdown.getMarkdown(), normalBefore);
  } finally {
    slides?.destroy();
    codeSlides?.destroy();
    normal?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});
