import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Editor } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC_FM_RAW = "---\ntitle: Note\n---";

globalThis.KeyboardEvent ??= class KeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};
globalThis.requestAnimationFrame ??= () => 0;

let sharedBundlePromise = null;
let sharedTmp = null;

async function getBuildWebExtensions() {
  if (!sharedBundlePromise) {
    sharedBundlePromise = (async () => {
      sharedTmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", "block-start-backspace-"));
      const outfile = path.join(sharedTmp, "bundle.mjs");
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
      return mod.buildWebExtensions;
    })();
  }
  return sharedBundlePromise;
}

test.after(async () => {
  if (sharedTmp) await rm(sharedTmp, { recursive: true, force: true });
});

function createHeadlessEditor(buildWebExtensions, content) {
  const editor = new Editor({
    element: null,
    extensions: buildWebExtensions(),
    content,
  });
  const plugins = editor.extensionManager.plugins;
  editor.view.updateState(EditorState.create({
    doc: editor.state.doc,
    schema: editor.schema,
    selection: editor.state.selection,
    plugins,
  }));
  editor.editorView = {
    get state() { return editor.editorState; },
    editable: true,
    isDestroyed: false,
    endOfTextblock() { return true; },
    updateState(state) { editor.editorState = state; },
    dispatch(transaction) { editor.dispatchTransaction(transaction); },
    someProp(name, callback) {
      for (const plugin of plugins) {
        const value = plugin.props[name];
        if (value && callback(value)) return true;
      }
      return false;
    },
    destroy() {},
  };
  return editor;
}

function pressBackspace(editor) {
  const event = new KeyboardEvent("keydown", { key: "Backspace" });
  return editor.view.someProp("handleKeyDown", (handler) => handler(editor.view, event));
}

function findNodePos(doc, predicate) {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (predicate(node, pos)) {
      found = pos;
      return false;
    }
    return true;
  });
  return found;
}

function paragraph(text = "") {
  return { type: "paragraph", content: text ? [{ type: "text", text }] : [] };
}

function heading(text, level = 1) {
  return { type: "heading", attrs: { level }, content: [{ type: "text", text }] };
}

function codeBlock(text = "") {
  return { type: "codeBlock", content: text ? [{ type: "text", text }] : [] };
}

test("first body block after hidden frontmatter still downgrades heading, lifts list/blockquote, and guards frontmatter", async () => {
  const buildWebExtensions = await getBuildWebExtensions();

  // 1. 正文首行是标题：先降级为普通段落，再按一次静默保护 frontmatter
  let editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [{ type: "frontmatter", attrs: { raw: DOC_FM_RAW } }, heading("Title", 1)],
  });
  try {
    const hPos = findNodePos(editor.state.doc, (n) => n.type.name === "heading");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, hPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "frontmatter");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(1).textContent, "Title");

    // 已经是正文首行普通段落：再次 Backspace 静默阻止，不删除 frontmatter
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "frontmatter");
    assert.equal(editor.state.doc.child(1).textContent, "Title");
  } finally {
    editor.destroy();
  }

  // 2. 正文首行是列表项：退出列表转为普通段落
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      { type: "frontmatter", attrs: { raw: DOC_FM_RAW } },
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph("First item")] }] },
    ],
  });
  try {
    const pPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "frontmatter");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(1).textContent, "First item");
  } finally {
    editor.destroy();
  }

  // 3. 正文首行是引用块：解除引用包裹
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      { type: "frontmatter", attrs: { raw: DOC_FM_RAW } },
      { type: "blockquote", content: [paragraph("Quoted")] },
    ],
  });
  try {
    const pPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "frontmatter");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(1).textContent, "Quoted");
  } finally {
    editor.destroy();
  }

  // 4. 正文首行是多余空段落且后有正文：删空段并落到下一段开头
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      { type: "frontmatter", attrs: { raw: DOC_FM_RAW } },
      paragraph(""),
      paragraph("Next line"),
    ],
  });
  try {
    const emptyPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.content.size === 0);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, emptyPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 2);
    assert.equal(editor.state.doc.child(0).type.name, "frontmatter");
    assert.equal(editor.state.doc.child(1).textContent, "Next line");
  } finally {
    editor.destroy();
  }
});

