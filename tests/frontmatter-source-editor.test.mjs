import test from "node:test";
import assert from "node:assert/strict";
import { Annotation, EditorState, Transaction } from "@codemirror/state";
import { history, undo, undoDepth } from "@codemirror/commands";
import { extractRawFrontmatterBlock } from "../server/dist/shared.mjs";

test("CodeMirror patches only frontmatter externally and preserves body undo history", () => {
  const externalSync = Annotation.define();
  const initial = "---\npaper: {\"schema\":1,\"readingProgress\":{\"pageIndex\":1}}\n---\n\nBody";
  let state = EditorState.create({ doc: initial, extensions: [history()] });
  state = state.update({
    changes: { from: state.doc.length, insert: "SOURCE_MARK" },
    userEvent: "input",
  }).state;
  const depthBefore = undoDepth(state);

  const value = state.doc.toString().replace('"pageIndex":1', '"pageIndex":0');
  const currentFrontmatter = extractRawFrontmatterBlock(state.doc.toString());
  const nextFrontmatter = extractRawFrontmatterBlock(value);
  assert.equal(currentFrontmatter.rest, nextFrontmatter.rest);
  const transaction = state.update({
    changes: { from: 0, to: currentFrontmatter.raw.length, insert: nextFrontmatter.raw },
    annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
  });
  state = transaction.state;
  assert.equal(transaction.annotation(externalSync), true);
  assert.equal(transaction.annotation(Transaction.addToHistory), false);
  assert.equal(undoDepth(state), depthBefore);
  assert(state.doc.toString().includes('"pageIndex":0'));
  assert(state.doc.toString().endsWith("BodySOURCE_MARK"));

  assert.equal(undo({ state, dispatch: (tr) => { state = tr.state; } }), true);
  assert(state.doc.toString().includes('"pageIndex":0'));
  assert(state.doc.toString().endsWith("Body"));
  assert(!state.doc.toString().includes("SOURCE_MARK"));
});
