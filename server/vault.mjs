/**
 * Vault 磁盘存储模块（`.tydora` v1 读写、原子落盘、乐观锁校验、写前/删前 `.history` 历史快照、meta 管理、静态图片资产存取）。
 */
import crypto from "node:crypto";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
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
const TOMBSTONE_TTL_MS = 60 * 60 * 1000; // 1 小时
const TOMBSTONE_MAX_ENTRIES = 5000;
const AUDIT_LOG_MAX_ENTRIES = 200;

function ancestorsOfSlug(slug) {
  const parts = String(slug || "").split("/").filter(Boolean);
  const dirs = [];
  for (let i = 1; i < parts.length; i++) {
    dirs.push(parts.slice(0, i).join("/"));
  }
  return dirs;
}

function ancestorsAndSelf(dirPath) {
  const parts = String(dirPath || "").split("/").filter(Boolean);
  const dirs = [];
  for (let i = 1; i <= parts.length; i++) {
    dirs.push(parts.slice(0, i).join("/"));
  }
  return dirs;
}

// 上传图片白名单：仅允许安全位图格式（禁止上传原始 SVG 以阻断内嵌脚本 XSS）
export const MIME_TO_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
};

/**
 * 可重入按 Key 分片的异步互斥锁（基于 AsyncLocalStorage，同一异步链路可重入，并发请求严格排队）。
 */
function createKeyedMutex() {
  const queues = new Map();
  const heldStorage = new AsyncLocalStorage();

  async function runWithKeys(rawKeys, fn) {
    const held = heldStorage.getStore() || new Set();
    const needed = [...new Set(rawKeys.filter(Boolean))]
      .filter((k) => !held.has(k))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    if (needed.length === 0) {
      return fn();
    }

    const releases = [];
    for (const key of needed) {
      const prev = queues.get(key) || Promise.resolve();
      let releaseSelf;
      const selfDone = new Promise((resolve) => {
        releaseSelf = resolve;
      });
      const tail = prev.then(() => selfDone, () => selfDone);
      queues.set(key, tail);
      await prev;
      releases.push({ key, tail, releaseSelf });
    }

    const nextHeld = new Set(held);
    for (const key of needed) nextHeld.add(key);

    try {
      return await heldStorage.run(nextHeld, fn);
    } finally {
      for (let i = releases.length - 1; i >= 0; i--) {
        const { key, tail, releaseSelf } = releases[i];
        releaseSelf();
        if (queues.get(key) === tail) {
          queues.delete(key);
        }
      }
    }
  }

  return {
    withKey: (key, fn) => runWithKeys([key], fn),
    withKeys: (keys, fn) => runWithKeys(keys, fn),
  };
}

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

