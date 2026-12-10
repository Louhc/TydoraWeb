/**
 * Vault 服务端增量全文搜索索引：
 * - 索引条目包含 slug、displayTitle、metadataTitle、折叠后可检索正文（含 Ruby 本体/读音展开）、tags、updated/revision/docId 与 published/protected 元数据；
 * - 有界内存正文缓存（超预算自动释放 raw body，命中时按需回读磁盘）；
 * - 启动/冷启动按有界并发（24）重建，所有文档与目录变更增量同步；
 * - 通过磁盘 generation 戳文件检测多进程外部变更并自动重建；
 * - 索引异常或损坏时自动回退安全全量扫描并重建索引，绝不导致搜索结果永久缺失。
 */
import crypto from "node:crypto";
import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import {
  extractTagsFromMarkdown,
  foldQuery,
  foldText,
  matchContent,
  matchesTagQuery,
  parseTagSearchQuery,
  resolveArticleTitle,
  rubyExpandedLine,
} from "./dist/shared.mjs";

const REBUILD_CONCURRENCY = 24;
const MAX_RAW_BODY_CACHE_BYTES = 32 * 1024 * 1024; // 32 MB raw body cache ceiling

export function createSearchIndex({
  rootDir,
  metaFile,
  walkSlugs,
  readDoc,
  getMetaEntry,
  writeAtomic,
  isProtected = null,
}) {
  const genFile = path.join(rootDir, ".search-index.gen");
  let entries = new Map();
  let rawBodyBytes = 0;
  let initialized = false;
  let corrupted = false;
  let buildPromise = null;
  let localGeneration = "";
  let lastMetaStamp = "";

  const stats = {
    rebuildCount: 0,
    indexedSearchCount: 0,
    fallbackScanCount: 0,
    externalSyncCount: 0,
  };

  function makeEntry(slug, doc, metaEntry) {
    const metadataTitle = String(doc.title || "");
    const body = String(doc.body || "");
    const displayTitle = resolveArticleTitle({ slug, metadataTitle, body }).displayTitle;
    const foldedDisplayTitle = foldText(displayTitle.toLowerCase());
    const foldedMetadataTitle = foldText(metadataTitle.toLowerCase());
    const foldedSlug = foldText(slug.toLowerCase());
    const foldedBody = foldText(body.toLowerCase());
    const hasRuby = foldedBody.includes("{{ruby");
    const foldedRubyBase = hasRuby ? foldText(rubyExpandedLine(body, "base").toLowerCase()) : "";
    const foldedRubyRt = hasRuby ? foldText(rubyExpandedLine(body, "rt").toLowerCase()) : "";
    const tags = extractTagsFromMarkdown(body);
    const bodyBytes = Buffer.byteLength(body, "utf8");

    let cachedBody = null;
    if (rawBodyBytes + bodyBytes <= MAX_RAW_BODY_CACHE_BYTES) {
      cachedBody = body;
      rawBodyBytes += bodyBytes;
    }

    return {
      slug,
      title: displayTitle,
      displayTitle,
      metadataTitle,
      foldedDisplayTitle,
      foldedMetadataTitle,
      foldedSlug,
      foldedBody,
      hasRuby,
      foldedRubyBase,
      foldedRubyRt,
      tags,
      updated: doc.updated || 0,
      revision: doc.revision || 1,
      docId: doc.docId || "",
      published: Boolean(metaEntry?.published),
      protected: Boolean(isProtected ? isProtected(slug) : false),
      body: cachedBody,
      bodyBytes: cachedBody !== null ? bodyBytes : 0,
    };
  }

  function removeInternal(slug) {
    if (!(entries instanceof Map)) return;
    const prev = entries.get(slug);
    if (prev) {
      rawBodyBytes = Math.max(0, rawBodyBytes - (prev.bodyBytes || 0));
      entries.delete(slug);
    }
  }

  function upsertInternal(slug, doc, metaEntry) {
    if (!(entries instanceof Map)) return;
    removeInternal(slug);
    entries.set(slug, makeEntry(slug, doc, metaEntry ?? getMetaEntry(slug)));
  }

  async function readDiskMetaStamp() {
    try {
      const st = await stat(metaFile);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return "";
    }
  }

  async function readDiskGeneration() {
    try {
      return (await readFile(genFile, "utf8")).trim();
    } catch {
      return "";
    }
  }

  async function bumpGeneration() {
    const nextGen = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
    localGeneration = nextGen;
    try {
      await writeAtomic(genFile, nextGen + "\n");
      lastMetaStamp = await readDiskMetaStamp();
    } catch {
      // 戳文件写入失败不阻塞主业务，最坏情况退化为下次按需重建
    }
  }

  async function isExternalChangeDetected() {
    if (!initialized) return false;
    const diskGen = await readDiskGeneration();
    if (diskGen && diskGen !== localGeneration) {
      return true;
    }
    const diskMetaStamp = await readDiskMetaStamp();
    if (diskMetaStamp && lastMetaStamp && diskMetaStamp !== lastMetaStamp) {
      return true;
    }
    return false;
  }

  async function rebuild() {
    if (buildPromise) return buildPromise;
    buildPromise = (async () => {
      const slugs = await walkSlugs();
      const nextEntries = new Map();
      rawBodyBytes = 0;

      let cursor = 0;
      const workerCount = Math.min(REBUILD_CONCURRENCY, Math.max(1, slugs.length));
      const worker = async () => {
        while (cursor < slugs.length) {
          const slug = slugs[cursor++];
          let doc;
          try {
            doc = await readDoc(slug);
          } catch {
            continue;
          }
          nextEntries.set(slug, makeEntry(slug, doc, getMetaEntry(slug)));
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      entries = nextEntries;
      corrupted = false;
      initialized = true;
      localGeneration = await readDiskGeneration();
      lastMetaStamp = await readDiskMetaStamp();
      stats.rebuildCount++;
      return entries.size;
    })();
    try {
      return await buildPromise;
    } finally {
      buildPromise = null;
    }
  }

  async function ensureReady() {
    if (corrupted || !initialized || !(entries instanceof Map)) {
      await rebuild();
      return;
    }
    if (await isExternalChangeDetected()) {
      stats.externalSyncCount++;
      await rebuild();
    }
  }

  async function upsert(slug, doc, metaEntry = null) {
    if (initialized && !corrupted && entries instanceof Map) {
      upsertInternal(slug, doc, metaEntry ?? getMetaEntry(slug));
    }
    await bumpGeneration();
  }

  async function remove(slug) {
    if (initialized && !corrupted && entries instanceof Map) {
      removeInternal(slug);
    }
    await bumpGeneration();
  }

  async function removeMany(slugs) {
    if (initialized && !corrupted && entries instanceof Map) {
      for (const s of slugs) removeInternal(s);
    }
    await bumpGeneration();
  }

  async function renameEntry(fromSlug, toSlug, doc) {
    if (initialized && !corrupted && entries instanceof Map) {
      removeInternal(fromSlug);
      if (doc) {
        upsertInternal(toSlug, doc, getMetaEntry(toSlug));
      }
    }
    await bumpGeneration();
  }

  async function syncFolderMove(oldSlugs, newSlugs) {
    if (initialized && !corrupted && entries instanceof Map) {
      for (const oldSlug of oldSlugs) removeInternal(oldSlug);
      for (const newSlug of newSlugs) {
        try {
          const doc = await readDoc(newSlug);
          upsertInternal(newSlug, doc, getMetaEntry(newSlug));
        } catch {
          removeInternal(newSlug);
        }
      }
    }
    await bumpGeneration();
  }

  async function updateMeta(slug, metaEntry) {
    if (initialized && !corrupted && entries instanceof Map) {
      const existing = entries.get(slug);
      if (existing) {
        existing.published = Boolean(metaEntry?.published);
        if (isProtected) existing.protected = Boolean(isProtected(slug));
      }
    }
    await bumpGeneration();
  }

  async function invalidate() {
    initialized = false;
    await bumpGeneration();
  }

  /** 安全全量磁盘扫描（索引损坏时的回退路径） */
  async function fullScanSearch(trimmed, tagFilter, keyword, foldedKeyword, maxFiles) {
    stats.fallbackScanCount++;
    const slugs = await walkSlugs();
    const results = [];

    let cursor = 0;
    const workerCount = Math.min(REBUILD_CONCURRENCY, Math.max(1, slugs.length));
    const worker = async () => {
      while (cursor < slugs.length) {
        const slug = slugs[cursor++];
        let doc;
        try {
          doc = await readDoc(slug);
        } catch {
          continue;
        }
        const metadataTitle = String(doc.title || "");
        const body = doc.body || "";
        const displayTitle = resolveArticleTitle({ slug, metadataTitle, body }).displayTitle;

        if (tagFilter) {
          const fileTags = extractTagsFromMarkdown(body);
          if (!fileTags.some((t) => matchesTagQuery(t, tagFilter))) {
            continue;
          }
          if (!foldedKeyword) {
            results.push({
              slug,
              title: displayTitle,
              displayTitle,
              metadataTitle,
              published: Boolean(getMetaEntry(slug)?.published),
              matches: [],
              score: 1,
            });
            continue;
          }
        }

        const titleHit =
          foldText(displayTitle.toLowerCase()).includes(foldedKeyword) ||
          foldText(metadataTitle.toLowerCase()).includes(foldedKeyword);
        const slugHit = foldText(slug.toLowerCase()).includes(foldedKeyword);
        const lineMatches = matchContent(body, foldedKeyword, 5);

        if (titleHit || slugHit || lineMatches) {
          results.push({
            slug,
            title: displayTitle,
            displayTitle,
            metadataTitle,
            published: Boolean(getMetaEntry(slug)?.published),
            matches: lineMatches || [],
            score: (titleHit ? 4 : 0) + (slugHit ? 2 : 0) + (lineMatches ? lineMatches.length : 0),
          });
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "zh-Hans-CN"));
    const totalFiles = results.length;
    return {
      query: trimmed,
      tag: tagFilter,
      keyword,
      totalFiles,
      results: results.slice(0, maxFiles).map(({ score: _score, ...item }) => item),
    };
  }

  async function search(rawQuery, maxFiles = 50) {
    const trimmed = String(rawQuery || "").trim();
    if (!trimmed) {
      return { query: "", tag: null, keyword: "", totalFiles: 0, results: [] };
    }

    const parsedTag = parseTagSearchQuery(trimmed);
    const tagFilter = parsedTag ? parsedTag.tag : null;
    const keyword = parsedTag ? parsedTag.keyword : trimmed;
    const foldedKeyword = keyword ? foldQuery(keyword.toLowerCase()) : "";

    try {
      if (corrupted) {
        throw new Error("search index marked corrupted");
      }
      await ensureReady();
      if (!(entries instanceof Map)) {
        throw new Error("search index entries store corrupted");
      }

      const results = [];
      for (const entry of entries.values()) {
        if (!entry || typeof entry.slug !== "string" || typeof entry.foldedBody !== "string") {
          throw new Error("search index entry corrupted");
        }

        if (tagFilter) {
          if (!Array.isArray(entry.tags)) {
            throw new Error("search index tags corrupted");
          }
          if (!entry.tags.some((t) => matchesTagQuery(t, tagFilter))) {
            continue;
          }
          if (!foldedKeyword) {
            results.push({
              slug: entry.slug,
              title: entry.displayTitle,
              displayTitle: entry.displayTitle,
              metadataTitle: entry.metadataTitle,
              published: Boolean(getMetaEntry(entry.slug)?.published ?? entry.published),
              matches: [],
              score: 1,
            });
            continue;
          }
        }

        const titleHit =
          entry.foldedDisplayTitle.includes(foldedKeyword) ||
          entry.foldedMetadataTitle.includes(foldedKeyword);
        const slugHit = entry.foldedSlug.includes(foldedKeyword);
        const bodyMayHit =
          entry.foldedBody.includes(foldedKeyword) ||
          (entry.hasRuby &&
            (entry.foldedRubyBase.includes(foldedKeyword) ||
              entry.foldedRubyRt.includes(foldedKeyword)));

        if (!titleHit && !slugHit && !bodyMayHit) {
          continue;
        }

        let lineMatches = null;
        if (bodyMayHit) {
          let rawBody = entry.body;
          if (rawBody === null) {
            try {
              const diskDoc = await readDoc(entry.slug);
              rawBody = diskDoc.body || "";
            } catch {
              rawBody = "";
            }
          }
          lineMatches = matchContent(rawBody, foldedKeyword, 5);
        }

        if (titleHit || slugHit || lineMatches) {
          results.push({
            slug: entry.slug,
            title: entry.displayTitle,
            displayTitle: entry.displayTitle,
            metadataTitle: entry.metadataTitle,
            published: Boolean(getMetaEntry(entry.slug)?.published ?? entry.published),
            matches: lineMatches || [],
            score: (titleHit ? 4 : 0) + (slugHit ? 2 : 0) + (lineMatches ? lineMatches.length : 0),
          });
        }
      }

      stats.indexedSearchCount++;
      results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, "zh-Hans-CN"));
      const totalFiles = results.length;
      return {
        query: trimmed,
        tag: tagFilter,
        keyword,
        totalFiles,
        results: results.slice(0, maxFiles).map(({ score: _score, ...item }) => item),
      };
    } catch (err) {
      console.warn(`[search-index] falling back to full scan: ${err?.message || err}`);
      const fallback = await fullScanSearch(trimmed, tagFilter, keyword, foldedKeyword, maxFiles);
      // 回退成功后立即修复索引，确保后续查询恢复高速路径
      await rebuild().catch(() => {});
      return fallback;
    }
  }

  function getStats() {
    return {
      initialized,
      corrupted,
      entryCount: entries instanceof Map ? entries.size : 0,
      rawBodyBytes,
      ...stats,
    };
  }

  function simulateCorruptionForTest() {
    corrupted = true;
    entries = null;
  }

  return {
    rebuild,
    ensureReady,
    search,
    upsert,
    remove,
    removeMany,
    renameEntry,
    syncFolderMove,
    updateMeta,
    invalidate,
    getStats,
    simulateCorruptionForTest,
  };
}
