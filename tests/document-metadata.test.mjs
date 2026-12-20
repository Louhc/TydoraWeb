import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import {
  extractDocumentDate,
  extractFrontmatterTags,
  extractLegacyBodyTags,
  extractTagsFromMarkdown,
  mergeLegacyTags,
  parseFrontmatter,
  parseFrontmatterDate,
  patchDocumentMetadata,
  patchFrontmatterDate,
  readDocumentMetadata,
  resolveArticleTitle,
} from "../server/dist/shared.mjs";
import { createSsgBuilder } from "../server/ssg/builder.mjs";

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

test("YAML date parsing and patching validate calendar dates and preserve surrounding frontmatter", () => {
  assert.deepEqual(parseFrontmatterDate("2026-12-21"), {
    date: "2026-12-21",
    timestamp: Date.UTC(2026, 11, 21),
  });
  assert.deepEqual(parseFrontmatterDate("2024/2/29"), {
    date: "2024-02-29",
    timestamp: Date.UTC(2024, 1, 29),
  });
  assert.equal(parseFrontmatterDate("2025-05-06T12:30:00+08:00")?.date, "2025-05-06");
  assert.equal(parseFrontmatterDate("2025-05-06T12:30:00+08:00")?.timestamp, Date.parse("2025-05-06T12:30:00+08:00"));
  for (const invalid of ["", "2026-02-29", "2026-02-30", "2026-13-01", "2026-00-10", "not-a-date"]) {
    assert.equal(parseFrontmatterDate(invalid), null, invalid);
  }

  const base = "---\ntitle: Post\ntags: [a]\n---";
  const added = patchFrontmatterDate(base, "2025-08-15");
  assert.equal(added, "---\ntitle: Post\ntags: [a]\ndate: 2025-08-15\n---");
  assert.equal(extractDocumentDate(added)?.date, "2025-08-15");
  assert.equal(patchFrontmatterDate(added, "2025-08-15"), added);

  const updated = patchFrontmatterDate("---\ntitle: Post\ndate: 2025-08-15 # keep\n---", "2024-01-02");
  assert.equal(updated, "---\ntitle: Post\ndate: 2024-01-02 # keep\n---");
  assert.equal(extractDocumentDate(updated)?.date, "2024-01-02");

  const cleared = patchFrontmatterDate(added, "");
  assert.equal(cleared, base);
  assert.equal(extractDocumentDate(cleared), null);

  const duplicate = "---\ntitle: Post\ndate: 2024-01-01\ndate: 2025-01-01\n---";
  assert.equal(extractDocumentDate(duplicate), null);
  assert.equal(patchFrontmatterDate(duplicate, "2026-01-01"), duplicate);
});

test("SSG uses YAML date for published date, archive grouping and ordering, falling back to updated", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-yaml-date-ssg-"));
  const staticDir = path.join(tmp, "static");
  const docs = new Map([
    ["backdated", {
      title: "Backdated",
      body: "---\ntitle: Backdated Post\ndate: 2023-04-05\ntags: [history]\n---\n\nBody",
      updated: Date.UTC(2026, 11, 20),
    }],
    ["no-date", {
      title: "No Date",
      body: "---\ntitle: Default Date Post\ntags: []\n---\n\nBody",
      updated: Date.UTC(2025, 5, 10),
    }],
    ["invalid-date", {
      title: "Invalid Date",
      body: "---\ntitle: Invalid Date Post\ndate: 2026-02-30\ntags: []\n---\n\nBody",
      updated: Date.UTC(2026, 0, 15),
    }],
    ["slides-dated", {
      title: "Slides Dated",
      body: "---\ntype: slides\ntitle: Dated Slides\ndate: 2024-11-12\n---\n\n# Cover",
      updated: Date.UTC(2026, 11, 21),
    }],
  ]);
  const vault = {
    getMeta: () => Object.fromEntries(Array.from(docs.keys(), (slug) => [
      slug,
      { published: true, publishedAt: docs.get(slug).updated },
    ])),
    readDoc: async (slug) => docs.get(slug),
    writeAtomic: async (target, content) => {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    },
  };

  try {
    const builder = createSsgBuilder({ vault, staticDir, basePath: "" });
    await builder.rebuildAll();
    const home = await readFile(path.join(staticDir, "index.html"), "utf8");
    const archive = await readFile(path.join(staticDir, "archive.html"), "utf8");
    const backdatedHtml = await readFile(path.join(staticDir, "backdated.html"), "utf8");
    const slidesHtml = await readFile(path.join(staticDir, "slides-dated.html"), "utf8");

    const match = home.match(/<script id="blog-index" type="application\/json">([\s\S]*?)<\/script>/);
    assert(match, "missing blog-index");
    const index = JSON.parse(match[1]);
    assert.deepEqual(
      index.map((item) => [item.slug, item.date]),
      [
        ["invalid-date", "2026-01-15"],
        ["no-date", "2025-06-10"],
        ["slides-dated", "2024-11-12"],
        ["backdated", "2023-04-05"],
      ],
    );
    assert.match(backdatedHtml, /datetime="2023-04-05">2023-04-05<\/time>/);
    assert.match(slidesHtml, /datetime="2024-11-12">2024-11-12<\/time>/);
    assert.match(archive, /2023/);
    assert.match(archive, /2024-11-12/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
