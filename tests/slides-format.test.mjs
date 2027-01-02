import test from "node:test";
import assert from "node:assert/strict";
import { SLIDE_EXPORT_FIXTURES } from "./fixtures/slides-export.mjs";
import {
  createInitialSlideDeck,
  createPaperMeta,
  extractDocumentDate,
  extractLatexPreamble,
  extractSlideTocFromMarkdown,
  isValidSlideBackground,
  parseFrontmatter,
  parseSlideDeck,
  parseSlidePageFrontmatter,
  patchSlideDeckMeta,
  patchSlidePageMeta,
  readDocumentMetadata,
  renderTydoraMarkdown,
} from "../server/dist/shared.mjs";

function deckWithBody(body, eol = "\n") {
  return ["---", "type: slides", "---", body].join(eol);
}

function comparableDeck(deck) {
  return {
    ...deck,
    slides: deck.slides.map((slide) => ({ ...slide, markdown: slide.markdown.replace(/\r\n/g, "\n") })),
  };
}

test("slides frontmatter is a distinct document kind and rejects paper conflicts", () => {
  const slides = parseFrontmatter("---\ntype: slides\ntags: [demo]\n---");
  assert.equal(slides.kind, "slides");
  assert.deepEqual(slides.fields.map((field) => field.key), ["type", "tags"]);

  const ordinary = parseFrontmatter("---\ntype: report\ntags: [demo]\n---");
  assert.equal(ordinary.kind, "normal");
  const paper = parseFrontmatter(`---\npaper: ${JSON.stringify(createPaperMeta("Paper"))}\n---`);
  assert.equal(paper.kind, "paper");

  const conflict = parseFrontmatter(`---\ntype: slides\npaper: ${JSON.stringify(createPaperMeta("Conflict"))}\n---`);
  assert.equal(conflict.kind, "invalid");
  assert.equal(conflict.line, 2);
  assert.match(conflict.reason, /不能同时存在/);
});

test("deck parser applies document defaults and preserves ordered raw slide markdown", () => {
  const raw = deckWithBody("# Cover\n\n---\nlayout: center\nbackground: \"#101827\"\nclass: lead\n---\n## Center\n");
  const original = raw;
  const deck = parseSlideDeck(raw);
  assert.equal(raw, original);
  assert.equal(deck.type, "slides");
  assert.deepEqual(deck.meta, { theme: "auto", aspectRatio: "16:9" });
  assert.deepEqual(deck.errors, []);
  assert.equal(deck.slides.length, 2);
  assert.deepEqual(deck.slides.map((slide) => ({
    index: slide.index,
    id: slide.id,
    headingIdPrefix: slide.headingIdPrefix,
    layout: slide.layout,
    background: slide.background,
    className: slide.className,
  })), [
    { index: 0, id: "slide-1", headingIdPrefix: "slide-1-", layout: "cover", background: undefined, className: undefined },
    { index: 1, id: "slide-2", headingIdPrefix: "slide-2-", layout: "center", background: "#101827", className: "lead" },
  ]);
  assert.equal(deck.slides[0].markdown, "# Cover\n\n");
  assert.equal(deck.slides[1].markdown, "## Center\n");
  assert.deepEqual(parseSlideDeck(raw), deck);
});

test("document theme and every supported slide layout parse without mixing paper fields", () => {
  const raw = [
    "---",
    "type: slides",
    "theme: dark",
    'aspectRatio: "16:9"',
    "tags: [slides]",
    "---",
    "# Cover",
    "---",
    "layout: cover",
    "---",
    "Cover",
    "---",
    "layout: section",
    "class: compact",
    "---",
    "Section",
    "---",
    "layout: default",
    "---",
    "Default",
  ].join("\n");
  const deck = parseSlideDeck(raw);
  assert.deepEqual(deck.meta, { theme: "dark", aspectRatio: "16:9" });
  assert.deepEqual(deck.errors, []);
  assert.deepEqual(deck.slides.map((slide) => slide.layout), ["cover", "cover", "section", "default"]);
  assert.equal(deck.slides[2].className, "compact");
});

