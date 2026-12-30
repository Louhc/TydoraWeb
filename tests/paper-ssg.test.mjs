import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createPaperMeta,
  encodePaperRef,
  serializePaperRef,
  renderTydoraMarkdown,
  setPaperMeta,
} from "../server/dist/shared.mjs";
import { createSsgBuilder } from "../server/ssg/builder.mjs";
import { renderArticlePage, renderPaperArticlePage, resolvePaperPdf } from "../server/ssg/templates.mjs";

const PDF_HASH = "0123456789abcdef".repeat(4);
const PAPER_ID = "00000000-0000-4000-8000-000000000001";
const PDF_URL = `/assets/papers/${PAPER_ID}/${PDF_HASH}.pdf`;
const BASE_ANCHOR = {
  anchorId: "paper-anchor-1",
  label: "第 8 页 · 定义",
  kind: "text",
  pageIndex: 7,
  pdfHash: PDF_HASH,
  rects: [[10.25, 700.5, 300.75, 720.25]],
  quote: "原文引用",
  prefix: "前文",
  suffix: "后文",
};

function readJsonBlock(html, id) {
  const match = html.match(new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`));
  assert(match, `missing JSON block: ${id}`);
  return JSON.parse(match[1]);
}

test("PaperRef renders an accessible PDF page fallback and collects normalized anchors without payloads in HTML", () => {
  const anchor = {
    ...BASE_ANCHOR,
    label: '第 8 页 <img src=x onerror=alert(1)> "引用"',
    quote: '</script><script>alert("quote")</script>',
  };
  const markdown = serializePaperRef(anchor);
  const rendered = renderTydoraMarkdown(`## 精读\n\n${markdown}`, {
    paper: { pdfUrl: `/demo${PDF_URL}` },
  });

  assert.match(rendered.html, /<a href="\/demo\/assets\/papers\/[^\"]+#page=8" class="paper-ref" data-paper-anchor="paper-anchor-1"/);
  assert.match(rendered.html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(rendered.html, /第 8 页 &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(rendered.html, /<img src=x onerror=/);
  assert.doesNotMatch(rendered.html, new RegExp(encodePaperRef(anchor)));
  assert.doesNotMatch(rendered.html, /data-paper-anchor="[^"]*"[^>]*700\.5/);
  assert.deepEqual(rendered.paperAnchors, [anchor]);
  assert.deepEqual(rendered.paperAnchorConflicts, []);

  const renamed = renderTydoraMarkdown(`[自定义显示文本](paperref:${encodePaperRef(BASE_ANCHOR)})`, {
    paper: { pdfUrl: `/demo${PDF_URL}` },
  });
  assert.match(renamed.html, /<a href="\/demo\/assets\/papers\/[^\"]+#page=8" class="paper-ref" data-paper-anchor="paper-anchor-1"[^>]*>自定义显示文本<\/a>/);
});

