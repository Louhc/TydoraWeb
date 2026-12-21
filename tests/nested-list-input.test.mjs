import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";

const built = await build({
  stdin: {
    contents: `
      export { applyNestedListAfterHardBreak } from "./src/Editor/extensions/nested-list-input.ts";
      export { EditorState, TextSelection } from "@tiptap/pm/state";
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
      name: "stub-tiptap-core",
      setup(b) {
        b.onResolve({ filter: /^@tiptap\/core$/ }, (args) => ({
          path: args.path,
          namespace: "stub",
        }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export const Extension = { create: () => ({}) }; export const InputRule = class {};",
          loader: "js",
        }));
      },
    },
  ],
});

const moduleCode = built.outputFiles[0].text;
const { applyNestedListAfterHardBreak, EditorState, TextSelection, Schema } = await import(
  `data:text/javascript;base64,${Buffer.from(moduleCode, "utf8").toString("base64")}`
);

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*" },
    text: { group: "inline" },
    hardBreak: { group: "inline", inline: true, atom: true },
    bulletList: { group: "block", content: "listItem+" },
    orderedList: {
      group: "block",
      content: "listItem+",
      attrs: { start: { default: 1 } },
    },
    listItem: { content: "paragraph block*" },
  },
  marks: {
    italic: {},
    code: { code: true },
  },
});

test("typing '- ' after hardBreak inside an ordered list item splits into a nested bulletList", () => {
  const italic = schema.marks.italic.create();
  const doc = schema.node("doc", null, [
    schema.node("orderedList", { start: 1 }, [
      schema.node("listItem", null, [
        schema.node("paragraph", null, [
          schema.text("This uses "),
          schema.text("Fast Fourier Sampling", [italic]),
          schema.text(" over the NTRU lattice."),
          schema.node("hardBreak"),
          schema.text("-"),
        ]),
      ]),
      schema.node("listItem", null, [
        schema.node("paragraph", null, [schema.text("Signature")]),
      ]),
    ]),
  ]);

  // Locate '-' inside first listItem's paragraph
  const firstPara = doc.child(0).child(0).child(0);
  const paraContentStart = 3; // ol(+1) + li(+1) + p(+1)
  const dashFrom = paraContentStart + firstPara.content.size - 1;
  const dashTo = paraContentStart + firstPara.content.size;

  const state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, dashTo),
  });
  const tr = state.tr;
  const ok = applyNestedListAfterHardBreak({
    state,
    tr,
    range: { from: dashFrom, to: dashTo },
    listTypeName: "bulletList",
  });

  assert.equal(ok, true);
  const firstItem = tr.doc.child(0).child(0);
  assert.equal(firstItem.childCount, 2);
  assert.equal(firstItem.child(0).type.name, "paragraph");
  assert.equal(
    firstItem.child(0).textContent,
    "This uses Fast Fourier Sampling over the NTRU lattice.",
  );
  assert.equal(firstItem.child(1).type.name, "bulletList");
  assert.equal(firstItem.child(1).child(0).type.name, "listItem");
  assert.equal(firstItem.child(1).child(0).child(0).type.name, "paragraph");
  assert.equal(firstItem.child(1).child(0).child(0).textContent, "");
  // Caret lands inside the new nested list item's paragraph
  assert.equal(tr.selection.$from.parent.type.name, "paragraph");
  assert.equal(tr.selection.$from.node(tr.selection.$from.depth - 2).type.name, "bulletList");
  // Sibling item #2 remains intact
  assert.equal(tr.doc.child(0).child(1).textContent, "Signature");
});

test("does not trigger mid-line or outside listItem", () => {
  // 1. Mid-line '-' inside listItem (not after hardBreak)
  const docMid = schema.node("doc", null, [
    schema.node("orderedList", { start: 1 }, [
      schema.node("listItem", null, [
        schema.node("paragraph", null, [schema.text("a -")]),
      ]),
    ]),
  ]);
  const stateMid = EditorState.create({
    doc: docMid,
    selection: TextSelection.create(docMid, 6),
  });
  assert.equal(
    applyNestedListAfterHardBreak({
      state: stateMid,
      tr: stateMid.tr,
      range: { from: 5, to: 6 },
      listTypeName: "bulletList",
    }),
    false,
  );

  // 2. After hardBreak in a top-level paragraph (not inside listItem)
  const docTop = schema.node("doc", null, [
    schema.node("paragraph", null, [
      schema.text("line 1"),
      schema.node("hardBreak"),
      schema.text("-"),
    ]),
  ]);
  const stateTop = EditorState.create({
    doc: docTop,
    selection: TextSelection.create(docTop, 9),
  });
  assert.equal(
    applyNestedListAfterHardBreak({
      state: stateTop,
      tr: stateTop.tr,
      range: { from: 8, to: 9 },
      listTypeName: "bulletList",
    }),
    false,
  );
});
