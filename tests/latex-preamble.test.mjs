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

test("bbm and dsfont packages render \\mathbbm{1}, \\mathbbm{0}, \\mathbbm{a}, \\mathbbm{R}, and \\mathds{1} cleanly", () => {
  const doc = [
    "---",
    "title: Indicator",
    "latex: |",
    "  \\usepackage{bbm, dsfont}",
    "---",
    "",
    "指示函数 $\\mathbbm{1}_{A}(x)$、无花括号 $\\mathbbm 1$、数字 $\\mathbbm{0}$、小写 $\\mathbbm{a}$、大写 $\\mathbbm{R}$、dsfont $\\mathds{1}$ 与 $\\mathbbmss{1}$。",
  ].join("\n");

  const res = renderTydoraMarkdown(doc);
  assert.equal(res.hasMath, true);
  assert.equal(res.html.includes("katex-error"), false, `Unexpected katex-error: ${res.html}`);
  assert.equal(res.html.includes("color:#cc0000"), false, `Unexpected undefined macro: ${res.html}`);
  // \mathbbm{1} / \mathds{1} / \mathbbmss{1} 应展开为 1 + 负间距 + l 的双线 1，而非退化为普通 1
  assert.match(res.html, /margin-right:-0\.2333em/);
  // \mathbbm{R} 仍走原生 KaTeX mathbb
  assert.match(res.html, /<span class="mord mathbb">R<\/span>/);
  // \mathbbm{0} / \mathbbm{a} 映射到 Unicode 双线字符
  assert.equal(res.html.includes("𝟘"), true);
  assert.equal(res.html.includes("𝕒"), true);
});
