import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const built = await build({
  stdin: {
    contents: `
      export { applyMarkToInlineNodes } from "./src/Editor/extensions/highlight-ext.ts";
      export { selectionHasMark } from "./web/editor/commands.ts";
      export { Schema } from "@tiptap/pm/model";
      export { EditorState, TextSelection } from "@tiptap/pm/state";
    `,
    resolveDir: path.resolve("."),
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  alias: {
    "@": path.resolve("src"),
    "@shared": path.resolve("shared"),
  },
  plugins: [
    {
      name: "stub-browser-deps",
      setup(b) {
        b.onResolve(
          {
            filter:
              /^(@tiptap\/core|@tiptap\/extension-highlight|prosemirror-view|.*\/highlighter|.*\/link-source|.*\/api\/notesApi|.*\/extensions\/ruby)$/,
          },
          (args) => ({
            path: args.path,
            namespace: "stub",
          }),
        );
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: [
            "export const getStyleProperty = () => '';",
            "export const markInputRule = () => ({});",
            "export const getHTMLFromFragment = () => '';",
            "export const Highlight = { extend: () => ({ configure: () => ({}) }) };",
            "export const HIGHLIGHT_COLORS = [];",
            "export const getHighlighterColor = () => '#fff3b0';",
            "export const setHighlighterColor = () => {};",
            "export const findLinkRangeAt = () => null;",
            "export const notesApi = {};",
            "export const getSelectedRubyNode = () => null;",
            "export default Highlight;",
          ].join("\n"),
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

const { applyMarkToInlineNodes, selectionHasMark, Schema, EditorState, TextSelection } = mod;

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    text: { group: "inline" },
    ruby: {
      group: "inline",
      inline: true,
      content: "text*",
      attrs: { rt: { default: "" } },
    },
  },
  marks: {
    bold: {},
    underline: {
      excludes: "underline",
      attrs: {
        style: { default: "straight" },
        color: { default: null },
        width: { default: null },
      },
    },
  },
});

function createEditorMock(doc, from, to) {
  let state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, from, to),
  });
  return {
    get state() {
      return state;
    },
    view: {
      dispatch(tr) {
        state = state.apply(tr);
      },
    },
    isActive(name, attrs) {
      const type = schema.marks[name];
      if (!type) return false;
      const { from: f, to: t, empty } = state.selection;
      if (empty) {
        const marks = state.storedMarks || state.selection.$from.marks();
        return marks.some((m) => m.type === type && (!attrs || Object.entries(attrs).every(([k, v]) => m.attrs?.[k] === v)));
      }
      return state.doc.rangeHasMark(f, t, type);
    },
  };
}

function makeRubyParagraphDoc() {
  return schema.node("doc", null, [
    schema.node("paragraph", null, [
      schema.text("前"),
      schema.node("ruby", { rt: "かんじ" }, [schema.text("漢字")]),
      schema.text("後"),
    ]),
  ]);
}

test("applyMarkToInlineNodes moves bold from ruby inner text to ruby node and selectionHasMark detects it", () => {
  const doc = makeRubyParagraphDoc();
  const ed = createEditorMock(doc, 1, 7);

  // Simulate setBold (addMark across range)
  ed.view.dispatch(ed.state.tr.addMark(1, 7, schema.marks.bold.create()));
  assert.equal(applyMarkToInlineNodes(ed, "bold", {}), true);

  const p = ed.state.doc.firstChild;
  assert.equal(p.child(0).marks.some((m) => m.type.name === "bold"), true);
  assert.equal(p.child(1).type.name, "ruby");
  assert.equal(p.child(1).marks.some((m) => m.type.name === "bold"), true);
  assert.equal(p.child(1).firstChild.marks.length, 0, "ruby inner text should not keep duplicate bold mark");
  assert.equal(p.child(2).marks.some((m) => m.type.name === "bold"), true);

  // selectionHasMark should return true so second click toggles bold OFF
  assert.equal(selectionHasMark(ed, "bold"), true);

  // Simulate re-applying setBold when ruby already has bold (same === true): inner mark must still be cleaned
  ed.view.dispatch(ed.state.tr.addMark(1, 7, schema.marks.bold.create()));
  assert.equal(p.child(1).firstChild.marks.length, 0);
  assert.equal(ed.state.doc.firstChild.child(1).firstChild.marks.some((m) => m.type.name === "bold"), true);
  assert.equal(applyMarkToInlineNodes(ed, "bold", {}), true);
  assert.equal(ed.state.doc.firstChild.child(1).firstChild.marks.length, 0);

  // Simulate unsetBold
  ed.view.dispatch(ed.state.tr.removeMark(1, 7, schema.marks.bold));
  applyMarkToInlineNodes(ed, "bold", null);
  assert.equal(selectionHasMark(ed, "bold"), false);
  assert.equal(ed.state.doc.firstChild.child(1).marks.length, 0);
});

test("underline apply, style check, and toggle-off work across selection containing ruby", () => {
  const doc = makeRubyParagraphDoc();
  const ed = createEditorMock(doc, 1, 7);
  const straightAttrs = { style: "straight", color: null, width: null };

  ed.view.dispatch(ed.state.tr.addMark(1, 7, schema.marks.underline.create(straightAttrs)));
  assert.equal(applyMarkToInlineNodes(ed, "underline", straightAttrs), true);

  assert.equal(selectionHasMark(ed, "underline"), true);
  assert.equal(selectionHasMark(ed, "underline", { style: "straight" }), true);
  assert.equal(selectionHasMark(ed, "underline", { style: "wavy" }), false);
  assert.equal(ed.state.doc.firstChild.child(1).firstChild.marks.length, 0);

  // Toggle off
  ed.view.dispatch(ed.state.tr.removeMark(1, 7, schema.marks.underline));
  applyMarkToInlineNodes(ed, "underline", null);
  assert.equal(selectionHasMark(ed, "underline"), false);
  assert.equal(ed.state.doc.firstChild.child(1).marks.length, 0);
});

test("tiptap-markdown patch protects non-leaf inline nodes like ruby from trimInline splitting", () => {
  const patchText = readFileSync(path.resolve("patches/tiptap-markdown+0.9.0.patch"), "utf8");
  assert.match(patchText, /const atomFrom = node\.isInline && !node\.isText \? this\.out\.length : -1;/);
  assert.doesNotMatch(patchText, /node\.isInline && !node\.isText && node\.isLeaf/);
});