test("Plan A: list items and task items lift to paragraph first instead of merging into previous item", async () => {
  const buildWebExtensions = await getBuildWebExtensions();

  // 1. 顶层列表第 2 项行首按 Backspace：先退为独立普通段落，不并入第 1 项
  let editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: [
          { type: "listItem", content: [paragraph("One")] },
          { type: "listItem", content: [paragraph("Two")] },
        ],
      },
    ],
  });
  try {
    const twoPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "Two");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, twoPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "bulletList");
    assert.equal(editor.state.doc.child(0).textContent, "One");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(1).textContent, "Two");
  } finally {
    editor.destroy();
  }

  // 2. 嵌套列表项行首按 Backspace：先减少一级缩进
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              paragraph("Parent"),
              { type: "bulletList", content: [{ type: "listItem", content: [paragraph("Child")] }] },
            ],
          },
        ],
      },
    ],
  });
  try {
    const childPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "Child");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, childPos + 1)));
    assert.equal(pressBackspace(editor), true);
    // 退为顶层第 2 项
    assert.equal(editor.state.doc.child(0).type.name, "bulletList");
    assert.equal(editor.state.doc.child(0).childCount, 2);
    assert.equal(editor.state.doc.child(0).child(1).textContent, "Child");
  } finally {
    editor.destroy();
  }

  // 3. 任务列表项行首按 Backspace：退出任务列表转为普通段落
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: false }, content: [paragraph("Todo 1")] },
          { type: "taskItem", attrs: { checked: true }, content: [paragraph("Todo 2")] },
        ],
      },
    ],
  });
  try {
    const todo2Pos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "Todo 2");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, todo2Pos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "taskList");
    assert.equal(editor.state.doc.child(0).textContent, "Todo 1");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(1).textContent, "Todo 2");
  } finally {
    editor.destroy();
  }
});

test("Plan A: codeBlock and table protect non-empty following paragraphs and cell starts", async () => {
  const buildWebExtensions = await getBuildWebExtensions();

  // 1. 非空代码块首行行首：静默阻止，不破坏代码块
  let editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [codeBlock("const x = 1;")],
  });
  try {
    const cbPos = findNodePos(editor.state.doc, (n) => n.type.name === "codeBlock");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cbPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "codeBlock");
    assert.equal(editor.state.doc.child(0).textContent, "const x = 1;");
  } finally {
    editor.destroy();
  }

  // 2. 空代码块行首：转为普通段落
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [codeBlock("")],
  });
  try {
    const cbPos = findNodePos(editor.state.doc, (n) => n.type.name === "codeBlock");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, cbPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "paragraph");
  } finally {
    editor.destroy();
  }

  // 3. 代码块下方非空段落行首：静默阻止，不把正文吸进代码块
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [codeBlock("let a = 1;"), paragraph("Prose below")],
  });
  try {
    const pPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 2);
    assert.equal(editor.state.doc.child(0).type.name, "codeBlock");
    assert.equal(editor.state.doc.child(0).textContent, "let a = 1;");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(1).textContent, "Prose below");
  } finally {
    editor.destroy();
  }

  // 4. 代码块下方空段落行首：删除空段，光标落到代码块末尾
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [codeBlock("let a = 1;"), paragraph(""), paragraph("Following")],
  });
  try {
    const pPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.content.size === 0);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 2);
    assert.equal(editor.state.doc.child(0).type.name, "codeBlock");
    assert.equal(editor.state.doc.child(1).textContent, "Following");
    assert.equal(editor.state.selection.$from.parent.type.name, "codeBlock");
    assert.equal(editor.state.selection.$from.parentOffset, "let a = 1;".length);
  } finally {
    editor.destroy();
  }

  // 5. 表格下方非空段落 & 单元格首行保护
  editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [paragraph("H1")] },
              { type: "tableHeader", content: [paragraph("H2")] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [paragraph("C1")] },
              { type: "tableCell", content: [paragraph("C2")] },
            ],
          },
        ],
      },
      paragraph("After table"),
    ],
  });
  try {
    // 表格下方非空段落行首：不吸进表格
    const afterPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "After table");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, afterPos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 2);
    assert.equal(editor.state.doc.child(1).textContent, "After table");

    // 表格单元格首行行首：不跨格删除
    const c2Pos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "C2");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, c2Pos + 1)));
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(0).type.name, "table");
    assert.equal(editor.state.selection.$from.parent.textContent, "C2");
  } finally {
    editor.destroy();
  }
});
