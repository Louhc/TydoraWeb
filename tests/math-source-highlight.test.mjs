import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";
import { highlightTree, tags } from "@lezer/highlight";
import { HighlightStyle } from "@codemirror/language";

let cachedMod = null;
async function loadLanguageModule() {
  if (cachedMod) return cachedMod;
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
  cachedMod = await import(
    `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text, "utf8").toString("base64")}`
  );
  return cachedMod;
}

const probeHighlight = HighlightStyle.define([
  { tag: tags.emphasis, class: "tok-emphasis" },
  { tag: tags.link, class: "tok-link" },
  { tag: tags.keyword, class: "tok-keyword" },
  { tag: tags.typeName, class: "tok-typeName" },
  { tag: tags.tagName, class: "tok-tagName" },
  { tag: tags.operator, class: "tok-operator" },
  { tag: tags.bracket, class: "tok-bracket" },
  { tag: tags.comment, class: "tok-comment" },
  { tag: tags.meta, class: "tok-meta" },
]);

function collectHighlights(tree, doc) {
  const spans = [];
  highlightTree(tree, probeHighlight, (from, to, classes) => {
    spans.push({ from, to, text: doc.slice(from, to), classes });
  });
  return spans;
}

function collectNodes(tree, doc) {
  const nodes = [];
  tree.iterate({
    enter(ref) {
      nodes.push({ name: ref.name, from: ref.from, to: ref.to, text: doc.slice(ref.from, ref.to) });
    },
  });
  return nodes;
}

test("multi-line $$ block math isolates underscores/brackets/escapes and applies nested LaTeX highlight", async () => {
  const { tydoraMarkdownLanguage } = await loadLanguageModule();

  const doc = [
    "# LatticeFold",
    "",
    "$$",
    "\\mathcal{R}_{\\mathsf{evalccs}}^{B} := \\left\\{",
    "\\left(\\mathsf{pp};\\",
    "\\mathbbm{x} = (\\vec{\\mathbf{r}}, \\mathsf{cm}, \\hat{\\mathbf{v}},",
    "[\\mathbf{u}_j]_{j = 1}^{t}, \\mathbb{x}_{\\mathsf{ccs}}, \\mathbf{h});\\",
    "z\\right)",
    "\\ :\\",
    "\\begin{aligned}",
    "  & z = \\mathbf G Z,\\ f=\\mathsf{NTT}(z),\\\\",
    "  & \\bigcirc_{i = -(B-1)}^{B-1} (f + \\hat{i}) = \\hat{0}, \\\\",
    "  & \\mathsf{mle}\\left[f\\right](\\vec{\\mathbf{r}}) = \\hat{\\mathbf{v}}",
    "\\end{aligned}",
    "\\right\\}",
    "$$",
  ].join("\n");

  const tree = tydoraMarkdownLanguage.parser.parse(doc);
  const nodes = collectNodes(tree, doc);
  const spans = collectHighlights(tree, doc);

  assert.ok(nodes.some((n) => n.name === "ATXHeading1"), "标题应正常解析");
  assert.ok(nodes.some((n) => n.name === "BlockMath"), "应解析出 BlockMath");
  assert.ok(!nodes.some((n) => n.name === "Emphasis"), "公式内下划线不应被识别为 Emphasis");
  assert.ok(!nodes.some((n) => n.name === "Link"), "公式内 [...](...) 不应被识别为 Link");
  assert.ok(!nodes.some((n) => n.name === "Escape"), "公式内反斜杠不应被识别为 Markdown Escape");
  assert.ok(!nodes.some((n) => n.name === "Superscript"), "公式内 ^ 不应被识别为 Markdown Superscript");

  assert.ok(!spans.some((s) => s.classes.includes("tok-emphasis")), "高亮结果中不应出现斜体");
  assert.ok(!spans.some((s) => s.classes.includes("tok-link")), "高亮结果中不应出现链接");
  assert.ok(spans.some((s) => s.text === "\\begin" && s.classes.includes("tok-keyword")), "\\begin 应高亮为 keyword");
  assert.ok(spans.some((s) => s.text === "aligned" && s.classes.includes("tok-typeName")), "环境名 aligned 应高亮为 typeName");
  assert.ok(spans.some((s) => s.text === "\\mathcal" && s.classes.includes("tok-tagName")), "\\mathcal 应高亮为 tagName");
  assert.ok(spans.some((s) => s.text === "_" && s.classes.includes("tok-operator")), "_ 应高亮为 operator");
  assert.ok(spans.some((s) => s.text === "$$" && s.classes.includes("tok-meta")), "$$ 应高亮为 meta");
});

