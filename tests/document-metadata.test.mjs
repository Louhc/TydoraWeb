import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import {
  extractFrontmatterTags,
  extractLegacyBodyTags,
  extractTagsFromMarkdown,
  mergeLegacyTags,
  parseFrontmatter,
  patchDocumentMetadata,
  readDocumentMetadata,
  resolveArticleTitle,
} from "../server/dist/shared.mjs";

const deck = [
  "---", "type: slides", "theme: dark", 'aspectRatio: "16:9"', "title: Deck", "tags: [one, two]", "---",
  "# Cover", "#body", "---", "layout: center", "title: Page", "tags: [page]", "---", "# Page heading",
].join("\n");

test("only the first document block supplies titles and tags, never slide pages or unrelated lists", () => {
  assert.deepEqual(readDocumentMetadata(deck), { title: "Deck", tags: ["one", "two"] });
  assert.equal(resolveArticleTitle({ slug: "slides", body: deck }).displayTitle, "Deck");
  const without = deck.replace("title: Deck\ntags: [one, two]\n", "");
  assert.deepEqual(readDocumentMetadata(without), { title: "", tags: [] });
  const other = "---\ncustom:\n  title: Nested\n  tags: [nested]\nauthors:\n  - Jane\n---\n#body";
  assert.deepEqual(readDocumentMetadata(other), { title: "", tags: [] });
  assert.equal(patchDocumentMetadata(deck, { title: "Next" }), deck.replace("title: Deck", "title: Next"));
});

test("inline and block tags keep quoted commas, spaces, escaped quotes and hashes, removing empties and repeats", () => {
  const values = ['"  Zero Knowledge  "', "'a,b'", "'it''s #1'", '"true"', '""', "'  '", "Zero Knowledge"];
  const expected = ["Zero Knowledge", "a,b", "it's #1", "true"];
  for (const list of [`[${values.join(", ")},] # ignored`, "\n" + values.map(x => "  - " + x + " # note").join("\n")]) {
    const md = `---\ntitle: "  42  " # trimmed\ntags: ${list}\n...\n#body`;
    assert.deepEqual(readDocumentMetadata(md), { title: "42", tags: expected });
    assert.deepEqual(extractTagsFromMarkdown(md), expected);
  }
});

test("plain apostrophes keep following comments and delimiters, including unindented sequences", () => {
  const title = "title: Alice's notes # keep";
  const md = `---\n${title}\ntags:\n- Alice's # owner\n- Bob\n---\n# Body`;
  const expected = { title: "Alice's notes", tags: ["Alice's", "Bob"] };
  assert.deepEqual(readDocumentMetadata(md), expected);
  assert.deepEqual(readDocumentMetadata(`---\n${title}\ntags: [Alice's, Bob] # keep\n---`), expected);
  assert.equal(patchDocumentMetadata(md, { tags: ["A", "B", "C"] }),
    md.replace("- Alice's", "- A").replace("- Bob", "- B\n- C"));
});

test("invalid or absent tags never cause body scanning and the legacy reader stays isolated", () => {
  const body = "#legacy\n\n`#inline`\n\n~~~\n#code\n~~~";
  for (const tags of ["[]", "", "plain", "one, two", "null", "false", "[bad", "[{key: value}]", "[true, 42]", "[one]\ntags: [two]", "\n  - key: value"]) {
    assert.deepEqual(extractFrontmatterTags(`---\ntags: ${tags}\n---\n${body}`), [], tags);
  }
  for (const md of [undefined, null, "", body, "\n---\ntags: [later]\n---", "---\ntags: [unclosed]"]) {
    assert.deepEqual(readDocumentMetadata(md), { title: "", tags: [] });
  }
  assert.deepEqual(extractLegacyBodyTags("---\ntags: [yaml]\n---\n" + body), ["legacy"]);
});