test("first slide defaults to cover, later slides default to default, and explicit layout wins", () => {
  const raw = deckWithBody("# Implicit cover\n---\n# Implicit default\n---\nlayout: default\n---\n# Explicit default");
  const original = raw;
  const deck = parseSlideDeck(raw);
  assert.deepEqual(deck.errors, []);
  assert.deepEqual(deck.slides.map((slide) => slide.layout), ["cover", "default", "default"]);
  assert.equal(raw, original);

  const explicitFirst = parseSlideDeck(deckWithBody("---\nlayout: default\n---\n# Explicit first"));
  assert.equal(explicitFirst.slides.length, 1);
  assert.equal(explicitFirst.slides[0].layout, "default");
  assert.deepEqual(explicitFirst.errors, []);

  const explicitCenter = parseSlideDeck(deckWithBody("---\nlayout: center\n---\n# Explicit center\n---\n# Later"));
  assert.deepEqual(explicitCenter.slides.map((slide) => slide.layout), ["center", "default"]);
});

test("fenced and indented separators stay in their original slide", () => {
  const body = [
    "# Code",
    "```md",
    "---",
    "layout: center",
    "---",
    "```",
    "~~~~text",
    "---",
    "~~~~",
    "    ---",
    "***",
    "___",
    "---",
    "After",
  ].join("\n");
  const deck = parseSlideDeck(deckWithBody(body));
  assert.deepEqual(deck.errors, []);
  assert.equal(deck.slides.length, 2);
  assert.equal(deck.slides[0].markdown, `${body.slice(0, body.lastIndexOf("\n---\nAfter"))}\n`);
  assert.match(deck.slides[0].markdown, /```md\n---\nlayout: center\n---\n```/);
  assert.match(deck.slides[0].markdown, /~~~~text\n---\n~~~~/);
  assert.match(deck.slides[0].markdown, /    ---\n\*\*\*\n___\n$/);
  assert.equal(deck.slides[1].markdown, "After");
});

test("LF and CRLF decks have equivalent semantics while preserving source newlines", () => {
  const body = "# One\r\n\r\n---\r\nlayout: center\r\n---\r\n## Two\r\n";
  const crlf = parseSlideDeck(deckWithBody(body, "\r\n"));
  const lf = parseSlideDeck(deckWithBody(body.replace(/\r\n/g, "\n"), "\n"));
  assert.deepEqual(comparableDeck(crlf), comparableDeck(lf));
  assert.match(crlf.slides[0].markdown, /\r\n/);
  assert.doesNotMatch(lf.slides[0].markdown, /\r/);
});

test("consecutive, leading and trailing separators report located empty-slide diagnostics", () => {
  const deck = parseSlideDeck(deckWithBody("---\n# One\n---\n---\n# Two\n---\n"));
  assert.equal(deck.slides.length, 2);
  assert.deepEqual(deck.slides.map((slide) => slide.markdown), ["# One\n", "# Two\n"]);
  assert.deepEqual(deck.errors.map((error) => error.line), [4, 7, 9]);
  assert.ok(deck.errors.every((error) => /空白 Slide/.test(error.message)));
  assert.ok(deck.errors.every((error) => error.code === "EMPTY_SLIDE"));

  const empty = parseSlideDeck(deckWithBody(""));
  assert.equal(empty.slides.length, 0);
  assert.equal(empty.errors.length, 1);
  assert.match(empty.errors[0].message, /空白 Slide/);
});

test("malformed document metadata returns diagnostics instead of choosing a document type", () => {
  const missing = parseSlideDeck("# No metadata");
  assert.equal(missing.slides.length, 0);
  assert.equal(missing.errors[0].line, 1);
  assert.match(missing.errors[0].message, /type: slides/);

  const unclosed = parseSlideDeck("---\ntype: slides\n# Body");
  assert.equal(unclosed.slides.length, 0);
  assert.match(unclosed.errors[0].message, /围栏/);

  const invalid = parseSlideDeck("---\ntype: slides\ntheme: sepia\naspectRatio: 4:3\n---\nBody");
  assert.deepEqual(invalid.meta, { theme: "auto", aspectRatio: "16:9" });
  assert.deepEqual(invalid.errors.map((error) => error.line), [3, 4]);
  assert.equal(invalid.slides.length, 1);
});

test("invalid slide metadata reports exact lines and never injects arbitrary values", () => {
  const deck = parseSlideDeck(deckWithBody([
    "# One",
    "---",
    "layout: diagonal",
    "background: \"javascript:alert(1)\"",
    "class: \"red; display: none\"",
    "footer: arbitrary",
    "---",
    "# Two",
  ].join("\n")));
  assert.equal(deck.slides.length, 2);
  assert.equal(deck.slides[1].layout, "default");
  assert.equal(deck.slides[1].background, undefined);
  assert.equal(deck.slides[1].className, undefined);
  assert.deepEqual(deck.errors.map((error) => error.line), [6, 7, 8, 9]);
  assert.match(deck.errors[3].message, /footer/);

  const malformed = parseSlideDeck(deckWithBody("# One\n---\nlayout: \"broken\n---\n# Two"));
  assert.equal(malformed.errors[0].line, 6);
  assert.match(malformed.errors[0].message, /未闭合/);
});

