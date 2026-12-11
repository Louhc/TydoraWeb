import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createPaperMeta,
  renderTydoraMarkdown,
  resolveArticleTitle,
  setPaperMeta,
} from "../server/dist/shared.mjs";
import { createSsgBuilder } from "../server/ssg/builder.mjs";
import { renderArticlePage } from "../server/ssg/templates.mjs";

function readJsonBlock(html, id) {
  const match = html.match(new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`));
  assert(match, `missing JSON block: ${id}`);
  return JSON.parse(match[1]);
}

function renderWithResolvedTitle(markdown, slug, metadataTitle) {
  const resolution = resolveArticleTitle({ slug, metadataTitle, body: markdown });
  return {
    resolution,
    rendered: renderTydoraMarkdown(markdown, {
      title: resolution.displayTitle,
      titleSource: resolution.source,
      headingLine: resolution.headingLine,
    }),
  };
}

function createTestVault(docs, metaOverrides = {}) {
  return {
    getMeta: () => Object.fromEntries(Array.from(docs.keys(), (slug) => [
      slug,
      { published: true, publishedAt: docs.get(slug).updated, ...metaOverrides[slug] },
    ])),
    readDoc: async (slug) => docs.get(slug),
    writeAtomic: async (target, content) => {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    },
  };
}

test("renderer hides only the resolved H1 after an introduction and excludes it from the excerpt", () => {
  const markdown = [
    "引言-marker 保留在标题之前。",
    "",
    "![引言图片](https://example.com/intro.png)",
    "",
    "# 选中 **标题**",
    "",
    "正文-marker 保留。",
    "",
    "# 后续 H1",
    "",
    "## 后续章节",
    "",
    "章节正文。",
  ].join("\n");
  const original = markdown;
  const { resolution, rendered } = renderWithResolvedTitle(markdown, "article-slug", "备用标题");

  assert.deepEqual(resolution, { displayTitle: "选中 标题", source: "h1", headingLine: 5 });
  assert.match(rendered.html, /引言-marker 保留在标题之前。/);
  assert.match(rendered.html, /<img src="https:\/\/example.com\/intro.png"/);
  assert.match(rendered.html, /正文-marker 保留。/);
  assert.doesNotMatch(rendered.html, /<h1>选中/);
  assert.match(rendered.html, /<h1>后续 H1<\/h1>/);
  assert.match(rendered.html, /<h2 id="toc-0">后续章节/);
  assert.ok(rendered.excerpt.includes("引言-marker"));
  assert.ok(rendered.excerpt.includes("正文-marker"));
  assert.ok(!rendered.excerpt.includes("选中 标题"));
  assert.equal(markdown, original);

  const firstBlock = renderWithResolvedTitle("# 首块标题\n\n首块正文", "first", "备用");
  assert.doesNotMatch(firstBlock.rendered.html, /<h1>/);
  assert.equal(firstBlock.rendered.excerpt, "首块正文");

  const setext = renderWithResolvedTitle("Setext 引言\n\nSetext 标题\n===========\n\nSetext 正文", "setext", "备用");
  assert.equal(setext.resolution.headingLine, 3);
  assert.doesNotMatch(setext.rendered.html, /<h1>/);
  assert.equal(setext.rendered.excerpt, "Setext 引言 Setext 正文");
});

test("YAML title preserves even identical body H1s and exposes only document tags", () => {
  const md = "---\ntitle: 同名\ntags: [one, 'two, three']\n---\n# 同名\n\n#legacy\n\n# 后续";
  const { resolution, rendered } = renderWithResolvedTitle(md, "same", "备用");
  assert.deepEqual(resolution, { displayTitle: "同名", source: "frontmatter", headingLine: null });
  assert.match(rendered.html, /<h1>同名<\/h1>/);
  assert.match(rendered.html, /<h1>后续<\/h1>/);
  assert.deepEqual(rendered.tags, ["one", "two, three"]);
  assert.match(rendered.html, /<p>#legacy<\/p>/);
  assert.doesNotMatch(rendered.html, /md-tag|\?tag=legacy/);
});

test("renderer preserves all body headings when title does not come from an H1", () => {
  const markdown = "## 二级标题\n\n正文\n\n### 三级标题";
  const { resolution, rendered } = renderWithResolvedTitle(markdown, "nested/no-h1", "");
  assert.deepEqual(resolution, { displayTitle: "no-h1", source: "slug", headingLine: null });
  assert.match(rendered.html, /<h2 id="toc-0">二级标题/);
  assert.match(rendered.html, /<h3 id="toc-1">三级标题/);
  assert.deepEqual(rendered.toc.map((item) => item.text), ["二级标题", "三级标题"]);

  const explicitMetadata = renderTydoraMarkdown("# 与元数据相同\n\n正文", {
    title: "与元数据相同",
    titleSource: "metadata",
  });
  assert.match(explicitMetadata.html, /<h1>与元数据相同<\/h1>/);
});

test("ordinary article template uses displayTitle for its title and description fallback", () => {
  const html = renderArticlePage({
    post: {
      slug: "nested/slug",
      title: "元数据标题",
      displayTitle: "展示 <标题>",
      date: "2026-12-11",
      excerpt: "",
      words: 0,
      readingMinutes: 1,
      tags: ["yaml-tag"],
    },
    bodyHtml: "<p>正文</p>",
    toc: [],
    hasMath: false,
    prev: null,
    next: null,
    searchIndex: [],
    basePath: "/demo",
    assetVersion: "test",
    siteOrigin: "https://blog.example.test",
  });
  assert.match(html, /<title>展示 &lt;标题&gt; · LOUHC&#39;s BLOG<\/title>/);
  assert.match(html, /<meta name="description" content="展示 &lt;标题&gt;">/);
  assert.match(html, /<meta property="og:title" content="展示 &lt;标题&gt;">/);
  assert.match(html, /<meta property="article:tag" content="yaml-tag">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/blog.example.test\/demo\/nested\/slug.html">/);
  assert.match(html, /<h1 class="article-title">展示 &lt;标题&gt;<\/h1>/);
  assert.match(html, /href="\/demo\/edit\/\?file=nested%2Fslug"/);
});

test("SSG unifies home, archive, article, navigation, search, SEO and paper titles in Prod and Demo", async () => {
  for (const basePath of ["", "/demo"]) {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-title-ssg-"));
    const staticDir = path.join(tmp, "static");
    const docs = new Map([
      ["nested/alpha", {
        title: "Alpha Metadata",
        body: "---\ntitle: Alpha H1\ntags: [alpha-yaml]\n---\n# Alpha Body H1\n\nAlpha body",
        updated: 100,
      }],
      ["paper-note", {
        title: "Paper Metadata",
        body: setPaperMeta(
          "Paper introduction\n\n# Paper Body H1\n\nPaper note body",
          createPaperMeta("Original Paper Title"),
        ).replace("---\n", "---\ntitle: Paper Note H1\ntags: [paper-yaml]\n"),
        updated: 400,
      }],
      ["gamma", {
        title: "",
        body: "## Gamma Section\n\nGamma body",
        updated: 300,
      }],
      ["beta", {
        title: "Beta Metadata",
        body: "---\ntitle: Beta H1\ntags: [beta-yaml]\n---\nBeta intro\n\n# Beta Body H1\n\nBeta body\n\n#body-only\n\n# Beta Second",
        updated: 200,
      }],
    ]);
    const originals = new Map(Array.from(docs, ([slug, doc]) => [slug, { ...doc }]));

    try {
      const builder = createSsgBuilder({
        vault: createTestVault(docs, { "nested/alpha": { pinned: true, pinnedAt: 10 } }),
        staticDir,
        basePath,
        siteOrigin: "https://blog.example.test",
      });
      const result = await builder.rebuildAll();
      assert.equal(result.rebuilt, 4);
      assert.equal(result.skipped, 0);
      assert.equal(typeof result.assetVersion, "string");

      const home = await readFile(path.join(staticDir, "index.html"), "utf8");
      const archive = await readFile(path.join(staticDir, "archive.html"), "utf8");
      const beta = await readFile(path.join(staticDir, "beta.html"), "utf8");
      const gamma = await readFile(path.join(staticDir, "gamma.html"), "utf8");
      const paper = await readFile(path.join(staticDir, "paper-note.html"), "utf8");
      const prefix = basePath;

      for (const title of ["Alpha H1", "Paper Note H1", "gamma", "Beta H1"]) {
        assert.ok(home.includes(`>${title}</a>`), `home title: ${title}`);
        assert.ok(archive.includes(`>${title}</a>`), `archive title: ${title}`);
      }
      assert.ok(home.indexOf("Alpha H1") < home.indexOf("Paper Note H1"), "pinned article remains first");
      assert.ok(home.indexOf("Paper Note H1") < home.indexOf("gamma"));
      assert.ok(home.indexOf("gamma") < home.indexOf("Beta H1"));
      assert.ok(home.includes(`href="${prefix}/nested/alpha.html"`));
      assert.ok(home.includes(`href="${prefix}/static/blog.css`));
      for (const tag of ["alpha-yaml", "paper-yaml", "beta-yaml"]) {
        assert.ok(home.includes(`data-tag="${tag}"`), `home YAML tag: ${tag}`);
      }
      assert.doesNotMatch(home, /data-tag="body-only"/);

      assert.match(beta, /<title>Beta H1 · LOUHC&#39;s BLOG<\/title>/);
      assert.match(beta, /<meta property="og:title" content="Beta H1">/);
      assert.match(beta, /<meta property="article:tag" content="beta-yaml">/);
      assert.doesNotMatch(beta, /<meta property="article:tag" content="body-only">/);
      assert.match(beta, new RegExp(`<link rel="canonical" href="https://blog.example.test${prefix}/beta.html">`));
      assert.match(beta, /<h1 class="article-title">Beta H1<\/h1>/);
      assert.match(beta, /<h1>Beta Body H1<\/h1>/);
      assert.match(beta, /<h1>Beta Second<\/h1>/);
      assert.match(beta, /<p>#body-only<\/p>/);
      assert.equal((beta.match(/<h1 class="article-title">Beta H1<\/h1>/g) || []).length, 1);
      assert.ok(beta.includes("Beta intro"));
      const description = beta.match(/<meta name="description" content="([^"]*)">/);
      assert(description);
      assert.ok(description[1].includes("Beta intro"));
      assert.ok(!description[1].includes("Beta H1"));
      assert.match(gamma, /<div class="pn-title">Paper Note H1<\/div>/);
      assert.match(gamma, /<div class="pn-title">Beta H1<\/div>/);

      const searchIndex = readJsonBlock(home, "blog-index");
      const betaIndex = searchIndex.find((post) => post.slug === "beta");
      assert.equal(betaIndex.title, "Beta H1");
      assert.equal(betaIndex.displayTitle, "Beta H1");
      assert.equal(betaIndex.metadataTitle, "Beta Metadata");
      assert.equal(betaIndex.url, `${prefix}/beta.html`);
      assert.ok(!searchIndex.some((post) => post.title === "Beta Metadata"));

      assert.match(paper, /<h1 class="article-title">Paper Note H1<\/h1>/);
      assert.match(paper, /<title>Paper Note H1 · 论文笔记 · LOUHC&#39;s BLOG<\/title>/);
      assert.match(paper, /<meta property="og:title" content="Paper Note H1">/);
      assert.match(paper, /<meta property="article:tag" content="paper-yaml">/);
      assert.match(paper, /<dt>原论文<\/dt><dd>Original Paper Title<\/dd>/);
      assert.doesNotMatch(paper, /<h1 class="article-title">Original Paper Title<\/h1>/);
      assert.match(paper, /Paper introduction/);
      assert.match(paper, /<h1>Paper Body H1<\/h1>/);
      const canonical = `https://blog.example.test${prefix}/paper-note.html`;
      assert.ok(paper.includes(`<link rel="canonical" href="${canonical}">`));
      const manifest = readJsonBlock(paper, "paper-manifest");
      assert.equal(manifest.post.title, "Paper Note H1");
      assert.equal(manifest.paper.title, "Original Paper Title");
      const structured = JSON.parse(paper.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
      assert.equal(structured.headline, "Paper Note H1");

      assert.deepEqual(docs, originals, "SSG must not mutate source documents");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
});

test("SSG WikiLinks keep exact slugs and resolve only unique title or basename aliases", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-title-wiki-"));
  const staticDir = path.join(tmp, "static");
  const docs = new Map([
    ["links", {
      title: "Links",
      body: [
        "# Links",
        "",
        "[[unique-target]]",
        "",
        "[[唯一标题]]",
        "",
        "[[重复标题]]",
        "",
        "[[shared]]",
        "",
        "[[nested/shared]]",
        "",
        "[[other/shared]]",
      ].join("\n"),
      updated: 900,
    }],
    ["unique-target", { title: "旧标题", body: "---\ntitle: 唯一标题\n---\n# 旧正文 H1\n\n目标", updated: 100 }],
    ["alias-collision", { title: "旧标题", body: "# unique-target\n\n冲突标题", updated: 200 }],
    ["nested/shared", { title: "一", body: "nested body", updated: 300 }],
    ["other/shared", { title: "二", body: "other body", updated: 400 }],
    ["dup-a", { title: "甲", body: "# 重复标题\n\nA", updated: 500 }],
    ["dup-b", { title: "乙", body: "# 重复标题\n\nB", updated: 600 }],
  ]);

  try {
    const builder = createSsgBuilder({
      vault: createTestVault(docs),
      staticDir,
      basePath: "/demo",
    });
    await builder.rebuildAll();
    const html = await readFile(path.join(staticDir, "links.html"), "utf8");

    assert.match(html, /<a class="wiki-link" href="\/demo\/unique-target.html">unique-target<\/a>/);
    assert.match(html, /<a class="wiki-link" href="\/demo\/unique-target.html">唯一标题<\/a>/);
    assert.match(html, /<a class="wiki-link" href="\/demo\/nested\/shared.html">nested\/shared<\/a>/);
    assert.match(html, /<a class="wiki-link" href="\/demo\/other\/shared.html">other\/shared<\/a>/);
    assert.match(html, /<span class="wiki-link wiki-link-unresolved">重复标题<\/span>/);
    assert.match(html, /<span class="wiki-link wiki-link-unresolved">shared<\/span>/);
    assert.doesNotMatch(html, /<a class="wiki-link"[^>]*>重复标题<\/a>/);
    assert.doesNotMatch(html, /<a class="wiki-link"[^>]*>shared<\/a>/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
