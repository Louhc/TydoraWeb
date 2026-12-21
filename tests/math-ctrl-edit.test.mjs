import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";

const built = await build({
  stdin: {
    contents: `
      export { createMathCtrlEditController, getSelectedMathNode } from "./src/Editor/extensions/math.ts";
      export { NodeSelection, TextSelection, EditorState } from "@tiptap/pm/state";
      export { Schema } from "@tiptap/pm/model";
    `,
    resolveDir: path.resolve("."),
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  plugins: [
    {
      name: "stub-non-pm",
      setup(b) {
        b.onResolve({ filter: /^(@tiptap\/core|@tiptap\/extension-mathematics|markdown-it|katex)$/ }, (args) => ({
          path: args.path,
          namespace: "stub",
        }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents:
            "export const Extension = { create: () => ({}) }; export const BlockMath = {}; export const InlineMath = {}; export default { render() {} };",
          loader: "js",
        }));
      },
    },
  ],
});

const moduleCode = built.outputFiles[0].text;
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(moduleCode, "utf8").toString("base64")}`
);

const { createMathCtrlEditController, getSelectedMathNode, NodeSelection, TextSelection, EditorState, Schema } = mod;

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    text: { group: "inline" },
    inlineMath: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: { latex: { default: "" } },
    },
    blockMath: {
      group: "block",
      atom: true,
      attrs: { latex: { default: "" } },
    },
  },
});

function createDocState() {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [
      schema.text("before "),
      schema.node("inlineMath", { latex: "x^2" }),
      schema.text(" end"),
    ]),
    schema.node("blockMath", { latex: "E = mc^2" }),
    schema.node("paragraph", null, [schema.text("after")]),
  ]);
  const blockMathPos = doc.child(0).nodeSize;
  const inlineMathPos = 1 + "before ".length;
  return { doc, blockMathPos, inlineMathPos };
}

test("getSelectedMathNode matches blockMath and inlineMath (NodeSelection or exact TextSelection)", () => {
  const { doc, blockMathPos, inlineMathPos } = createDocState();

  const blockState = EditorState.create({
    doc,
    selection: NodeSelection.create(doc, blockMathPos),
  });
  const selectedBlock = getSelectedMathNode(blockState);
  assert.ok(selectedBlock);
  assert.equal(selectedBlock.pos, blockMathPos);
  assert.equal(selectedBlock.node.attrs.latex, "E = mc^2");

  const inlineNodeState = EditorState.create({
    doc,
    selection: NodeSelection.create(doc, inlineMathPos),
  });
  const selectedInlineNode = getSelectedMathNode(inlineNodeState);
  assert.ok(selectedInlineNode);
  assert.equal(selectedInlineNode.pos, inlineMathPos);
  assert.equal(selectedInlineNode.node.attrs.latex, "x^2");

  // Shift+ArrowRight around inlineMath creates an exact TextSelection covering only that node
  const inlineRangeState = EditorState.create({
    doc,
    selection: TextSelection.create(doc, inlineMathPos, inlineMathPos + 1),
  });
  const selectedInlineRange = getSelectedMathNode(inlineRangeState);
  assert.ok(selectedInlineRange);
  assert.equal(selectedInlineRange.pos, inlineMathPos);
  assert.equal(selectedInlineRange.node.attrs.latex, "x^2");

  // Selection spanning text + inlineMath should NOT match
  const mixedRangeState = EditorState.create({
    doc,
    selection: TextSelection.create(doc, inlineMathPos - 1, inlineMathPos + 1),
  });
  assert.equal(getSelectedMathNode(mixedRangeState), null);

  // Collapsed caret right before inlineMath should NOT match
  const caretState = EditorState.create({
    doc,
    selection: TextSelection.create(doc, inlineMathPos),
  });
  assert.equal(getSelectedMathNode(caretState), null);
});

test("single Ctrl tap on selected blockMath or inlineMath triggers edit", () => {
  const { doc, blockMathPos, inlineMathPos } = createDocState();
  const blockState = EditorState.create({
    doc,
    selection: NodeSelection.create(doc, blockMathPos),
  });
  const inlineState = EditorState.create({
    doc,
    selection: TextSelection.create(doc, inlineMathPos, inlineMathPos + 1),
  });

  const calls = [];
  const ctrl = createMathCtrlEditController((node, pos) => {
    calls.push({ type: node.type.name, latex: node.attrs.latex, pos });
  });

  let prevented = false;
  assert.equal(ctrl.handleKeyDown(blockState, { key: "Control" }), false);
  // OS key repeat while holding Control does not cancel the tap
  assert.equal(ctrl.handleKeyDown(blockState, { key: "Control", repeat: true }), false);
  assert.equal(
    ctrl.handleKeyUp(blockState, {
      key: "Control",
      preventDefault() {
        prevented = true;
      },
    }),
    true,
  );
  assert.equal(prevented, true);

  // Inline math exact range selection
  assert.equal(ctrl.handleKeyDown(inlineState, { key: "Control" }), false);
  assert.equal(ctrl.handleKeyUp(inlineState, { key: "Control" }), true);

  assert.deepEqual(calls, [
    { type: "blockMath", latex: "E = mc^2", pos: blockMathPos },
    { type: "inlineMath", latex: "x^2", pos: inlineMathPos },
  ]);
});

test("Ctrl combinations (Ctrl+C, Ctrl+Shift, etc.) do not trigger edit", () => {
  const { doc, blockMathPos } = createDocState();
  const state = EditorState.create({
    doc,
    selection: NodeSelection.create(doc, blockMathPos),
  });

  const calls = [];
  const ctrl = createMathCtrlEditController((node, pos) => calls.push({ node, pos }));

  // Ctrl + C
  ctrl.handleKeyDown(state, { key: "Control" });
  ctrl.handleKeyDown(state, { key: "c" });
  assert.equal(ctrl.handleKeyUp(state, { key: "c" }), false);
  assert.equal(ctrl.handleKeyUp(state, { key: "Control" }), false);

  // Ctrl + Shift
  ctrl.handleKeyDown(state, { key: "Control", shiftKey: true });
  assert.equal(ctrl.handleKeyUp(state, { key: "Control", shiftKey: true }), false);

  assert.equal(calls.length, 0);
});

test("cancel, selection change, and stray keyup (e.g. after Ctrl+Enter in dialog) do not trigger edit", () => {
  const { doc, blockMathPos } = createDocState();
  const blockState = EditorState.create({
    doc,
    selection: NodeSelection.create(doc, blockMathPos),
  });
  const textState = EditorState.create({
    doc,
    selection: TextSelection.create(doc, 1),
  });

  const calls = [];
  const ctrl = createMathCtrlEditController((node, pos) => calls.push({ node, pos }));

  // Cancelled by mousedown / wheel / blur
  ctrl.handleKeyDown(blockState, { key: "Control" });
  ctrl.cancel();
  assert.equal(ctrl.handleKeyUp(blockState, { key: "Control" }), false);

  // Selection changes while holding Control
  ctrl.handleKeyDown(blockState, { key: "Control" });
  ctrl.syncState(textState);
  assert.equal(ctrl.handleKeyUp(blockState, { key: "Control" }), false);

  // Stray Control keyup without prior keydown in editor (e.g. closing MathDialog via Ctrl+Enter)
  assert.equal(ctrl.handleKeyUp(blockState, { key: "Control" }), false);

  // Not selected on math node
  ctrl.handleKeyDown(textState, { key: "Control" });
  assert.equal(ctrl.handleKeyUp(textState, { key: "Control" }), false);

  assert.equal(calls.length, 0);
});
