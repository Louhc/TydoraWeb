import test from "node:test";
import assert from "node:assert/strict";
import {
  addFrontmatterField,
  createPaperMeta,
  extractRawFrontmatterBlock,
  parseFrontmatter,
  patchFrontmatterList,
  patchFrontmatterPaper,
  patchFrontmatterScalar,
  removeFrontmatterField,
} from "../server/dist/shared.mjs";

function linesExceptPaper(raw) {
  return raw.split(/(?<=\n)/).filter((line) => !/^paper\s*:/.test(line));
}

test("paper frontmatter parses with coexisting fields and patches only the paper line", () => {
  const meta = {
    ...createPaperMeta("Original"),
    authors: ["Alice"],
    year: 2024,
    venue: "Original Venue",
    doi: "10.1000/old",
    arxivId: "2401.00001",
    pdfUrl: "/assets/papers/original.pdf",
    pdfHash: "a".repeat(64),
    pageCount: 20,
    readingProgress: {
      pageIndex: 2,
      offsetRatio: 0.25,
      viewMode: "single",
      scale: 1.5,
      scaleMode: "width",
      rotation: 90,
    },
  };
  const raw = `---\r\n# 保留这条注释\r\ntags: [paper, "a:b"]\r\ncustom: 原样保留\r\npaper: ${JSON.stringify(meta)}\r\nnested:\r\n  keep: true\r\n...\r\n`;
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.kind, "paper");
  assert.equal(parsed.paper.title, "Original");
  assert.equal(parsed.eol, "\r\n");
  assert.equal(parsed.closeLine, "...");
  assert.deepEqual(parsed.fields.map((field) => field.key), ["tags", "custom", "nested"]);
  assert.deepEqual(parsed.fields[0].items, ["paper", "a:b"]);
  assert.equal(parsed.fields[2].kind, "readonly");

  const patches = [
    { title: "New: 标题" },
    { authors: ["Bob", "张三"] },
    { year: 2026 },
    { venue: "CRYPTO" },
    { doi: "10.1000/new" },
    { arxivId: "2601.00002" },
    { eprintId: "2025/1234" },
    { readingProgress: { pageIndex: 9, offsetRatio: 0.5 } },
  ];
  for (const patch of patches) {
    const updated = patchFrontmatterPaper(raw, patch);
    assert.deepEqual(linesExceptPaper(updated), linesExceptPaper(raw));
    assert.equal(updated.split("\n").filter((line) => /^paper:/.test(line)).length, 1);
    const next = parseFrontmatter(updated);
    assert.equal(next.kind, "paper");
    assert.equal(next.paper.pdfUrl, meta.pdfUrl);
    assert.equal(next.paper.pdfHash, meta.pdfHash);
    assert.equal(next.paper.readingProgress.scale, 1.5);
    assert.equal(next.paper.readingProgress.scaleMode, "width");
    assert.equal(next.paper.readingProgress.rotation, 90);
    for (const [key, value] of Object.entries(patch)) {
      if (key === "readingProgress") assert.deepEqual(next.paper.readingProgress, { ...next.paper.readingProgress, ...value });
      else assert.deepEqual(next.paper[key], value);
    }
  }
  assert.equal(patchFrontmatterPaper("---\ntitle: ordinary\n---", { title: "no-op" }), "---\ntitle: ordinary\n---");
});

test("ordinary scalar patches preserve prefixes, comments, unknown blocks and CRLF", () => {
  const raw = "---\r\n# heading\r\ntitle :   old title   # keep me\r\ndate: 2026-12-10\r\nconfig:\r\n  nested: true\r\nscript: |\r\n  line 1\r\n  line 2\r\n---\r\n";
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.kind, "normal");
  assert.equal(parsed.fields.find((field) => field.key === "title").value, "old title");
  assert.equal(parsed.fields.find((field) => field.key === "config").kind, "readonly");
  assert.equal(parsed.fields.find((field) => field.key === "script").kind, "readonly");
  const updated = patchFrontmatterScalar(raw, "title", "new: title #1");
  assert.equal(updated, raw.replace("old title", "\"new: title #1\""));
  assert.equal(patchFrontmatterScalar(updated, "missing", "value"), updated);
  assert.equal(patchFrontmatterScalar(updated, "config", "value"), updated);
  assert.equal(parseFrontmatter(updated).fields.find((field) => field.key === "title").value, "new: title #1");
});

test("quoted scalars and inline lists support escapes, comments and trailing commas", () => {
  const raw = `---\ntitle: 'It''s YAML' # comment\nquoted: "line\\ntext"\ntags: [one, "two,three", 'four''five',] # tags\nempty: []\n...`;
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.kind, "normal");
  assert.equal(parsed.fields[0].value, "It's YAML");
  assert.equal(parsed.fields[1].value, "line\ntext");
  assert.deepEqual(parsed.fields[2].items, ["one", "two,three", "four'five"]);
  assert.deepEqual(parsed.fields[3].items, []);
  const updated = patchFrontmatterList(raw, "tags", ["alpha", "b:c", "d#e", "two words"]);
  assert.match(updated, /tags: \[alpha, "b:c", "d#e", two words\] # tags/);
  assert.deepEqual(parseFrontmatter(updated).fields[2].items, ["alpha", "b:c", "d#e", "two words"]);
});

