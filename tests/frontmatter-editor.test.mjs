import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Editor } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Blockquote from "@tiptap/extension-blockquote";
import Text from "@tiptap/extension-text";
import { EditorState } from "@tiptap/pm/state";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RAW = "---\ntitle: Original\n---";

globalThis.KeyboardEvent ??= class KeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};
globalThis.requestAnimationFrame ??= () => 0;

async function bundleModule(entry, prefix) {
  const tmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", prefix));
  const outfile = path.join(tmp, "bundle.mjs");
  await build({
    entryPoints: [path.join(ROOT, entry)],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    alias: { "@shared": path.join(ROOT, "shared"), "@": path.join(ROOT, "src") },
    define: { __TYDORA_BUILD_ID__: JSON.stringify("test") },
    logLevel: "silent",
  });
  return { tmp, mod: await import(pathToFileURL(outfile).href) };
}

async function loadFrontmatter() {
  const { tmp, mod } = await bundleModule("src/Editor/extensions/frontmatter.ts", "frontmatter-editor-");
  return { tmp, Frontmatter: mod.Frontmatter };
}

function bodyParagraph(text = "Body") {
  return { type: "paragraph", content: text ? [{ type: "text", text }] : [] };
}

function createEditor(Frontmatter, body = [bodyParagraph()], hooks = {}) {
  const editor = new Editor({
    element: null,
    extensions: [
      Document.extend({ content: "frontmatter? block+" }),
      Paragraph,
      Blockquote,
      Text,
      Frontmatter,
    ],
    content: {
      type: "doc",
      content: [{ type: "frontmatter", attrs: { raw: RAW } }, ...body],
    },
    ...hooks,
  });
  editor.view.updateState(EditorState.create({
    doc: editor.state.doc,
    schema: editor.schema,
    selection: editor.state.selection,
    plugins: editor.extensionManager.plugins,
  }));
  editor.editorView = {
    get state() { return editor.editorState; },
    isDestroyed: false,
    updateState(state) { editor.editorState = state; },
    dispatch(transaction) { editor.dispatchTransaction(transaction); },
    someProp(name, callback) {
      for (const plugin of editor.extensionManager.plugins) {
        const value = plugin.props[name];
        if (value && callback(value)) return true;
      }
      return false;
    },
    destroy() {},
  };
  return editor;
}

function pressKey(editor, key, init = {}) {
  const event = new KeyboardEvent("keydown", { key, ...init });
  return editor.view.someProp("handleKeyDown", (handler) => handler(editor.view, event));
}

