import test from "node:test";
import assert from "node:assert/strict";
import {
  createInitialDocumentBody,
  createPaperMeta,
  decodePaperRef,
  encodePaperRef,
  iacrEprintHref,
  normalizeIacrEprintId,
  parseFrontmatter,
  parsePaperMeta,
  parseTydoraDocument,
  readDocumentMetadata,
  serializePaperRef,
  serializeTydoraDocument,
  setPaperMeta,
  updatePaperMeta,
} from "../server/dist/shared.mjs";

test("legacy and ordinary .tydora documents remain unchanged without paper metadata", () => {
  const legacy = JSON.stringify({
    format: "tydora",
    version: 1,
    title: "旧文章",
    created: 10,
    updated: 20,
    body: "---\ntags: [日语]\ncustom: 保留我\n---\n\n正文",
  });
  const parsed = parseTydoraDocument(legacy);
  assert.equal(parsed.revision, 1);
  assert.equal(parsed.body, "---\ntags: [日语]\ncustom: 保留我\n---\n\n正文");
  assert.equal(parsePaperMeta(parsed.body), null);
  assert.equal(parseTydoraDocument(serializeTydoraDocument(parsed)).body, parsed.body);
});

test("new normal documents always start with public title and tags frontmatter", () => {
  assert.equal(
    createInitialDocumentBody({ docType: "normal", title: "空白" }),
    "---\ntitle: 空白\ntags: []\n---",
  );
  assert.equal(
    createInitialDocumentBody({ docType: "normal", title: "模板", templateMd: "## 正文" }),
    "---\ntitle: 模板\ntags: []\n---\n## 正文",
  );
  assert.equal(
    createInitialDocumentBody({ docType: "normal", title: "  " }),
    '---\ntitle: ""\ntags: []\n---',
  );
});

test("template frontmatter merges public fields without nesting or duplicating YAML blocks", () => {
  const merged = createInitialDocumentBody({
    docType: "normal",
    title: "文档",
    templateMd: "---\ntags: [a]\ncustom: keep\n---\n\n## 正文\n",
  });
  assert.equal(merged, "---\ntags: [a]\ncustom: keep\ntitle: 文档\n---\n\n## 正文\n");
  assert.equal((merged.match(/^---$/gm) || []).length, 2);
  assert.deepEqual(readDocumentMetadata(merged), { title: "文档", tags: ["a"] });

  // 模板围栏损坏时整份保持原样，绝不另起一个 YAML 块包裹原文。
  const broken = "---\ntitle: unclosed\n\n正文";
  assert.equal(createInitialDocumentBody({ docType: "normal", title: "文档", templateMd: broken }), broken);
});

test("new paper reading progress defaults to fit-width without changing the schema", () => {
  const meta = createPaperMeta("Readable Paper");
  assert.equal(meta.schema, 1);
  assert.equal(meta.readingProgress.scaleMode, "width");
  assert.equal(meta.readingProgress.scale, 1);
  assert.equal(meta.readingProgress.pageIndex, 0);
  assert.deepEqual(parsePaperMeta(setPaperMeta("正文", meta))?.readingProgress, meta.readingProgress);
});