test("explicit migration merges legacy body tags into YAML tags without touching the body", () => {
  const md = "---\ntitle: A\ntags: [yaml]\ncustom: keep\n---\n#legacy\n\n#yaml\n\n`#inline`\n\n~~~\n#code\n~~~\n";
  assert.deepEqual(mergeLegacyTags(md), ["yaml", "legacy"]);
  assert.deepEqual(mergeLegacyTags("---\ntitle: A\n---\n#only"), ["only"]);
  assert.deepEqual(mergeLegacyTags("---\ntags: [a, b]\n---\n无正文标签"), ["a", "b"]);
  assert.deepEqual(mergeLegacyTags(""), []);

  const migrated = patchDocumentMetadata(md, { tags: mergeLegacyTags(md) });
  assert.equal(migrated, md.replace("tags: [yaml]", "tags: [yaml, legacy]"));
  const bodyOffset = md.indexOf("---\n", 4) + 4;
  const migratedBodyOffset = migrated.indexOf("---\n", 4) + 4;
  assert.equal(migrated.slice(migratedBodyOffset), md.slice(bodyOffset));
  assert.deepEqual(readDocumentMetadata(migrated).tags, ["yaml", "legacy"]);
  assert.equal(patchDocumentMetadata(migrated, { tags: mergeLegacyTags(migrated) }), migrated);

  const withoutFrontmatter = "# Title\r\n\r\n#old\r\n";
  const added = patchDocumentMetadata(withoutFrontmatter, {
    title: "Title",
    tags: mergeLegacyTags(withoutFrontmatter),
  });
  assert.equal(added, "---\r\ntitle: Title\r\ntags: [old]\r\n---\r\n" + withoutFrontmatter);
  assert.equal(added.slice(-withoutFrontmatter.length), withoutFrontmatter);
});

test("paper edits preserve the paper object, unknown fields, comments, CRLF, delimiters and body bytes", () => {
  const md = [
    "---", 'paper: {"schema":1,"title":"Original","unknown":123}', "title :   old # keep",
    "tags: # key", "    - one  # first", "    # nested", "# between", "    - two # second",
    "custom:", "  keep: 42", "...", "", "# old", "#body", "",
  ].join("\r\n");
  const next = patchDocumentMetadata(md, { title: " A: B ", tags: ["a,b", "a,b", " ", " new "] });
  assert.equal(next, md.replace("old # keep", '"A: B" # keep').replace("- one", '- "a,b"').replace("- two", "- new"));
  assert.equal(parseFrontmatter(next).paper.title, "Original");
  assert.deepEqual(readDocumentMetadata(next), { title: "A: B", tags: ["a,b", "new"] });
  const empty = patchDocumentMetadata(next, { tags: [] });
  assert.equal(empty, next.replace("tags: #", "tags: [] #").replace('- "a,b"  ', "").replace("- new ", ""));
  assert.deepEqual(readDocumentMetadata(empty), { title: "A: B", tags: [] });
  assert.equal(patchDocumentMetadata(empty, { tags: ["again"] }), empty.replace("tags: []", "tags: [again]"));
});

test("explicit patches initialize missing fields, preserve unchanged syntax and fail atomically on unsafe input", () => {
  const body = "# Title\r\n\r\n#old\r\n";
  const created = patchDocumentMetadata(body, { title: "true" });
  assert.equal(created, '---\r\ntitle: "true"\r\ntags: []\r\n---\r\n' + body);
  const md = "---\ntitle: # placeholder\ncustom: keep\n...\n# body";
  const next = patchDocumentMetadata(md, { title: "Doc", tags: ["one", "one", " two "] });
  assert.equal(next, md.replace("title: #", "title: Doc #").replace("...", "tags: [one, two]\n..."));
  const quoted = next.replace("Doc", "'Doc'").replace("[one, two]", "['one',two]");
  assert.equal(patchDocumentMetadata(quoted, readDocumentMetadata(quoted)), quoted);
  for (const unsafe of ["---\ntitle: unclosed", "---\ntitle: old\ntags: [bad\n---", "---\ntitle: old\ntags: plain\n---",
    "---\ntitle: one\ntitle: two\n---", "---\ntitle: old\ntags:\n  key: value\n---"]) {
    assert.equal(patchDocumentMetadata(unsafe, { title: "new", tags: ["tag"] }), unsafe);
  }
});

test("client index removes stale tags on update and never indexes body or page tags", async () => {
  const bundle = await build({
    entryPoints: ["src/tags/TagIndexService.ts"], bundle: true, write: false, platform: "node", format: "esm",
  });
  const { TagIndexService: index } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  index.upsertNote("deck", "Title", deck);
  assert.deepEqual(index.getFileTags("deck"), ["one", "two"]);
  assert.deepEqual(index.getTagFiles("one"), ["deck"]);
  index.upsertNote("deck", "Title", patchDocumentMetadata(deck, { tags: ["two", "two"] }));
  assert.equal(index.getTagCount("one"), 0);
  assert.equal(index.getTagCount("two"), 1);
  index.upsertNote("deck", "Title", "#two");
  assert.deepEqual(index.getAllTags(), []);
});