test("block list patches retain block style, indentation, delimiter and unrelated comments", () => {
  const raw = "---\n# before\ntags: # key comment\n    - one\n    - 'two:two'\n# between\ncategory: test\n...\n";
  const updated = patchFrontmatterList(raw, "tags", ["three", "4", "true"]);
  assert.equal(updated, "---\n# before\ntags: # key comment\n    - three\n    - \"4\"\n    - \"true\"\n# between\ncategory: test\n...\n");
  assert.deepEqual(parseFrontmatter(updated).fields.find((field) => field.key === "tags").items, ["three", "4", "true"]);
  const emptied = patchFrontmatterList(raw, "tags", []);
  assert.equal(emptied, "---\n# before\ntags: [] # key comment\n# between\ncategory: test\n...\n");
});

test("add and remove field target exact line ranges without disturbing unknown data", () => {
  const raw = "---\r\ntitle: test\r\ntags:\r\n  - one\r\n  - two\r\n# keep\r\ncustom:\r\n  unknown: yes\r\n...\r\n";
  const added = addFrontmatterField(raw, "category", "paper:notes");
  const withDate = addFrontmatterField(added, "date", "2026-12-10");
  assert.match(added, /custom:\r\n  unknown: yes\r\ncategory: "paper:notes"\r\n\.\.\./);
  assert.match(withDate, /category: "paper:notes"\r\ndate: 2026-12-10\r\n\.\.\./);
  assert.equal(addFrontmatterField(added, "category", "duplicate"), added);
  assert.equal(addFrontmatterField(added, "bad:key", "value"), added);
  assert.equal(addFrontmatterField(added, "paper", "value"), added);
  const removed = removeFrontmatterField(withDate, "tags");
  assert.equal(removed, raw.replace("tags:\r\n  - one\r\n  - two\r\n", "").replace("...", "category: \"paper:notes\"\r\ndate: 2026-12-10\r\n..."));
  assert.equal(removeFrontmatterField(removed, "missing"), removed);
});

test("invalid paper JSON and ordinary YAML return diagnostics without throwing or rewriting", () => {
  const cases = [
    { raw: "---\npaper: {\"schema\":1,\n---", reason: /paper/, line: 2 },
    { raw: "---\npaper: {\"schema\":2}\n---", reason: /paper/, line: 2 },
    { raw: "---\npaper: [1, 2]\n---", reason: /paper/, line: 2 },
    { raw: "---\ntitle: 'broken\n---", reason: /未闭合/, line: 2 },
    { raw: "---\ntitle: \"broken\n---", reason: /未闭合/, line: 2 },
    { raw: "---\nthis is a bare line\n---", reason: /冒号/, line: 2 },
    { raw: "---\ntags: [one, two\n---", reason: /未闭合/, line: 2 },
    { raw: "---\ntags:\n\t- one\n---", reason: /制表符/, line: 3 },
    { raw: "---\ntitle: no close", reason: /围栏/, line: undefined },
    { raw: "not frontmatter", reason: /围栏/, line: undefined },
  ];
  for (const item of cases) {
    const parsed = parseFrontmatter(item.raw);
    assert.equal(parsed.kind, "invalid", item.raw);
    assert.match(parsed.reason, item.reason);
    assert.equal(parsed.error, parsed.reason);
    assert.equal(parsed.line, item.line);
    assert.equal(parsed.raw, item.raw);
    assert.equal(patchFrontmatterScalar(item.raw, "title", "safe"), item.raw);
    assert.equal(patchFrontmatterList(item.raw, "tags", ["safe"]), item.raw);
    assert.equal(addFrontmatterField(item.raw, "safe", "value"), item.raw);
    assert.equal(removeFrontmatterField(item.raw, "title"), item.raw);
  }
});

test("extractRawFrontmatterBlock splits exact raw bytes from the remaining markdown", () => {
  const md = "---\r\ntitle: test\r\n...\r\n\r\n# Body\r\n";
  assert.deepEqual(extractRawFrontmatterBlock(md), {
    raw: "---\r\ntitle: test\r\n...",
    rest: "\r\n\r\n# Body\r\n",
  });
  assert.deepEqual(extractRawFrontmatterBlock("---\ntags: []\n---\n\n"), {
    raw: "---\ntags: []\n---",
    rest: "\n\n",
  });
  assert.deepEqual(extractRawFrontmatterBlock("---\n---"), { raw: "---\n---", rest: "" });
  assert.equal(extractRawFrontmatterBlock("---\ntitle: broken"), null);
  assert.equal(extractRawFrontmatterBlock("\n---\ntitle: later\n---\nbody"), null);
  assert.equal(extractRawFrontmatterBlock("# body\n---\ntitle: later\n---"), null);
});
