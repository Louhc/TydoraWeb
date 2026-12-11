/**
 * 静态博客构建器（直接读取 `.tydora` 源文件 → 调用 `shared/render-html.ts` → 输出轻量外链静态页）。
 */
import path from "node:path";
import { unlink } from "node:fs/promises";
import {
  estimateReadingMinutes,
  extractTagsFromMarkdown,
  parseFrontmatter,
  parsePaperMeta,
  parseSlideDeck,
  renderTydoraMarkdown,
  resolveArticleTitle,
} from "../dist/shared.mjs";
import { syncBlogStaticAssets } from "./assets.mjs";
import {
  postHref,
  renderAboutPage,
  renderArchivePage,
  renderArticlePage,
  renderHomePage,
  renderNotFoundPage,
  renderPaperArticlePage,
  renderSlidesArticlePage,
  resolvePaperPdf,
} from "./templates.mjs";

function formatDate(ts) {
  const d = new Date(ts || Date.now());
  return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
}

export function createSsgBuilder({ vault, staticDir, basePath = "", noAuth = false, siteOrigin = "https://louhc.cn" }) {
  let cachedAssets = null;

  async function ensureAssets(force = false) {
    if (!cachedAssets || force) {
      cachedAssets = await syncBlogStaticAssets(staticDir);
    }
    return cachedAssets;
  }

  /** 读取所有已发布文章并完成服务端渲染，返回倒序列表 */
  async function loadPublishedEntries() {
    const meta = vault.getMeta();
    const rawEntries = [];

    for (const [slug, m] of Object.entries(meta)) {
      if (!m?.published) continue;
      try {
        const doc = await vault.readDoc(slug);
        const updated = doc.updated || m.publishedAt || Date.now();
        const metadataTitle = typeof doc.title === "string" ? doc.title : "";
        const titleResolution = resolveArticleTitle({
          slug,
          metadataTitle,
          body: doc.body || "",
        });
        rawEntries.push({
          slug,
          title: titleResolution.displayTitle,
          displayTitle: titleResolution.displayTitle,
          metadataTitle,
          titleSource: titleResolution.source,
          headingLine: titleResolution.headingLine,
          body: doc.body || "",
          updated,
          date: formatDate(updated),
          pinned: Boolean(m.pinned),
          pinnedAt: Number(m.pinnedAt || 0),
        });
      } catch {
        // 源文件缺失时跳过，不阻塞全站构建
      }
    }

    rawEntries.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned && a.pinnedAt !== b.pinnedAt) {
        return (b.pinnedAt || 0) - (a.pinnedAt || 0);
      }
      return (b.updated || 0) - (a.updated || 0);
    });

    // slug 始终优先；标题与 basename 仅在所有文章间唯一时注册为别名。
    const wikiMap = new Map();
    const aliasOwners = new Map();
    for (const e of rawEntries) {
      wikiMap.set(e.slug, postHref(basePath, e.slug));
      const aliases = new Set([e.displayTitle, e.slug.split("/").pop()].filter(Boolean));
      for (const alias of aliases) {
        if (!aliasOwners.has(alias)) aliasOwners.set(alias, e.slug);
        else if (aliasOwners.get(alias) !== e.slug) aliasOwners.set(alias, null);
      }
    }
    for (const [alias, owner] of aliasOwners) {
      if (owner && !wikiMap.has(alias)) wikiMap.set(alias, postHref(basePath, owner));
    }
    const wikiLinkResolver = (target) => wikiMap.get(target) ?? null;

    return rawEntries.map((entry) => {
      const frontmatter = parseFrontmatter(entry.body);
      const isSlides = frontmatter.kind === "slides";
      const paperMeta = frontmatter.kind === "paper" ? parsePaperMeta(entry.body) : null;
      const paperPdf = paperMeta ? resolvePaperPdf(basePath, paperMeta.pdfUrl) : null;
      let rendered;
      let slides = null;
      let slidesMeta = null;
      let slidesErrors = [];

      if (isSlides) {
        const deck = parseSlideDeck(entry.body);
        const renderedSlides = deck.slides.map((slide) => ({
          slide,
          rendered: renderTydoraMarkdown(slide.markdown, {
            headingIdPrefix: slide.headingIdPrefix,
            basePath,
            wikiLinkResolver,
          }),
        }));
        const words = renderedSlides.reduce((total, item) => total + item.rendered.words, 0);
        rendered = {
          html: renderedSlides.map((item) => item.rendered.html).join("\n"),
          toc: renderedSlides.flatMap((item) => item.rendered.toc),
          words,
          readingMinutes: estimateReadingMinutes(words),
          excerpt: renderedSlides.find((item) => item.rendered.excerpt.trim())?.rendered.excerpt || "",
          tags: extractTagsFromMarkdown(entry.body),
          hasMath: renderedSlides.some((item) => item.rendered.hasMath),
          paperAnchors: renderedSlides.flatMap((item) => item.rendered.paperAnchors),
          paperAnchorConflicts: Array.from(new Set(renderedSlides.flatMap((item) => item.rendered.paperAnchorConflicts))),
        };
        slides = renderedSlides.map(({ slide, rendered: slideRendered }) => ({
          index: slide.index,
          id: slide.id,
          layout: slide.layout,
          background: slide.background,
          className: slide.className,
          html: slideRendered.html,
        }));
        slidesMeta = deck.meta;
        slidesErrors = deck.errors;
      } else {
        rendered = renderTydoraMarkdown(entry.body, {
          title: entry.displayTitle,
          titleSource: entry.titleSource,
          headingLine: entry.headingLine,
          basePath,
          wikiLinkResolver,
          paper: paperPdf ? { pdfUrl: paperPdf.url } : undefined,
        });
      }

      return {
        slug: entry.slug,
        title: entry.displayTitle,
        displayTitle: entry.displayTitle,
        metadataTitle: entry.metadataTitle,
        titleSource: entry.titleSource,
        date: entry.date,
        updated: entry.updated,
        pinned: entry.pinned,
        pinnedAt: entry.pinnedAt,
        excerpt: rendered.excerpt,
        words: rendered.words,
        readingMinutes: rendered.readingMinutes,
        tags: rendered.tags,
        toc: rendered.toc,
        hasMath: rendered.hasMath,
        bodyHtml: rendered.html,
        docType: isSlides ? "slides" : paperMeta ? "paper" : "normal",
        paperMeta,
        paperAnchors: rendered.paperAnchors,
        paperAnchorConflicts: rendered.paperAnchorConflicts,
        slides,
        slidesMeta,
        slidesErrors,
        slideCount: slides?.length || 0,
      };
    });
  }

  function buildSearchIndex(entries) {
    return entries.map((p) => ({
      slug: p.slug,
      title: p.displayTitle,
      displayTitle: p.displayTitle,
      metadataTitle: p.metadataTitle,
      date: p.date,
      pinned: Boolean(p.pinned),
      docType: p.docType,
      slideCount: p.slideCount || 0,
      excerpt: p.excerpt,
      tags: p.tags,
      url: postHref(basePath, p.slug),
    }));
  }

  async function writeIndexPages(entries, assetVersion) {
    const searchIndex = buildSearchIndex(entries);
    await Promise.all([
      vault.writeAtomic(
        path.join(staticDir, "index.html"),
        renderHomePage({ posts: entries, searchIndex, basePath, assetVersion }),
      ),
      vault.writeAtomic(
        path.join(staticDir, "archive.html"),
        renderArchivePage({ posts: entries, searchIndex, basePath, assetVersion }),
      ),
      vault.writeAtomic(
        path.join(staticDir, "about.html"),
        renderAboutPage({ searchIndex, basePath, assetVersion, noAuth }),
      ),
      vault.writeAtomic(
        path.join(staticDir, "404.html"),
        renderNotFoundPage({ searchIndex, basePath, assetVersion }),
      ),
    ]);
  }

  async function writeArticleHtml(entries, index, searchIndex, assetVersion, readerAssets) {
    const post = entries[index];
    const prev = index > 0 ? entries[index - 1] : null;
    const next = index < entries.length - 1 ? entries[index + 1] : null;
    const renderPage = post.docType === "slides"
      ? renderSlidesArticlePage
      : post.paperMeta
        ? renderPaperArticlePage
        : renderArticlePage;
    const html = renderPage({
      post,
      bodyHtml: post.bodyHtml,
      toc: post.toc,
      hasMath: post.hasMath,
      prev,
      next,
      searchIndex,
      basePath,
      assetVersion,
      readerAssets,
      siteOrigin,
    });
    const target = path.join(staticDir, `${post.slug}.html`);
    await vault.writeAtomic(target, html);
    return { target, bytes: Buffer.byteLength(html, "utf8") };
  }

  /**
   * 发布单篇文章：
   * 直接读取 `.tydora` 源文件生成该文章与相邻文章（刷新上下篇链接）以及首页/归档/关于页。
   */
  async function publishPost(slug) {
    const assets = await ensureAssets(false);
    const assetVersion = assets.version;
    const entries = await loadPublishedEntries();
    const searchIndex = buildSearchIndex(entries);
    const idx = entries.findIndex((e) => e.slug === slug);
    if (idx < 0) {
      throw new Error(`post not found or not published: ${slug}`);
    }

    // 重建当前文章及其相邻两篇（更新 prev/next 卡片与 searchIndex）
    const targets = new Set([idx]);
    if (idx - 1 >= 0) targets.add(idx - 1);
    if (idx + 1 < entries.length) targets.add(idx + 1);

    let mainBytes = 0;
    for (const i of targets) {
      const res = await writeArticleHtml(entries, i, searchIndex, assetVersion, assets.reader);
      if (i === idx) mainBytes = res.bytes;
    }

    await writeIndexPages(entries, assetVersion);
    return {
      url: postHref(basePath, slug),
      bytes: mainBytes,
      words: entries[idx].words,
      tags: entries[idx].tags,
    };
  }

  /** 取消发布或删除后清理对应静态文件并重建索引 */
  async function removePostStatic(slug) {
    await unlink(path.join(staticDir, `${slug}.html`)).catch(() => {});
    const { version: assetVersion } = await ensureAssets(false);
    const entries = await loadPublishedEntries();
    await writeIndexPages(entries, assetVersion);
  }

  /** 全量重建：同步最新外链静态资源 + 从 `.tydora` 源码重建全部已发布文章与索引页 */
  async function rebuildAll() {
    const assets = await ensureAssets(true);
    const assetVersion = assets.version;
    const entries = await loadPublishedEntries();
    const searchIndex = buildSearchIndex(entries);

    let rebuilt = 0;
    for (let i = 0; i < entries.length; i++) {
      await writeArticleHtml(entries, i, searchIndex, assetVersion, assets.reader);
      rebuilt++;
    }
    await writeIndexPages(entries, assetVersion);

    const totalPublishedMeta = Object.values(vault.getMeta()).filter((m) => m?.published).length;
    const skipped = Math.max(0, totalPublishedMeta - rebuilt);
    return { rebuilt, skipped, assetVersion };
  }

  /** 批量清理多篇静态页面（供文件夹重命名/删除使用，调用方再统一重建索引） */
  async function unlinkPostStaticFiles(slugs) {
    await Promise.all(
      slugs.map((slug) => unlink(path.join(staticDir, `${slug}.html`)).catch(() => {})),
    );
  }

  return {
    ensureAssets,
    publishPost,
    removePostStatic,
    unlinkPostStaticFiles,
    rebuildAll,
  };
}
