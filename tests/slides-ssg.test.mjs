import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPaperMeta, createInitialSlideDeck, parseSlideDeck, renderTydoraMarkdown, setPaperMeta } from "../server/dist/shared.mjs";
import { SLIDE_EXPORT_FIXTURES } from "./fixtures/slides-export.mjs";
import { startBlogServer } from "../server/index.mjs";
import { createSsgBuilder } from "../server/ssg/builder.mjs";
import { renderSlideDeck } from "../server/ssg/render-slides.mjs";
import { renderSlidesArticlePage } from "../server/ssg/templates.mjs";

function readJsonBlock(html, id) {
  const match = html.match(new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`));
  assert(match, `missing JSON block: ${id}`);
  return JSON.parse(match[1]);
}

function createTestVault(docs) {
  return {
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
}

const DECK_BODY = [
  "---",
  "title: Deck YAML",
  "type: slides",
  "theme: auto",
  'aspectRatio: "16:9"',
  "tags: [deck, demo]",
  "---",
  "",
  "# Deck Cover",
  "",
  "首屏摘要 slide-search-needle。",
  "",
  "#body-only",
  "",
  "[[ordinary]]",
  "",
  "---",
  "layout: center",
  'background: "#101827"',
  "class: compact",
  "tags: [page-only]",
  "---",
  "",
  "## Repeated Heading",
  "",
  "行内公式 $a^2+b^2=c^2$。",
  "",
  "| $x$ | B |",
  "| --- | --- |",
  "| $y^2$ | text $z$ |",
  "",
  '<table style="min-width: 50px;">',
  '<colgroup><col><col></colgroup><tbody>' +
    '<tr><td><p><strong>Prover Time</strong></p></td><td><p><span data-latex="O(N\\log N)" data-type="inline-math"></span></p></td></tr>' +
    '<tr><td><p><strong>Verifier Time</strong></p></td><td colspan="1" rowspan="1"><p><span data-latex="O(l)" data-type="inline-math"></span>(public input size)</p></td></tr>' +
    '<tr><td>Proof Size</td><td><span data-type="inline-math" data-latex="O(1)"></span></td></tr></tbody>',
  "</table>",
  "",
  "```js",
  "const divider = '---';",
  "```",
  "",
  "---",
  "layout: section",
  "background: /assets/slides/cover.png",
  "---",
  "",
  "## Repeated Heading",
  "",
  "$$",
  "E = mc^2",
  "$$",
  "",
  "第三页正文。",
].join("\n");

test("slides template has independent accessible structure, metadata and Demo edit URL", () => {
  const html = renderSlidesArticlePage({
    post: {
      slug: "nested/deck",
      displayTitle: "演示 <标题>",
      date: "2026-12-11",
      excerpt: "演示摘要",
      tags: ["demo"],
      slidesMeta: { theme: "dark", aspectRatio: "16:9" },
      slidesErrors: [{ line: 9, message: "测试诊断" }],
      slides: [{
        index: 0,
        id: "slide-1",
        layout: "cover",
        className: "lead",
        background: "/assets/slides/cover.png",
        html: '<h1>演示封面</h1><p>完整静态内容</p>',
      }],
      slideCount: 1,
    },
    hasMath: false,
    searchIndex: [],
    basePath: "/demo",
    assetVersion: "test-version",
    siteOrigin: "https://blog.example.test",
  });

  assert.match(html, /<title>演示 &lt;标题&gt; · Slides · LOUHC&#39;s BLOG<\/title>/);
  assert.match(html, /<meta property="og:title" content="演示 &lt;标题&gt;">/);
  assert.match(html, /<meta property="article:tag" content="demo">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/blog.example.test\/demo\/nested\/deck.html">/);
  assert.match(html, /<main class="slides-shell" data-slides-theme="dark" data-slide-count="1">/);
  assert.match(html, /class="slides-scroll"[^>]*role="region"[^>]*aria-label="演示 &lt;标题&gt;，纵向滚动幻灯片"/);
  assert.match(html, /class="slide-frame"[^>]*aria-roledescription="幻灯片"[^>]*aria-label="第 1 页，共 1 页"/);
  assert.match(html, /class="slide slide-layout-cover slide-class-lead slide-has-image"/);
  assert.match(html, /class="slide-content slides-prose"/);
  assert.doesNotMatch(html, /slide-content prose|\/prose\.css\?v=/);
  assert.match(html, /完整静态内容/);
  assert.match(html, /background-image:url\("\/demo\/assets\/slides\/cover\.png"\)/);
  assert.match(html, /href="\/demo\/edit\/\?file=nested%2Fdeck"/);
  assert.match(html, /第 9 行：测试诊断/);
  assert.match(html, /\/demo\/static\/slides\.css\?v=test-version/);
  assert.match(html, /\/demo\/static\/slides\.js\?v=test-version/);
  assert.match(html, /<main class="slides-shell"[^>]*>/);
  assert.doesNotMatch(html, /<main class="slides-shell"[^>]*role="dialog"/);
  assert.match(html, /data-slides-play[^>]*aria-haspopup="dialog"/);
  assert.match(html, /data-slides-controls role="group"/);
  assert.match(html, /class="slides-title-row"/);
  assert.match(html, /class="slides-toolbar-inner"/);
  assert.match(html, /class="slides-count"/);
  assert.match(html, /1 Slides/);
  assert.match(html, /data-slides-exit[^>]*hidden/);
  assert.match(html, /data-slides-fullscreen[^>]*aria-pressed="false"[^>]*hidden/);
  assert.match(html, /data-slides-help-button[^>]*aria-controls="slides-shortcuts"[^>]*aria-expanded="false"/);
  assert.match(html, /class="slides-control-button slides-help-button" data-slides-help-button[^>]*><svg[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /data-slides-help-close[^>]*aria-label="关闭快捷键帮助"[^>]*><svg[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /data-slides-help[^>]*role="dialog"[^>]*aria-modal="false"[^>]*hidden/);
  assert.match(html, /data-slides-help-scroll/);
  assert.match(html, /data-slides-help-presentation hidden/);
  assert.match(html, /Scroll Mode · 滚动阅读/);
  assert.match(html, /Presentation Mode · 播放/);
  assert.match(html, /<kbd>Shift<\/kbd> \+ <kbd>Space<\/kbd>/);
  assert.match(html, /data-slides-previous[^>]*title="上一页 \(ArrowLeft/);
  assert.match(html, /data-slides-previous[^>]*><svg[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /data-slides-previous[^>]*disabled/);
  assert.doesNotMatch(html, /data-slides-previous[^>]*hidden/);
  assert.match(html, /data-slides-next[^>]*title="下一页 \(ArrowRight/);
  assert.match(html, /data-slides-next[^>]*><svg[\s\S]*?<\/svg><\/button>/);
  assert.match(html, /data-slides-next[^>]*disabled/);
  assert.doesNotMatch(html, /data-slides-next[^>]*hidden/);
  assert.match(html, /id="slides-title"/);
  assert.match(html, /role="progressbar" aria-label="当前 Slide" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="第 1 页，共 1 页"/);
  assert.match(html, /data-slides-controls role="group" aria-label="演示进度与控制"/);
  assert.match(html, /class="slides-toolbar-link slides-edit-link"[^>]*>[\s\S]*?<span>编辑此文<\/span>/);
  assert.doesNotMatch(html, /article-shell|paper-workspace|window\.open/);
  assert.doesNotMatch(html, /<style class="slides-backgrounds">[^<]*<\/style><script>/);
});

test("slides template omits empty metadata and exposes scroll navigation boundaries", () => {
  const html = renderSlidesArticlePage({
    post: {
      slug: "plain-deck",
      displayTitle: "Plain Deck",
      date: "",
      tags: [],
      slidesMeta: { theme: "auto", aspectRatio: "16:9" },
      slides: [
        { index: 0, id: "slide-1", layout: "cover", className: "", background: "", html: "<h1>Cover</h1>" },
        { index: 1, id: "slide-2", layout: "default", className: "", background: "", html: "<h2>Content</h2>" },
      ],
      slideCount: 2,
    },
    hasMath: false,
    searchIndex: [],
    basePath: "",
    assetVersion: "test-version",
  });

  assert.doesNotMatch(html, /class="slides-meta"|class="post-tags"/);
  assert.match(html, /2 Slides/);
  assert.match(html, /data-slides-previous[^>]*aria-label="上一页"[^>]*disabled/);
  assert.doesNotMatch(html, /data-slides-previous[^>]*hidden/);
  assert.match(html, /data-slides-next[^>]*aria-label="下一页"/);
  assert.doesNotMatch(html, /data-slides-next[^>]*(?:disabled|hidden)/);
  assert.match(html, /aria-valuenow="0"[^>]*aria-valuetext="第 1 页，共 2 页"/);
});

test("SSG renders ordered slides, shared Markdown features, unique anchors and list/search identity in Prod and Demo", async () => {
  for (const basePath of ["", "/demo"]) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-slides-ssg-"));
    const staticDir = path.join(tmp, "static");
    const docs = new Map([
      ["ordinary", { title: "Ordinary", body: "# Ordinary\n\nNormal body", updated: 100 }],
      ["paper", {
        title: "Paper",
        body: setPaperMeta("# Paper\n\nPaper body", createPaperMeta("Original")),
        updated: 200,
      }],
      ["nested/deck", { title: "Deck Metadata", body: DECK_BODY, updated: 300 }],
    ]);
    const originals = new Map(Array.from(docs, ([slug, doc]) => [slug, { ...doc }]));

    try {
      const builder = createSsgBuilder({ vault: createTestVault(docs), staticDir, basePath, siteOrigin: "https://blog.example.test" });
      const result = await builder.rebuildAll();
      assert.equal(result.rebuilt, 3);
      assert.equal(result.skipped, 0);
      assert.equal(typeof result.assetVersion, "string");

      const deck = await readFile(path.join(staticDir, "nested", "deck.html"), "utf8");
      const ordinary = await readFile(path.join(staticDir, "ordinary.html"), "utf8");
      const paper = await readFile(path.join(staticDir, "paper.html"), "utf8");
      const home = await readFile(path.join(staticDir, "index.html"), "utf8");
      const archive = await readFile(path.join(staticDir, "archive.html"), "utf8");
      const prefix = basePath;

      assert.equal((deck.match(/class="slide-frame"/g) || []).length, 3);
      assert.match(deck, /class="slide slide-layout-cover"/);
      assert.equal((deck.match(/class="slide-content slides-prose"/g) || []).length, 3);
      assert.doesNotMatch(deck, /slide-content prose|\/prose\.css\?v=/);
      assert.equal((deck.match(/id="slide-[123]-toc-0"/g) || []).length, 2);
      assert.match(deck, /id="slide-2-toc-0"/);
      assert.match(deck, /id="slide-3-toc-0"/);
      assert.equal((deck.match(/Repeated Heading/g) || []).length >= 2, true);
      assert.match(deck, /class="table-scroll"/);
      assert.match(deck, /<td>text <span class="tydora-math-inline"><span class="katex">/);
      const complexity = deck.slice(deck.indexOf("Prover Time"), deck.indexOf("</table>", deck.indexOf("Prover Time")));
      assert.equal((complexity.match(/class="katex"/g) || []).length, 3);
      assert.match(complexity, /O\(N\\log N\)<\/annotation>/);
      assert.match(complexity, /O\(l\)<\/annotation>.*?<\/span>\(public input size\)/s);
      for (const cell of ["th", "td"]) {
        assert.ok(deck.includes(`<${cell}><span class="tydora-math-inline"><span class="katex">`));
      }
      assert.match(deck, /class="code-block"/);
      assert.match(deck, /class="tydora-math-inline"/);
      assert.match(deck, /class="tydora-math-block"/);
      assert.match(deck, /class="katex/);
      assert.match(deck, /href="\/demo\/static\/katex\/katex\.min\.css|href="\/static\/katex\/katex\.min\.css/);
      assert.match(deck, new RegExp(`href="${prefix.replace("/", "\\/")}\\/ordinary\\.html"`));
      assert.ok(deck.includes(`<style class="slides-backgrounds">#slide-2 .slide{background-color:#101827;}#slide-3 .slide{background-image:url("${prefix}/assets/slides/cover.png");}</style>`));
      assert.ok(deck.indexOf("首屏摘要") < deck.indexOf("行内公式"));
      assert.match(deck, /<p>#body-only<\/p>/);
      assert.doesNotMatch(deck, /md-tag|class="post-tag-chip" href="[^"]*\?tag=body-only"/);
      assert.ok(deck.indexOf("行内公式") < deck.indexOf("第三页正文"));
      assert.match(deck, /class="slide slide-layout-center slide-class-compact"/);
      assert.match(deck, /class="slide slide-layout-section slide-has-image"/);
      assert.match(deck, /<h1 id="slides-title" title="Deck YAML">Deck YAML<\/h1>/);
      assert.match(deck, /<h1>Deck Cover<\/h1>/);
      assert.match(deck, /<title>Deck YAML · Slides · LOUHC&#39;s BLOG<\/title>/);
      assert.match(deck, /<meta property="og:title" content="Deck YAML">/);
      assert.match(deck, new RegExp(`<link rel="canonical" href="https://blog.example.test${prefix}/nested/deck.html">`));
      assert.match(deck, /<meta property="article:tag" content="deck">/);
      assert.doesNotMatch(deck, /<meta property="article:tag" content="(?:body-only|page-only)">/);
      assert.match(deck, /<meta name="description" content="Deck Cover：\s*首屏摘要 slide-search-needle。[^"]*"/);

      for (const other of [ordinary, paper]) {
        assert.doesNotMatch(other, /slides\.css|slides\.js|class="slides-shell"/);
      }
      assert.match(ordinary, /class="article-shell"/);
      assert.match(paper, /class="paper-workspace"/);

      for (const listing of [home, archive]) {
        assert.match(listing, /Slides · 3 页/);
        assert.match(listing, /post-type-slides/);
        assert.match(listing, />Deck YAML<\/a>/);
        assert.doesNotMatch(listing, />Deck Cover<\/a>/);
      }
      assert.match(home, /data-doc-type="slides"/);
      const searchIndex = readJsonBlock(home, "blog-index");
      const deckIndex = searchIndex.find((post) => post.slug === "nested/deck");
      assert.equal(deckIndex.docType, "slides");
      assert.equal(deckIndex.slideCount, 3);
      assert.equal(deckIndex.title, "Deck YAML");
      assert.equal(deckIndex.displayTitle, "Deck YAML");
      assert.equal(deckIndex.metadataTitle, "Deck Metadata");
      assert.ok(deckIndex.excerpt.includes("slide-search-needle"));
      assert.ok(!deckIndex.excerpt.includes("第三页正文"));
      assert.deepEqual(deckIndex.tags, ["deck", "demo"]);
      assert.doesNotMatch(home, /data-tag="(?:body-only|page-only)"/);
      assert.equal(deckIndex.url, `${prefix}/nested/deck.html`);
      assert.deepEqual(searchIndex.map((post) => post.slug), ["nested/deck", "paper", "ordinary"]);

      const slidesCss = await readFile(path.join(staticDir, "static", "slides.css"), "utf8");
      const slidesJs = await readFile(path.join(staticDir, "static", "slides.js"), "utf8");
      assert.match(slidesCss, /scroll-snap-type: y mandatory/);
      assert.match(slidesCss, /\.slides-prose h1/);
      assert.match(slidesCss, /\.slides-prose \.callout/);
      assert.match(slidesCss, /\.slides-prose \.tydora-math-block/);
      assert.match(slidesCss, /\.slide-has-image \.slide-content/);
      assert.match(slidesCss, /--slide-overlay-rgb: 15, 23, 42/);
      assert.match(slidesCss, /--slide-overlay-rgb: 255, 255, 255/);
      assert.match(slidesCss, /calc\(var\(--slide-w\) \* 9 \/ 16\)/);
      assert.match(slidesCss, /\.slide-layout-default \.slides-prose/);
      assert.match(slidesCss, /\.slide-layout-center \.slide-content/);
      assert.match(slidesCss, /\.slide-layout-section \.slide-content/);
      assert.match(slidesCss, /env\(safe-area-inset-bottom\)/);
      assert.match(slidesCss, /@media \(max-width: 700px\)/);
      assert.match(slidesCss, /@media \(prefers-reduced-motion: reduce\)/);
      assert.match(slidesJs, /function updateSlideContrast\(\)/);
      assert.match(slidesJs, /slide-has-dark-background/);
      assert.match(slidesJs, /function scrollToSlide\(index\)/);
      assert.match(slidesJs, /function goToSlide\(index\)/);
      assert.match(slidesJs, /function nextSlide\(\)/);
      assert.match(slidesJs, /function previousSlide\(\)/);
      assert.match(slidesJs, /function goToFirstSlide\(\)/);
      assert.match(slidesJs, /function goToLastSlide\(\)/);
      assert.match(slidesJs, /shell\.requestFullscreen\(\)/);
      assert.match(slidesJs, /document\.exitFullscreen\(\)/);
      assert.match(slidesJs, /fullscreenchange/);
      assert.match(slidesJs, /container\.scrollTo\(\{ top: top, behavior: behavior \}\)/);
      assert.match(slidesJs, /slides-page-status/);
      assert.deepEqual(docs, originals, "SSG must not mutate source Markdown");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
});

test("SSG surfaces deck diagnostics, omits invalid presentation values and never selects Paper for a type conflict", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-slides-invalid-ssg-"));
  const staticDir = path.join(tmp, "static");
  const invalidDeck = createInitialSlideDeck("Invalid Deck").replace(
    "# Invalid Deck",
    "# Invalid Deck\n\n---\nlayout: center\nbackground: \"red;color:red\"\nclass: arbitrary\n---\n\n## Safe Body",
  );
  const conflict = `---\ntype: slides\npaper: ${JSON.stringify(createPaperMeta("Conflict"))}\n---\n\n# Conflict\n\nBody`;
  const docs = new Map([
    ["invalid-deck", { title: "Invalid", body: invalidDeck, updated: 100 }],
    ["conflict", { title: "Conflict", body: conflict, updated: 200 }],
  ]);

  try {
    const builder = createSsgBuilder({ vault: createTestVault(docs), staticDir, basePath: "" });
    await builder.rebuildAll();
    const deck = await readFile(path.join(staticDir, "invalid-deck.html"), "utf8");
    const conflictHtml = await readFile(path.join(staticDir, "conflict.html"), "utf8");
    assert.match(deck, /class="slides-diagnostics"/);
    assert.match(deck, /background 必须是受支持的颜色值或图片 URL/);
    assert.match(deck, /class 仅支持项目预设 lead 或 compact/);
    assert.match(deck, /## Safe Body|Safe Body/);
    assert.doesNotMatch(deck, /background-color:red;color:red|slide-class-arbitrary/);
    assert.match(conflictHtml, /class="article-shell"/);
    assert.doesNotMatch(conflictHtml, /class="paper-workspace"|class="slides-shell"/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("shared Slides renderer exposes export fields without changing SSG aggregates", () => {
  const fixture = SLIDE_EXPORT_FIXTURES.fourLayouts;
  const result = renderSlideDeck(fixture.markdown, { basePath: "/demo" });
  assert.deepEqual(result.slides.map((slide) => slide.startLine), fixture.slides.map((slide) => slide.startLine));
  assert.deepEqual(result.slides.map((slide) => slide.layout), fixture.slides.map((slide) => slide.layout));
  assert.deepEqual(result.slides.map((slide) => slide.id), ["slide-1", "slide-2", "slide-3", "slide-4"]);
  assert.ok(result.slides.every((slide, index) => slide.index === index && typeof slide.html === "string"));
  assert.equal(result.meta.theme, "light");
  assert.equal(result.rendered.html, result.slides.map((slide) => slide.html).join("\n"));
  assert.equal(result.rendered.readingMinutes > 0, true);
  assert.deepEqual(result.errors, []);
});

test("SSG fixture baselines retain exact slide HTML, anchors, table math and historical diagnostics", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-slides-export-baseline-"));
  const docs = new Map([
    ["mixed", { title: "Mixed", body: SLIDE_EXPORT_FIXTURES.mixed.markdown, updated: 100 }],
    ["layouts", { title: "Layouts", body: SLIDE_EXPORT_FIXTURES.fourLayouts.markdown, updated: 200 }],
    ["invalid", { title: "Invalid", body: SLIDE_EXPORT_FIXTURES.invalidConfig.markdown, updated: 300 }],
  ]);

  try {
    const builder = createSsgBuilder({ vault: createTestVault(docs), staticDir: path.join(tmp, "static"), basePath: "/demo" });
    await builder.rebuildAll();
    for (const slug of docs.keys()) {
      const markdown = docs.get(slug).body;
      const parsed = parseSlideDeck(markdown);
      const html = await readFile(path.join(tmp, "static", `${slug}.html`), "utf8");
      assert.equal((html.match(/class="slide-frame"/g) || []).length, parsed.slides.length);
      for (const slide of parsed.slides) {
        const rendered = renderTydoraMarkdown(slide.markdown, {
          headingIdPrefix: slide.headingIdPrefix,
          basePath: "/demo",
          wikiLinkResolver: () => null,
        });
        assert.ok(
          html.includes(`<div class="slide-content slides-prose">${rendered.html}</div>`),
          `${slug}: slide ${slide.index + 1} HTML differs from shared Markdown baseline`,
        );
      }
      for (const error of parsed.errors) assert.match(html, new RegExp(`第 ${error.line} 行：`));
    }

    const mixed = await readFile(path.join(tmp, "static", "mixed.html"), "utf8");
    assert.match(mixed, /<h1>混合文字<\/h1>/);
    assert.ok(mixed.includes('<ruby class="md-ruby">漢字<rp>(</rp><rt>かんじ</rt><rp>)</rp></ruby>'));
    assert.match(mixed, /<th>证明效率<\/th>/);
    assert.match(mixed, /<td><span class="tydora-math-inline"><span class="katex">/);
    assert.match(mixed, /O\(N\\log N\)<\/annotation>/);
    assert.match(mixed, /<div class="tydora-math-block">/);
    assert.match(mixed, /const<\/span> n = <span class="hljs-number">42<\/span>/);

    const layouts = await readFile(path.join(tmp, "static", "layouts.html"), "utf8");
    for (const layout of ["cover", "center", "section", "default"]) {
      assert.match(layouts, new RegExp(`class="slide slide-layout-${layout}`));
    }
    assert.match(layouts, /<h2 id="slide-2-toc-0">居中<a class="heading-anchor"/);
    assert.match(layouts, /slide-class-lead/);
    assert.match(layouts, /slide-class-compact/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("Slides publish, full rebuild and unpublish manage real static files through HTTP APIs", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-slides-lifecycle-"));
  const staticDir = path.join(tmp, "static");
  const server = await startBlogServer({
    rootDir: path.join(tmp, "blog"),
    staticDir,
    assetsDir: path.join(staticDir, "assets"),
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}/demo`;
    const createdResponse = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "slides/lifecycle", title: "Lifecycle", md: DECK_BODY }),
    });
    assert.equal(createdResponse.status, 201);
    const cookie = createdResponse.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");

    const publishedResponse = await fetch(`${base}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "slides/lifecycle" }),
    });
    assert.equal(publishedResponse.status, 200);
    assert.equal((await publishedResponse.json()).url, "/demo/slides/lifecycle.html");
    const publicResponse = await fetch(`${base}/slides/lifecycle.html`);
    assert.equal(publicResponse.status, 200);
    assert.equal(publicResponse.headers.get("cache-control"), "no-cache, no-store, must-revalidate");
    assert.match(await publicResponse.text(), /class="slides-shell"/);
    await access(path.join(staticDir, "slides", "lifecycle.html"));

    const rebuiltResponse = await fetch(`${base}/api/rebuild`, { method: "POST", headers: { cookie } });
    assert.equal(rebuiltResponse.status, 200);
    const rebuilt = await rebuiltResponse.json();
    assert.equal(rebuilt.rebuilt, 1);
    assert.equal(rebuilt.skipped, 0);
    assert.equal(typeof rebuilt.assetVersion, "string");
    await access(path.join(staticDir, "static", "slides.css"));
    await access(path.join(staticDir, "static", "slides.js"));
    const cssResponse = await fetch(`${base}/static/slides.css?v=dev`);
    assert.equal(cssResponse.status, 200);
    assert.equal(cssResponse.headers.get("cache-control"), "no-cache, no-store, must-revalidate");

    const unpublishedResponse = await fetch(`${base}/api/unpublish/slides/lifecycle`, {
      method: "POST",
      headers: { cookie },
    });
    assert.equal(unpublishedResponse.status, 200);
    await assert.rejects(access(path.join(staticDir, "slides", "lifecycle.html")));
    const home = await readFile(path.join(staticDir, "index.html"), "utf8");
    assert.doesNotMatch(home, /Lifecycle|slide-search-needle/);
    assert.equal((await fetch(`${base}/slides/lifecycle.html`)).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
});

test("export preserves SSG math, template errors and ordinary prose, blocking only broken math", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "slides-parity-"));
  const server = await startBlogServer({ rootDir: path.join(tmp, "blog"), staticDir: path.join(tmp, "static"),
    port: 0, noAuth: true, buildId: "dev" });
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    const render = markdown => fetch(origin + "/api/slides/render", {
      method: "POST", headers: { origin, "content-type": "application/json", "x-client-version": "dev", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ markdown, resolvedTheme: "dark" }),
    });
    const md = SLIDE_EXPORT_FIXTURES.three.markdown + '\n\n<table><tr><td><span data-type="inline-math" data-latex="x^3"></span></td></tr></table>'
      + "\n\n$$\n\\sqrt{x}\n$$\n\n{{Hilite|yellow|{{Color|red|{{Ruby|本体|ほんたい}}}}}} {{Ruby|坏}} 普通文本 data-latex=ok";
    const response = await render(md);
    assert.equal(response.status, 200);
    const { slides } = await response.json();
    assert.deepEqual(slides, JSON.parse(JSON.stringify(renderSlideDeck(md).slides)));
    for (const tag of ["th", "td"]) assert.match(slides[1].html, new RegExp("<" + tag + "\\b[^>]*>(?:(?!</" + tag + ">)[\\s\\S])*?class=\"katex\""));
    const last = slides[2].html;
    assert.equal(last.match(/class="katex"/g)?.length, 2);
    assert.match(last, /katex-display/);
    assert.match(last, /<mark class="md-hilite".*md-color.*<ruby.*<rt>ほんたい/);
    assert.equal(last.match(/data-template-error/g)?.length, 1);
    assert.match(last, /普通文本 data-latex=ok/);
    const bad = await render(SLIDE_EXPORT_FIXTURES.mathError.markdown);
    assert.equal(bad.status, 422);
    assert.equal((await bad.json()).diagnostics[0].code, "MATH_ERROR");
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
});

test("font selection reports missing glyphs by page before loading any shards", async () => {
  const { inlineStyles } = await import("../server/dist/shared.mjs");
  const face = { family: "Noto Sans SC", weight: 400, unicodeRange: "U+0041-005A" };
  await assert.rejects(inlineStyles({ fonts: [face] }, [{ nodes: ["ABC"] }, { nodes: ["字"] }], "",
    () => assert.fail("unexpected load"), pages => {
      assert.deepEqual(pages, [2]);
      throw Error("missing glyph");
    }), /missing glyph/);
});