export async function createVaultStore({ rootDir, staticDir, assetsDir, hooks = null, nowFn = () => Date.now() }) {
  const vaultDir = path.join(rootDir, "vault");
  const historyDir = path.join(rootDir, ".history");
  const trashDir = path.join(rootDir, ".trash");
  const journalDir = path.join(rootDir, ".journal");
  const metaFile = path.join(rootDir, "meta.json");
  const markersFile = path.join(rootDir, "tree-markers.json");
  const templatesFile = path.join(rootDir, "templates.json");

  await mkdir(vaultDir, { recursive: true });
  await mkdir(historyDir, { recursive: true });
  await mkdir(trashDir, { recursive: true });
  await mkdir(journalDir, { recursive: true });
  await mkdir(staticDir, { recursive: true });
  await mkdir(assetsDir, { recursive: true });

  const namespaceMutex = createKeyedMutex();
  const metaMutex = createKeyedMutex();

  /**
   * 统一命名空间互斥锁（目录锁 `dir:*` 与文档锁 `doc:*` 全局按字典序获取）：
   * - 因为 `"dir:" < "doc:"` 且任意路径的父目录严格小于其子目录（`"dir:a" < "dir:a/b"`），
   * - 所有操作只需一次性传入涉及目录与文档，即可在数学上保证无死锁且目录变更与文档创建严格互斥。
   */
  function buildLockKeys({ dirs = [], slugs = [] }) {
    const keys = [];
    for (const d of dirs) {
      for (const anc of ancestorsAndSelf(d)) {
        keys.push(`dir:${anc}`);
      }
    }
    for (const s of slugs) {
      for (const anc of ancestorsOfSlug(s)) {
        keys.push(`dir:${anc}`);
      }
      keys.push(`doc:${s}`);
    }
    return keys;
  }

  const withNamespaceLock = ({ dirs = [], slugs = [] }, fn) =>
    namespaceMutex.withKeys(buildLockKeys({ dirs, slugs }), fn);
  const withDirLock = (dirs, fn) =>
    withNamespaceLock({ dirs: Array.isArray(dirs) ? dirs : [dirs] }, fn);
  const withSlugLock = (slug, fn) => withNamespaceLock({ slugs: [slug] }, fn);
  const withMultiSlugLock = (slugs, fn) => withNamespaceLock({ slugs }, fn);
  const withMetaLock = (fn) => metaMutex.withKey("__meta__", fn);

  const tombstones = new Map();
  const auditLog = [];

  function sweepTombstones(now) {
    let checked = 0;
    for (const [k, entry] of tombstones) {
      if (checked++ >= 64) break;
      if (now - entry.deletedAt >= TOMBSTONE_TTL_MS) {
        tombstones.delete(k);
      }
    }
  }

  function recordTombstone(slug, docId) {
    const now = nowFn();
    if (tombstones.size >= TOMBSTONE_MAX_ENTRIES) {
      sweepTombstones(now);
      if (tombstones.size >= TOMBSTONE_MAX_ENTRIES) {
        const oldestKey = tombstones.keys().next().value;
        if (oldestKey !== undefined) tombstones.delete(oldestKey);
      }
    }
    tombstones.delete(slug);
    tombstones.set(slug, { docId: docId || "", deletedAt: now });
  }

  function getTombstone(slug) {
    const entry = tombstones.get(slug);
    if (!entry) return null;
    if (nowFn() - entry.deletedAt >= TOMBSTONE_TTL_MS) {
      tombstones.delete(slug);
      return null;
    }
    return entry;
  }

  function clearTombstone(slug) {
    tombstones.delete(slug);
  }

  function recordAudit(event) {
    auditLog.push({ at: nowFn(), ...event });
    if (auditLog.length > AUDIT_LOG_MAX_ENTRIES) {
      auditLog.splice(0, auditLog.length - AUDIT_LOG_MAX_ENTRIES);
    }
  }

  function effectiveDocId(slug, doc) {
    if (doc?.docId && typeof doc.docId === "string" && doc.docId.trim()) {
      return doc.docId.trim();
    }
    return `legacy:${shortSha256(`${slug}:${doc?.created || 0}`)}`;
  }

  async function invokeHook(name, payload) {
    if (hooks && typeof hooks[name] === "function") {
      await hooks[name](payload);
    }
  }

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
    return withMetaLock(async () => {
      await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
    });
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
    const parsed = parseTydoraDocument(raw);
    return {
      ...parsed,
      docId: effectiveDocId(slug, parsed),
    };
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
   * 显式创建新文档（独立于更新语义）：
   * - 获取父目录与自身命名空间锁；
   * - 若同名文档或同名目录已存在，或任一祖先路径已为文档，拒绝覆盖并返回 conflict；
   * - 生成全新 `docId` 与初始 `revision = 1`，清除同路径旧 tombstone。
   */
  async function createDoc(slug, { title, body, created, updated } = {}) {
    if (!isValidSlug(slug)) throw new Error("bad slug");

    return withNamespaceLock({ dirs: [slug], slugs: [slug] }, async () => {
      await invokeHook("beforeCreateDoc", { slug });
      if (await docExists(slug)) {
        return { conflict: true, reason: "already_exists" };
      }
      if (await folderExists(slug)) {
        return { conflict: true, reason: "folder_exists" };
      }
      for (const anc of ancestorsOfSlug(slug)) {
        if (await docExists(anc)) {
          return { conflict: true, reason: "parent_is_doc", conflictPath: anc };
        }
      }

      const now = nowFn();
      const doc = createTydoraDocument({
        title: String(title || slug),
        body: String(body ?? ""),
        created: created || now,
        updated: updated || now,
        revision: 1,
        docId: crypto.randomUUID(),
      });
      await writeAtomic(docPathOf(slug), serializeTydoraDocument(doc));
      clearTombstone(slug);
      return { conflict: false, doc };
    });
  }

  /**
   * 严格更新已有 `.tydora` 文档（绝不因文件不存在而复活/新建文档）：
   * - 文件不存在 → 返回 `{ notFound: true, deleted: boolean }`（防延迟 PUT 复活已删文章）；
   * - 非管理员强制模式 → 必须提供正整数 `expectedRevision`，缺失/0/负数/非法类型返回 `{ preconditionRequired: true }`；
   * - 若提供 `expectedDocId` 且与当前文档生命周期 `docId` 不一致 → 返回 `{ conflict: true, reason: "doc_replaced" }`；
   * - `expectedRevision !== serverRevision` → 返回 `{ conflict: true, reason: "revision_mismatch" }`；
   * - 写前保存 `.history` 快照并单调递增 `revision` 与 `updated`。
   */
  async function updateDoc(
    slug,
    {
      title,
      body,
      updated,
      expectedRevision,
      expectedDocId,
      force = false,
      forceReason = "",
      checkPermission = null,
    } = {},
  ) {
    if (!isValidSlug(slug)) throw new Error("bad slug");
    await invokeHook("beforeUpdateLock", { slug, expectedRevision, expectedDocId });

    return withNamespaceLock({ slugs: [slug] }, async () => {
      await invokeHook("insideUpdateLock", { slug, expectedRevision, expectedDocId });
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

      if (checkPermission) {
        const denied = checkPermission(Boolean(existingDoc));
        if (denied) {
          return { denied };
        }
      }

      if (!existingDoc) {
        const tombstone = getTombstone(slug);
        return {
          notFound: true,
          deleted: Boolean(tombstone),
          tombstone,
        };
      }

      const serverRevision =
        typeof existingDoc.revision === "number" &&
        Number.isInteger(existingDoc.revision) &&
        existingDoc.revision >= 1
          ? existingDoc.revision
          : 1;
      const serverDocId = effectiveDocId(slug, existingDoc);

      if (!force) {
        const validRev =
          typeof expectedRevision === "number" &&
          Number.isSafeInteger(expectedRevision) &&
          expectedRevision >= 1;
        const validDocId =
          typeof expectedDocId === "string" &&
          expectedDocId.trim().length > 0 &&
          expectedDocId.trim() === expectedDocId;
        if (!validRev || !validDocId) {
          return {
            preconditionRequired: true,
            reason: !validDocId ? "missing_or_invalid_doc_id" : "missing_or_invalid_revision",
            serverRevision,
            serverDocId,
            serverUpdated: existingDoc.updated,
          };
        }
        if (expectedDocId !== serverDocId) {
          return {
            conflict: true,
            reason: "doc_replaced",
            serverRevision,
            serverDocId,
            serverUpdated: existingDoc.updated,
            expectedRevision,
            expectedDocId,
            doc: { ...existingDoc, revision: serverRevision, docId: serverDocId },
          };
        }
        if (expectedRevision !== serverRevision) {
          return {
            conflict: true,
            reason: "revision_mismatch",
            serverRevision,
            serverDocId,
            serverUpdated: existingDoc.updated,
            expectedRevision,
            doc: { ...existingDoc, revision: serverRevision, docId: serverDocId },
          };
        }
      }

      const nextTitle = String(title || slug);
      const nextBody = String(body ?? "");

      if (existingRaw) {
        const changed = existingDoc.body !== nextBody || existingDoc.title !== nextTitle;
        if (changed || force) {
          await saveHistorySnapshot(slug, existingRaw, force ? "force" : "");
        }
      }

      const now = nowFn();
      const nextUpdated =
        updated ?? (now <= existingDoc.updated ? existingDoc.updated + 1 : now);
      const nextRevision = serverRevision + 1;

      const doc = createTydoraDocument({
        title: nextTitle,
        body: nextBody,
        created: existingDoc.created || now,
        updated: nextUpdated,
        revision: nextRevision,
        docId: serverDocId,
      });
      await writeAtomic(targetPath, serializeTydoraDocument(doc));

      if (force) {
        recordAudit({
          action: "force_overwrite",
          slug,
          prevRevision: serverRevision,
          nextRevision,
          reason: String(forceReason || "").slice(0, 200),
        });
        console.warn(
          `[admin force overwrite] slug=${slug} rev=${serverRevision}->${nextRevision} reason=${JSON.stringify(String(forceReason || "").slice(0, 120))}`,
        );
      }

      return { conflict: false, doc };
    });
  }

  async function removeDoc(slug) {
    if (!isValidSlug(slug)) throw new Error("bad slug");
    return withNamespaceLock({ slugs: [slug] }, async () => {
      await invokeHook("insideRemoveDoc", { slug });
      const targetPath = docPathOf(slug);
      const existingRaw = await readFile(targetPath, "utf8").catch(() => null);
      let docId = "";
      if (existingRaw) {
        try {
          const parsed = parseTydoraDocument(existingRaw);
          docId = effectiveDocId(slug, parsed);
        } catch {
          docId = "";
        }
        await saveHistorySnapshot(slug, existingRaw, "deleted");
      }
      await unlink(targetPath).catch(() => {});
      recordTombstone(slug, docId);
      return { existed: Boolean(existingRaw), docId };
    });
  }

  async function renameDoc(fromSlug, toSlug, { title } = {}) {
    if (!isValidSlug(fromSlug) || !isValidSlug(toSlug)) throw new Error("bad slug");
    return withNamespaceLock({ dirs: [fromSlug, toSlug], slugs: [fromSlug, toSlug] }, async () => {
      const fromPath = docPathOf(fromSlug);
      const toPath = docPathOf(toSlug);
      const existingRaw = await readFile(fromPath, "utf8");
      const existingDoc = parseTydoraDocument(existingRaw);
      const docId = effectiveDocId(fromSlug, existingDoc);
      const nextRevision = (existingDoc.revision || 1) + 1;

      await saveHistorySnapshot(fromSlug, existingRaw, "renamed");

      const nextTitle =
        typeof title === "string" && title.trim() ? title.trim() : existingDoc.title || toSlug;
      const now = nowFn();
      const nextUpdated = now <= existingDoc.updated ? existingDoc.updated + 1 : now;

      const doc = createTydoraDocument({
        title: nextTitle,
        body: existingDoc.body,
        created: existingDoc.created || now,
        updated: nextUpdated,
        revision: nextRevision,
        docId,
      });
      await writeAtomic(toPath, serializeTydoraDocument(doc));

      if (fromSlug !== toSlug) {
        await unlink(fromPath).catch(() => {});
        recordTombstone(fromSlug, docId);
        clearTombstone(toSlug);
        await withMetaLock(async () => {
          if (meta[fromSlug]) {
            meta[toSlug] = { ...meta[fromSlug] };
            delete meta[fromSlug];
            await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
          }
        });
      }
      return { doc };
    });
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
    return withNamespaceLock({ dirs: [dirPath], slugs: [dirPath] }, async () => {
      if (await docExists(dirPath)) {
        return { conflict: true, reason: "doc_exists" };
      }
      for (const anc of ancestorsOfSlug(dirPath)) {
        if (await docExists(anc)) {
          return { conflict: true, reason: "parent_is_doc", conflictPath: anc };
        }
      }
      const target = folderPathOf(dirPath);
      const existed = await folderExists(dirPath);
      await mkdir(target, { recursive: true });
      return { conflict: false, dir: dirPath, existed };
    });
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

  /**
   * 原子/可回滚文件夹重命名与移动：
   * 1. 先获取源目录与目标目录（含祖先）命名空间锁，再枚举目录内容；
   * 2. 获取所有子目录与文档锁后统一校验合法性、目标冲突与每篇文档权限；
   * 3. 逐篇写入并记录 journal，任意步骤发生文件系统异常时按逆序完整回滚文件与 meta.json。
   */
  async function renameFolderBatch(fromDir, toDir, { checkPermissions } = {}) {
    if (!isValidSlug(fromDir) || !isValidSlug(toDir)) {
      return { status: 400, payload: { error: "bad folder", message: "目录路径不合法" } };
    }
    if (fromDir === toDir) {
      return { status: 200, payload: { ok: true, moved: [] }, publishedOldSlugs: [] };
    }
    if (toDir.startsWith(`${fromDir}/`)) {
      return {
        status: 400,
        payload: { error: "invalid_move", message: "不能将文件夹移动到自身子目录下" },
      };
    }

    return withDirLock([fromDir, toDir], async () => {
      await invokeHook("afterFolderRenameDirLock", { fromDir, toDir });

      // 校验目标或其祖先不是已存在的文档
      if (await docExists(toDir)) {
        return {
          status: 409,
          payload: { error: "already_exists", message: `目标位置已存在同名文章：${toDir}` },
        };
      }
      for (const anc of ancestorsOfSlug(toDir)) {
        if (await docExists(anc)) {
          return {
            status: 409,
            payload: { error: "already_exists", message: `目标父路径存在同名文章：${anc}` },
          };
        }
      }

      const slugs = await listSlugsByPrefix(fromDir);
      const allDirs = await listFolders();
      const subDirs = allDirs.filter((d) => d.startsWith(`${fromDir}/`));

      if (slugs.length === 0) {
        if (!(await folderExists(fromDir))) {
          return { status: 404, payload: { error: "not found", message: "原文件夹不存在" } };
        }
        if (await folderExists(toDir)) {
          return {
            status: 409,
            payload: { error: "already_exists", message: `目标位置已存在同名文件夹：${toDir}` },
          };
        }
        await invokeHook("beforeEmptyFolderRename", { fromDir, toDir });
        await renameEmptyFolder(fromDir, toDir);
        return { status: 200, payload: { ok: true, moved: [] }, publishedOldSlugs: [] };
      }

      const targetSlugs = slugs.map((oldSlug) => `${toDir}${oldSlug.slice(fromDir.length)}`);
      const targetSubDirs = subDirs.map((d) => `${toDir}${d.slice(fromDir.length)}`);

      return withNamespaceLock(
        { dirs: [...subDirs, ...targetSubDirs], slugs: [...slugs, ...targetSlugs] },
        async () => {
          const movingSet = new Set(slugs);
          const plan = [];
          for (let i = 0; i < slugs.length; i++) {
            const oldSlug = slugs[i];
            const newSlug = targetSlugs[i];
            if (!isValidSlug(newSlug)) {
              return {
                status: 400,
                payload: { error: "bad slug", message: `目标路径不合法：${newSlug}` },
              };
            }
            if (!movingSet.has(newSlug) && ((await docExists(newSlug)) || (await folderExists(newSlug)))) {
              return {
                status: 409,
                payload: { error: "already_exists", message: `目标位置已存在同名文章：${newSlug}` },
              };
            }
            if (checkPermissions) {
              const denied = checkPermissions(oldSlug, newSlug);
              if (denied) {
                return {
                  status: denied.status,
                  payload: { error: denied.error, message: denied.message },
                };
              }
            }
            plan.push({ from: oldSlug, to: newSlug });
          }

          // 准备回滚快照与持久化操作日志（journal），先写 journal 再落盘文件
          const metaBackup = new Map();
          const metaBackupObj = {};
          for (const item of plan) {
            const fromMeta = meta[item.from] ? { ...meta[item.from] } : undefined;
            const toMeta = meta[item.to] ? { ...meta[item.to] } : undefined;
            metaBackup.set(item.from, fromMeta);
            metaBackup.set(item.to, toMeta);
            metaBackupObj[item.from] = fromMeta ?? null;
            metaBackupObj[item.to] = toMeta ?? null;
          }

          const createdTargetDirs = [];
          const movedJournal = [];
          const publishedOldSlugs = [];
          const journalPath = path.join(
            journalDir,
            `rename-${historyTimestamp()}-${crypto.randomBytes(4).toString("hex")}.json`,
          );

          async function persistJournal(status, extra = {}) {
            await writeAtomic(
              journalPath,
              JSON.stringify(
                {
                  type: "folder_rename",
                  status,
                  fromDir,
                  toDir,
                  startedAt: nowFn(),
                  createdTargetDirs,
                  entries: movedJournal.map(({ from, to, docId, targetWritten, sourceRemoved }) => ({
                    from,
                    to,
                    docId,
                    targetWritten,
                    sourceRemoved,
                  })),
                  metaBackup: metaBackupObj,
                  ...extra,
                },
                null,
                2,
              ),
            );
          }

          try {
            await persistJournal("started");

            for (const dirToEnsure of [toDir, ...targetSubDirs]) {
              if (!(await folderExists(dirToEnsure))) {
                await mkdir(folderPathOf(dirToEnsure), { recursive: true });
                createdTargetDirs.push(dirToEnsure);
              }
            }

            for (let i = 0; i < plan.length; i++) {
              const item = plan[i];
              await invokeHook("folderRenameDoc", { from: item.from, to: item.to, index: i });
              const rawContent = await readFile(docPathOf(item.from), "utf8");
              const parsed = parseTydoraDocument(rawContent);
              const docId = effectiveDocId(item.from, parsed);
              const now = nowFn();
              const nextUpdated = now <= parsed.updated ? parsed.updated + 1 : now;
              const nextDoc = createTydoraDocument({
                title: parsed.title || item.to,
                body: parsed.body,
                created: parsed.created || now,
                updated: nextUpdated,
                revision: (parsed.revision || 1) + 1,
                docId,
              });

              // 先将条目记入 journal，再执行目标写入与源删除，确保目标已写但源 unlink 失败时可完整回滚
              const journalEntry = {
                from: item.from,
                to: item.to,
                rawContent,
                docId,
                targetWritten: false,
                sourceRemoved: false,
              };
              movedJournal.push(journalEntry);

              await saveHistorySnapshot(item.from, rawContent, "renamed");
              await writeAtomic(docPathOf(item.to), serializeTydoraDocument(nextDoc));
              journalEntry.targetWritten = true;
              await persistJournal("in_progress");

              await invokeHook("folderRenameBeforeUnlink", { from: item.from, to: item.to, index: i });
              await unlink(docPathOf(item.from));
              journalEntry.sourceRemoved = true;

              if (meta[item.from]?.published) {
                publishedOldSlugs.push(item.from);
              }
            }

            await invokeHook("folderRenameMetaCommit", { fromDir, toDir, count: plan.length });
            await withMetaLock(async () => {
              for (const item of plan) {
                if (meta[item.from]) {
                  meta[item.to] = { ...meta[item.from] };
                  delete meta[item.from];
                }
              }
              await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
            });

            for (const item of movedJournal) {
              recordTombstone(item.from, item.docId);
              clearTombstone(item.to);
            }

            if (await folderExists(fromDir)) {
              await removeFolderDir(fromDir);
            }

            // 事务已提交，清理持久化 journal
            await unlink(journalPath).catch(() => {});

            return {
              status: 200,
              payload: { ok: true, moved: plan },
              publishedOldSlugs,
            };
          } catch (err) {
            // 事务回滚：逆序恢复源文档、清理已写目标文件、还原 meta.json，禁止静默吞掉回滚失败
            const rollbackErrors = [];

            for (let i = movedJournal.length - 1; i >= 0; i--) {
              const entry = movedJournal[i];
              if (entry.sourceRemoved) {
                try {
                  await invokeHook("folderRenameRollbackRestore", {
                    from: entry.from,
                    to: entry.to,
                    index: i,
                  });
                  await writeAtomic(docPathOf(entry.from), entry.rawContent);
                } catch (rbErr) {
                  rollbackErrors.push({
                    step: "restore_source",
                    slug: entry.from,
                    error: String(rbErr?.message || rbErr),
                  });
                }
              }
              if (entry.targetWritten) {
                try {
                  await invokeHook("folderRenameRollbackCleanup", {
                    from: entry.from,
                    to: entry.to,
                    index: i,
                  });
                  await unlink(docPathOf(entry.to));
                } catch (rbErr) {
                  if (rbErr?.code !== "ENOENT") {
                    rollbackErrors.push({
                      step: "remove_target",
                      slug: entry.to,
                      error: String(rbErr?.message || rbErr),
                    });
                  }
                }
              }
            }

            try {
              await withMetaLock(async () => {
                for (const [k, v] of metaBackup) {
                  if (v === undefined) delete meta[k];
                  else meta[k] = v;
                }
                await invokeHook("folderRenameRollbackMeta", { fromDir, toDir });
                await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
              });
            } catch (rbErr) {
              rollbackErrors.push({
                step: "restore_meta",
                error: String(rbErr?.message || rbErr),
              });
            }

            // 按路径深度逆序仅清理空目录，绝不误删目标路径原有文件
            const sortedCreated = [...createdTargetDirs].sort((a, b) => b.length - a.length);
            for (const d of sortedCreated) {
              await rmdir(folderPathOf(d)).catch(() => {});
            }

            if (rollbackErrors.length > 0) {
              await persistJournal("rollback_failed", {
                originalError: String(err?.message || err),
                rollbackErrors,
              }).catch((jErr) => {
                console.error("[folder rename] failed to persist rollback_failed journal:", jErr);
              });
              console.error(
                `[folder rename rollback FAILED] from=${fromDir} to=${toDir} journal=${journalPath}`,
                rollbackErrors,
              );
              const combined = new Error(
                `Folder rename failed (${err?.message || err}) and rollback had ${rollbackErrors.length} error(s); recovery journal kept at ${journalPath}`,
              );
              combined.cause = err;
              combined.rollbackFailed = true;
              combined.rollbackErrors = rollbackErrors;
              combined.journalPath = journalPath;
              throw combined;
            }

            // 回滚完全成功，清理临时 journal 并向上抛出原始错误
            await unlink(journalPath).catch(() => {});
            throw err;
          }
        },
      );
    });
  }

  /**
   * 原子/可恢复文件夹删除：
   * 1. 先获取目录命名空间锁，再重新枚举目录内所有文档；
   * 2. 获取全部文档锁并逐一校验权限（任一受保护/他人草稿则整体拒绝）；
   * 3. 写前快照至 `.history`，再将目录原子 rename 至同文件系统 `.trash/` 暂存区；
   * 4. 提交 meta.json 与 tombstone，若提交失败则原子 rename 回原路径并恢复 meta。
   */
  async function deleteFolderBatch(dirPath, { checkPermissions } = {}) {
    if (!isValidSlug(dirPath)) {
      return { status: 400, payload: { error: "bad folder", message: "目录路径不合法" } };
    }

    return withDirLock([dirPath], async () => {
      await invokeHook("afterFolderDeleteDirLock", { dirPath });

      const slugs = await listSlugsByPrefix(dirPath);
      const allDirs = await listFolders();
      const subDirs = allDirs.filter((d) => d.startsWith(`${dirPath}/`));

      if (slugs.length === 0) {
        if (!(await folderExists(dirPath))) {
          return { status: 404, payload: { error: "not found", message: "文件夹不存在" } };
        }
        const stagePath = path.join(
          trashDir,
          `${historyTimestamp()}-${crypto.randomBytes(4).toString("hex")}`,
        );
        await mkdir(trashDir, { recursive: true });
        await rename(folderPathOf(dirPath), stagePath);
        await rm(stagePath, { recursive: true, force: true }).catch(() => {});
        return { status: 200, payload: { ok: true, deleted: [] }, publishedSlugs: [] };
      }

      return withNamespaceLock({ dirs: subDirs, slugs }, async () => {
        for (const slug of slugs) {
          if (checkPermissions) {
            const denied = checkPermissions(slug);
            if (denied) {
              return {
                status: denied.status,
                payload: { error: denied.error, message: denied.message },
              };
            }
          }
        }

        // 先为全部文档留底快照并收集 docId（尚未修改原目录）
        const docIds = new Map();
        const publishedSlugs = [];
        const metaBackup = new Map();
        for (const slug of slugs) {
          const raw = await readFile(docPathOf(slug), "utf8").catch(() => null);
          if (raw) {
            try {
              const parsed = parseTydoraDocument(raw);
              docIds.set(slug, effectiveDocId(slug, parsed));
            } catch {
              docIds.set(slug, "");
            }
            await saveHistorySnapshot(slug, raw, "deleted");
          }
          metaBackup.set(slug, meta[slug] ? { ...meta[slug] } : undefined);
          if (meta[slug]?.published) publishedSlugs.push(slug);
        }

        const stagePath = path.join(
          trashDir,
          `${historyTimestamp()}-${crypto.randomBytes(4).toString("hex")}`,
        );
        await mkdir(trashDir, { recursive: true });
        await rename(folderPathOf(dirPath), stagePath);

        try {
          await invokeHook("folderDeleteMetaCommit", { dirPath, slugs });
          await withMetaLock(async () => {
            for (const slug of slugs) {
              delete meta[slug];
            }
            await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
          });
        } catch (err) {
          // 回滚：从暂存区原子恢复目录并还原 meta
          await rename(stagePath, folderPathOf(dirPath)).catch(() => {});
          await withMetaLock(async () => {
            for (const [k, v] of metaBackup) {
              if (v === undefined) delete meta[k];
              else meta[k] = v;
            }
            await writeAtomic(metaFile, JSON.stringify(meta, null, 2)).catch(() => {});
          });
          throw err;
        }

        for (const slug of slugs) {
          recordTombstone(slug, docIds.get(slug) || "");
        }
        await rm(stagePath, { recursive: true, force: true }).catch(() => {});

        return {
          status: 200,
          payload: { ok: true, deleted: slugs },
          publishedSlugs,
        };
      });
    });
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

  async function listNotes(options = {}) {
    // 兼容旧签名的函数参数，同时支持新版权限判定对象（绝不对外暴露明文 owner）
    const isProtectedFn = typeof options === "function" ? options : options.isProtected;
    const canEditFn = typeof options === "object" && options ? options.canEdit : null;
    const isMineFn = typeof options === "object" && options ? options.isMine : null;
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
      const entry = meta[slug];
      const isProt = isProtectedFn ? Boolean(isProtectedFn(slug)) : false;
      list.push({
        slug,
        title,
        updated,
        published: !!entry?.published,
        pinned: !!entry?.pinned,
        pinnedAt: entry?.pinnedAt || 0,
        protected: isProt,
        canEdit: canEditFn ? Boolean(canEditFn(slug, entry)) : !isProt,
        isMine: isMineFn ? Boolean(isMineFn(slug, entry)) : false,
      });
    }
    list.sort((a, b) => b.updated - a.updated);
    return list;
  }

  async function saveImageAsset(buffer, contentType, originalFilename) {
    const ct = String(contentType || "").split(";")[0].trim().toLowerCase();
    const extFromName = path.extname(String(originalFilename || "")).slice(1).toLowerCase();
    // 仅允许 MIME_TO_EXT 中的安全位图格式（显式拒绝 svg）
    const allowedExts = new Set(Object.values(MIME_TO_EXT));
    const ext = MIME_TO_EXT[ct] || (allowedExts.has(extFromName) ? extFromName : "");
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
    journalDir,
    staticDir,
    assetsDir,
    getMeta: () => meta,
    getMetaEntry: (slug) => meta[slug],
    setMetaEntry: async (slug, patch) => {
      await withMetaLock(async () => {
        meta[slug] = { ...(meta[slug] || {}), ...patch };
        await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
      });
    },
    deleteMetaEntry: async (slug) => {
      await withMetaLock(async () => {
        delete meta[slug];
        await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
      });
    },
    withNamespaceLock,
    withDirLock,
    withSlugLock,
    withMultiSlugLock,
    withMetaLock,
    getTreeMarkers,
    saveTreeMarkers,
    getTemplates,
    saveTemplates,
    readDoc,
    docExists,
    createDoc,
    updateDoc,
    renameDoc,
    removeDoc,
    listSlugsByPrefix,
    folderExists,
    createFolder,
    renameEmptyFolder,
    removeFolderDir,
    renameFolderBatch,
    deleteFolderBatch,
    getTombstone,
    getAuditLog: () => [...auditLog],
    listFolders,
    searchNotes,
    listNotes,
    saveImageAsset,
    readImageAsset,
    writeAtomic,
  };
}