test("PaperRef handles missing PDFs, malformed payloads and conflicting duplicate IDs deterministically", () => {
  const conflicting = { ...BASE_ANCHOR, pageIndex: 2, label: "冲突引用" };
  const source = [
    serializePaperRef(BASE_ANCHOR),
    serializePaperRef(BASE_ANCHOR),
    serializePaperRef(conflicting),
    "[bad](paperref:not-valid!)",
  ].join("\n\n");
  const rendered = renderTydoraMarkdown(source);

  assert.equal(rendered.paperAnchors.length, 1);
  assert.deepEqual(rendered.paperAnchors[0], BASE_ANCHOR);
  assert.deepEqual(rendered.paperAnchorConflicts, [BASE_ANCHOR.anchorId]);
  assert.equal((rendered.html.match(/data-paper-anchor="paper-anchor-1"/g) || []).length, 3);
  assert.match(rendered.html, /class="paper-ref paper-ref-unavailable"/);
  assert.match(rendered.html, /class="paper-ref paper-ref-invalid">无效论文引用<\/span>/);
  assert.doesNotMatch(rendered.html, /paperref:/);

  const ordinary = renderTydoraMarkdown("[外部链接](https://example.com)\n\n普通正文");
  assert.deepEqual(ordinary.paperAnchors, []);
  assert.deepEqual(ordinary.paperAnchorConflicts, []);
  assert.match(ordinary.html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">外部链接<\/a>/);
});

test("paper template emits safe Manifest, metadata and shared SEO while ordinary template keeps its own shell", () => {
  const maliciousTitle = 'Paper </script><script>alert("title")</script>';
  const paperMeta = {
    ...createPaperMeta(maliciousTitle),
    authors: ["Alice", "张三"],
    year: 2025,
    venue: "CRYPTO",
    doi: "10.1000/example",
    arxivId: "2501.00001v2",
    eprintId: "2025/1234",
    pdfUrl: PDF_URL,
    pdfHash: PDF_HASH,
    pageCount: 12,
  };
  const post = {
    slug: "papers/demo",
    title: "旧信封标题",
    displayTitle: "阅读笔记",
    date: "2026-12-10",
    excerpt: "论文笔记摘要",
    words: 100,
    readingMinutes: 1,
    tags: ["paper"],
    paperMeta,
    paperAnchors: [{ ...BASE_ANCHOR, quote: '</script><script>alert("anchor")</script>' }],
    paperAnchorConflicts: [],
  };
  const html = renderPaperArticlePage({
    post,
    bodyHtml: '<p>完整静态正文</p><a class="paper-ref" data-paper-anchor="paper-anchor-1" href="/demo/assets/papers/test.pdf#page=8">第 8 页</a>',
    toc: [{ id: "toc-0", level: 2, text: "精读" }],
    hasMath: false,
    searchIndex: [],
    basePath: "/demo",
    assetVersion: "test-version",
    readerAssets: {
      script: "assets/paper-reader-test.js",
      styles: ["assets/paper-reader-test.css"],
    },
    siteOrigin: "https://blog.example.test",
  });

  const manifest = readJsonBlock(html, "paper-manifest");
  assert.equal(manifest.paperId, PAPER_ID);
  assert.equal(manifest.pdfUrl, `/demo${PDF_URL}`);
  assert.equal(manifest.pdfHash, PDF_HASH);
  assert.equal(manifest.pageCount, 12);
  assert.equal(manifest.paper.title, maliciousTitle);
  assert.deepEqual(manifest.anchors, post.paperAnchors);
  assert.doesNotMatch(html, /<\/script><script>alert/);
  assert.match(html, /<link rel="canonical" href="https:\/\/blog.example.test\/demo\/papers\/demo.html">/);
  assert.match(html, /<meta property="og:url" content="https:\/\/blog.example.test\/demo\/papers\/demo.html">/);
  assert.match(html, /<meta property="article:tag" content="paper">/);
  assert.match(html, /<link rel="stylesheet" href="\/demo\/static\/paper.css\?v=test-version">/);
  assert.match(html, /id="paper-reader-root"><\/div>/);
  assert.match(html, /class="paper-workspace" data-mobile-panel="notes" style="--paper-notes-size: 44%;"/);
  assert.match(html, /data-paper-panel="notes">笔记<\/button>/);
  assert.match(html, /data-paper-panel="pdf" tabindex="-1">PDF<\/button>/);
  assert.match(html, /class="paper-splitter" role="separator"[^>]*aria-valuenow="44"/);
  assert.match(html, /class="paper-back-notes" data-paper-back-notes/);
  assert.doesNotMatch(html, /<div class="paper-kind">论文笔记<\/div>/);
  assert.doesNotMatch(html, /<span>论文 PDF<\/span>/);
  assert.match(html, /<script type="module" src="\/demo\/static\/paper-reader\/assets\/paper-reader-test.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\/demo\/static\/paper-reader\/assets\/paper-reader-test.css">/);
  assert.match(html, /href="\/demo\/assets\/papers\/[^"]+" target="_blank"[^>]*>打开 \/ 下载 PDF/);
  assert.match(html, /https:\/\/eprint\.iacr\.org\/2025\/1234/);
  assert.match(html, /<dt>IACR<\/dt><dd><a href="https:\/\/eprint\.iacr\.org\/2025\/1234"/);
  assert.match(html, /https:\/\/doi.org\/10.1000\/example/);
  assert.match(html, /https:\/\/arxiv.org\/abs\/2501.00001v2/);

  const structured = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(structured["@type"], "ScholarlyArticle");
  assert.equal(structured.headline, "阅读笔记");
  assert.match(html, /<h1 class="article-title">阅读笔记<\/h1>/);
  assert.match(html, /<title>阅读笔记 · 论文笔记 · Tydora Blog<\/title>/);
  assert.ok(html.includes('<dt>原论文</dt><dd>Paper &lt;/script&gt;&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;</dd>'));
  assert.equal(manifest.post.title, "阅读笔记");
  assert.deepEqual(structured.author.map((author) => author.name), ["Alice", "张三"]);

  const ordinary = renderArticlePage({
    post: { ...post, paperMeta: null },
    bodyHtml: "<p>普通正文</p>",
    toc: [],
    hasMath: false,
    prev: null,
    next: null,
    searchIndex: [],
    basePath: "",
    assetVersion: "test-version",
    siteOrigin: "https://example.test",
  });
  assert.doesNotMatch(ordinary, /paper-manifest|paper\.css|paper-workspace|paper-reader/);
  assert.match(ordinary, /class="article-shell"/);
  assert.match(ordinary, /<link rel="canonical" href="https:\/\/example.test\/papers\/demo.html">/);
  assert.match(ordinary, /<meta property="og:title" content="阅读笔记">/);
  assert.match(ordinary, /<meta property="article:tag" content="paper">/);

  assert.deepEqual(resolvePaperPdf("/demo", PDF_URL), { paperId: PAPER_ID, url: `/demo${PDF_URL}` });
  assert.deepEqual(resolvePaperPdf("", "javascript:alert(1)"), { paperId: "", url: "" });
  assert.deepEqual(resolvePaperPdf("", "https://example.com/external.pdf"), { paperId: "", url: "" });
});

test("SSG builder selects paper and ordinary templates with correct Prod and Demo URLs", async () => {
  for (const basePath of ["", "/demo"]) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-paper-ssg-"));
    const staticDir = path.join(tmp, "static");
    const anchor = { ...BASE_ANCHOR, kind: "page", rects: [] };
    const paperMeta = {
      ...createPaperMeta("Builder Paper"),
      authors: ["Author"],
      pdfUrl: PDF_URL,
      pdfHash: PDF_HASH,
      pageCount: 8,
    };
    const docs = new Map([
      ["ordinary", { title: "Ordinary", body: "## 普通章节\n\n普通正文", updated: 1 }],
      ["paper", {
        title: "Paper Note",
        body: setPaperMeta(`## 论文章节\n\n${serializePaperRef(anchor)}`, paperMeta)
          .replace("---\n", "---\ntitle: YAML Paper Note\ntags: [paper-yaml]\n"),
        updated: 2,
      }],
    ]);
    const vault = {
      getMeta: () => Object.fromEntries(Array.from(docs.keys(), (slug) => [slug, { published: true, publishedAt: docs.get(slug).updated }])),
      readDoc: async (slug) => docs.get(slug),
      writeAtomic: async (target, content) => {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
      },
    };

    try {
      const builder = createSsgBuilder({ vault, staticDir, basePath, siteOrigin: "https://blog.example.test" });
      const result = await builder.rebuildAll();
      assert.equal(result.rebuilt, 2);
      assert.equal(result.skipped, 0);

      const ordinary = await readFile(path.join(staticDir, "ordinary.html"), "utf8");
      const paper = await readFile(path.join(staticDir, "paper.html"), "utf8");
      assert.match(ordinary, /class="article-shell"/);
      assert.doesNotMatch(ordinary, /paper-manifest|paper\.css|paper-workspace/);
      assert.match(paper, /class="paper-workspace"/);
      assert.match(paper, /完整|论文章节/);
      assert.match(paper, /<h1 class="article-title">YAML Paper Note<\/h1>/);
      assert.match(paper, /<meta property="og:title" content="YAML Paper Note">/);
      assert.match(paper, /<meta property="article:tag" content="paper-yaml">/);
      assert.match(paper, /<dt>原论文<\/dt><dd>Builder Paper<\/dd>/);
      assert.doesNotMatch(paper, /<h1 class="article-title">Builder Paper<\/h1>/);

      const manifest = readJsonBlock(paper, "paper-manifest");
      const prefix = basePath;
      assert.equal(manifest.pdfUrl, `${prefix}${PDF_URL}`);
      assert.equal(manifest.paperId, PAPER_ID);
      assert.deepEqual(manifest.anchors, [anchor]);
      assert.match(paper, new RegExp(`href="${prefix.replace("/", "\\/")}\\/assets\\/papers\\/[^"]*#page=8"`));
      assert.match(paper, new RegExp(`https://blog.example.test${prefix}/paper.html`));
      await readFile(path.join(staticDir, "static", "paper.css"), "utf8");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
});
