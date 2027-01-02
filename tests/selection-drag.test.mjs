import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Editor } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC_FM_RAW = "---\ntitle: Drag Test\n---";

globalThis.KeyboardEvent ??= class KeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};
globalThis.requestAnimationFrame ??= () => 0;

let sharedBundlePromise = null;
let sharedTmp = null;

async function loadModules() {
  if (!sharedBundlePromise) {
    sharedBundlePromise = (async () => {
      sharedTmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", "selection-drag-"));
      const webOut = path.join(sharedTmp, "web-editor.mjs");
      const dragOut = path.join(sharedTmp, "drag.mjs");
      await Promise.all([
        build({
          entryPoints: [path.join(ROOT, "web/web-editor.tsx")],
          outfile: webOut,
          bundle: true,
          format: "esm",
          platform: "node",
          packages: "external",
          alias: { "@shared": path.join(ROOT, "shared"), "@": path.join(ROOT, "src") },
          define: { __TYDORA_BUILD_ID__: JSON.stringify("test") },
          logLevel: "silent",
        }),
        build({
          entryPoints: [path.join(ROOT, "src/Editor/extensions/selection/drag.ts")],
          outfile: dragOut,
          bundle: true,
          format: "esm",
          platform: "node",
          packages: "external",
          alias: { "@shared": path.join(ROOT, "shared"), "@": path.join(ROOT, "src") },
          logLevel: "silent",
        }),
      ]);
      const [webMod, dragMod] = await Promise.all([
        import(pathToFileURL(webOut).href),
        import(pathToFileURL(dragOut).href),
      ]);
      return { buildWebExtensions: webMod.buildWebExtensions, drag: dragMod };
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

function paragraph(text = "") {
  return { type: "paragraph", content: text ? [{ type: "text", text }] : [] };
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

test("inline text drag move keeps selection on moved text, supports single-step undo/redo, and cancels self-drop", async () => {
  const { buildWebExtensions, drag } = await loadModules();
  const editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      paragraph("今天的天气非常漂亮，适合出去散步。"),
      paragraph("明天的天气也会很好。"),
    ],
  });
  try {
    const p1Pos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent.startsWith("今天"));
    const p2Pos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent.startsWith("明天"));
    const p2Node = editor.state.doc.nodeAt(p2Pos);

    // 选中「非常漂亮」（偏移 5..9）
    const from = p1Pos + 1 + 5;
    const to = p1Pos + 1 + 9;
    const targetPos = p2Pos + 1 + p2Node.textContent.length;

    // 拖回原选区内部 → 取消，不产生修改
    assert.equal(drag.executeDragDropTransaction(editor.view, { from, to, mode: "inline" }, from + 2, false), false);
    assert.equal(editor.state.doc.child(0).textContent, "今天的天气非常漂亮，适合出去散步。");

    // 移动到第二段末尾
    assert.equal(drag.executeDragDropTransaction(editor.view, { from, to, mode: "inline" }, targetPos, false), true);
    assert.equal(editor.state.doc.child(0).textContent, "今天的天气，适合出去散步。");
    assert.equal(editor.state.doc.child(1).textContent, "明天的天气也会很好。非常漂亮");

    // 移动后保持选中刚刚移动的内容
    const { selection } = editor.state;
    assert.equal(editor.state.doc.textBetween(selection.from, selection.to), "非常漂亮");

    // 单步撤销完整恢复原文
    assert.equal(editor.commands.undo(), true);
    assert.equal(editor.state.doc.child(0).textContent, "今天的天气非常漂亮，适合出去散步。");
    assert.equal(editor.state.doc.child(1).textContent, "明天的天气也会很好。");

    // 单步重做恢复移动结果
    assert.equal(editor.commands.redo(), true);
    assert.equal(editor.state.doc.child(0).textContent, "今天的天气，适合出去散步。");
    assert.equal(editor.state.doc.child(1).textContent, "明天的天气也会很好。非常漂亮");
  } finally {
    editor.destroy();
  }
});

test("Ctrl/Option copy mode duplicates content without removing original and selects the copy", async () => {
  const { buildWebExtensions, drag } = await loadModules();
  const editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      paragraph("Alpha Beta"),
      paragraph("Gamma "),
    ],
  });
  try {
    const p1Pos = findNodePos(editor.state.doc, (n) => n.textContent === "Alpha Beta");
    const p2Pos = findNodePos(editor.state.doc, (n) => n.textContent === "Gamma ");
    const from = p1Pos + 1;
    const to = p1Pos + 1 + 5; // "Alpha"
    const targetPos = p2Pos + 1 + 6;

    assert.equal(drag.executeDragDropTransaction(editor.view, { from, to, mode: "inline" }, targetPos, true), true);
    assert.equal(editor.state.doc.child(0).textContent, "Alpha Beta");
    assert.equal(editor.state.doc.child(1).textContent, "Gamma Alpha");
    assert.equal(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to), "Alpha");
  } finally {
    editor.destroy();
  }
});

