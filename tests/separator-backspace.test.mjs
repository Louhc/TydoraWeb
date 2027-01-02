import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Editor } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SLIDES_RAW = '---\ntype: slides\ntheme: auto\naspectRatio: "16:9"\n---';
const DOC_FM_RAW = "---\ntitle: Note\n---";

globalThis.KeyboardEvent ??= class KeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};
globalThis.requestAnimationFrame ??= () => 0;

async function loadWebExtensions() {
  const tmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", "separator-backspace-"));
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

function pressKey(editor, key) {
  const event = new KeyboardEvent("keydown", { key });
  return editor.view.someProp("handleKeyDown", (handler) => handler(editor.view, event));
}

function pressBackspace(editor) {
  return pressKey(editor, "Backspace");
}

function paragraph(text = "") {
  return { type: "paragraph", content: text ? [{ type: "text", text }] : [] };
}

function heading(text, level = 1) {
  return { type: "heading", attrs: { level }, content: [{ type: "text", text }] };
}

function horizontalRule(marker = "---") {
  return { type: "horizontalRule", attrs: { marker } };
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

test("non-empty paragraph below hr uses two-step Backspace: select hr first, delete second and keep caret at paragraph start", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [paragraph("Before"), horizontalRule(), paragraph("After")],
    });
    const afterPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "After");
    const hrPos = findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, afterPos + 1)));

    // 第一次 Backspace：选中分隔线
    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.from, hrPos);
    assert.equal(editor.state.selection.node.type.name, "horizontalRule");
    assert.equal(editor.storage.markdown.getMarkdown(), "Before\n\n---\n\nAfter");

    // 第二次 Backspace：删除分隔线，光标回到 After 行首（不强行合并两段）
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.storage.markdown.getMarkdown(), "Before\n\nAfter");
    assert.ok(editor.state.selection instanceof TextSelection);
    assert.equal(editor.state.selection.$from.parent.textContent, "After");
    assert.equal(editor.state.selection.$from.parentOffset, 0);
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("empty paragraph below hr deletes the empty line and selects hr, then second Backspace deletes hr", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    // 1. 分隔线与正文之间有多余空行：第 1 次删空行并选中 hr，第 2 次删 hr 且光标落到 After 行首
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [paragraph("Before"), horizontalRule(), paragraph(""), paragraph("After")],
    });
    const emptyPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.content.size === 0);
    const hrPos = findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, emptyPos + 1)));

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 3);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.from, hrPos);
    assert.equal(editor.state.selection.node.type.name, "horizontalRule");
    assert.equal(editor.storage.markdown.getMarkdown(), "Before\n\n---\n\nAfter");

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.storage.markdown.getMarkdown(), "Before\n\nAfter");
    assert.equal(editor.state.selection.$from.parent.textContent, "After");
    assert.equal(editor.state.selection.$from.parentOffset, 0);
    editor.destroy();

    // 2. 文档末尾空行紧跟分隔线（TrailingNode 维持的文末行）：第 1 次直接选中 hr，第 2 次删 hr 并把光标留在空行里
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [paragraph("Before"), horizontalRule(), paragraph("")],
    });
    const tailEmptyPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.content.size === 0);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, tailEmptyPos + 1)));

    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "horizontalRule");

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 2);
    assert.equal(editor.state.doc.child(0).textContent, "Before");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(1).content.size, 0);
    assert.equal(editor.state.selection.$from.parent, editor.state.doc.child(1));
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("heading below hr converts to paragraph first instead of selecting hr", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [paragraph("Before"), horizontalRule(), heading("Title", 2)],
    });
    const headingPos = findNodePos(editor.state.doc, (n) => n.type.name === "heading");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, headingPos + 1)));

    // 第一次 Backspace：标题降级为普通段落，分隔线仍在
    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.child(1).type.name, "horizontalRule");
    assert.equal(editor.state.doc.child(2).type.name, "paragraph");
    assert.equal(editor.state.doc.child(2).textContent, "Title");

    // 第二次 Backspace：选中分隔线
    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "horizontalRule");
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("trailing hr immediately after frontmatter deletes cleanly while preserving valid body", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [{ type: "frontmatter", attrs: { raw: DOC_FM_RAW } }, horizontalRule()],
    });
    const hrPos = findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule");
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, hrPos)));

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 2);
    assert.equal(editor.state.doc.child(0).type.name, "frontmatter");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.selection.$from.parent.type.name, "paragraph");
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("slides separator and slideFrontmatter stay structurally consistent under Backspace", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    const pageRaw = 'layout: center\nbackground: "#101827"\n---';
    // 1. 第 2 页带 slideFrontmatter：正文首按 Backspace 先把分页符+隐藏配置作为复合对象整体聚焦，再按一并删除
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
        paragraph("Page 1"),
        horizontalRule(),
        { type: "slideFrontmatter", attrs: { raw: pageRaw } },
        paragraph("Page 2"),
      ],
    });
    const hrPos1 = findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule");
    const sfPos1 = findNodePos(editor.state.doc, (n) => n.type.name === "slideFrontmatter");
    const sfEnd1 = sfPos1 + editor.state.doc.nodeAt(sfPos1).nodeSize;
    const p2Pos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "Page 2");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, p2Pos + 1)));

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.selection.from, hrPos1);
    assert.equal(editor.state.selection.to, sfEnd1);

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.storage.markdown.getMarkdown(), `${SLIDES_RAW}\n\nPage 1\n\nPage 2`);
    assert.equal(editor.state.selection.$from.parent.textContent, "Page 2");
    assert.equal(editor.state.selection.$from.parentOffset, 0);
    editor.destroy();

    // 2. 直接选中带 slideFrontmatter 的分页符 hr 按 Backspace：连同 slideFrontmatter 一起删除，不残留孤立配置
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
        paragraph("Page 1"),
        horizontalRule(),
        { type: "slideFrontmatter", attrs: { raw: pageRaw } },
        paragraph("Page 2"),
      ],
    });
    const hrPos = findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule");
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, hrPos)));

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.storage.markdown.getMarkdown(), `${SLIDES_RAW}\n\nPage 1\n\nPage 2`);
    assert.equal(editor.state.selection.$from.parent.textContent, "Page 2");
    assert.equal(editor.state.selection.$from.parentOffset, 0);
    editor.destroy();

    // 3. Slides 首页隐藏 opening hr + slideFrontmatter 位于受保护前缀：Page 1 段首按 Backspace 不得删除首页设置
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
        horizontalRule(),
        { type: "slideFrontmatter", attrs: { raw: pageRaw } },
        paragraph("Page 1"),
      ],
    });
    const p1Pos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "Page 1");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, p1Pos + 1)));

    assert.equal(pressBackspace(editor), true);
    assert.ok(findNodePos(editor.state.doc, (n) => n.type.name === "slideFrontmatter") >= 0);
    assert.equal(editor.state.selection.from, p1Pos + 1);
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("deleting hr never auto-selects adjacent blockMath or toc", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    // 1. Before + hr + blockMath：删 hr 后落到 Before 末尾，不选中 blockMath
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        paragraph("Before"),
        horizontalRule(),
        { type: "blockMath", attrs: { latex: "E = mc^2" } },
      ],
    });
    const hrPos = findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule");
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, hrPos)));

    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof TextSelection);
    assert.equal(editor.state.selection.$from.parent.textContent, "Before");
    assert.equal(editor.state.selection.$from.parentOffset, "Before".length);
    assert.equal(editor.state.doc.child(1).type.name, "blockMath");
    editor.destroy();

    // 2. blockMath + hr + blockMath：删 hr 后在两者间补空段落并落光标，不选中任一公式块
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        { type: "blockMath", attrs: { latex: "a=1" } },
        horizontalRule(),
        { type: "blockMath", attrs: { latex: "b=2" } },
      ],
    });
    const midHrPos = findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule");
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, midHrPos)));

    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof TextSelection);
    assert.equal(editor.state.doc.child(0).type.name, "blockMath");
    assert.equal(editor.state.doc.child(1).type.name, "paragraph");
    assert.equal(editor.state.doc.child(2).type.name, "blockMath");
    assert.equal(editor.state.selection.$from.parent, editor.state.doc.child(1));
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("blockMath and toc share the same two-step Backspace protection as hr", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    // 1. blockMath 下方有多余空行：第 1 次删空行并选中 blockMath，第 2 次删 blockMath 并落到 After 行首
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        paragraph("Top"),
        { type: "blockMath", attrs: { latex: "x^2" } },
        paragraph(""),
        paragraph("After"),
      ],
    });
    const emptyPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.content.size === 0);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, emptyPos + 1)));

    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "blockMath");
    assert.equal(editor.state.doc.childCount, 3);

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 2);
    assert.equal(editor.state.selection.$from.parent.textContent, "After");
    assert.equal(editor.state.selection.$from.parentOffset, 0);
    editor.destroy();

    // 2. toc 下方非空段行首：第 1 次选中 toc，第 2 次删 toc
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [{ type: "toc" }, paragraph("Body")],
    });
    const bodyPos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "Body");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, bodyPos + 1)));

    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "toc");

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.childCount, 1);
    assert.equal(editor.state.doc.child(0).textContent, "Body");
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("ruby and inlineMath support two-step Backspace and leading ruby treats offset 0 as paragraph start", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    // 1. 分隔线下方段落以 ruby 开头，光标落在 ruby 内部偏移 0 仍触发上方分隔线选中
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        paragraph("Before"),
        horizontalRule(),
        {
          type: "paragraph",
          content: [
            { type: "ruby", attrs: { rt: "かんじ" }, content: [{ type: "text", text: "漢字" }] },
            { type: "text", text: "tail" },
          ],
        },
      ],
    });
    const rubyPos = findNodePos(editor.state.doc, (n) => n.type.name === "ruby");
    // rubyPos + 1 是 ruby 内部偏移 0
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, rubyPos + 1)));

    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "horizontalRule");
    editor.destroy();

    // 2. ruby 右侧按 Backspace：第 1 次整块选中 ruby，第 2 次整块删除
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "a" },
            { type: "ruby", attrs: { rt: "かんじ" }, content: [{ type: "text", text: "漢字" }] },
            { type: "text", text: "b" },
          ],
        },
      ],
    });
    const rPos = findNodePos(editor.state.doc, (n) => n.type.name === "ruby");
    const rNode = editor.state.doc.nodeAt(rPos);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, rPos + rNode.nodeSize)));

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.selection.from, rPos);
    assert.equal(editor.state.selection.to, rPos + rNode.nodeSize);

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.textContent, "ab");
    editor.destroy();

    // 3. inlineMath 右侧按 Backspace：第 1 次 NodeSelection 选中 inlineMath，第 2 次删除
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "a" },
            { type: "inlineMath", attrs: { latex: "x+1" } },
            { type: "text", text: "b" },
          ],
        },
      ],
    });
    const mPos = findNodePos(editor.state.doc, (n) => n.type.name === "inlineMath");
    const mNode = editor.state.doc.nodeAt(mPos);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, mPos + mNode.nodeSize)));

    assert.equal(pressBackspace(editor), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "inlineMath");

    assert.equal(pressBackspace(editor), true);
    assert.equal(editor.state.doc.textContent, "ab");
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("ArrowDown/ArrowUp smoothly navigates between adjacent hr and blockMath without GapCursor trap", async () => {
  const { tmp, buildWebExtensions } = await loadWebExtensions();
  let editor;
  try {
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        { type: "frontmatter", attrs: { raw: DOC_FM_RAW } },
        horizontalRule(),
        { type: "blockMath", attrs: { latex: "y=x" } },
        paragraph("End"),
      ],
    });
    const hrPos = findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule");
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, hrPos)));

    // 选中 hr 按 ArrowUp 遇到 frontmatter：保持不动，不越界
    assert.equal(pressKey(editor, "ArrowUp"), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "horizontalRule");

    // 选中 hr 按 ArrowDown 遇到 blockMath：直接切换到选中 blockMath
    assert.equal(pressKey(editor, "ArrowDown"), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "blockMath");

    // 选中 blockMath 按 ArrowUp 遇到 hr：切换回选中 hr
    assert.equal(pressKey(editor, "ArrowUp"), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "horizontalRule");
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});
