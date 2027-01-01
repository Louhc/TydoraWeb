import test from "node:test";
import assert from "node:assert/strict";
import { formatLatexMath, findMathRangeAtOffset } from "../server/dist/shared.mjs";

test("formatLatexMath expands single-line aligned and matrix environments with 2-space indent", () => {
  const raw = "\\begin{aligned}a&=b+c\\\\d&=e-f\\end{aligned}";
  const formatted = formatLatexMath(raw, { block: true });
  assert.equal(
    formatted,
    [
      "\\begin{aligned}",
      "  a &= b + c \\\\",
      "  d &= e - f",
      "\\end{aligned}",
    ].join("\n"),
  );
});

test("formatLatexMath preserves rowbreak spacing options and nested environments", () => {
  const raw = "\\begin{cases}x^2+1,&\\text{if  x > 0}\\\\[4pt]\\begin{pmatrix}1&0\\\\0&1\\end{pmatrix},&\\text{otherwise}\\end{cases}";
  const formatted = formatLatexMath(raw, { block: true });
  assert.equal(
    formatted,
    [
      "\\begin{cases}",
      "  x^2 + 1, & \\text{if  x > 0} \\\\[4pt]",
      "  \\begin{pmatrix}",
      "    1 & 0 \\\\",
      "    0 & 1",
      "  \\end{pmatrix},",
      "  & \\text{otherwise}",
      "\\end{cases}",
    ].join("\n"),
  );
});

test("formatLatexMath keeps unary minus, compact scripts, decimals, and verbatim text intact", () => {
  const raw = "f(x,y)=e^{-x}+\\frac{-b\\pm\\sqrt{b^{2}-4ac}}{2a}+\\text{a+b =  c}+1,000";
  const formatted = formatLatexMath(raw, { block: false });
  assert.equal(
    formatted,
    "f(x, y) = e^{-x} + \\frac{-b \\pm \\sqrt{b^{2} - 4ac}}{2a} + \\text{a+b =  c} + 1,000",
  );
});

test("formatLatexMath collapses multiline inline math unless comments are present", () => {
  assert.equal(formatLatexMath("x^2 +\n  y^2 = z^2", { block: false }), "x^2 + y^2 = z^2");
  const withComment = "x^2 + y^2 % pythagoras\n= z^2";
  assert.equal(formatLatexMath(withComment, { block: false }), "x^2 + y^2 % pythagoras\n= z^2");
});

test("findMathRangeAtOffset locates inline and block math while skipping frontmatter and code", () => {
  const md = [
    "---",
    "title: $ignored$",
    "---",
    "",
    "Inline code `$not_math$` and real $x^2 + y^2$ here.",
    "",
    "```tex",
    "$$\\alpha + \\beta$$",
    "```",
    "",
    "$$",
    "\\sum_{i=1}^n i",
    "$$",
  ].join("\n");

  const fakeInline = md.indexOf("$not_math$") + 3;
  assert.equal(findMathRangeAtOffset(md, fakeInline), null);

  const realInlineStart = md.indexOf("$x^2 + y^2$");
  const inlineHit = findMathRangeAtOffset(md, realInlineStart + 4);
  assert.deepEqual(inlineHit, {
    from: realInlineStart,
    to: realInlineStart + "$x^2 + y^2$".length,
    latex: "x^2 + y^2",
    block: false,
  });

  const codeBlockMath = md.indexOf("\\alpha");
  assert.equal(findMathRangeAtOffset(md, codeBlockMath), null);

  const realBlockStart = md.indexOf("$$\n\\sum");
  const blockHit = findMathRangeAtOffset(md, realBlockStart + 6);
  assert.deepEqual(blockHit, {
    from: realBlockStart,
    to: md.length,
    latex: "\\sum_{i=1}^n i",
    block: true,
  });
});
