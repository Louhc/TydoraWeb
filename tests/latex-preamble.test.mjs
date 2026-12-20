import test from "node:test";
import assert from "node:assert/strict";
import {
  extractLatexPreamble,
  parseFrontmatter,
  parseLatexPreamble,
  patchFrontmatterLatex,
  renderTydoraMarkdown,
} from "../server/dist/shared.mjs";

test("parseLatexPreamble parses \\usepackage, \\newcommand, \\DeclareMathOperator, \\def, and comments", () => {
  const src = [
    "% comment with \\newcommand{\\ignored}{X}",
    "\\usepackage{amsmath, bm, physics, tikz}",
    "\\DeclareMathOperator{\\negl}{negl}",
    "\\DeclareMathOperator*{\\argmax}{arg\\,max}",
    "\\newcommand{\\Rq}{\\mathcal{R}_q} % inline comment",
    "\\newcommand*{\\inner}[2]{\\langle #1, #2 \\rangle}",
    "\\providecommand{\\Rq}{\\text{should-not-override}}",
    "\\def\\sample{\\xleftarrow{\\$}}",
  ].join("\n");

  const res = parseLatexPreamble(src);
  assert.deepEqual(res.enabledPackages, ["amsmath", "bm", "physics"]);
  assert.deepEqual(res.unsupportedPackages, ["tikz"]);
  assert.equal(res.macroCount, 5);
  assert.equal(res.macros["\\bm"], "\\boldsymbol{#1}");
  assert.equal(res.macros["\\abs"], "\\left|#1\\right|");
  assert.equal(res.macros["\\negl"], "\\operatorname{negl}");
  assert.equal(res.macros["\\argmax"], "\\operatorname*{arg\\,max}");
  assert.equal(res.macros["\\Rq"], "\\mathcal{R}_q");
  assert.equal(res.macros["\\inner"], "\\langle #1, #2 \\rangle");
  assert.equal(res.macros["\\sample"], "\\xleftarrow{\\$}");
  assert.equal(res.macros["\\ignored"], undefined);
  assert.deepEqual(res.warnings, []);
});

test("extractLatexPreamble and patchFrontmatterLatex roundtrip literal YAML block scalar cleanly", () => {
  const initial = "---\ntitle: MLWE\ntags: [crypto]\n---";
  const preamble = "\\usepackage{bm}\n\\newcommand{\\Rq}{\\mathcal{R}_q}\n\\newcommand{\\sample}{\\xleftarrow{\\$}}";

  const patched = patchFrontmatterLatex(initial, preamble);
  assert.match(patched, /latex: \|\n  \\usepackage\{bm\}/);
  assert.equal(parseFrontmatter(patched).kind, "normal");
  assert.equal(extractLatexPreamble(patched), preamble);

  // 更新已有 latex 字段
  const updated = patchFrontmatterLatex(patched, "\\DeclareMathOperator{\\negl}{negl}");
  assert.equal(extractLatexPreamble(updated), "\\DeclareMathOperator{\\negl}{negl}");

  // 清空时移除 latex 字段，保留其他字段
  const cleared = patchFrontmatterLatex(updated, "   \n  ");
  assert.equal(extractLatexPreamble(cleared), "");
  assert.equal(cleared.includes("latex:"), false);
  assert.equal(cleared.includes("title: MLWE"), true);
});

test("renderTydoraMarkdown applies YAML latex preamble macros to inline & block math without leaking across documents", () => {
  const docWithMacros = [
    "---",
    "title: Crypto Notes",
    "latex: |",
    "  \\usepackage{bm}",
    "  \\DeclareMathOperator{\\negl}{negl}",
    "  \\newcommand{\\Rq}{\\mathcal{R}_q}",
    "  \\newcommand{\\inner}[2]{\\langle #1, #2 \\rangle}",
    "---",
    "",
    "向量 $\\bm{s} \\in \\Rq^n$ 与内积 $\\inner{\\bm{a}}{\\bm{s}}$：",
    "",
    "$$\\negl(\\lambda) + \\sum_{i=1}^{n} \\bm{x}_i$$",
  ].join("\n");

  const r1 = renderTydoraMarkdown(docWithMacros);
  assert.equal(r1.hasMath, true);
  assert.equal(r1.html.includes("katex-error"), false, `Unexpected katex-error in HTML: ${r1.html}`);
  assert.equal(r1.html.includes("color:#cc0000"), false, `Unexpected red undefined macro in HTML: ${r1.html}`);
  assert.equal(r1.html.includes("katex-display"), true);
  assert.equal(r1.html.includes("op-limits"), true);
  assert.match(r1.html, /negl/);

  // 另一篇没有声明 \Rq 的文档不得继承前一篇的宏（KaTeX throwOnError:false 会红字标出未定义命令）
  const docWithoutMacros = "---\ntitle: Plain\n---\n\n$\\Rq$\n";
  const r2 = renderTydoraMarkdown(docWithoutMacros);
  assert.equal(
    r2.html.includes("color:#cc0000") || r2.html.includes("katex-error"),
    true,
    "Macros should not leak to documents without latex preamble",
  );
});
