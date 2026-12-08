import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeColorParam,
  decodeFontParam,
  isValidTemplateSource,
  renderTydoraMarkdown,
  stripCssImportant,
  templateErrorHtml,
} from "../server/dist/shared.mjs";

const SAMPLE_PALETTE = [
  { id: "red", color: "#e03131" },
  { id: "yellow", color: "#ffe066" },
];

test("stripCssImportant removes trailing !important and trims whitespace", () => {
  assert.equal(
    stripCssImportant('"Google Sans Text", sans-serif !important'),
    '"Google Sans Text", sans-serif',
  );
  assert.equal(stripCssImportant("  rgb(31, 31, 31) !IMPORTANT  "), "rgb(31, 31, 31)");
  assert.equal(stripCssImportant("KaiTi"), "KaiTi");
});

test("decodeFontParam rejects !important and CSS injection while allowing valid font stacks", () => {
  assert.equal(decodeFontParam('"Google Sans Text", sans-serif !important'), null);
  assert.equal(decodeFontParam("var(--font-sans)"), null);
  assert.equal(
    decodeFontParam(stripCssImportant('"Google Sans Text", sans-serif !important')),
    '"Google Sans Text", sans-serif',
  );
  assert.equal(decodeFontParam("LiSu"), "LiSu");
});

test("decodeColorParam rejects non-color CSS keywords and !important", () => {
  assert.equal(decodeColorParam("inherit", SAMPLE_PALETTE), null);
  assert.equal(decodeColorParam("transparent", SAMPLE_PALETTE), null);
  assert.equal(decodeColorParam("currentColor", SAMPLE_PALETTE), null);
  assert.equal(decodeColorParam("var(--gm3-sys-color-on-surface)", SAMPLE_PALETTE), null);
  assert.equal(decodeColorParam("rgb(31, 31, 31) !important", SAMPLE_PALETTE), null);
  assert.equal(decodeColorParam("red", SAMPLE_PALETTE), "#e03131");
  assert.equal(decodeColorParam("rgb(31, 31, 31)", SAMPLE_PALETTE), "rgb(31, 31, 31)");
});

test("isValidTemplateSource stays consistent with decodeFontParam for Font + inline math", () => {
  assert.equal(
    isValidTemplateSource('{{Font|"Google Sans Text", sans-serif !important|$2^{16} = 65,536$}}'),
    false,
  );
  assert.equal(
    isValidTemplateSource('{{Font|"Google Sans Text", sans-serif|$2^{16} = 65,536$}}'),
    true,
  );
});

test("renderTydoraMarkdown hydrates fallback <span data-font> with quoted font stack", () => {
  const { html } = renderTydoraMarkdown('<span data-font="&quot;PingFang SC&quot;, sans-serif">文字</span>');
  assert.match(html, /font-family:/);
  assert.match(html, /文字/);
});

test("templateErrorHtml distinguishes nested template vs malformed Ruby parameters", () => {
  assert.match(
    templateErrorHtml("{{Ruby|満喫|}}", "Ruby"),
    /data-reason="⚠ 错误：模板写法无法解析"/,
  );
  assert.match(
    templateErrorHtml("{{Ruby|a|b|c}}", "Ruby"),
    /data-reason="⚠ 错误：模板写法无法解析"/,
  );
  assert.match(
    templateErrorHtml("{{Ruby|{{Ruby|a|b}}|c}}", "Ruby"),
    /data-reason="⚠ 错误：本体里不能再放模板"/,
  );
});

test("renderTydoraMarkdown preserves data-template-error and data-reason after AST sanitization", () => {
  const { html: malformed } = renderTydoraMarkdown("{{Ruby|a|b|c}}");
  assert.match(malformed, /<span\b[^>]*data-template-error/);
  assert.match(malformed, /data-reason="⚠ 错误：模板写法无法解析"/);

  const { html: nested } = renderTydoraMarkdown("{{Ruby|{{Ruby|a|b}}|c}}");
  assert.match(nested, /<span\b[^>]*data-template-error/);
  assert.match(nested, /data-reason="⚠ 错误：本体里不能再放模板"/);
});