test("dragging preserves inline marks, Ruby node, and inlineMath atom losslessly", async () => {
  const { buildWebExtensions, drag } = await loadModules();
  const editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "前" },
          { type: "text", text: "加粗", marks: [{ type: "bold" }] },
          { type: "ruby", attrs: { rt: "かんじ" }, content: [{ type: "text", text: "漢字" }] },
          { type: "inlineMath", attrs: { latex: "x^2" } },
          { type: "text", text: "后" },
        ],
      },
      paragraph("目标："),
    ],
  });
  try {
    const p1 = editor.state.doc.child(0);
    const p2Pos = p1.nodeSize;
    // 选区覆盖「加粗」+ Ruby + inlineMath
    const from = 1 + 1; // 跳过 "前"
    const to = 1 + p1.content.size - 1; // 排除 "后"
    const targetPos = p2Pos + 1 + 3; // "目标：" 末尾

    assert.equal(drag.executeDragDropTransaction(editor.view, { from, to, mode: "inline" }, targetPos, false), true);
    assert.equal(editor.state.doc.child(0).textContent, "前后");

    const movedP2 = editor.state.doc.child(1);
    const types = [];
    let rubyRt = "";
    let mathLatex = "";
    let hasBold = false;
    movedP2.descendants((node) => {
      types.push(node.type.name);
      if (node.type.name === "ruby") rubyRt = node.attrs.rt;
      if (node.type.name === "inlineMath") mathLatex = node.attrs.latex;
      if (node.isText && node.marks.some((m) => m.type.name === "bold")) hasBold = true;
    });
    assert.equal(hasBold, true);
    assert.equal(rubyRt, "かんじ");
    assert.equal(mathLatex, "x^2");
    assert.ok(types.includes("ruby"));
    assert.ok(types.includes("inlineMath"));
  } finally {
    editor.destroy();
  }
});

test("block mode classification distinguishes full paragraph text from structural block selection and guards frontmatter", async () => {
  const { buildWebExtensions, drag } = await loadModules();
  const editor = createHeadlessEditor(buildWebExtensions, {
    type: "doc",
    content: [
      { type: "frontmatter", attrs: { raw: DOC_FM_RAW } },
      paragraph("First"),
      { type: "blockMath", attrs: { latex: "E = mc^2" } },
      paragraph("Last"),
    ],
  });
  try {
    const doc = editor.state.doc;
    const p1Pos = findNodePos(doc, (n) => n.type.name === "paragraph" && n.textContent === "First");
    const mathPos = findNodePos(doc, (n) => n.type.name === "blockMath");
    const pLastPos = findNodePos(doc, (n) => n.type.name === "paragraph" && n.textContent === "Last");
    const pLastNode = doc.nodeAt(pLastPos);

    // 仅仅选中一段的全部文字（depth === 1）→ 仍判定为 inline
    const fullParagraphTextSel = TextSelection.create(doc, p1Pos + 1, p1Pos + 1 + 5);
    assert.equal(drag.classifySelectionDragMode(doc, fullParagraphTextSel), "inline");

    // NodeSelection 选中块级公式 → 判定为 block
    const mathSel = NodeSelection.create(doc, mathPos);
    assert.equal(drag.classifySelectionDragMode(doc, mathSel), "block");

    // 禁止拖进 frontmatter 之前（pos = 0）
    const mathNode = doc.nodeAt(mathPos);
    assert.equal(
      drag.executeDragDropTransaction(editor.view, { from: mathPos, to: mathPos + mathNode.nodeSize, mode: "block" }, 0, false),
      false,
    );

    // 将块级公式移动到 Last 段落之后，并保持选中该块级公式
    const afterLastPos = pLastPos + pLastNode.nodeSize;
    assert.equal(
      drag.executeDragDropTransaction(editor.view, { from: mathPos, to: mathPos + mathNode.nodeSize, mode: "block" }, afterLastPos, false),
      true,
    );
    assert.equal(editor.state.doc.child(0).type.name, "frontmatter");
    assert.equal(editor.state.doc.child(1).textContent, "First");
    assert.equal(editor.state.doc.child(2).textContent, "Last");
    assert.equal(editor.state.doc.child(3).type.name, "blockMath");
    assert.equal(editor.state.doc.child(3).attrs.latex, "E = mc^2");
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.node.type.name, "blockMath");
  } finally {
    editor.destroy();
  }
});
