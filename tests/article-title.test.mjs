import test from "node:test";
import assert from "node:assert/strict";
import {
  extractArticleH1s,
  extractFirstArticleH1,
  resolveArticleTitle,
} from "../server/dist/shared.mjs";

test("lists every valid top-level H1 with the same parser and preserves first-H1 semantics", () => {
  const body = "---\ntitle: YAML\n---\n> # 引用\n\n# 第一 **标题**\n\n```md\n# 代码\n```\n\n第二标题\n===\n\n#   \n\n# 第三标题";
  assert.deepEqual(extractArticleH1s(body), [
    { text: "第一 标题", line: 6 },
    { text: "第二标题", line: 12 },
    { text: "第三标题", line: 17 },
  ]);
  assert.deepEqual(extractFirstArticleH1(body), extractArticleH1s(body)[0]);
  assert.deepEqual(extractArticleH1s(), []);
});

test("extracts an ATX H1 after other blocks and reports its original line", () => {
  const body = "介绍段落。\n\n# 第一篇 **文章** ###\n\n正文";
  assert.deepEqual(extractFirstArticleH1(body), { text: "第一篇 文章", line: 3 });
  assert.deepEqual(resolveArticleTitle({ slug: "file", metadataTitle: "备用", body }), {
    displayTitle: "第一篇 文章",
    source: "h1",
    headingLine: 3,
  });
});

test("extracts Setext H1 and counts Frontmatter and CRLF lines", () => {
  const body = "---\r\n# Frontmatter 伪标题\r\ntitle: YAML 标题\r\n---\r\n引言\r\n\r\n**日本語** ノート\r\n===\r\n";
  assert.deepEqual(extractFirstArticleH1(body), { text: "日本語 ノート", line: 7 });
});

test("Frontmatter comments and fields never become the article H1", () => {
  const body = '---\n# 伪标题\ntitle: YAML 标题\npaper: {"title":"原论文"}\n---\n# 正文标题\n';
  assert.deepEqual(extractFirstArticleH1(body), { text: "正文标题", line: 6 });
});

test("ignores headings in fenced and indented code blocks", () => {
  const body = "```md\n# 围栏伪标题\n```\n\n~~~\n另一个伪标题\n===\n~~~\n\n    # 缩进代码标题\n\n# 真正标题";
  assert.deepEqual(extractFirstArticleH1(body), { text: "真正标题", line: 12 });
});

test("ignores H1 examples nested in blockquotes and lists", () => {
  const body = "> # 引用论文标题\n>\n> 引用 Setext\n> ===\n\n- # 列表示例\n- 项目\n\n  列表 Setext\n  ===\n\n# 文章标题";
  assert.deepEqual(extractFirstArticleH1(body), { text: "文章标题", line: 12 });
});

test("selects only the first of multiple valid top-level H1 headings", () => {
  const body = "# 第一标题\n\n正文\n\n# 第二标题";
  assert.deepEqual(extractFirstArticleH1(body), { text: "第一标题", line: 1 });
});

test("skips empty H1 headings and continues to a later valid H1", () => {
  const body = "#\n\n# ###\n\n# **   **\n\n有效标题\n===";
  assert.deepEqual(extractFirstArticleH1(body), { text: "有效标题", line: 7 });
});

test("ignores lower-level headings, raw HTML H1 and malformed ATX text", () => {
  const body = "<h1>HTML 标题</h1>\n\n## 二级标题\n\n#不是标题\n\n# Markdown 标题";
  assert.deepEqual(extractFirstArticleH1(body), { text: "Markdown 标题", line: 7 });
});

test("normalizes Markdown inline formatting, links, images and WikiLinks", () => {
  const body = "# **粗体** *斜体* `code` [链接](https://example.com) [[target|双链]] ![图片](image.png)";
  assert.deepEqual(extractFirstArticleH1(body), {
    text: "粗体 斜体 code 链接 双链 图片",
    line: 1,
  });
});

test("normalizes nested Tydora templates and Ruby using the base text", () => {
  const body = "# {{Hilite|yellow|{{Color|red|{{Ruby|漢字|かんじ}}}}}} {{Ruby|東京|とうきょう}}";
  assert.deepEqual(extractFirstArticleH1(body), { text: "漢字 東京", line: 1 });
});

test("preserves Unicode and collapses heading whitespace", () => {
  assert.deepEqual(extractFirstArticleH1("#   中文   Café   🚀   "), {
    text: "中文 Café 🚀",
    line: 1,
  });
});

test("uses trimmed metadata only when no valid H1 exists", () => {
  assert.deepEqual(resolveArticleTitle({ slug: "folder/file", metadataTitle: "  备用标题  ", body: "正文" }), {
    displayTitle: "备用标题",
    source: "metadata",
    headingLine: null,
  });
  assert.deepEqual(resolveArticleTitle({ slug: "folder/file", metadataTitle: "备用标题", body: "#   " }), {
    displayTitle: "备用标题",
    source: "metadata",
    headingLine: null,
  });
});

test("falls back to the trimmed final slug component, then the fixed fallback", () => {
  assert.deepEqual(resolveArticleTitle({ slug: "folder/  中文 slug  ", metadataTitle: " \t " }), {
    displayTitle: "中文 slug",
    source: "slug",
    headingLine: null,
  });
  for (const slug of ["", "   ", "folder/"]) {
    assert.deepEqual(resolveArticleTitle({ slug }), {
      displayTitle: "未命名文章",
      source: "fallback",
      headingLine: null,
    });
  }
});

test("document title wins over the first H1 and envelope without promoting the original paper", () => {
  const paper = 'paper: {"schema":1,"title":"原论文标题"}';
  const body = `---\ntitle: "  YAML 标题  " # comment\n${paper}\n---\n# 正文`;
  const input = Object.freeze({ slug: "notes/paper-reading", metadataTitle: "旧标题", body });
  assert.deepEqual(resolveArticleTitle(input), {
    displayTitle: "YAML 标题",
    source: "frontmatter",
    headingLine: null,
  });
  assert.deepEqual(extractFirstArticleH1(body), { text: "正文", line: 5 });
  assert.equal(resolveArticleTitle({ slug: input.slug, body: `---\n${paper}\n---\n正文` }).displayTitle, "paper-reading");
});

test("empty, ambiguous, invalid and non-string YAML titles preserve H1 line numbers and fallbacks", () => {
  for (const value of ["", "'  '", "null", "~", "true", "42", "[one]", "{key: value}", "'broken", "one\ntitle: two"]) {
    const prefix = `---\r\ntitle: ${value}\r\n...\r\n`;
    const input = { slug: "dir/old", metadataTitle: "备用", body: prefix + "# 内容" };
    assert.deepEqual(resolveArticleTitle(input), {
      displayTitle: "内容", source: "h1", headingLine: prefix.split("\n").length,
    });
    assert.equal(resolveArticleTitle({ ...input, body: prefix }).source, "metadata");
  }
});

test("handles missing and malformed optional runtime input without mutating input", () => {
  const input = Object.freeze({ slug: "safe-name", metadataTitle: 42, body: { text: "# 非字符串" } });
  const snapshot = JSON.stringify(input);
  assert.deepEqual(resolveArticleTitle(input), {
    displayTitle: "safe-name",
    source: "slug",
    headingLine: null,
  });
  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(extractFirstArticleH1(), null);
  assert.equal(extractFirstArticleH1(null), null);
  assert.equal(extractFirstArticleH1(""), null);
});
