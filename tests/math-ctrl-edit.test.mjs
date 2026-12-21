import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";

const built = await build({
  stdin: {
    contents: `
      export { createMathCtrlEditController, getSelectedMathNode, resolveVerticalBlockMathSelection, resolveBlockMathArrowNavigation, splitListItemAfterSelectedBlockMath } from "./src/Editor/extensions/math.ts";
      export { createRubyCtrlEditController, getSelectedRubyNode } from "./src/Editor/extensions/ruby.ts";
      export { createLinkCtrlEditController, getSelectedLinkTarget } from "./src/Editor/extensions/link-source.ts";
      export { NodeSelection as PmNodeSelection, TextSelection as PmTextSelection, EditorState as PmEditorState } from "prosemirror-state";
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
        b.onResolve(
          { filter: /^(@tiptap\/core|@tiptap\/extension-mathematics|markdown-it|katex|prosemirror-view)$/ },
          (args) => ({
            path: args.path,
            namespace: "stub",
          }),
        );
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: [
            "export const Extension = { create: () => ({}) };",
            "export const Node = { create: () => ({ extend: () => ({}) }) };",
            "export const InputRule = class {};",
            "export const BlockMath = {};",
            "export const InlineMath = {};",
            "export const Decoration = {};",
            "export const DecorationSet = { empty: {} };",
            "export default { render() {} };",
          ].join(" "),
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

const {
  createMathCtrlEditController,
  getSelectedMathNode,
  resolveVerticalBlockMathSelection,
  resolveBlockMathArrowNavigation,
  splitListItemAfterSelectedBlockMath,
  createRubyCtrlEditController,
  getSelectedRubyNode,
  createLinkCtrlEditController,
  getSelectedLinkTarget,
  NodeSelection,
  TextSelection,
  EditorState,
  PmNodeSelection,
  PmTextSelection,
  PmEditorState,
  Schema,
} = mod;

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
    ruby: {
      group: "inline",
      inline: true,
      content: "text*",
      attrs: { rt: { default: "" } },
    },
    linkSource: {
      group: "inline",
      inline: true,
      content: "text*",
    },
  },
  marks: {
    link: {
      attrs: { href: { default: "" } },
    },
  },
});

function createDocState() {
  const linkMark = schema.marks.link.create({ href: "https://example.com" });
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [
      schema.text("before "),
      schema.node("inlineMath", { latex: "x^2" }),
      schema.text(" "),
      schema.node("ruby", { rt: "かんじ" }, [schema.text("漢字")]),
      schema.text(" "),
      schema.text("官网", [linkMark]),
      schema.text(" end"),
    ]),
    schema.node("blockMath", { latex: "E = mc^2" }),
    schema.node("paragraph", null, [schema.text("after")]),
  ]);
  const inlineMathPos = 1 + "before ".length;
  const rubyPos = inlineMathPos + 1 + 1; // inlineMath(1) + space(1)
  const rubyNode = doc.nodeAt(rubyPos);
  const linkFrom = rubyPos + rubyNode.nodeSize + 1; // ruby + space(1)
  const linkTo = linkFrom + "官网".length;
  const blockMathPos = doc.child(0).nodeSize;
  return { doc, blockMathPos, inlineMathPos, rubyPos, rubyNode, linkFrom, linkTo };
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

  const inlineRangeState = EditorState.create({
    doc,
    selection: TextSelection.create(doc, inlineMathPos, inlineMathPos + 1),
  });
  const selectedInlineRange = getSelectedMathNode(inlineRangeState);
  assert.ok(selectedInlineRange);
  assert.equal(selectedInlineRange.pos, inlineMathPos);

  const mixedRangeState = EditorState.create({
    doc,
    selection: TextSelection.create(doc, inlineMathPos - 1, inlineMathPos + 1),
  });
  assert.equal(getSelectedMathNode(mixedRangeState), null);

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

  assert.equal(ctrl.handleKeyDown(inlineState, { key: "Control" }), false);
  assert.equal(ctrl.handleKeyUp(inlineState, { key: "Control" }), true);

  assert.deepEqual(calls, [
    { type: "blockMath", latex: "E = mc^2", pos: blockMathPos },
    { type: "inlineMath", latex: "x^2", pos: inlineMathPos },
  ]);
});

test("Ruby Ctrl-tap matches NodeSelection, exact range selection, and caret/range inside ruby", () => {
  const { doc, rubyPos, rubyNode } = createDocState();

  const nodeSelState = PmEditorState.create({
    doc,
    selection: PmNodeSelection.create(doc, rubyPos),
  });
  assert.equal(getSelectedRubyNode(nodeSelState)?.pos, rubyPos);

  const exactRangeState = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, rubyPos, rubyPos + rubyNode.nodeSize),
  });
  assert.equal(getSelectedRubyNode(exactRangeState)?.pos, rubyPos);

  const insideCaretState = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, rubyPos + 1),
  });
  assert.equal(getSelectedRubyNode(insideCaretState)?.pos, rubyPos);

  const mixedState = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, rubyPos - 1, rubyPos + rubyNode.nodeSize),
  });
  assert.equal(getSelectedRubyNode(mixedState), null);

  const calls = [];
  const ctrl = createRubyCtrlEditController((info) => calls.push(info));
  ctrl.handleKeyDown(exactRangeState, { key: "Control" });
  assert.equal(ctrl.handleKeyUp(exactRangeState, { key: "Control" }), true);
  assert.deepEqual(calls, [{ base: "漢字", rt: "かんじ", pos: rubyPos }]);
});

test("Link Ctrl-tap matches caret inside/adjacent to link and selection within link, but ignores mixed selection and ruby/math nodes", () => {
  const { doc, linkFrom, linkTo, rubyPos, rubyNode, inlineMathPos } = createDocState();

  const caretInside = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, linkFrom + 1),
  });
  assert.deepEqual(getSelectedLinkTarget(caretInside), {
    text: "官网",
    href: "https://example.com",
    from: linkFrom,
    to: linkTo,
  });

  const rangeFull = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, linkFrom, linkTo),
  });
  assert.deepEqual(getSelectedLinkTarget(rangeFull), {
    text: "官网",
    href: "https://example.com",
    from: linkFrom,
    to: linkTo,
  });

  // Spanning link + surrounding plain text should NOT trigger
  const mixedRange = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, linkFrom, linkTo + 2),
  });
  assert.equal(getSelectedLinkTarget(mixedRange), null);

  // Plain text caret should NOT trigger
  const plainCaret = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, 2),
  });
  assert.equal(getSelectedLinkTarget(plainCaret), null);

  // Selection on ruby or inlineMath should NOT be hijacked by link
  const rubySel = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, rubyPos, rubyPos + rubyNode.nodeSize),
  });
  assert.equal(getSelectedLinkTarget(rubySel), null);

  const mathSel = PmEditorState.create({
    doc,
    selection: PmTextSelection.create(doc, inlineMathPos, inlineMathPos + 1),
  });
  assert.equal(getSelectedLinkTarget(mathSel), null);

  const calls = [];
  const ctrl = createLinkCtrlEditController((info) => calls.push(info));
  ctrl.handleKeyDown(rangeFull, { key: "Control" });
  assert.equal(ctrl.handleKeyUp(rangeFull, { key: "Control" }), true);
  assert.deepEqual(calls, [{ text: "官网", href: "https://example.com", from: linkFrom, to: linkTo }]);
});

test("Ctrl combinations, cancel, selection change, and stray keyup do not trigger edit", () => {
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

  // Ctrl + C
  ctrl.handleKeyDown(blockState, { key: "Control" });
  ctrl.handleKeyDown(blockState, { key: "c" });
  assert.equal(ctrl.handleKeyUp(blockState, { key: "c" }), false);
  assert.equal(ctrl.handleKeyUp(blockState, { key: "Control" }), false);

  // Ctrl + Shift
  ctrl.handleKeyDown(blockState, { key: "Control", shiftKey: true });
  assert.equal(ctrl.handleKeyUp(blockState, { key: "Control", shiftKey: true }), false);

  // Cancelled by mousedown / wheel / blur
  ctrl.handleKeyDown(blockState, { key: "Control" });
  ctrl.cancel();
  assert.equal(ctrl.handleKeyUp(blockState, { key: "Control" }), false);

  // Selection changes while holding Control
  ctrl.handleKeyDown(blockState, { key: "Control" });
  ctrl.syncState(textState);
  assert.equal(ctrl.handleKeyUp(blockState, { key: "Control" }), false);

  // Stray Control keyup without prior keydown in editor
  assert.equal(ctrl.handleKeyUp(blockState, { key: "Control" }), false);

  // Plain text
  ctrl.handleKeyDown(textState, { key: "Control" });
  assert.equal(ctrl.handleKeyUp(textState, { key: "Control" }), false);

  assert.equal(calls.length, 0);
});

test("ArrowUp/ArrowDown navigate cleanly across consecutive blockMath nodes and adjacent paragraphs", () => {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("文章")]),
    schema.node("blockMath", { latex: "\\sum_{i=1}^{n} \\frac{1}{n}" }),
    schema.node("blockMath", { latex: "\\mathcal{R}_q" }),
    schema.node("blockMath", { latex: "|adf|" }),
    schema.node("paragraph", null, [schema.text("adsfadsfasdf")]),
  ]);
  const pTopEnd = 1 + "文章".length;
  const m1Pos = doc.child(0).nodeSize;
  const m2Pos = m1Pos + 1;
  const m3Pos = m2Pos + 1;
  const pBottomStart = m3Pos + 1 + 1;

  // From middle blockMath (#2), ArrowUp selects previous blockMath (#1)
  const s2 = EditorState.create({ doc, selection: NodeSelection.create(doc, m2Pos) });
  const upFrom2 = resolveVerticalBlockMathSelection(s2, "up", true);
  assert.ok(upFrom2 instanceof NodeSelection);
  assert.equal(upFrom2.from, m1Pos);

  // From middle blockMath (#2), ArrowDown selects next blockMath (#3)
  const downFrom2 = resolveVerticalBlockMathSelection(s2, "down", true);
  assert.ok(downFrom2 instanceof NodeSelection);
  assert.equal(downFrom2.from, m3Pos);

  // From first blockMath (#1), ArrowUp lands at end of top paragraph
  const s1 = EditorState.create({ doc, selection: NodeSelection.create(doc, m1Pos) });
  const upFrom1 = resolveVerticalBlockMathSelection(s1, "up", true);
  assert.ok(upFrom1 instanceof TextSelection);
  assert.equal(upFrom1.from, pTopEnd);

  // From last blockMath (#3), ArrowDown lands at start of bottom paragraph
  const s3 = EditorState.create({ doc, selection: NodeSelection.create(doc, m3Pos) });
  const downFrom3 = resolveVerticalBlockMathSelection(s3, "down", true);
  assert.ok(downFrom3 instanceof TextSelection);
  assert.equal(downFrom3.from, pBottomStart);

  // From bottom paragraph first line, ArrowUp selects last blockMath (#3)
  const sBottom = EditorState.create({ doc, selection: TextSelection.create(doc, pBottomStart) });
  const upFromBottom = resolveVerticalBlockMathSelection(sBottom, "up", true);
  assert.ok(upFromBottom instanceof NodeSelection);
  assert.equal(upFromBottom.from, m3Pos);

  // When NOT at textblock edge, ArrowUp returns null (does not hijack multi-line paragraph)
  assert.equal(resolveVerticalBlockMathSelection(sBottom, "up", false), null);

  // From top paragraph last line, ArrowDown selects first blockMath (#1)
  const sTop = EditorState.create({ doc, selection: TextSelection.create(doc, pTopEnd) });
  const downFromTop = resolveVerticalBlockMathSelection(sTop, "down", true);
  assert.ok(downFromTop instanceof NodeSelection);
  assert.equal(downFromTop.from, m1Pos);

  // ArrowLeft / ArrowRight on middle blockMath (#2) select #1 and #3
  const leftFrom2 = resolveBlockMathArrowNavigation(s2, "left", true);
  assert.equal(leftFrom2.handled, true);
  assert.ok(leftFrom2.selection instanceof NodeSelection);
  assert.equal(leftFrom2.selection.from, m1Pos);

  const rightFrom2 = resolveBlockMathArrowNavigation(s2, "right", true);
  assert.equal(rightFrom2.handled, true);
  assert.ok(rightFrom2.selection instanceof NodeSelection);
  assert.equal(rightFrom2.selection.from, m3Pos);

  // ArrowLeft on #1 lands at end of top paragraph; ArrowRight on #3 lands at start of bottom paragraph
  const leftFrom1 = resolveBlockMathArrowNavigation(s1, "left", true);
  assert.equal(leftFrom1.handled, true);
  assert.ok(leftFrom1.selection instanceof TextSelection);
  assert.equal(leftFrom1.selection.from, pTopEnd);

  const rightFrom3 = resolveBlockMathArrowNavigation(s3, "right", true);
  assert.equal(rightFrom3.handled, true);
  assert.ok(rightFrom3.selection instanceof TextSelection);
  assert.equal(rightFrom3.selection.from, pBottomStart);

  // ArrowLeft at start of bottom paragraph selects #3; ArrowRight at end of top paragraph selects #1
  const leftFromBottom = resolveBlockMathArrowNavigation(sBottom, "left", true);
  assert.equal(leftFromBottom.handled, true);
  assert.ok(leftFromBottom.selection instanceof NodeSelection);
  assert.equal(leftFromBottom.selection.from, m3Pos);

  const rightFromTop = resolveBlockMathArrowNavigation(sTop, "right", true);
  assert.equal(rightFromTop.handled, true);
  assert.ok(rightFromTop.selection instanceof NodeSelection);
  assert.equal(rightFromTop.selection.from, m1Pos);
});

test("Enter on selected blockMath inside a listItem opens the next list item", () => {
  const listSchema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "inline*" },
      text: { group: "inline" },
      blockMath: { group: "block", atom: true, attrs: { latex: { default: "" } } },
      orderedList: { group: "block", content: "listItem+", attrs: { start: { default: 1 } } },
      listItem: { content: "paragraph block*" },
    },
  });
  const doc = listSchema.node("doc", null, [
    listSchema.node("orderedList", { start: 1 }, [
      listSchema.node("listItem", null, [
        listSchema.node("paragraph", null, [listSchema.text("Pick a Trivial Solution")]),
        listSchema.node("blockMath", { latex: "\\mathbf{t} = (c, 0)" }),
      ]),
    ]),
  ]);
  const mathPos = 1 + 1 + doc.child(0).child(0).child(0).nodeSize; // ol(+1) + li(+1) + p.nodeSize
  const state = EditorState.create({
    doc,
    selection: NodeSelection.create(doc, mathPos),
  });
  const tr = state.tr;
  const ok = splitListItemAfterSelectedBlockMath(state, tr);
  assert.equal(ok, true);
  assert.equal(tr.doc.child(0).childCount, 2);
  assert.equal(tr.doc.child(0).child(0).childCount, 2);
  assert.equal(tr.doc.child(0).child(0).child(1).type.name, "blockMath");
  assert.equal(tr.doc.child(0).child(1).type.name, "listItem");
  assert.equal(tr.doc.child(0).child(1).textContent, "");
  assert.equal(tr.selection.$from.parent.type.name, "paragraph");
  assert.equal(tr.selection.$from.index(1), 1);
});