test("unclosed supported slide metadata stays in markdown and ordinary colon text is not consumed", () => {
  const unclosed = parseSlideDeck(deckWithBody("# One\n---\nlayout: center\n## Still content"));
  assert.equal(unclosed.slides.length, 2);
  assert.equal(unclosed.slides[1].layout, "default");
  assert.equal(unclosed.slides[1].markdown, "layout: center\n## Still content");
  assert.equal(unclosed.errors[0].line, 6);
  assert.match(unclosed.errors[0].message, /保留为正文/);

  const ordinary = parseSlideDeck(deckWithBody("# One\n---\nNote: this is prose\n## Two\n---\nThree"));
  assert.deepEqual(ordinary.errors, []);
  assert.equal(ordinary.slides.length, 3);
  assert.equal(ordinary.slides[1].markdown, "Note: this is prose\n## Two\n");
});

test("background validation accepts explicit MVP colors and image URLs only", () => {
  const valid = [
    "#abc",
    "#aabbccdd",
    "rgb(1, 2, 3)",
    "rgba(1, 2, 3, 0.5)",
    "hsl(120, 50%, 50%)",
    "transparent",
    "red",
    "rebeccapurple",
    "/assets/background.png",
    "https://example.com/background.webp",
    "http://example.com/background.jpg",
  ];
  const invalid = [
    "not-a-color",
    "url(https://example.com/a.png)",
    "javascript:alert(1)",
    "data:image/svg+xml;base64,AAAA",
    "//example.com/a.png",
    "/outside/a.png",
    "/assets/../secret.png",
    "rgb(999, 0, 0)",
    "#12",
    " #aabbcc",
  ];
  for (const value of valid) assert.equal(isValidSlideBackground(value), true, value);
  for (const value of invalid) assert.equal(isValidSlideBackground(value), false, value);
});

test("heading ID prefixes keep anchors unique across slides and preserve legacy defaults", () => {
  const deck = parseSlideDeck(deckWithBody("## Repeated\n---\n## Repeated\n### Nested"));
  const rendered = deck.slides.map((slide) => renderTydoraMarkdown(slide.markdown, {
    headingIdPrefix: slide.headingIdPrefix,
  }));
  assert.match(rendered[0].html, /<h2 id="slide-1-toc-0">/);
  assert.match(rendered[0].html, /href="#slide-1-toc-0"/);
  assert.match(rendered[1].html, /<h2 id="slide-2-toc-0">/);
  assert.match(rendered[1].html, /<h3 id="slide-2-toc-1">/);
  assert.deepEqual(rendered.map((item) => item.toc.map((entry) => entry.id)), [
    ["slide-1-toc-0"],
    ["slide-2-toc-0", "slide-2-toc-1"],
  ]);
  const ids = rendered.flatMap((item) => item.toc.map((entry) => entry.id));
  assert.equal(new Set(ids).size, ids.length);

  const legacy = renderTydoraMarkdown("## Existing\n### Outline");
  assert.deepEqual(legacy.toc.map((entry) => entry.id), ["toc-0", "toc-1"]);
  assert.match(legacy.html, /<h2 id="toc-0">/);
});

