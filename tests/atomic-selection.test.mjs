import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { Editor } from "@tiptap/core";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

globalThis.KeyboardEvent ??= class KeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};
globalThis.Element ??= class Element {};
globalThis.requestAnimationFrame ??= () => 0;

async function loadTestBundle() {
  const tmp = await mkdtemp(path.join(ROOT, "node_modules", ".cache", "atomic-selection-"));
  const outfile = path.join(tmp, "bundle.mjs");
  await build({
    stdin: {
      contents: `
        export { buildWebExtensions } from "./web/web-editor.tsx";
        export {
          AtomicRangeSelection,
          atomicRangeSelectionDecorations,
          createAtomicRangeOrTextSelection,
          snapSelectionAroundRuby,
          resolveAtomicShiftArrowSelection,
        } from "./src/Editor/extensions/atomic-navigation.ts";
        export { createPointerSelectionHandler } from "./src/Editor/extensions/selection/pointer.ts";
      `,
      resolveDir: ROOT,
      loader: "ts",
    },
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
  return { tmp, ...mod };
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

function pressKey(editor, key, opts = {}) {
  const event = new KeyboardEvent("keydown", { key, ...opts });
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

test("range selection decorates hr, blockMath, inlineMath, and toc with .pm-range-selected", async () => {
  const { tmp, buildWebExtensions, atomicRangeSelectionDecorations, createAtomicRangeOrTextSelection } =
    await loadTestBundle();
  let editor;
  try {
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "A " },
            { type: "inlineMath", attrs: { latex: "x^2" } },
            { type: "text", text: " B" },
          ],
        },
        { type: "horizontalRule", attrs: { marker: "---" } },
        { type: "blockMath", attrs: { latex: "E = mc^2", multiline: false } },
        { type: "toc" },
        { type: "paragraph", content: [{ type: "text", text: "End" }] },
      ],
    });

    const doc = editor.state.doc;
    const inlineMathPos = findNodePos(doc, (n) => n.type.name === "inlineMath");
    const hrPos = findNodePos(doc, (n) => n.type.name === "horizontalRule");
    const blockMathPos = findNodePos(doc, (n) => n.type.name === "blockMath");
    const tocPos = findNodePos(doc, (n) => n.type.name === "toc");

    // 1. 折叠光标：无装饰
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, 1)));
    assert.equal(atomicRangeSelectionDecorations(editor.state), null);

    // 2. NodeSelection：无 .pm-range-selected（交给原生 .ProseMirror-selectednode）
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(doc, hrPos)));
    assert.equal(atomicRangeSelectionDecorations(editor.state), null);

    // 3. 跨整篇文档的 TextSelection：四个原子节点均获装饰
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, 1, doc.content.size - 1)));
    const decos = atomicRangeSelectionDecorations(editor.state);
    assert.ok(decos, "expected DecorationSet for range selection");
    const found = decos.find();
    const ranges = found
      .map((d) => [d.from, d.to, d.type.attrs?.class])
      .sort((a, b) => a[0] - b[0]);
    assert.deepEqual(ranges, [
      [inlineMathPos, inlineMathPos + 1, "pm-range-selected"],
      [hrPos, hrPos + 1, "pm-range-selected"],
      [blockMathPos, blockMathPos + 1, "pm-range-selected"],
      [tocPos, tocPos + 1, "pm-range-selected"],
    ]);

    // 4. AtomicRangeSelection 覆盖文本 + inlineMath + hr：inlineMath 只挂 .pm-range-selected，不叠加 .pm-range-text-selected
    editor.view.dispatch(
      editor.state.tr.setSelection(createAtomicRangeOrTextSelection(doc, 1, hrPos + 1)),
    );
    const atomicDecos = atomicRangeSelectionDecorations(editor.state).find();
    const overlappingInlineMath = atomicDecos.filter(
      (d) => d.from <= inlineMathPos && d.to >= inlineMathPos + 1,
    );
    assert.deepEqual(
      overlappingInlineMath.map((d) => [d.from, d.to, d.type.attrs?.class]),
      [[inlineMathPos, inlineMathPos + 1, "pm-range-selected"]],
    );
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("non-empty TextSelection inside ruby snaps outward to whole ruby boundary preserving direction", async () => {
  const { tmp, buildWebExtensions } = await loadTestBundle();
  let editor;
  try {
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "前" },
            { type: "ruby", attrs: { rt: "かんじ" }, content: [{ type: "text", text: "漢字" }] },
            { type: "text", text: "後" },
          ],
        },
      ],
    });

    const doc = editor.state.doc;
    const rubyPos = findNodePos(doc, (n) => n.type.name === "ruby");
    const rubyNode = doc.nodeAt(rubyPos);
    const rubyEnd = rubyPos + rubyNode.nodeSize;

    // 1. 正向拖选：起点在 ruby 前，终点落在 ruby 内部（"漢" 与 "字" 之间）
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, 1, rubyPos + 2)));
    assert.equal(editor.state.selection.anchor, 1);
    assert.equal(editor.state.selection.head, rubyEnd);

    // 2. 反向拖选：起点在 ruby 后，终点落在 ruby 内部
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, rubyEnd + 1, rubyPos + 2)));
    assert.equal(editor.state.selection.anchor, rubyEnd + 1);
    assert.equal(editor.state.selection.head, rubyPos);

    // 3. 起点与终点均在同一 ruby 内部：整块选中
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, rubyPos + 1, rubyPos + 2)));
    assert.equal(editor.state.selection.anchor, rubyPos);
    assert.equal(editor.state.selection.head, rubyEnd);
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Shift+Arrow extends and retreats one block at a time across consecutive blockMath nodes", async () => {
  const { tmp, buildWebExtensions, AtomicRangeSelection, atomicRangeSelectionDecorations } = await loadTestBundle();
  let editor;
  try {
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
        { type: "blockMath", attrs: { latex: "a = 1", multiline: false } },
        { type: "blockMath", attrs: { latex: "b = 2", multiline: false } },
        { type: "blockMath", attrs: { latex: "c = 3", multiline: false } },
        { type: "paragraph", content: [{ type: "text", text: "World" }] },
      ],
    });

    const doc = editor.state.doc;
    const m1 = findNodePos(doc, (n) => n.type.name === "blockMath" && n.attrs.latex === "a = 1");
    const m2 = findNodePos(doc, (n) => n.type.name === "blockMath" && n.attrs.latex === "b = 2");
    const m3 = findNodePos(doc, (n) => n.type.name === "blockMath" && n.attrs.latex === "c = 3");
    const worldPos = findNodePos(doc, (n) => n.type.name === "paragraph" && n.textContent === "World");

    // 1. 从 "Hello" 末尾开始，按 Shift+ArrowDown 逐个选中公式 1 -> 公式 1+2 -> 公式 1+2+3 -> 进入 "World"
    const helloEnd = m1 - 1;
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, helloEnd)));

    assert.equal(pressKey(editor, "ArrowDown", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof AtomicRangeSelection);
    assert.equal(editor.state.selection.anchor, helloEnd);
    assert.equal(editor.state.selection.head, m1 + 1);
    // 只装饰了公式 1，不牵连公式 2、3
    let decoRanges = atomicRangeSelectionDecorations(editor.state)
      .find()
      .map((d) => [d.from, d.to, d.type.attrs?.class]);
    assert.deepEqual(decoRanges, [[m1, m1 + 1, "pm-range-selected"]]);

    assert.equal(pressKey(editor, "ArrowDown", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof AtomicRangeSelection);
    assert.equal(editor.state.selection.head, m2 + 1);
    decoRanges = atomicRangeSelectionDecorations(editor.state)
      .find()
      .map((d) => [d.from, d.to, d.type.attrs?.class]);
    assert.deepEqual(decoRanges, [
      [m1, m1 + 1, "pm-range-selected"],
      [m2, m2 + 1, "pm-range-selected"],
    ]);

    assert.equal(pressKey(editor, "ArrowDown", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof AtomicRangeSelection);
    assert.equal(editor.state.selection.head, m3 + 1);

    assert.equal(pressKey(editor, "ArrowDown", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof TextSelection);
    assert.equal(editor.state.selection.head, worldPos + 1);

    // 2. 反向 Shift+ArrowUp（规范第 5.2 节 4 步对称往返）：B -> F3后 -> F2后 -> F1后 -> A
    assert.equal(pressKey(editor, "ArrowUp", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof AtomicRangeSelection);
    assert.equal(editor.state.selection.head, m3 + 1);

    assert.equal(pressKey(editor, "ArrowUp", { shiftKey: true }), true);
    assert.equal(editor.state.selection.head, m3);

    assert.equal(pressKey(editor, "ArrowUp", { shiftKey: true }), true);
    assert.equal(editor.state.selection.head, m2);

    assert.equal(pressKey(editor, "ArrowUp", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof TextSelection);
    assert.equal(editor.state.selection.head, helloEnd);
    assert.equal(editor.state.selection.empty, true);

    // 3. 从 NodeSelection(公式 1) 按 Shift+ArrowDown -> 只选中公式 1+2；再按 Shift+ArrowUp 退回 NodeSelection(公式 1)
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(doc, m1)));
    assert.equal(pressKey(editor, "ArrowDown", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof AtomicRangeSelection);
    assert.equal(editor.state.selection.from, m1);
    assert.equal(editor.state.selection.to, m2 + 1);
    // 选区切片精确只含公式 1 与公式 2
    assert.equal(editor.state.selection.content().content.childCount, 2);

    assert.equal(pressKey(editor, "ArrowUp", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof NodeSelection);
    assert.equal(editor.state.selection.from, m1);

    // 4. AtomicRangeSelection 覆盖公式 1+2 时按 Backspace：一次删掉公式 1+2，保留公式 3 且不误选中公式 3
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(doc, m1)));
    assert.equal(pressKey(editor, "ArrowDown", { shiftKey: true }), true);
    assert.equal(pressKey(editor, "Backspace"), true);
    assert.equal(findNodePos(editor.state.doc, (n) => n.type.name === "blockMath" && n.attrs.latex === "a = 1"), -1);
    assert.equal(findNodePos(editor.state.doc, (n) => n.type.name === "blockMath" && n.attrs.latex === "b = 2"), -1);
    assert.ok(findNodePos(editor.state.doc, (n) => n.type.name === "blockMath" && n.attrs.latex === "c = 3") >= 0);
    assert.ok(!(editor.state.selection instanceof NodeSelection));
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Shift+ArrowLeft/Right steps atomically across inlineMath and ruby, and NodeSelection supports Shift+Arrow", async () => {
  const { tmp, buildWebExtensions, AtomicRangeSelection } = await loadTestBundle();
  let editor;
  try {
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "A" },
            { type: "inlineMath", attrs: { latex: "y" } },
            { type: "ruby", attrs: { rt: "に" }, content: [{ type: "text", text: "二" }] },
            { type: "text", text: "B" },
          ],
        },
        { type: "horizontalRule", attrs: { marker: "---" } },
        { type: "paragraph", content: [{ type: "text", text: "C" }] },
      ],
    });

    const doc = editor.state.doc;
    const mathPos = findNodePos(doc, (n) => n.type.name === "inlineMath");
    const rubyPos = findNodePos(doc, (n) => n.type.name === "ruby");
    const rubyEnd = rubyPos + doc.nodeAt(rubyPos).nodeSize;
    const hrPos = findNodePos(doc, (n) => n.type.name === "horizontalRule");
    const cPos = findNodePos(doc, (n) => n.type.name === "paragraph" && n.textContent === "C");

    // 1. 光标在 inlineMath 左侧 -> Shift+ArrowRight 整块跨越 inlineMath -> 再按整块跨越 ruby
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, mathPos)));
    assert.equal(pressKey(editor, "ArrowRight", { shiftKey: true }), true);
    assert.equal(editor.state.selection.anchor, mathPos);
    assert.equal(editor.state.selection.head, mathPos + 1);

    assert.equal(pressKey(editor, "ArrowRight", { shiftKey: true }), true);
    assert.equal(editor.state.selection.anchor, mathPos);
    assert.equal(editor.state.selection.head, rubyEnd);

    // 2. Shift+ArrowLeft 一步退回 ruby 左侧
    assert.equal(pressKey(editor, "ArrowLeft", { shiftKey: true }), true);
    assert.equal(editor.state.selection.anchor, mathPos);
    assert.equal(editor.state.selection.head, rubyPos);

    // 3. NodeSelection 在 hr 上按 Shift+ArrowDown -> 转为精确以 hr 为起点的 AtomicRangeSelection
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(doc, hrPos)));
    assert.equal(pressKey(editor, "ArrowDown", { shiftKey: true }), true);
    assert.ok(editor.state.selection instanceof AtomicRangeSelection);
    assert.equal(editor.state.selection.anchor, hrPos);
    assert.equal(editor.state.selection.head, cPos + 1);

    // 4. NodeSelection 直接输入普通字符（方案 2.B）：替换为输入文字
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, hrPos)));
    editor.view.dispatch(editor.state.tr.insertText("X"));
    assert.equal(findNodePos(editor.state.doc, (n) => n.type.name === "horizontalRule"), -1);
    assert.ok(editor.state.doc.textContent.includes("X"));
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Delete mirrors two-step protection, repeat does not pierce protection, and selectAll preserves Slides page-1 config", async () => {
  const { tmp, buildWebExtensions } = await loadTestBundle();
  let editor;
  try {
    const SLIDES_RAW = '---\ntype: slides\n---';
    const PAGE_RAW = 'layout: center\n---';
    editor = createHeadlessEditor(buildWebExtensions, {
      type: "doc",
      content: [
        { type: "frontmatter", attrs: { raw: SLIDES_RAW } },
        { type: "horizontalRule", attrs: { marker: "---" } },
        { type: "slideFrontmatter", attrs: { raw: PAGE_RAW } },
        { type: "paragraph", content: [{ type: "text", text: "Page 1" }] },
        { type: "horizontalRule", attrs: { marker: "---" } },
        { type: "slideFrontmatter", attrs: { raw: 'layout: cover\n---' } },
        { type: "paragraph", content: [{ type: "text", text: "Page 2" }] },
      ],
    });

    const p1Pos = findNodePos(editor.state.doc, (n) => n.type.name === "paragraph" && n.textContent === "Page 1");
    const p1Node = editor.state.doc.nodeAt(p1Pos);
    const p1End = p1Pos + p1Node.nodeSize - 1;

    // 1. Page 1 段尾按 Delete：首次聚焦第 2 页复合分页符，repeat=true 不穿透删除，独立再按一次才删除
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, p1End)));
    assert.equal(pressKey(editor, "Delete"), true);
    const focusedFrom = editor.state.selection.from;
    const focusedTo = editor.state.selection.to;
    assert.ok(focusedTo - focusedFrom === 2, "composite separator + slideFrontmatter focused together");

    // 长按 repeat 不穿透删除
    assert.equal(pressKey(editor, "Delete", { repeat: true }), true);
    assert.equal(editor.state.selection.from, focusedFrom);
    assert.equal(editor.state.selection.to, focusedTo);

    // 独立再次按 Delete 一次删除复合对象
    assert.equal(pressKey(editor, "Delete", { repeat: false }), true);
    assert.equal(findNodePos(editor.state.doc, (n) => n.type.name === "slideFrontmatter" && n.attrs.raw.includes("cover")), -1);

    // 2. Mod+A 全选正文：跳过 frontmatter 与首页隐藏配置
    assert.equal(pressKey(editor, "a", { ctrlKey: true }), true);
    assert.equal(editor.state.selection.from, p1Pos + 1);
  } finally {
    editor?.destroy();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("pointer selection handler bypasses touch/pen events without preventDefault and resumes for mouse", async () => {
  const { tmp, createPointerSelectionHandler } = await loadTestBundle();
  try {
    const handler = createPointerSelectionHandler();
    const classList = {
      removed: [],
      remove(cls) { this.removed.push(cls); },
      toggle() {},
    };
    const fakeView = {
      isDestroyed: false,
      editable: true,
      composing: false,
      dom: { classList, closest: () => null },
      state: {
        doc: { childCount: 0, content: { size: 0 }, nodeAt: () => null },
        selection: { empty: true, from: 0, to: 0, anchor: 0, head: 0 },
      },
      hasFocus: () => true,
      focus: () => {},
      dispatch: () => {},
    };

    const makeMouseEvent = (extra = {}) => {
      let prevented = false;
      return {
        button: 0,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        detail: 1,
        clientX: 10,
        clientY: 10,
        target: null,
        preventDefault() { prevented = true; },
        get defaultPrevented() { return prevented; },
        ...extra,
      };
    };

    // 1. touch pointerdown 放行兼容 mousedown，绝不 preventDefault
    handler.handlePointerDown({ pointerType: "touch" });
    assert.equal(handler.isTouchActive(), true);
    const touchMouseDown = makeMouseEvent();
    assert.equal(handler.handleMouseDown(fakeView, touchMouseDown), false);
    assert.equal(touchMouseDown.defaultPrevented, false);

    // 2. Apple Pencil (pen) 同样放行
    handler.handlePointerDown({ pointerType: "pen" });
    assert.equal(handler.isTouchActive(), true);
    const penMouseDown = makeMouseEvent();
    assert.equal(handler.handleMouseDown(fakeView, penMouseDown), false);
    assert.equal(penMouseDown.defaultPrevented, false);

    // 3. 切回外接鼠标 / 触控板：立刻恢复桌面接管
    handler.handlePointerDown({ pointerType: "mouse" });
    assert.equal(handler.isTouchActive(), false);
    const mouseDown = makeMouseEvent();
    assert.equal(handler.handleMouseDown(fakeView, mouseDown), true);
    assert.equal(mouseDown.defaultPrevented, true);

    // 4. Chromium sourceCapabilities.firesTouchEvents 同样放行
    const compatTouchEvent = makeMouseEvent({ sourceCapabilities: { firesTouchEvents: true } });
    assert.equal(handler.handleMouseDown(fakeView, compatTouchEvent), false);
    assert.equal(compatTouchEvent.defaultPrevented, false);

    handler.destroy();
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
