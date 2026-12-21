import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";

const built = await build({
  stdin: {
    contents: `export { rewriteBracketMathInText, stripMathDelimiters, matchInlineMathAt, scanBlockMathLiterals } from "./src/Editor/extensions/math.ts";`,
    resolveDir: path.resolve("."),
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  plugins: [
    {
      name: "stub-tiptap",
      setup(b) {
        b.onResolve({ filter: /^(@tiptap\/|markdown-it|katex)/ }, (args) => ({
          path: args.path,
          namespace: "stub",
        }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents:
            "export const Extension = { create: () => ({}) }; export const BlockMath = {}; export const InlineMath = {}; export const Fragment = {}; export const NodeSelection = class {}; export const Selection = {}; export const TextSelection = {}; export const Plugin = class {}; export default { render() {} };",
          loader: "js",
        }));
      },
    },
  ],
});

const moduleCode = built.outputFiles[0].text;
const mathMod = await import(
  `data:text/javascript;base64,${Buffer.from(moduleCode, "utf8").toString("base64")}`
);

const {
  rewriteBracketMathInText,
  stripMathDelimiters,
  matchInlineMathAt,
  scanBlockMathLiterals,
} = mathMod;

test("rewrites ChatGPT inline \\(...\\) and block \\[...\\] with inner spaces and nested parens/brackets", () => {
  const input = [
    "设函数 \\( f(x) = (a + b)^2 \\)，满足 \\( x \\in (0, 1) \\)。",
    "",
    "\\[",
    "f(x) = \\begin{cases} 1, & x \\in [0, 1] \\\\ 0, & \\text{otherwise} \\end{cases}",
    "\\]",
    "",
    "单行块公式：\\[ x \\in [0, 1] \\]",
  ].join("\n");

  const out = rewriteBracketMathInText(input);
  assert.equal(
    out,
    [
      "设函数 $f(x) = (a + b)^2$，满足 $x \\in (0, 1)$。",
      "",
      "$$",
      "f(x) = \\begin{cases} 1, & x \\in [0, 1] \\\\ 0, & \\text{otherwise} \\end{cases}",
      "$$",
      "",
      "单行块公式：$$x \\in [0, 1]$$",
    ].join("\n"),
  );
});

test("handles CRLF, indented list blocks, blockquotes, and multi-line opening/closing content", () => {
  const input = [
    "- 列表公式：",
    "  \\[",
    "  E = mc^2",
    "  \\]",
    "> \\[",
    "> a^2 + b^2 = c^2",
    "> \\]",
    "\\[ x = 1",
    "y = 2 \\]",
  ].join("\r\n");

  const out = rewriteBracketMathInText(input);
  assert.equal(
    out,
    [
      "- 列表公式：",
      "  $$",
      "  E = mc^2",
      "  $$",
      "> $$",
      "> a^2 + b^2 = c^2",
      "> $$",
      "$$",
      "x = 1",
      "y = 2",
      "$$",
    ].join("\n"),
  );
});

test("guards fenced code blocks, inline code spans, escaped backslashes, and trailing digits", () => {
  const input = [
    "行内代码 `\\(x\\)` 与 `\\[y\\]` 不改，但 \\(x\\)2 应补空格，\\\\(not math\\\\) 不改。",
    "```latex",
    "\\(a + b\\)",
    "\\[",
    "c + d",
    "\\]",
    "```",
    "围栏外 \\(z\\) 恢复转换。",
  ].join("\n");

  const out = rewriteBracketMathInText(input);
  assert.equal(
    out,
    [
      "行内代码 `\\(x\\)` 与 `\\[y\\]` 不改，但 $x$ 2 应补空格，\\\\(not math\\\\) 不改。",
      "```latex",
      "\\(a + b\\)",
      "\\[",
      "c + d",
      "\\]",
      "```",
      "围栏外 $z$ 恢复转换。",
    ].join("\n"),
  );
});

test("stripMathDelimiters handles \\(...\\) as well as \\[...\\] and $ delimiters", () => {
  assert.equal(stripMathDelimiters("\\( x + 1 \\)"), "x + 1");
  assert.equal(stripMathDelimiters("\\[ E = mc^2 \\]"), "E = mc^2");
  assert.equal(stripMathDelimiters("$$ a^2 $$"), "a^2");
});

test("matchInlineMathAt skips escaped \\$ inside inline math without phase-shifting subsequent formulas", () => {
  const line =
    "其中 $\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}$，$\\mathbf{s} \\leftarrow \\chi^n$，$\\mathbf{e} \\leftarrow \\chi^m$，$\\mathbf{u} \\xleftarrow{\\$} \\mathcal{R}_q^m$。";
  const found = [];
  for (let i = 0; i < line.length; ) {
    const m = matchInlineMathAt(line, i);
    if (m) {
      found.push(m.latex);
      i = m.end;
    } else {
      i++;
    }
  }
  assert.deepEqual(found, [
    "\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}",
    "\\mathbf{s} \\leftarrow \\chi^n",
    "\\mathbf{e} \\leftarrow \\chi^m",
    "\\mathbf{u} \\xleftarrow{\\$} \\mathcal{R}_q^m",
  ]);
});

test("matchInlineMathAt respects currency, trailing digits, even backslashes, and $$ exclusion", () => {
  assert.equal(matchInlineMathAt("价格 $5 到 $10", 3), null);
  assert.equal(matchInlineMathAt("$x$2", 0), null);
  assert.equal(matchInlineMathAt("$$x$$", 0), null);
  assert.equal(matchInlineMathAt("$$x$$", 1), null);
  assert.deepEqual(matchInlineMathAt("$a\\\\$", 0), { end: 5, latex: "a\\\\" });
  assert.equal(matchInlineMathAt("\\$x$", 1), null);
  assert.deepEqual(matchInlineMathAt("\\\\$x$", 2), { end: 5, latex: "x" });
});

test("scanBlockMathLiterals parses mid-line $$...$$ and allows escaped \\$ inside", () => {
  const line =
    "分布：$$(\\mathbf{A}, \\mathbf{A}\\mathbf{s} + \\mathbf{e} \\bmod q) \\quad \\text{与} \\quad (\\mathbf{A}, \\mathbf{u})$$其中 $$\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}$$";
  const lits = scanBlockMathLiterals(line);
  assert.deepEqual(
    lits.map((x) => x.latex),
    [
      "(\\mathbf{A}, \\mathbf{A}\\mathbf{s} + \\mathbf{e} \\bmod q) \\quad \\text{与} \\quad (\\mathbf{A}, \\mathbf{u})",
      "\\mathbf{A} \\xleftarrow{\\$} \\mathcal{R}_q^{m \\times n}",
    ],
  );
});
