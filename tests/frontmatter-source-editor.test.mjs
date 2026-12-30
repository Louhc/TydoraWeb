import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";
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

test("tydoraMarkdownLanguage highlights YAML frontmatter without SetextHeading2 misparse", async () => {
  const built = await build({
    stdin: {
      contents: `export { tydoraMarkdownLanguage } from "./src/Editor/markdown-language.ts";`,
      resolveDir: path.resolve("."),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    alias: { "@shared": path.resolve("shared") },
  });
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text, "utf8").toString("base64")}`
  );
  const { tydoraMarkdownLanguage } = mod;

  const doc = [
    "---",
    "title: Neo Paper",
    "# comment",
    "year: 2025",
    "draft: false",
    "tags:",
    "  - lattice",
    'paper: {"schema":1,"eprintId":"2025/294"}',
    "---",
    "",
    "## 正文标题",
  ].join("\n");

  const tree = tydoraMarkdownLanguage.parser.parse(doc);
  const nodes = [];
  tree.iterate({
    enter(ref) {
      nodes.push({ name: ref.name, text: doc.slice(ref.from, ref.to) });
    },
  });

  assert.ok(nodes.some((n) => n.name === "Frontmatter"), "应解析出 Frontmatter 块");
  assert.ok(!nodes.some((n) => n.name === "SetextHeading2"), "YAML 块不应被闭合 --- 误解析为 SetextHeading2");
  assert.ok(!nodes.some((n) => n.name === "HorizontalRule"), "开闭围栏 --- 不应被误解析为 HorizontalRule");
  assert.ok(nodes.some((n) => n.name === "FrontmatterKey" && n.text === "title"));
  assert.ok(nodes.some((n) => n.name === "FrontmatterKey" && n.text === "paper"));
  assert.ok(nodes.some((n) => n.name === "FrontmatterNumber" && n.text === "2025"));
  assert.ok(nodes.some((n) => n.name === "FrontmatterAtom" && n.text === "false"));
  assert.ok(nodes.some((n) => n.name === "FrontmatterComment" && n.text === "# comment"));
  assert.ok(nodes.some((n) => n.name === "ATXHeading2" && n.text === "## 正文标题"), "YAML 后的正文应正常解析");

  // Unclosed '---' at top of file should still fall back to HorizontalRule without swallowing body
  const unclosed = "---\n\nNormal paragraph";
  const unclosedTree = tydoraMarkdownLanguage.parser.parse(unclosed);
  const unclosedNames = [];
  unclosedTree.iterate({ enter(ref) { unclosedNames.push(ref.name); } });
  assert.ok(!unclosedNames.includes("Frontmatter"));
  assert.ok(unclosedNames.includes("HorizontalRule"));
  assert.ok(unclosedNames.includes("Paragraph"));
});
