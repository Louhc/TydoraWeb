/**
 * 静态博客构建器（直接读取 `.tydora` 源文件 → 调用 `shared/render-html.ts` → 输出轻量外链静态页）。
 */
import path from "node:path";
import { unlink } from "node:fs/promises";
import {
  extractDocumentDate,
  parseFrontmatter,
  parsePaperMeta,
  renderTydoraMarkdown,
  resolveArticleTitle,
} from "../dist/shared.mjs";
import { encryptStaticPayload, isValidEncryptionRecord } from "../encryption.mjs";
import { syncBlogStaticAssets } from "./assets.mjs";
import { createPublishedWikiLinkResolver, renderSlideDeck } from "./render-slides.mjs";
import {
  postHref,
  renderAboutPage,
  renderArchivePage,
  renderArticlePage,
  renderEncryptedArticlePage,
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

export function createSsgBuilder({ vault, staticDir, basePath = "", noAuth = false, siteOrigin = "" }) {
  let cachedAssets = null;

  function getSiteConfig() {
    return vault.getSiteConfig?.() || null;
  }

  function resolveEffectiveOrigin(siteConfig) {
    return siteConfig?.siteOrigin || siteOrigin || "";
  }

  async function ensureAssets(force = false) {
    if (!cachedAssets || force) {
      cachedAssets = await syncBlogStaticAssets(staticDir, vault.getThemes?.(), vault.getSiteConfig?.(), { basePath });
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
        const yamlDate = extractDocumentDate(doc.body || "");
        const isEncrypted = Boolean(m.encrypted && isValidEncryptionRecord(m.encryption));
        const publicTitle = isEncrypted && typeof m.publicTitle === "string" && m.publicTitle.trim()
          ? m.publicTitle.trim()
          : "";
        const visibleTitle = publicTitle || titleResolution.displayTitle;
        rawEntries.push({
          slug,
          title: visibleTitle,
          displayTitle: visibleTitle,
          realDisplayTitle: titleResolution.displayTitle,
          metadataTitle: publicTitle || metadataTitle,
          titleSource: titleResolution.source,
          headingLine: titleResolution.headingLine,
          body: doc.body || "",
          updated,
          sortTime: yamlDate ? yamlDate.timestamp : updated,
          date: yamlDate ? yamlDate.date : formatDate(updated),
          pinned: Boolean(m.pinned),
          pinnedAt: Number(m.pinnedAt || 0),
          encrypted: isEncrypted,
          encryption: isEncrypted ? m.encryption : null,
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
      if ((b.sortTime || 0) !== (a.sortTime || 0)) {
        return (b.sortTime || 0) - (a.sortTime || 0);
      }
      return (b.updated || 0) - (a.updated || 0);
    });

    const wikiLinkResolver = createPublishedWikiLinkResolver(rawEntries, basePath);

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
        const slideResult = renderSlideDeck(entry.body, { basePath, wikiLinkResolver });
        rendered = slideResult.rendered;
        slides = slideResult.slides;
        slidesMeta = slideResult.meta;
        slidesErrors = slideResult.errors;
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

      const isEncrypted = Boolean(entry.encrypted && entry.encryption);
      const encryptedPayload = isEncrypted
        ? encryptStaticPayload(entry.encryption, {
            title: entry.realDisplayTitle || entry.displayTitle,
            bodyHtml: rendered.html,
            hasMath: rendered.hasMath,
          })
        : null;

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
        encrypted: isEncrypted,
        encryptedPayload,
        excerpt: isEncrypted ? "此文章已加密，输入密码后查看" : rendered.excerpt,
        words: isEncrypted ? 0 : rendered.words,
        readingMinutes: isEncrypted ? 0 : rendered.readingMinutes,
        tags: isEncrypted ? [] : rendered.tags,
        toc: isEncrypted ? [] : rendered.toc,
        hasMath: isEncrypted ? false : rendered.hasMath,
        bodyHtml: isEncrypted ? "" : rendered.html,
        docType: isSlides ? "slides" : paperMeta ? "paper" : "normal",
        paperMeta: isEncrypted ? null : paperMeta,
        paperAnchors: isEncrypted ? [] : rendered.paperAnchors,
        paperAnchorConflicts: isEncrypted ? [] : rendered.paperAnchorConflicts,
        slides: isEncrypted ? null : slides,
        slidesMeta: isEncrypted ? null : slidesMeta,
        slidesErrors: isEncrypted ? [] : slidesErrors,
        slideCount: isEncrypted ? 0 : (slides?.length || 0),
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
      encrypted: Boolean(p.encrypted),
      docType: p.docType,
      slideCount: p.slideCount || 0,
      excerpt: p.excerpt,
      tags: p.tags,
      url: postHref(basePath, p.slug),
    }));
  }

  async function writeIndexPages(entries, assetVersion) {
    const searchIndex = buildSearchIndex(entries);
    const siteConfig = getSiteConfig();
    let aboutBodyHtml = "";
    let aboutHasMath = false;
    if (siteConfig?.aboutMarkdown) {
      const resolveWikiLink = createPublishedWikiLinkResolver(
        entries.map((entry) => ({ slug: entry.slug, displayTitle: entry.displayTitle })),
        basePath,
      );
      const renderedAbout = renderTydoraMarkdown(siteConfig.aboutMarkdown, {
        title: `关于 ${siteConfig.siteTitle}`,
        titleSource: "metadata",
        resolveWikiLink,
      });
      aboutBodyHtml = renderedAbout.html;
      aboutHasMath = renderedAbout.hasMath;
    }
    await Promise.all([
      vault.writeAtomic(
        path.join(staticDir, "index.html"),
        renderHomePage({ posts: entries, searchIndex, basePath, assetVersion, siteConfig }),
      ),
      vault.writeAtomic(
        path.join(staticDir, "archive.html"),
        renderArchivePage({ posts: entries, searchIndex, basePath, assetVersion, siteConfig }),
      ),
      vault.writeAtomic(
        path.join(staticDir, "about.html"),
        renderAboutPage({
          searchIndex,
          basePath,
          assetVersion,
          noAuth,
          siteConfig,
          aboutBodyHtml,
          hasMath: aboutHasMath,
        }),
      ),
      vault.writeAtomic(
        path.join(staticDir, "404.html"),
        renderNotFoundPage({ searchIndex, basePath, assetVersion, siteConfig }),
      ),
    ]);
  }

  async function writeArticleHtml(entries, index, searchIndex, assetVersion, readerAssets) {
    const post = entries[index];
    const prev = index > 0 ? entries[index - 1] : null;
    const next = index < entries.length - 1 ? entries[index + 1] : null;
    const siteConfig = getSiteConfig();
    const effectiveOrigin = resolveEffectiveOrigin(siteConfig);
    const html = post.encrypted && post.encryptedPayload
      ? renderEncryptedArticlePage({
          post,
          encryptedPayload: post.encryptedPayload,
          prev,
          next,
          searchIndex,
          basePath,
          assetVersion,
          siteOrigin: effectiveOrigin,
          siteConfig,
        })
      : (post.docType === "slides"
        ? renderSlidesArticlePage
        : post.paperMeta
          ? renderPaperArticlePage
          : renderArticlePage)({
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
          siteOrigin: effectiveOrigin,
          siteConfig,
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