test("slide deck creation emits valid metadata and metadata patches preserve unknown YAML", () => {
  const initial = createInitialSlideDeck("  产品\n发布会  ");
  assert.equal(
    initial,
    '---\ntitle: 产品 发布会\ntags: []\ntype: slides\ntheme: auto\naspectRatio: "16:9"\n---\n\n# 产品 发布会\n\n\n\n',
  );
  assert.deepEqual(readDocumentMetadata(initial), { title: "产品 发布会", tags: [] });
  const created = parseSlideDeck(initial);
  assert.deepEqual(created.meta, { theme: "auto", aspectRatio: "16:9" });
  assert.deepEqual(created.errors, []);
  assert.equal(created.slides.length, 1);
  assert.equal(created.slides[0].layout, "cover");
  assert.equal(created.slides[0].markdown, "\n# 产品 发布会\n\n\n\n");
  const blank = createInitialSlideDeck("\n");
  assert.deepEqual(readDocumentMetadata(blank), { title: "未命名演示", tags: [] });
  assert.equal(parseSlideDeck(blank).slides[0].markdown, "\n# 未命名演示\n\n\n\n");
  // 首张 Slide 的 H1 与文档 title 是独立字段，不为单页 Frontmatter 写入文档级 title / tags。
  assert.doesNotMatch(initial, /layout:|background:|class:/);

  const raw = '---\r\n# keep comment\r\ntype: slides\r\ntheme: auto # theme comment\r\naspectRatio: "16:9"\r\ncustom: keep-me\r\nnested:\r\n  keep: true\r\n...\r\n';
  const updated = patchSlideDeckMeta(raw, { theme: "dark" });
  assert.equal(updated, raw.replace("theme: auto", "theme: dark"));
  assert.equal(patchSlideDeckMeta(updated, { aspectRatio: "16:9" }), updated);
  assert.equal(patchSlideDeckMeta(updated, { theme: "javascript:alert(1)" }), updated);
  assert.equal(patchSlideDeckMeta("---\ntitle: normal\n---", { theme: "dark" }), "---\ntitle: normal\n---");
  assert.equal(patchSlideDeckMeta(updated.replace("theme: dark", "theme:\r\n  - dark"), { theme: "light" }), updated.replace("theme: dark", "theme:\r\n  - dark"));

  const withoutOptional = "---\ntype: slides\ncustom: keep\n---";
  const withTheme = patchSlideDeckMeta(withoutOptional, { theme: "light", aspectRatio: "16:9" });
  assert.equal(withTheme, '---\ntype: slides\ncustom: keep\ntheme: light\naspectRatio: "16:9"\n---');
  assert.deepEqual(parseSlideDeck(`${withTheme}\n\n# One`).errors, []);
});


test("slide page dashboard patches preserve raw metadata and reject invalid values", () => {
  const raw = 'layout: center # keep layout\r\nbackground: "#101827"\r\nclass: lead\r\n---';
  assert.equal(parseSlidePageFrontmatter(raw).kind, "normal");

  const updated = patchSlidePageMeta(raw, { layout: "cover", background: "#0f172a", className: "compact" });
  assert.equal(updated, 'layout: cover # keep layout\r\nbackground: "#0f172a"\r\nclass: compact\r\n---');

  const cleared = patchSlidePageMeta(updated, { background: null, className: null });
  assert.equal(cleared, "layout: cover # keep layout\r\n---");

  const added = patchSlidePageMeta(cleared, { background: "/assets/background.png", className: "lead" });
  assert.equal(added, "layout: cover # keep layout\r\nbackground: /assets/background.png\r\nclass: lead\r\n---");
  const deck = parseSlideDeck(deckWithBody(`# One\r\n---\r\n${added}\r\n# Two`, "\r\n"));
  assert.deepEqual(deck.errors, []);
  assert.equal(deck.slides[1].layout, "cover");
  assert.equal(deck.slides[1].background, "/assets/background.png");
  assert.equal(deck.slides[1].className, "lead");

  assert.equal(patchSlidePageMeta(raw, { layout: "diagonal" }), raw);
  assert.equal(patchSlidePageMeta(raw, { background: "javascript:alert(1)" }), raw);
  assert.equal(patchSlidePageMeta(raw, { className: "arbitrary" }), raw);
  const withUnknown = 'layout: center # keep comment\nbackground: "#101827"\ncustom: keep-me\nnested:\n  keep: true\n---';
  assert.equal(
    patchSlidePageMeta(withUnknown, { background: "#0f172a" }),
    'layout: center # keep comment\nbackground: "#0f172a"\ncustom: keep-me\nnested:\n  keep: true\n---',
  );
  assert.equal(
    patchSlidePageMeta(withUnknown, { background: null }),
    'layout: center # keep comment\ncustom: keep-me\nnested:\n  keep: true\n---',
  );
  const malformed = 'layout: "broken\n---';
  assert.equal(patchSlidePageMeta(malformed, { layout: "center" }), malformed);
});

