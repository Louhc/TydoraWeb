/**
 * Vault 磁盘存储模块（`.tydora` v1 读写、原子落盘、乐观锁校验、写前/删前 `.history` 历史快照、meta 管理、静态图片资产存取）。
 */
import crypto from "node:crypto";
import path from "node:path";
import { mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import {
  TYDORA_EXT,
  createTydoraDocument,
  extractTagsFromMarkdown,
  foldQuery,
  foldText,
  isValidSlug,
  matchContent,
  matchesTagQuery,
  parseTagSearchQuery,
  parseTydoraDocument,
  serializeTydoraDocument,
} from "./dist/shared.mjs";

const HISTORY_KEEP_PER_NOTE = 30;

export const MIME_TO_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
};

export const EXT_TO_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

async function writeAtomic(targetPath, content) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, content);
  await rename(tmp, targetPath);
}

function historyTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
}

function shortSha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 8);
}

export async function createVaultStore({ rootDir, staticDir, assetsDir }) {
  const vaultDir = path.join(rootDir, "vault");
  const historyDir = path.join(rootDir, ".history");
  const metaFile = path.join(rootDir, "meta.json");
  const markersFile = path.join(rootDir, "tree-markers.json");
  const templatesFile = path.join(rootDir, "templates.json");

  await mkdir(vaultDir, { recursive: true });
  await mkdir(historyDir, { recursive: true });
  await mkdir(staticDir, { recursive: true });
  await mkdir(assetsDir, { recursive: true });

  let meta = {};
  try {
    const loaded = JSON.parse(await readFile(metaFile, "utf8"));
    if (loaded && typeof loaded === "object") meta = loaded;
  } catch {
    meta = {};
  }

  function normalizeMarkerList(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    for (const item of raw) {
      if (typeof item !== "string") continue;
      const clean = item.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
      if (clean && clean.length <= 240) seen.add(clean);
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }

  let treeMarkers = { folded: [], starred: [], initialized: false };
  try {
    const loadedMarkers = JSON.parse(await readFile(markersFile, "utf8"));
    if (loadedMarkers && typeof loadedMarkers === "object") {
      treeMarkers = {
        folded: normalizeMarkerList(loadedMarkers.folded),
        starred: normalizeMarkerList(loadedMarkers.starred),
        initialized: true,
      };
    }
  } catch {
    treeMarkers = { folded: [], starred: [], initialized: false };
  }

  async function saveTreeMarkers(next) {
    treeMarkers = {
      folded: normalizeMarkerList(next?.folded),
      starred: normalizeMarkerList(next?.starred),
      initialized: true,
    };
    await writeAtomic(
      markersFile,
      JSON.stringify({ folded: treeMarkers.folded, starred: treeMarkers.starred }, null, 2),
    );
    return {
      folded: [...treeMarkers.folded],
      starred: [...treeMarkers.starred],
      initialized: true,
    };
  }

  function getTreeMarkers() {
    return {
      folded: [...treeMarkers.folded],
      starred: [...treeMarkers.starred],
      initialized: treeMarkers.initialized,
    };
  }

  function normalizeTemplateList(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const id = String(item.id || "").trim().slice(0, 80);
      const label = String(item.label || "").trim().slice(0, 60);
      if (!id || !label || seen.has(id)) continue;
      seen.add(id);
      const desc = String(item.desc || "").trim().slice(0, 120);
      const md = String(item.md ?? "").slice(0, 65536);
      out.push({ id, label, desc, md });
      if (out.length >= 50) break;
    }
    return out;
  }

  let templatesStore = { templates: [], defaultTemplateId: "blank", initialized: false };
  try {
    const loadedTpl = JSON.parse(await readFile(templatesFile, "utf8"));
    if (loadedTpl && typeof loadedTpl === "object") {
      templatesStore = {
        templates: normalizeTemplateList(loadedTpl.templates),
        defaultTemplateId:
          typeof loadedTpl.defaultTemplateId === "string" && loadedTpl.defaultTemplateId.trim()
            ? loadedTpl.defaultTemplateId.trim().slice(0, 80)
            : "blank",
        initialized: true,
      };
    }
  } catch {
    templatesStore = { templates: [], defaultTemplateId: "blank", initialized: false };
  }

  function getTemplates() {
    return {
      templates: templatesStore.templates.map((t) => ({ ...t })),
      defaultTemplateId: templatesStore.defaultTemplateId,
      initialized: templatesStore.initialized,
    };
  }

  async function saveTemplates(next) {
    const templates = normalizeTemplateList(next?.templates);
    const rawDef =
      typeof next?.defaultTemplateId === "string" && next.defaultTemplateId.trim()
        ? next.defaultTemplateId.trim().slice(0, 80)
        : "blank";
    templatesStore = {
      templates,
      defaultTemplateId: rawDef,
      initialized: true,
    };
    await writeAtomic(
      templatesFile,
      JSON.stringify(
        {
          templates: templatesStore.templates,
          defaultTemplateId: templatesStore.defaultTemplateId,
        },
        null,
        2,
      ) + "\n",
    );
    return getTemplates();
  }

  async function saveMeta() {
    await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
  }

  function docPathOf(slug) {
    return path.join(vaultDir, slug + TYDORA_EXT);
  }

  function folderPathOf(dirPath) {
    return path.join(vaultDir, dirPath);
  }

  function historyDirOf(slug) {
    return path.join(historyDir, slug);
  }

  /**
   * 写前/删前自动留底快照至 `.history/<slug>/<timestamp>-<hash>.tydora`，
   * 单篇保留最新 HISTORY_KEEP_PER_NOTE 份并轮转清理更旧快照。
   */
  async function saveHistorySnapshot(slug, rawContent, suffix = "") {
    if (!rawContent || !isValidSlug(slug)) return;
    const dir = historyDirOf(slug);
    await mkdir(dir, { recursive: true });
    const tag = suffix ? `-${suffix}` : "";
    const fileName = `${historyTimestamp()}-${shortSha256(rawContent)}${tag}${TYDORA_EXT}`;
    await writeAtomic(path.join(dir, fileName), rawContent);

    try {
      const files = (await readdir(dir))
        .filter((f) => f.endsWith(TYDORA_EXT))
        .sort();
      if (files.length > HISTORY_KEEP_PER_NOTE) {
        const toDelete = files.slice(0, files.length - HISTORY_KEEP_PER_NOTE);
        await Promise.all(toDelete.map((f) => unlink(path.join(dir, f)).catch(() => {})));
      }
    } catch {
      // 清理失败不影响主流程
    }
  }

  async function readDoc(slug) {
    if (!isValidSlug(slug)) throw new Error("bad slug");
    const raw = await readFile(docPathOf(slug), "utf8");
    return parseTydoraDocument(raw);
  }

  async function docExists(slug) {
    if (!isValidSlug(slug)) return false;
    try {
      await stat(docPathOf(slug));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 写入 `.tydora` 文档：
   * - 支持乐观锁校验 `expectedUpdated`（不匹配时拒绝覆写并返回 `{ conflict: true, serverUpdated }`）；
   * - 覆盖已有文件且正文/标题有实质变更时，先将旧版写入 `.history/<slug>/`。
   */
  async function writeDoc(slug, { title, body, created, updated, expectedUpdated, force = false }) {
    if (!isValidSlug(slug)) throw new Error("bad slug");

    const targetPath = docPathOf(slug);
    let existingRaw = null;
    let existingDoc = null;
    try {
      existingRaw = await readFile(targetPath, "utf8");
      existingDoc = parseTydoraDocument(existingRaw);
    } catch {
      existingRaw = null;
      existingDoc = null;
    }

    // 乐观锁：已有文档且客户端传入了 expectedUpdated 时，必须与磁盘最新 updated 匹配
    if (
      existingDoc &&
      !force &&
      typeof expectedUpdated === "number" &&
      Number.isFinite(expectedUpdated) &&
      expectedUpdated > 0 &&
      existingDoc.updated > 0 &&
      existingDoc.updated !== expectedUpdated
    ) {
      return {
        conflict: true,
        serverUpdated: existingDoc.updated,
        expectedUpdated,
        doc: existingDoc,
      };
    }

    const nextTitle = String(title || slug);
    const nextBody = String(body ?? "");

    // 写前历史快照（仅当原内容与新内容存在差异时落盘，避免重复快照）
    if (existingRaw && existingDoc) {
      const changed = existingDoc.body !== nextBody || existingDoc.title !== nextTitle;
      if (changed) {
        await saveHistorySnapshot(slug, existingRaw);
      }
    }

    const resolvedCreated = created || existingDoc?.created || undefined;
    const now = Date.now();
    // 确保每次更新时间戳严格递增（防止同毫秒连续保存导致乐观锁相等或混淆）
    const nextUpdated =
      updated ?? (existingDoc && now <= existingDoc.updated ? existingDoc.updated + 1 : now);

    const doc = createTydoraDocument({
      title: nextTitle,
      body: nextBody,
      created: resolvedCreated,
      updated: nextUpdated,
    });
    await writeAtomic(targetPath, serializeTydoraDocument(doc));
    return { conflict: false, doc };
  }

  async function removeDoc(slug) {
    if (!isValidSlug(slug)) throw new Error("bad slug");
    const targetPath = docPathOf(slug);
    const existingRaw = await readFile(targetPath, "utf8").catch(() => null);
    if (existingRaw) {
      await saveHistorySnapshot(slug, existingRaw, "deleted");
    }
    await unlink(targetPath).catch(() => {});
  }

  async function renameDoc(fromSlug, toSlug, { title } = {}) {
    if (!isValidSlug(fromSlug) || !isValidSlug(toSlug)) throw new Error("bad slug");
    const fromPath = docPathOf(fromSlug);
    const toPath = docPathOf(toSlug);
    const existingRaw = await readFile(fromPath, "utf8");
    const existingDoc = parseTydoraDocument(existingRaw);

    await saveHistorySnapshot(fromSlug, existingRaw, "renamed");

    const nextTitle =
      typeof title === "string" && title.trim() ? title.trim() : existingDoc.title || toSlug;
    const now = Date.now();
    const nextUpdated = now <= existingDoc.updated ? existingDoc.updated + 1 : now;

    const doc = createTydoraDocument({
      title: nextTitle,
      body: existingDoc.body,
      created: existingDoc.created || undefined,
      updated: nextUpdated,
    });
    await writeAtomic(toPath, serializeTydoraDocument(doc));

    if (fromSlug !== toSlug) {
      await unlink(fromPath).catch(() => {});
      if (meta[fromSlug]) {
        meta[toSlug] = { ...meta[fromSlug] };
        delete meta[fromSlug];
        await saveMeta();
      }
    }
    return { doc };
  }

  async function listSlugsByPrefix(dirPrefix) {
    if (!isValidSlug(dirPrefix)) return [];
    const slugs = await walkSlugs();
    const prefix = `${dirPrefix}/`;
    return slugs.filter((s) => s.startsWith(prefix));
  }

  async function folderExists(dirPath) {
    if (!isValidSlug(dirPath)) return false;
    try {
      const st = await stat(folderPathOf(dirPath));
      return st.isDirectory();
    } catch {
      return false;
    }
  }

  async function createFolder(dirPath) {
    if (!isValidSlug(dirPath)) throw new Error("bad folder");
    const target = folderPathOf(dirPath);
    const existed = await folderExists(dirPath);
    await mkdir(target, { recursive: true });
    return { dir: dirPath, existed };
  }

  async function renameEmptyFolder(fromDir, toDir) {
    if (!isValidSlug(fromDir) || !isValidSlug(toDir)) throw new Error("bad folder");
    const fromFull = folderPathOf(fromDir);
    const toFull = folderPathOf(toDir);
    await mkdir(path.dirname(toFull), { recursive: true });
    await rename(fromFull, toFull);
  }

  async function removeFolderDir(dirPath) {
    if (!isValidSlug(dirPath)) throw new Error("bad folder");
    const target = folderPathOf(dirPath);
    await rm(target, { recursive: true, force: true });
  }

  async function listFolders(dir = vaultDir, base = "", out = []) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const rel = base ? `${base}/${e.name}` : e.name;
      out.push(rel);
      await listFolders(path.join(dir, e.name), rel, out);
    }
    if (!base) {
      out.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
    }
    return out;
  }

  /**
   * 全库全文搜索（复用 shared/vault-search.ts：T1 字形折叠 + Ruby 三形 + `#标签 关键字`）。
   */
  async function searchNotes(rawQuery, maxFiles = 50) {
    const trimmed = String(rawQuery || "").trim();
    if (!trimmed) {
      return { query: "", tag: null, keyword: "", totalFiles: 0, results: [] };
    }

    const parsedTag = parseTagSearchQuery(trimmed);
    const tagFilter = parsedTag ? parsedTag.tag : null;
    const keyword = parsedTag ? parsedTag.keyword : trimmed;
    const foldedKeyword = keyword ? foldQuery(keyword.toLowerCase()) : "";

    const slugs = await walkSlugs();
    const results = [];

    for (const slug of slugs) {
      let doc;
      try {
        doc = await readDoc(slug);
      } catch {
        continue;
      }
      const title = doc.title || slug;
      const body = doc.body || "";

      if (tagFilter) {
        const fileTags = extractTagsFromMarkdown(body);
        if (!fileTags.some((t) => matchesTagQuery(t, tagFilter))) {
          continue;
        }
        if (!foldedKeyword) {
          results.push({
            slug,
            title,
            published: !!meta[slug]?.published,
            matches: [],
            score: 1,
          });
          continue;
        }
      }

      const titleHit = foldText(title.toLowerCase()).includes(foldedKeyword);
      const slugHit = foldText(slug.toLowerCase()).includes(foldedKeyword);
      const lineMatches = matchContent(body, foldedKeyword, 5);

      if (titleHit || slugHit || lineMatches) {
        results.push({
          slug,
          title,
          published: !!meta[slug]?.published,
          matches: lineMatches || [],
          score: (titleHit ? 4 : 0) + (slugHit ? 2 : 0) + (lineMatches ? lineMatches.length : 0),
        });
      }
    }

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

  async function walkSlugs(dir = vaultDir, base = "", out = []) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) {
        await walkSlugs(path.join(dir, e.name), rel, out);
      } else if (e.name.endsWith(TYDORA_EXT)) {
        out.push(rel.slice(0, -TYDORA_EXT.length));
      }
    }
    return out;
  }

  async function listNotes(isProtectedFn) {
    const slugs = await walkSlugs();
    const list = [];
    for (const slug of slugs) {
      let title = slug;
      let updated = 0;
      try {
        const d = await readDoc(slug);
        title = d.title || slug;
        updated = d.updated || 0;
      } catch {
        // fallback to file mtime
      }
      if (!updated) {
        const st = await stat(docPathOf(slug)).catch(() => null);
        updated = st ? st.mtimeMs : 0;
      }
      list.push({
        slug,
        title,
        updated,
        published: !!meta[slug]?.published,
        pinned: !!meta[slug]?.pinned,
        pinnedAt: meta[slug]?.pinnedAt || 0,
        protected: isProtectedFn ? isProtectedFn(slug) : false,
        owner: meta[slug]?.owner || "",
      });
    }
    list.sort((a, b) => b.updated - a.updated);
    return list;
  }

  async function saveImageAsset(buffer, contentType, originalFilename) {
    const ct = String(contentType || "").split(";")[0].trim().toLowerCase();
    const extFromName = path.extname(String(originalFilename || "")).slice(1).toLowerCase();
    const ext = MIME_TO_EXT[ct] || (EXT_TO_MIME[extFromName] ? extFromName : "");
    if (!ext) {
      return { error: "unsupported image type" };
    }
    if (!buffer.length) {
      return { error: "empty file" };
    }
    const stamp = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
    const filename = `img-${stamp}-${crypto.randomBytes(3).toString("hex")}.${ext}`;
    await writeAtomic(path.join(assetsDir, filename), buffer);
    return { filename, url: `/assets/${filename}` };
  }

  async function readImageAsset(rawName) {
    const name = path.basename(String(rawName || ""));
    if (!name || name.includes("..")) return null;
    const data = await readFile(path.join(assetsDir, name)).catch(() => null);
    if (!data) return null;
    const ext = path.extname(name).slice(1).toLowerCase();
    return { data, mime: EXT_TO_MIME[ext] || "application/octet-stream" };
  }

  return {
    vaultDir,
    historyDir,
    staticDir,
    assetsDir,
    getMeta: () => meta,
    getMetaEntry: (slug) => meta[slug],
    setMetaEntry: async (slug, patch) => {
      meta[slug] = { ...(meta[slug] || {}), ...patch };
      await saveMeta();
    },
    deleteMetaEntry: async (slug) => {
      delete meta[slug];
      await saveMeta();
    },
    getTreeMarkers,
    saveTreeMarkers,
    getTemplates,
    saveTemplates,
    readDoc,
    docExists,
    writeDoc,
    renameDoc,
    removeDoc,
    listSlugsByPrefix,
    folderExists,
    createFolder,
    renameEmptyFolder,
    removeFolderDir,
    listFolders,
    searchNotes,
    listNotes,
    saveImageAsset,
    readImageAsset,
    writeAtomic,
  };
}
