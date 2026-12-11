import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SLIDES_RAW = '---\ntype: slides\ntheme: auto\naspectRatio: "16:9"\n---';

async function loadWebExtensions() {
  const tmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", "slides-editor-"));
  const outfile = path.join(tmp, "bundle.mjs");
  await build({
    entryPoints: [path.join(ROOT, "web/web-editor.tsx")],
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
  return { tmp, buildWebExtensions: mod.buildWebExtensions };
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