test("single-line block math and inline math preserve surrounding Markdown emphasis", async () => {
  const { tydoraMarkdownLanguage } = await loadLanguageModule();

  const doc = [
    "$$a_1 + b_2 = c^3$$",
    "",
    "给定 $x_1 + y_2 = [f](z)$ 以及 _正常斜体_ 和 *星号斜体*。",
  ].join("\n");

  const tree = tydoraMarkdownLanguage.parser.parse(doc);
  const nodes = collectNodes(tree, doc);
  const spans = collectHighlights(tree, doc);

  assert.ok(nodes.some((n) => n.name === "BlockMath" && n.text === "$$a_1 + b_2 = c^3$$"));
  assert.ok(nodes.some((n) => n.name === "InlineMath" && n.text === "$x_1 + y_2 = [f](z)$"));
  assert.ok(!nodes.some((n) => n.name === "Link"), "行内公式内的 [f](z) 不应误判为链接");

  const emphasisNodes = nodes.filter((n) => n.name === "Emphasis").map((n) => n.text);
  assert.deepEqual(emphasisNodes, ["_正常斜体_", "*星号斜体*"]);
  assert.ok(spans.some((s) => s.text === "_" && s.classes.includes("tok-operator")));
});

test("math boundary guards avoid false positives on currency, escapes, inline code, and unclosed fences", async () => {
  const { tydoraMarkdownLanguage } = await loadLanguageModule();

  const doc = [
    "价格 $100 和 $200 不应识别为公式。",
    "",
    "转义 \\$a_1 + b_2\\$ 不应识别为公式。",
    "",
    "行内代码 `$a_1 + b_2$` 保持为代码。",
    "",
    "$$",
    "\\mathcal{R}_1",
    "",
    "## 未闭合后的标题",
  ].join("\n");

  const tree = tydoraMarkdownLanguage.parser.parse(doc);
  const nodes = collectNodes(tree, doc);

  assert.ok(!nodes.some((n) => n.name === "InlineMath"), "货币、转义和代码段内不应产生 InlineMath");
  assert.ok(!nodes.some((n) => n.name === "BlockMath"), "未闭合 $$ 不应产生 BlockMath");
  assert.ok(nodes.some((n) => n.name === "InlineCode" && n.text === "`$a_1 + b_2$`"));
  assert.ok(nodes.some((n) => n.name === "ATXHeading2" && n.text === "## 未闭合后的标题"));
});

test("block math inside blockquote preserves % comment line boundary", async () => {
  const { tydoraMarkdownLanguage } = await loadLanguageModule();

  const doc = [
    "> $$",
    "> a_1 % note",
    "> \\alpha + b_2",
    "> $$",
  ].join("\n");

  const tree = tydoraMarkdownLanguage.parser.parse(doc);
  const nodes = collectNodes(tree, doc);
  const spans = collectHighlights(tree, doc);

  assert.ok(nodes.some((n) => n.name === "BlockMath"));
  assert.ok(!nodes.some((n) => n.name === "Emphasis"));
  assert.ok(spans.some((s) => s.text === "% note" && s.classes.includes("tok-comment")));
  assert.ok(spans.some((s) => s.text === "\\alpha" && s.classes.includes("tok-tagName")), "下一行命令不应被前一行 % 注释吞掉");
});