test("slide outline groups page titles and headings with source lines and global occurrences", () => {
  const raw = deckWithBody([
    "---",
    "layout: cover",
    "---",
    "# Cover",
    "## Intro",
    "---",
    "Plain page without a heading",
    "---",
    "# Repeat",
    "### Details",
    "---",
    "# Repeat",
  ].join("\n"));
  const toc = extractSlideTocFromMarkdown(raw);
  assert.deepEqual(toc.map((slide) => ({ index: slide.index, title: slide.title, layout: slide.layout })), [
    { index: 0, title: "Cover", layout: "cover" },
    { index: 1, title: "无标题页", layout: "default" },
    { index: 2, title: "Repeat", layout: "default" },
    { index: 3, title: "Repeat", layout: "default" },
  ]);
  assert.deepEqual(toc.map((slide) => slide.headings.map((heading) => heading.text)), [
    ["Cover", "Intro"],
    [],
    ["Repeat", "Details"],
    ["Repeat"],
  ]);
  assert.deepEqual(toc[2].headings[0].occurrence, 0);
  assert.deepEqual(toc[3].headings[0].occurrence, 1);
  const sourceLines = raw.split("\n");
  for (const slide of toc) {
    assert.equal(sourceLines[slide.line - 1], slide.index === 1 ? "Plain page without a heading" : "# Repeat".replace("Repeat", slide.title));
    for (const heading of slide.headings) {
      assert.match(sourceLines[heading.line - 1], new RegExp(heading.text + "$"));
    }
  }
  assert.deepEqual(extractSlideTocFromMarkdown("# Ordinary\n\n## Document"), []);
});

test("slides export fixtures preserve independent page, source-line and legacy diagnostic baselines", () => {
  for (const name of ["single", "three", "twenty", "fourLayouts", "emptyPages", "fenced"]) {
    const fixture = SLIDE_EXPORT_FIXTURES[name];
    const original = fixture.markdown;
    const deck = parseSlideDeck(fixture.markdown);
    assert.equal(fixture.markdown, original, `${name}: source mutation`);
    assert.equal(deck.slides.length, fixture.slides.length, `${name}: page count`);
    assert.deepEqual(deck.errors.map((error) => error.line), fixture.warnings, `${name}: warning lines`);
    for (const [index, expected] of fixture.slides.entries()) {
      const slide = deck.slides[index];
      assert.equal(slide.index, index, `${name}: index`);
      assert.equal(slide.id, `slide-${index + 1}`, `${name}: id`);
      assert.equal(slide.headingIdPrefix, `slide-${index + 1}-`, `${name}: heading prefix`);
      assert.equal(slide.startLine, expected.startLine, `${name}: source line`);
      assert.ok(slide.markdown.includes(expected.title), `${name}: page order`);
      if (expected.layout) assert.equal(slide.layout, expected.layout, `${name}: layout`);
      if (expected.className) assert.equal(slide.className, expected.className, `${name}: class`);
      if (expected.background) assert.equal(slide.background, expected.background, `${name}: background`);
    }
  }

  const invalid = parseSlideDeck(SLIDE_EXPORT_FIXTURES.invalidConfig.markdown);
  assert.equal(invalid.slides.length, 2);
  assert.deepEqual(invalid.errors.map((error) => error.line), [SLIDE_EXPORT_FIXTURES.invalidConfig.line]);
  assert.match(invalid.errors[0].message, /layout 仅支持 default、center、cover 或 section/);
  assert.equal(invalid.errors[0].code, undefined);
  assert.equal(invalid.slides[1].layout, "default");

  const empty = parseSlideDeck(SLIDE_EXPORT_FIXTURES.emptyDeck.markdown);
  assert.equal(empty.slides.length, 0);
  assert.deepEqual(empty.errors.map((error) => error.line), SLIDE_EXPORT_FIXTURES.emptyDeck.warnings);
  assert.match(empty.errors[0].message, /空白 Slide 已忽略/);
});

test("createInitialSlideDeck supports theme and initial document properties while guarding reserved slide keys", () => {
  const md = createInitialSlideDeck("季度分享", {
    theme: "dark",
    date: "2027-01-03",
    tags: ["分享", "技术"],
    latex: "\\newcommand{\\R}{\\mathbb{R}}",
    customFields: [
      { key: "speaker", value: "Alice" },
      { key: "theme", value: "light" },
      { key: "type", value: "other" },
    ],
  });
  const deck = parseSlideDeck(md);
  assert.equal(deck.errors.length, 0);
  assert.deepEqual(deck.meta, { theme: "dark", aspectRatio: "16:9" });
  assert.deepEqual(readDocumentMetadata(md), { title: "季度分享", tags: ["分享", "技术"] });
  assert.equal(extractDocumentDate(md)?.date, "2027-01-03");
  assert.equal(extractLatexPreamble(md), "\\newcommand{\\R}{\\mathbb{R}}");
  const parsed = parseFrontmatter(md);
  assert.equal(parsed.kind, "slides");
  assert.equal(parsed.fields.find((f) => f.key === "speaker")?.value, "Alice");
});
