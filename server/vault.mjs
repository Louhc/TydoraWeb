/**
 * Vault 磁盘存储模块（`.tydora` v1 读写、原子落盘、乐观锁校验、写前/删前 `.history` 历史快照、meta 管理、静态图片资产存取）。
 */
import crypto from "node:crypto";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, open, readdir, readFile, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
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
const JOURNAL_SCHEMA_VERSION = 2;
const VALID_JOURNAL_STATUSES = new Set([
  "started",
  "in_progress",
  "committing",
  "committed",
  "rollback_failed",
]);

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

async function fsyncDirBestEffort(dirPath) {
  let fh;
  try {
    fh = await open(dirPath, "r");
    await fh.sync();
  } catch {
    // Windows 或部分文件系统不支持目录 fd fsync，安全降级
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function writeAtomic(targetPath, content, { durable = false } = {}) {
  const dir = path.dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const tmp = `${targetPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  if (durable) {
    const fh = await open(tmp, "w");
    try {
      await fh.writeFile(content);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, targetPath);
    await fsyncDirBestEffort(dir);
    return;
  }
  await writeFile(tmp, content);
  await rename(tmp, targetPath);
}

function historyTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
}

function fullSha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function shortSha256(text) {
  return fullSha256(text).slice(0, 8);
}

function isSha256Hex(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
}

function isPlainMetaEqual(actualEntry, expectedEntry) {
  const normA = actualEntry == null ? null : actualEntry;
  const normB = expectedEntry == null ? null : expectedEntry;
  if (normA === null && normB === null) return true;
  if (normA === null || normB === null) return false;
  const keysA = Object.keys(normA).sort();
  const keysB = Object.keys(normB).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (k !== keysB[i] || normA[k] !== normB[k]) return false;
  }
  return true;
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
  let globalQuarantine = false;
  const quarantinedDirs = new Set();
  const quarantinedSlugs = new Set();
  const recoveryReport = {
    recovered: [],
    quarantined: [],
  };

  function markQuarantined({ journalPath, reason, txId = null, fromDir = null, toDir = null, slugs = [] }) {
    recoveryReport.quarantined.push({ journalPath, reason, txId, fromDir, toDir });
    if (fromDir && isValidSlug(fromDir)) quarantinedDirs.add(fromDir);
    if (toDir && isValidSlug(toDir)) quarantinedDirs.add(toDir);
    for (const s of slugs) {
      if (s && isValidSlug(s)) quarantinedSlugs.add(s);
    }
    if (!fromDir && !toDir && slugs.length === 0) {
      globalQuarantine = true;
    }
    console.error(
      `[vault recovery QUARANTINED] journal=${journalPath} txId=${txId || "unknown"} reason=${reason}`,
    );
  }

  function isPathQuarantined(targetPath) {
    if (globalQuarantine) return true;
    if (!targetPath) return false;
    if (quarantinedSlugs.has(targetPath)) return true;
    for (const dir of quarantinedDirs) {
      if (targetPath === dir || targetPath.startsWith(`${dir}/`) || dir.startsWith(`${targetPath}/`)) {
        return true;
      }
    }
    return false;
  }

  function assertNotQuarantined({ dirs = [], slugs = [] } = {}) {
    if (globalQuarantine) {
      const err = new Error(
        "Vault 存在损坏或无法自动恢复的事务日志，已暂停写入以保护数据，请人工核查 .journal 目录。",
      );
      err.code = "RECOVERY_QUARANTINED";
      throw err;
    }
    for (const d of dirs) {
      if (isPathQuarantined(d)) {
        const err = new Error(
          `目录「${d}」处于未恢复事务隔离状态，已阻止继续修改以防数据损坏，请人工核查 .journal 目录。`,
        );
        err.code = "RECOVERY_QUARANTINED";
        throw err;
      }
    }
    for (const s of slugs) {
      if (isPathQuarantined(s)) {
        const err = new Error(
          `文档「${s}」处于未恢复事务隔离状态，已阻止继续修改以防数据损坏，请人工核查 .journal 目录。`,
        );
        err.code = "RECOVERY_QUARANTINED";
        throw err;
      }
    }
  }

  function resolveHistorySnapshotPath(relPath) {
    if (typeof relPath !== "string" || !relPath.trim() || relPath.includes("..") || relPath.includes("\\")) {
      return null;
    }
    const clean = relPath.replace(/^\/+/, "");
    const resolved = path.resolve(historyDir, clean);
    const rootResolved = path.resolve(historyDir);
    if (!resolved.startsWith(rootResolved + path.sep)) {
      return null;
    }
    return resolved;
  }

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
   * 返回 `{ relPath, fullPath, sha256 }` 供事务 journal 精确定位与完整性校验。
   */
  async function saveHistorySnapshot(slug, rawContent, suffix = "", { durable = false } = {}) {
    if (!rawContent || !isValidSlug(slug)) return null;
    const dir = historyDirOf(slug);
    await mkdir(dir, { recursive: true });
    const tag = suffix ? `-${suffix}` : "";
    const sha256 = fullSha256(rawContent);
    const uniqueSuffix = durable ? `-${crypto.randomBytes(3).toString("hex")}` : "";
    const fileName = `${historyTimestamp()}-${sha256.slice(0, 8)}${uniqueSuffix}${tag}${TYDORA_EXT}`;
    const fullPath = path.join(dir, fileName);
    await writeAtomic(fullPath, rawContent, { durable });

    try {
      const files = (await readdir(dir))
        .filter((f) => f.endsWith(TYDORA_EXT))
        .sort();
      if (files.length > HISTORY_KEEP_PER_NOTE) {
        const toDelete = files
          .slice(0, files.length - HISTORY_KEEP_PER_NOTE)
          .filter((f) => f !== fileName);
        await Promise.all(toDelete.map((f) => unlink(path.join(dir, f)).catch(() => {})));
      }
    } catch {
      // 清理失败不影响主流程
    }
    return {
      relPath: `${slug}/${fileName}`,
      fullPath,
      sha256,
    };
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
    assertNotQuarantined({ dirs: [slug], slugs: [slug] });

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
    assertNotQuarantined({ slugs: [slug] });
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
    assertNotQuarantined({ slugs: [slug] });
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
    assertNotQuarantined({ dirs: [fromSlug, toSlug], slugs: [fromSlug, toSlug] });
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
    assertNotQuarantined({ dirs: [dirPath], slugs: [dirPath] });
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
   * 原子/崩溃可恢复文件夹重命名与移动（Journal Schema v2 状态机）：
   * 状态转换：started → in_progress → committing → committed（提交点）→ 清理完成（删除 journal）
   * 异常分支：started/in_progress/committing(未落盘meta) → 运行时回滚 → 成功删除 journal / 失败置 rollback_failed 并隔离
   */
  async function renameFolderBatch(fromDir, toDir, { checkPermissions } = {}) {
    if (!isValidSlug(fromDir) || !isValidSlug(toDir)) {
      return { status: 400, payload: { error: "bad folder", message: "目录路径不合法" } };
    }
    assertNotQuarantined({ dirs: [fromDir, toDir] });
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
          assertNotQuarantined({
            dirs: [fromDir, toDir, ...subDirs, ...targetSubDirs],
            slugs: [...slugs, ...targetSlugs],
          });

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

          // 阶段 0（准备，尚未改动任何用户文件或目录）：
          // 1. 计算待新建的目标目录集合（精确记录每个不存在的目录，绝不包含原有目录）；
          // 2. 预写所有源文档的持久化 .history 快照并计算 sourceSha256 / targetSha256；
          // 3. 构造完整 metaBackup / metaTarget。
          const metaBackup = new Map();
          const metaBackupObj = {};
          const metaTargetObj = {};
          for (const item of plan) {
            const fromMeta = meta[item.from] ? { ...meta[item.from] } : undefined;
            const toMeta = meta[item.to] ? { ...meta[item.to] } : undefined;
            metaBackup.set(item.from, fromMeta);
            metaBackup.set(item.to, toMeta);
            metaBackupObj[item.from] = fromMeta ?? null;
            metaBackupObj[item.to] = toMeta ?? null;
            metaTargetObj[item.from] = null;
            metaTargetObj[item.to] = fromMeta ? { ...fromMeta } : null;
          }

          const candidateTargetDirs = [...new Set([...ancestorsAndSelf(toDir), ...targetSubDirs])].sort(
            (a, b) => a.length - b.length,
          );
          const createdTargetDirs = [];
          for (const d of candidateTargetDirs) {
            if (!(await folderExists(d))) {
              createdTargetDirs.push(d);
            }
          }
          const sourceSubDirs = [...new Set([fromDir, ...subDirs])].sort((a, b) => b.length - a.length);

          const txId = crypto.randomUUID();
          const startedAt = nowFn();
          const journalPath = path.join(
            journalDir,
            `rename-${historyTimestamp()}-${txId.slice(0, 8)}.json`,
          );

          const preparedEntries = [];
          const publishedOldSlugs = [];
          for (let i = 0; i < plan.length; i++) {
            const item = plan[i];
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
            const serializedTarget = serializeTydoraDocument(nextDoc);
            const snapshot = await saveHistorySnapshot(item.from, rawContent, "renamed", {
              durable: true,
            });
            if (!snapshot) {
              throw new Error(`failed to persist pre-rename history snapshot for ${item.from}`);
            }
            if (meta[item.from]?.published) {
              publishedOldSlugs.push(item.from);
            }
            preparedEntries.push({
              from: item.from,
              to: item.to,
              docId,
              rawContent,
              serializedTarget,
              sourceSha256: snapshot.sha256,
              targetSha256: fullSha256(serializedTarget),
              historySnapshotRelPath: snapshot.relPath,
              historySnapshotSha256: snapshot.sha256,
              targetWritten: false,
              sourceRemoved: false,
            });
          }

          let currentStatus = "started";
          async function persistJournal(status, extra = {}) {
            currentStatus = status;
            await writeAtomic(
              journalPath,
              JSON.stringify(
                {
                  schemaVersion: JOURNAL_SCHEMA_VERSION,
                  txId,
                  type: "folder_rename",
                  status,
                  fromDir,
                  toDir,
                  startedAt,
                  updatedAt: nowFn(),
                  createdTargetDirs,
                  sourceSubDirs,
                  entries: preparedEntries.map((e) => ({
                    from: e.from,
                    to: e.to,
                    docId: e.docId,
                    sourceSha256: e.sourceSha256,
                    targetSha256: e.targetSha256,
                    historySnapshotRelPath: e.historySnapshotRelPath,
                    historySnapshotSha256: e.historySnapshotSha256,
                    targetWritten: e.targetWritten,
                    sourceRemoved: e.sourceRemoved,
                  })),
                  metaBackup: metaBackupObj,
                  metaTarget: metaTargetObj,
                  ...extra,
                },
                null,
                2,
              ),
              { durable: true },
            );
          }

          try {
            // 阶段 1：持久化 started（包含完整计划、目录列表、快照路径与 SHA-256 校验值）
            await persistJournal("started");
            await invokeHook("folderRenameAfterJournalStarted", { txId, fromDir, toDir, journalPath });

            // 阶段 2：创建目标目录并立即持久化 in_progress
            for (const dirToEnsure of createdTargetDirs) {
              await mkdir(folderPathOf(dirToEnsure), { recursive: true });
            }
            await persistJournal("in_progress");
            await invokeHook("folderRenameAfterMkdir", { txId, fromDir, toDir, createdTargetDirs });

            // 阶段 3：逐篇持久化移动（每一步落盘后立即持久化 journal 状态）
            for (let i = 0; i < preparedEntries.length; i++) {
              const entry = preparedEntries[i];
              await invokeHook("folderRenameDoc", { from: entry.from, to: entry.to, index: i, txId });

              await writeAtomic(docPathOf(entry.to), entry.serializedTarget, { durable: true });
              entry.targetWritten = true;
              await persistJournal("in_progress");
              await invokeHook("folderRenameAfterTargetWrite", {
                from: entry.from,
                to: entry.to,
                index: i,
                txId,
              });

              await invokeHook("folderRenameBeforeUnlink", {
                from: entry.from,
                to: entry.to,
                index: i,
                txId,
              });
              await unlink(docPathOf(entry.from));
              await fsyncDirBestEffort(path.dirname(docPathOf(entry.from)));
              await invokeHook("folderRenameAfterSourceUnlinkBeforePersist", {
                from: entry.from,
                to: entry.to,
                index: i,
                txId,
              });

              entry.sourceRemoved = true;
              await persistJournal("in_progress");
              await invokeHook("folderRenameAfterDocMoved", {
                from: entry.from,
                to: entry.to,
                index: i,
                txId,
              });
            }

            // 阶段 4：进入 committing 并持久化更新 meta.json
            await invokeHook("folderRenameMetaCommit", { fromDir, toDir, count: plan.length, txId });
            await persistJournal("committing");
            await invokeHook("folderRenameAfterCommittingBeforeMetaWrite", { txId, fromDir, toDir });

            await withMetaLock(async () => {
              for (const [k, v] of Object.entries(metaTargetObj)) {
                if (v === null) delete meta[k];
                else meta[k] = { ...v };
              }
              await writeAtomic(metaFile, JSON.stringify(meta, null, 2), { durable: true });
            });
            await invokeHook("folderRenameAfterMetaWriteBeforeCommitted", { txId, fromDir, toDir });

            // 阶段 5：明确提交点 —— 持久化 committed
            await persistJournal("committed");
            await invokeHook("folderRenameAfterCommittedBeforeCleanup", { txId, fromDir, toDir });

            // 阶段 6：提交后幂等清理（tombstone + 仅 rmdir 空源目录 + 删除 journal）
            for (const entry of preparedEntries) {
              recordTombstone(entry.from, entry.docId);
              clearTombstone(entry.to);
            }

            for (const srcDir of sourceSubDirs) {
              await rmdir(folderPathOf(srcDir)).catch((rmErr) => {
                if (rmErr?.code !== "ENOENT" && rmErr?.code !== "ENOTEMPTY") {
                  console.warn(`[folder rename] failed to rmdir ${srcDir}:`, rmErr?.message || rmErr);
                }
              });
            }
            await invokeHook("folderRenameAfterDirCleanupBeforeJournalUnlink", {
              txId,
              fromDir,
              toDir,
              journalPath,
            });

            try {
              await unlink(journalPath);
              await fsyncDirBestEffort(journalDir);
            } catch (unlinkErr) {
              if (unlinkErr?.code !== "ENOENT") {
                console.error(
                  `[folder rename] committed tx=${txId} failed to delete journal=${journalPath}; will clean up idempotently on restart:`,
                  unlinkErr,
                );
              }
            }

            return {
              status: 200,
              payload: { ok: true, moved: plan },
              publishedOldSlugs,
            };
          } catch (err) {
            // 若已到达 committed 状态后清理阶段出错，绝不回滚已提交事务
            if (currentStatus === "committed") {
              console.error(
                `[folder rename] post-commit cleanup error for tx=${txId}; committed state preserved in ${journalPath}:`,
                err,
              );
              throw err;
            }

            // 未提交事务运行时回滚：逆序恢复源文档、按 SHA-256 校验清理目标文件、还原 meta.json，禁止静默吞错
            const rollbackErrors = [];

            for (let i = preparedEntries.length - 1; i >= 0; i--) {
              const entry = preparedEntries[i];
              const sourceStillExists = await docExists(entry.from);
              if (entry.sourceRemoved || !sourceStillExists) {
                try {
                  await invokeHook("folderRenameRollbackRestore", {
                    from: entry.from,
                    to: entry.to,
                    index: i,
                  });
                  await writeAtomic(docPathOf(entry.from), entry.rawContent, { durable: true });
                  entry.sourceRemoved = false;
                } catch (rbErr) {
                  rollbackErrors.push({
                    step: "restore_source",
                    slug: entry.from,
                    error: String(rbErr?.message || rbErr),
                  });
                }
              }
              if (entry.targetWritten || (await docExists(entry.to))) {
                try {
                  const targetRaw = await readFile(docPathOf(entry.to), "utf8").catch(() => null);
                  if (targetRaw !== null && fullSha256(targetRaw) === entry.targetSha256) {
                    await invokeHook("folderRenameRollbackCleanup", {
                      from: entry.from,
                      to: entry.to,
                      index: i,
                    });
                    await unlink(docPathOf(entry.to));
                    entry.targetWritten = false;
                  }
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
                await writeAtomic(metaFile, JSON.stringify(meta, null, 2), { durable: true });
              });
            } catch (rbErr) {
              rollbackErrors.push({
                step: "restore_meta",
                error: String(rbErr?.message || rbErr),
              });
            }

            // 按路径深度逆序仅清理本次新建的空目录，绝不误删目标路径原有文件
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
              markQuarantined({
                journalPath,
                reason: `runtime rollback failed: ${rollbackErrors.map((e) => e.step).join(",")}`,
                txId,
                fromDir,
                toDir,
                slugs: [...slugs, ...targetSlugs],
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

            // 回滚完全成功，删除临时 journal（若删除失败记录明确错误日志）
            try {
              await unlink(journalPath);
              await fsyncDirBestEffort(journalDir);
            } catch (unlinkErr) {
              if (unlinkErr?.code !== "ENOENT") {
                console.error(
                  `[folder rename] rollback succeeded for tx=${txId} but failed to remove journal=${journalPath}:`,
                  unlinkErr,
                );
              }
            }
            throw err;
          }
        },
      );
    });
  }

  /**
   * 校验单个持久化 journal 的 schema、路径与必需字段完整性。
   */
  function validateFolderRenameJournal(data) {
    if (!data || typeof data !== "object") return "journal root is not an object";
    if (data.schemaVersion !== JOURNAL_SCHEMA_VERSION) {
      return `unsupported schemaVersion=${String(data.schemaVersion)}`;
    }
    if (typeof data.txId !== "string" || !data.txId.trim()) return "missing txId";
    if (data.type !== "folder_rename") return `unsupported journal type=${String(data.type)}`;
    if (!VALID_JOURNAL_STATUSES.has(data.status)) return `invalid status=${String(data.status)}`;
    if (!isValidSlug(data.fromDir) || !isValidSlug(data.toDir)) return "invalid fromDir/toDir";
    if (data.fromDir === data.toDir || data.toDir.startsWith(`${data.fromDir}/`)) {
      return "invalid directory move relation";
    }
    if (!Array.isArray(data.entries) || data.entries.length === 0) return "missing or empty entries";
    if (!Array.isArray(data.createdTargetDirs) || !data.createdTargetDirs.every((d) => isValidSlug(d))) {
      return "invalid createdTargetDirs";
    }
    if (
      data.sourceSubDirs !== undefined &&
      (!Array.isArray(data.sourceSubDirs) || !data.sourceSubDirs.every((d) => isValidSlug(d)))
    ) {
      return "invalid sourceSubDirs";
    }
    if (!data.metaBackup || typeof data.metaBackup !== "object" || Array.isArray(data.metaBackup)) {
      return "missing metaBackup";
    }
    if (!data.metaTarget || typeof data.metaTarget !== "object" || Array.isArray(data.metaTarget)) {
      return "missing metaTarget";
    }
    for (let i = 0; i < data.entries.length; i++) {
      const e = data.entries[i];
      if (!e || typeof e !== "object") return `entry[${i}] is not an object`;
      if (!isValidSlug(e.from) || !isValidSlug(e.to)) return `entry[${i}] has invalid from/to slug`;
      if (typeof e.docId !== "string" || !e.docId.trim()) return `entry[${i}] missing docId`;
      if (!isSha256Hex(e.sourceSha256) || !isSha256Hex(e.targetSha256)) {
        return `entry[${i}] missing valid sha256 checksums`;
      }
      if (!resolveHistorySnapshotPath(e.historySnapshotRelPath)) {
        return `entry[${i}] has invalid historySnapshotRelPath`;
      }
      if (e.historySnapshotSha256 !== e.sourceSha256) {
        return `entry[${i}] historySnapshotSha256 mismatch`;
      }
    }
    return null;
  }

  /**
   * 启动阶段自动扫描并恢复 `.journal/` 中全部遗留文件夹事务（在服务开始接收任何请求前执行）：
   * - 幂等、可重入、崩溃后可继续恢复；
   * - 仅按 SHA-256 归属校验处理属于本事务的文件，绝不误删/覆盖无关或目标原有用户数据；
   * - 损坏或缺少恢复依据的 journal 绝不静默跳过或删除，直接隔离受影响路径并输出明确错误日志。
   */
  async function recoverPendingJournals() {
    const files = (await readdir(journalDir).catch(() => []))
      .filter((f) => f.endsWith(".json"))
      .sort();

    for (const fileName of files) {
      const journalPath = path.join(journalDir, fileName);
      let rawText;
      let journal;
      try {
        rawText = await readFile(journalPath, "utf8");
        journal = JSON.parse(rawText);
      } catch (parseErr) {
        markQuarantined({
          journalPath,
          reason: `unparseable journal JSON: ${parseErr?.message || parseErr}`,
        });
        continue;
      }

      const schemaErr = validateFolderRenameJournal(journal);
      if (schemaErr) {
        const entrySlugs = Array.isArray(journal?.entries)
          ? journal.entries.flatMap((e) => [e?.from, e?.to].filter(isValidSlug))
          : [];
        markQuarantined({
          journalPath,
          reason: `invalid journal schema: ${schemaErr}`,
          txId: typeof journal?.txId === "string" ? journal.txId : null,
          fromDir: isValidSlug(journal?.fromDir) ? journal.fromDir : null,
          toDir: isValidSlug(journal?.toDir) ? journal.toDir : null,
          slugs: entrySlugs,
        });
        continue;
      }

      const allAffectedSlugs = journal.entries.flatMap((e) => [e.from, e.to]);
      const sourceSubDirs =
        Array.isArray(journal.sourceSubDirs) && journal.sourceSubDirs.length > 0
          ? [...journal.sourceSubDirs].sort((a, b) => b.length - a.length)
          : [journal.fromDir];

      // 探查磁盘真实状态（绝不盲信内存中尚未持久化的标志位）
      const entryStates = [];
      for (const entry of journal.entries) {
        const srcRaw = await readFile(docPathOf(entry.from), "utf8").catch(() => null);
        const dstRaw = await readFile(docPathOf(entry.to), "utf8").catch(() => null);
        const snapFull = resolveHistorySnapshotPath(entry.historySnapshotRelPath);
        const snapRaw = snapFull ? await readFile(snapFull, "utf8").catch(() => null) : null;

        entryStates.push({
          entry,
          srcExists: srcRaw !== null,
          srcMatches: srcRaw !== null && fullSha256(srcRaw) === entry.sourceSha256,
          dstExists: dstRaw !== null,
          dstMatches: dstRaw !== null && fullSha256(dstRaw) === entry.targetSha256,
          snapRaw,
          snapMatches: snapRaw !== null && fullSha256(snapRaw) === entry.sourceSha256,
        });
      }

      const allTargetsVerified = entryStates.every((st) => st.dstMatches);
      const metaMatchesTarget = Object.entries(journal.metaTarget).every(([slug, expected]) =>
        isPlainMetaEqual(meta[slug], expected),
      );
      const metaMatchesBackup = Object.entries(journal.metaBackup).every(([slug, expected]) =>
        isPlainMetaEqual(meta[slug], expected),
      );

      // 根据状态机与磁盘真实校验确定恢复方向
      let direction = null; // "commit_cleanup" | "rollback"
      if (journal.status === "committed") {
        if (!allTargetsVerified) {
          markQuarantined({
            journalPath,
            reason: "committed journal has missing or checksum-mismatched target file(s)",
            txId: journal.txId,
            fromDir: journal.fromDir,
            toDir: journal.toDir,
            slugs: allAffectedSlugs,
          });
          continue;
        }
        direction = "commit_cleanup";
      } else if (journal.status === "committing") {
        if (allTargetsVerified && metaMatchesTarget) {
          direction = "commit_cleanup";
        } else if (metaMatchesBackup) {
          direction = "rollback";
        } else {
          markQuarantined({
            journalPath,
            reason: "committing journal has diverged disk files and meta.json state",
            txId: journal.txId,
            fromDir: journal.fromDir,
            toDir: journal.toDir,
            slugs: allAffectedSlugs,
          });
          continue;
        }
      } else {
        // started / in_progress / rollback_failed -> 安全回滚
        direction = "rollback";
      }

      if (direction === "commit_cleanup") {
        try {
          if (journal.status !== "committed") {
            const committedObj = { ...journal, status: "committed", updatedAt: nowFn() };
            await writeAtomic(journalPath, JSON.stringify(committedObj, null, 2), { durable: true });
          }

          // 幂等对齐 meta.json（仅更新本事务涉及的键，绝不触碰无关元数据）
          await withMetaLock(async () => {
            let changed = false;
            for (const [k, expected] of Object.entries(journal.metaTarget)) {
              if (!isPlainMetaEqual(meta[k], expected)) {
                if (expected === null) delete meta[k];
                else meta[k] = { ...expected };
                changed = true;
              }
            }
            if (changed) {
              await writeAtomic(metaFile, JSON.stringify(meta, null, 2), { durable: true });
            }
          });

          // 仅删除 SHA-256 确认属于本事务的残留源文件
          for (const st of entryStates) {
            if (st.srcExists && st.srcMatches) {
              await unlink(docPathOf(st.entry.from));
            }
            recordTombstone(st.entry.from, st.entry.docId);
            clearTombstone(st.entry.to);
          }

          // 仅 rmdir 空源目录，绝不误删不相关文件
          for (const srcDir of sourceSubDirs) {
            await rmdir(folderPathOf(srcDir)).catch((rmErr) => {
              if (rmErr?.code !== "ENOENT" && rmErr?.code !== "ENOTEMPTY") {
                throw rmErr;
              }
            });
          }

          await unlink(journalPath);
          await fsyncDirBestEffort(journalDir);

          recoveryReport.recovered.push({
            txId: journal.txId,
            action: "committed_cleanup",
            fromDir: journal.fromDir,
            toDir: journal.toDir,
            entries: journal.entries.length,
          });
          console.warn(
            `[vault recovery] completed committed folder_rename tx=${journal.txId} (${journal.fromDir} -> ${journal.toDir})`,
          );
        } catch (recErr) {
          markQuarantined({
            journalPath,
            reason: `commit_cleanup failed: ${recErr?.message || recErr}`,
            txId: journal.txId,
            fromDir: journal.fromDir,
            toDir: journal.toDir,
            slugs: allAffectedSlugs,
          });
        }
        continue;
      }

      // direction === "rollback"
      // 先全量核验恢复依据：每篇文档要么源文完整，要么拥有 SHA-256 匹配的持久化 .history 快照；绝不盲删目标文件
      let cannotRestoreReason = null;
      for (const st of entryStates) {
        if (st.srcExists && !st.srcMatches) {
          cannotRestoreReason = `source file ${st.entry.from} exists with unexpected checksum`;
          break;
        }
        if (!st.srcExists && !st.snapMatches) {
          cannotRestoreReason = `source file ${st.entry.from} missing and history snapshot ${st.entry.historySnapshotRelPath} is missing or corrupted`;
          break;
        }
      }
      if (cannotRestoreReason) {
        markQuarantined({
          journalPath,
          reason: cannotRestoreReason,
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          slugs: allAffectedSlugs,
        });
        continue;
      }

      try {
        // 1. 逆序恢复缺失的源文档（来自 SHA-256 验证通过的持久化 .history 快照）
        for (let i = entryStates.length - 1; i >= 0; i--) {
          const st = entryStates[i];
          if (!st.srcExists) {
            await writeAtomic(docPathOf(st.entry.from), st.snapRaw, { durable: true });
          }
        }

        // 2. 仅删除 SHA-256 严格匹配 targetSha256 的本事务目标文件，绝不误删目标位置原有/不相关用户文件
        for (let i = entryStates.length - 1; i >= 0; i--) {
          const st = entryStates[i];
          if (st.dstExists && st.dstMatches) {
            await unlink(docPathOf(st.entry.to));
          }
          clearTombstone(st.entry.from);
        }

        // 3. 幂等恢复 meta.json（仅覆盖 metaBackup 中的键，保留所有无关文档的 meta）
        await withMetaLock(async () => {
          let changed = false;
          for (const [k, backupVal] of Object.entries(journal.metaBackup)) {
            if (!isPlainMetaEqual(meta[k], backupVal)) {
              if (backupVal === null) delete meta[k];
              else meta[k] = { ...backupVal };
              changed = true;
            }
          }
          if (changed) {
            await writeAtomic(metaFile, JSON.stringify(meta, null, 2), { durable: true });
          }
        });

        // 4. 按深度逆序仅 rmdir 本事务新建的空目录
        const sortedCreated = [...journal.createdTargetDirs].sort((a, b) => b.length - a.length);
        for (const d of sortedCreated) {
          await rmdir(folderPathOf(d)).catch((rmErr) => {
            if (rmErr?.code !== "ENOENT" && rmErr?.code !== "ENOTEMPTY") {
              throw rmErr;
            }
          });
        }

        await unlink(journalPath);
        await fsyncDirBestEffort(journalDir);

        recoveryReport.recovered.push({
          txId: journal.txId,
          action: "rolled_back",
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          entries: journal.entries.length,
        });
        console.warn(
          `[vault recovery] rolled back incomplete folder_rename tx=${journal.txId} (${journal.fromDir} -> ${journal.toDir})`,
        );
      } catch (recErr) {
        markQuarantined({
          journalPath,
          reason: `rollback recovery failed: ${recErr?.message || recErr}`,
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          slugs: allAffectedSlugs,
        });
      }
    }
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
    assertNotQuarantined({ dirs: [dirPath] });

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

  // 在对外提供任何读写服务前完成全部遗留事务日志的启动恢复
  await recoverPendingJournals();

  return {
    vaultDir,
    historyDir,
    journalDir,
    staticDir,
    assetsDir,
    getMeta: () => meta,
    getMetaEntry: (slug) => meta[slug],
    setMetaEntry: async (slug, patch) => {
      assertNotQuarantined({ slugs: [slug] });
      await withMetaLock(async () => {
        meta[slug] = { ...(meta[slug] || {}), ...patch };
        await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
      });
    },
    deleteMetaEntry: async (slug) => {
      assertNotQuarantined({ slugs: [slug] });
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
    getRecoveryReport: () => ({
      recovered: recoveryReport.recovered.map((r) => ({ ...r })),
      quarantined: recoveryReport.quarantined.map((q) => ({ ...q })),
      globalQuarantine,
      quarantinedDirs: Array.from(quarantinedDirs),
      quarantinedSlugs: Array.from(quarantinedSlugs),
    }),
    isPathQuarantined,
    recoverPendingJournals,
    listFolders,
    searchNotes,
    listNotes,
    saveImageAsset,
    readImageAsset,
    writeAtomic,
  };
}