test("frontmatter schema is top-only and silent updates preserve selection without update events", async () => {
  const { tmp, Frontmatter } = await loadFrontmatter();
  const editor = createEditor(Frontmatter, undefined, {
    onUpdate: () => { updates++; },
    onTransaction: ({ transaction }) => { lastTransaction = transaction; },
  });
  let updates = 0;
  let lastTransaction = null;
  try {
    assert.equal(editor.schema.nodes.doc.spec.content, "frontmatter? block+");
    assert.equal(editor.schema.nodes.frontmatter.spec.group, undefined);
    assert.equal(editor.schema.nodes.frontmatter.spec.selectable, false);
    assert.equal(editor.schema.nodes.frontmatter.spec.isolating, true);
    assert.throws(() => editor.schema.node("doc", null, [
      editor.schema.node("paragraph"),
      editor.schema.node("frontmatter", { raw: RAW }),
    ]).check());

    editor.commands.setTextSelection(3);
    const selectionBefore = editor.state.selection;
    const nextRaw = "---\ntitle: Updated\n---";
    assert.equal(editor.commands.updateFrontmatterSilently(nextRaw), true);
    assert.equal(editor.state.doc.firstChild.attrs.raw, nextRaw);
    assert.equal(editor.state.doc.child(1).textContent, "Body");
    assert.equal(editor.state.selection.from, selectionBefore.from);
    assert.equal(editor.state.selection.to, selectionBefore.to);
    assert.equal(updates, 0);
    assert.equal(lastTransaction.getMeta("addToHistory"), false);
    assert.equal(lastTransaction.getMeta("frontmatterSilent"), true);
    assert.equal(lastTransaction.getMeta("preventUpdate"), true);
    assert.equal(editor.commands.updateFrontmatterSilently(nextRaw), false);
  } finally {
    editor.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("body select-all and backspace cannot remove frontmatter, including nested body starts", async () => {
  const { tmp, Frontmatter } = await loadFrontmatter();
  const editor = createEditor(Frontmatter, [
    {
      type: "blockquote",
      content: [bodyParagraph("Nested")],
    },
    bodyParagraph("Second"),
  ]);
  try {
    let nestedTextStart = -1;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.textContent === "Nested") nestedTextStart = pos + 1;
    });
    assert.ok(nestedTextStart > 0);
    editor.commands.setTextSelection(nestedTextStart);
    assert.equal(pressKey(editor, "Backspace"), true);
    assert.equal(editor.state.doc.firstChild.attrs.raw, RAW);
    assert.equal(editor.state.doc.child(1).textContent, "Nested");

    assert.equal(pressKey(editor, "a", { ctrlKey: true }), true);
    assert.ok(editor.state.selection.from >= editor.state.doc.firstChild.nodeSize);
    assert.ok(editor.state.selection.to <= editor.state.doc.content.size);
    assert.equal(editor.state.doc.textBetween(
      editor.state.selection.from,
      editor.state.selection.to,
      "\n",
    ), "Nested\nSecond");
    editor.commands.deleteSelection();
    assert.equal(editor.state.doc.firstChild.type.name, "frontmatter");
    assert.equal(editor.state.doc.firstChild.attrs.raw, RAW);

    const transaction = editor.state.tr
      .delete(0, editor.state.doc.content.size);
    editor.view.dispatch(transaction);
    assert.equal(editor.state.doc.firstChild.type.name, "frontmatter");
  } finally {
    editor.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("only explicitly marked external document replacement may remove frontmatter", async () => {
  const { tmp, Frontmatter } = await loadFrontmatter();
  const editor = createEditor(Frontmatter);
  try {
    const nextDoc = {
      type: "doc",
      content: [bodyParagraph("External")],
    };
    editor.chain()
      .command(({ tr }) => {
        tr.setMeta("frontmatterExternalSetContent", true);
        return true;
      })
      .setContent(nextDoc, { emitUpdate: false })
      .run();
    assert.equal(editor.state.doc.firstChild.type.name, "paragraph");
    assert.equal(editor.state.doc.textContent, "External");
  } finally {
    editor.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});


test("full web extensions keep implicit empty frontmatter body serialization stable", async () => {
  const { tmp, mod } = await bundleModule("web/web-editor.tsx", "frontmatter-web-editor-");
  let editor;
  try {
    const source = "---\ntags: []\n---";
    editor = new Editor({
      element: null,
      extensions: mod.buildWebExtensions(),
      content: {
        type: "doc",
        content: [
          { type: "frontmatter", attrs: { raw: "---\ntags: []\n---" } },
          bodyParagraph(""),
        ],
      },
    });
    assert.equal(editor.state.doc.firstChild.type.name, "frontmatter");
    assert.equal(editor.state.doc.childCount, 2);
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(1).content.size, 0);
    assert.equal(editor.storage.markdown.getMarkdown(), source);

    const bodyNode = editor.state.doc.child(1);
    const nextRaw = "---\ntags: [paper]\n---";
    assert.equal(editor.commands.updateFrontmatterSilently(nextRaw), true);
    assert.equal(editor.state.doc.child(1), bodyNode);
    assert.equal(editor.storage.markdown.getMarkdown(), nextRaw);
    assert.equal(editor.storage.markdown.getMarkdown(), nextRaw);
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("backspace deletes an empty paragraph immediately after frontmatter when another block follows", async () => {
  const { tmp, Frontmatter } = await loadFrontmatter();
  const editorWithNext = createEditor(Frontmatter, [
    bodyParagraph(""),
    bodyParagraph("Next"),
  ]);
  const editorOnlyEmpty = createEditor(Frontmatter, [
    bodyParagraph(""),
  ]);
  const editorNonEmpty = createEditor(Frontmatter, [
    bodyParagraph("Keep"),
    bodyParagraph("Next"),
  ]);
  try {
    // 1. frontmatter + empty paragraph + paragraph -> deletes empty paragraph, cursor moves to "Next"
    const emptyPos = editorWithNext.state.doc.firstChild.nodeSize + 1;
    editorWithNext.commands.setTextSelection(emptyPos);
    assert.equal(pressKey(editorWithNext, "Backspace"), true);
    assert.equal(editorWithNext.state.doc.firstChild.type.name, "frontmatter");
    assert.equal(editorWithNext.state.doc.childCount, 2);
    assert.equal(editorWithNext.state.doc.child(1).textContent, "Next");
    assert.equal(editorWithNext.state.selection.from, editorWithNext.state.doc.firstChild.nodeSize + 1);

    // 2. frontmatter + single empty paragraph -> keeps empty paragraph & frontmatter
    const onlyEmptyPos = editorOnlyEmpty.state.doc.firstChild.nodeSize + 1;
    editorOnlyEmpty.commands.setTextSelection(onlyEmptyPos);
    assert.equal(pressKey(editorOnlyEmpty, "Backspace"), true);
    assert.equal(editorOnlyEmpty.state.doc.firstChild.type.name, "frontmatter");
    assert.equal(editorOnlyEmpty.state.doc.childCount, 2);
    assert.equal(editorOnlyEmpty.state.doc.child(1).type.name, "paragraph");

    // 3. frontmatter + non-empty paragraph + paragraph -> protects frontmatter and does not delete paragraph
    const nonEmptyPos = editorNonEmpty.state.doc.firstChild.nodeSize + 1;
    editorNonEmpty.commands.setTextSelection(nonEmptyPos);
    assert.equal(pressKey(editorNonEmpty, "Backspace"), true);
    assert.equal(editorNonEmpty.state.doc.firstChild.type.name, "frontmatter");
    assert.equal(editorNonEmpty.state.doc.childCount, 3);
    assert.equal(editorNonEmpty.state.doc.child(1).textContent, "Keep");
  } finally {
    editorWithNext.destroy();
    editorOnlyEmpty.destroy();
    editorNonEmpty.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("backspace deletes an empty paragraph between frontmatter and a table", async () => {
  const { tmp, mod } = await bundleModule("web/web-editor.tsx", "frontmatter-table-backspace-");
  let editor;
  try {
    editor = new Editor({
      element: null,
      extensions: mod.buildWebExtensions(),
      content: {
        type: "doc",
        content: [
          { type: "frontmatter", attrs: { raw: RAW } },
          bodyParagraph(""),
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  { type: "tableHeader", content: [bodyParagraph("A")] },
                  { type: "tableHeader", content: [bodyParagraph("B")] },
                ],
              },
              {
                type: "tableRow",
                content: [
                  { type: "tableCell", content: [bodyParagraph("1")] },
                  { type: "tableCell", content: [bodyParagraph("2")] },
                ],
              },
            ],
          },
        ],
      },
    });
    editor.view.updateState(EditorState.create({
      doc: editor.state.doc,
      schema: editor.schema,
      selection: editor.state.selection,
      plugins: editor.extensionManager.plugins,
    }));
    editor.editorView = {
      get state() { return editor.editorState; },
      isDestroyed: false,
      updateState(state) { editor.editorState = state; },
      dispatch(transaction) { editor.dispatchTransaction(transaction); },
      someProp(name, callback) {
        for (const plugin of editor.extensionManager.plugins) {
          const value = plugin.props[name];
          if (value && callback(value)) return true;
        }
        return false;
      },
      destroy() {},
    };

    const emptyPos = editor.state.doc.firstChild.nodeSize + 1;
    editor.commands.setTextSelection(emptyPos);
    assert.equal(pressKey(editor, "Backspace"), true);
    assert.equal(editor.state.doc.firstChild.type.name, "frontmatter");
    assert.equal(editor.state.doc.child(1).type.name, "table");
    assert.equal(editor.state.selection.$from.parent.textContent, "A");
    assert.equal(editor.state.selection.$from.parentOffset, 0);
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("ArrowUp and ArrowLeft at start are blocked on the first body block right below frontmatter", async () => {
  const { tmp, Frontmatter } = await loadFrontmatter();
  const editor = createEditor(Frontmatter, [bodyParagraph("文章"), bodyParagraph("第二段")]);
  try {
    const firstBodyStart = editor.state.doc.firstChild.nodeSize + 1;
    editor.commands.setTextSelection(firstBodyStart);
    assert.equal(pressKey(editor, "ArrowUp"), true);
    assert.equal(pressKey(editor, "ArrowLeft"), true);
    assert.equal(editor.state.selection.from, firstBodyStart);

    // Offset > 0 in first block still allows ArrowLeft
    editor.commands.setTextSelection(firstBodyStart + 1);
    assert.equal(pressKey(editor, "ArrowLeft"), false);

    const secondBodyStart = editor.state.doc.firstChild.nodeSize + editor.state.doc.child(1).nodeSize + 1;
    editor.commands.setTextSelection(secondBodyStart);
    assert.equal(pressKey(editor, "ArrowUp"), false);
    assert.equal(pressKey(editor, "ArrowLeft"), false);
  } finally {
    editor.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});