test("PaperMeta round trips and preserves unrelated frontmatter and body", () => {
  const original = "---\ntags: [paper, lattice]\ncustom: 未识别字段\n---\n\n## 阅读笔记\n";
  const meta = {
    ...createPaperMeta("A Paper"),
    authors: ["Alice", "张三"],
    year: 2025,
    venue: "CRYPTO",
    doi: "10.1000/example",
    arxivId: "2501.00001",
    eprintId: "2025/1234",
    pdfUrl: "/assets/papers/generated/a.pdf",
    pdfHash: "a".repeat(64),
    pageCount: 12,
  };
  const withMeta = setPaperMeta(original, meta);
  assert.deepEqual(parsePaperMeta(withMeta), meta);
  assert.match(withMeta, /tags: \[paper, lattice\]/);
  assert.match(withMeta, /custom: 未识别字段/);
  assert.match(withMeta, /## 阅读笔记/);

  const updated = updatePaperMeta(withMeta, {
    pdfUrl: "/assets/papers/generated/b.pdf",
    pdfHash: "b".repeat(64),
    readingProgress: { pageIndex: 7, offsetRatio: 0.4 },
  });
  assert.equal(parsePaperMeta(updated)?.pdfHash, "b".repeat(64));
  assert.equal(parsePaperMeta(updated)?.readingProgress.pageIndex, 7);
  assert.equal(parsePaperMeta(updated)?.readingProgress.offsetRatio, 0.4);
  assert.equal(parsePaperMeta(updated)?.readingProgress.viewMode, "continuous");
  assert.equal(updated.split("\n").filter((line) => line.startsWith("paper:")).length, 1);
  assert.match(updated, /custom: 未识别字段/);
  assert.equal(updated.split("## 阅读笔记")[1], "\n");
});

test("IACR ePrint ID normalizes full URLs, PDF links and prefixes safely", () => {
  assert.equal(normalizeIacrEprintId("2025/1234"), "2025/1234");
  assert.equal(normalizeIacrEprintId("https://eprint.iacr.org/2025/1234"), "2025/1234");
  assert.equal(normalizeIacrEprintId("https://eprint.iacr.org/2025/1234.pdf"), "2025/1234");
  assert.equal(normalizeIacrEprintId("http://eprint.iacr.org/2024/042/"), "2024/042");
  assert.equal(normalizeIacrEprintId("eprint.iacr.org/2025/999#page=2"), "2025/999");
  assert.equal(normalizeIacrEprintId("IACR 2025/1234"), "2025/1234");
  assert.equal(normalizeIacrEprintId("ePrint: 2025/1234"), "2025/1234");
  assert.equal(iacrEprintHref("https://eprint.iacr.org/2025/1234.pdf"), "https://eprint.iacr.org/2025/1234");
  assert.equal(iacrEprintHref("not-an-id"), "");

  // Legacy notes without eprintId still parse cleanly with empty eprintId
  const legacyPaper = setPaperMeta("正文", createPaperMeta("Legacy")).replace(',"eprintId":""', "");
  assert.equal(parsePaperMeta(legacyPaper)?.eprintId, "");
  const patched = updatePaperMeta(legacyPaper, { eprintId: "https://eprint.iacr.org/2025/1234.pdf" });
  assert.equal(parsePaperMeta(patched)?.eprintId, "2025/1234");
});

test("paper notes can be created without PDF and with a custom template", () => {
  const body = createInitialDocumentBody({
    docType: "paper",
    title: "格密码论文",
    templateMd: "## 研究问题\n\n## 我的理解",
  });
  const meta = parsePaperMeta(body);
  // 顶层 title 是笔记文档名称；paper.title 表示原论文标题，两者互不覆盖。
  assert.equal(meta?.title, "");
  assert.deepEqual(readDocumentMetadata(body), { title: "格密码论文", tags: [] });
  assert.equal(parseFrontmatter(body).kind, "paper");
  assert.equal(meta?.pdfUrl, "");
  assert.equal(meta?.pdfHash, "");
  assert.equal(meta?.pageCount, null);
  assert.equal(meta?.readingProgress.scaleMode, "width");
  assert.match(body, /## 研究问题/);
  assert.match(body, /## 我的理解/);
  assert.equal((body.match(/^---$/gm) || []).length, 2);
  assert.equal(body.split("\n").filter((line) => line.startsWith("paper:")).length, 1);
});

test("PaperRef codec preserves all anchor fields, Unicode and multiple PDF rectangles", () => {
  const anchor = {
    anchorId: "anchor-1",
    label: "第 8 页 · 公式 [2] 附近",
    kind: "text",
    pageIndex: 7,
    pdfHash: "0123456789abcdef".repeat(4),
    rects: [
      [10.25, 700.5, 300.75, 720.25],
      [20, 675, 280, 692],
    ],
    quote: "原文包含中文、| 管道、] 括号与\n换行",
    prefix: "前文",
    suffix: "后文",
  };
  const payload = encodePaperRef(anchor);
  assert.match(payload, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodePaperRef(payload), anchor);
  const markdown = serializePaperRef(anchor);
  assert.match(markdown, /^\[第 8 页 · 公式 \\\[2\\\] 附近\]\(paperref:/);
  assert.deepEqual(decodePaperRef(markdown.split("paperref:")[1].slice(0, -1)), anchor);
  assert.equal(decodePaperRef("not valid!"), null);
  assert.equal(decodePaperRef(encodePaperRef({ ...anchor, pdfHash: "f".repeat(64) }))?.pdfHash, "f".repeat(64));

  const body = `## 精读\n\n${markdown}\n\n> 我的解释`;
  const saved = serializeTydoraDocument({
    format: "tydora",
    version: 1,
    title: "论文",
    created: 1,
    updated: 2,
    revision: 3,
    docId: "doc-paper-1",
    body,
  });
  const reopened = parseTydoraDocument(saved);
  assert.equal(reopened.body, body);
  assert.equal(reopened.revision, 3);
  assert.equal(reopened.docId, "doc-paper-1");
  assert.equal((reopened.body.match(/paperref:/g) || []).length, 1);
  assert.deepEqual(decodePaperRef(reopened.body.split("paperref:")[1].split(")")[0]), anchor);
});
