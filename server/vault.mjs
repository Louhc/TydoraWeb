/**
 * Vault 磁盘存储模块（`.tydora` v1 读写、原子落盘、乐观锁校验、写前/删前 `.history` 历史快照、meta 管理、静态图片资产存取）。
 */
import crypto from "node:crypto";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import {
  DEFAULT_SITE_CONFIG,
  DEFAULT_SITE_THEME_CONFIG,
  FILENAME_TOO_LONG_MESSAGE,
  FS_PATH_MAX_BYTES,
  TYDORA_EXT,
  createTydoraDocument,
  isValidFolderPath,
  isValidSlug,
  normalizeSiteConfig,
  normalizeSiteThemeConfig,
  parseTydoraDocument,
  resolveArticleTitle,
  serializeTydoraDocument,
  validateSlug,
} from "./dist/shared.mjs";
import { createSearchIndex } from "./search-index.mjs";

const HISTORY_KEEP_PER_NOTE = 30;
const TOMBSTONE_TTL_MS = 60 * 60 * 1000; // 1 小时
const TOMBSTONE_MAX_ENTRIES = 5000;
const AUDIT_LOG_MAX_ENTRIES = 200;
const LEGACY_JOURNAL_SCHEMA_VERSION = 2;
const JOURNAL_SCHEMA_VERSION = 3;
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

const DEFAULT_FS_OPS = Object.freeze({
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
});

const WIN32_DIR_SYNC_UNSUPPORTED = new Set([
  "EPERM",
  "EISDIR",
  "EINVAL",
  "EBADF",
  "ENOTSUP",
  "EOPNOTSUPP",
]);
const POSIX_DIR_SYNC_UNSUPPORTED = new Set(["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"]);

/**
 * 严格区分“平台/文件系统不支持目录 fd fsync”与真实磁盘 I/O 错误（如 EIO / ENOSPC / EACCES / EROFS）：
 * - Linux/POSIX 生产环境仅放行明确表示不支持目录 fsync 的错误码，EIO 等真实持久化错误一律向上传播；
 * - Windows 本地文件系统不支持对目录句柄 fsync，仅放行明确不支持的平台错误码，EIO/EACCES 同样向上传播；
 * - 文件句柄关闭异常不再静默吞掉。
 */
async function syncDirStrict(dirPath, { fsOps = DEFAULT_FS_OPS, platform = process.platform } = {}) {
  let fh = null;
  let primaryErr = null;
  try {
    fh = await fsOps.open(dirPath, "r");
    await fh.sync();
  } catch (err) {
    const unsupported =
      platform === "win32" ? WIN32_DIR_SYNC_UNSUPPORTED : POSIX_DIR_SYNC_UNSUPPORTED;
    if (!err?.code || !unsupported.has(err.code)) {
      primaryErr = err;
    }
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch (closeErr) {
        if (!primaryErr) {
          primaryErr = closeErr;
        }
      }
    }
  }
  if (primaryErr) {
    throw primaryErr;
  }
}

/**
 * 统一安全读取 UTF-8 文件：
 * - 仅 `ENOENT` 返回 `{ exists: false, content: null }`；
 * - `EACCES`、`EIO`、`EISDIR` 等所有其他错误必须原样向上传播，绝不误判为“文件不存在”。
 */
async function readUtf8Strict(filePath, { fsOps = DEFAULT_FS_OPS } = {}) {
  try {
    const content = await fsOps.readFile(filePath, "utf8");
    return { exists: true, content };
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { exists: false, content: null };
    }
    throw err;
  }
}

async function writeAtomicWithFs(
  targetPath,
  content,
  { durable = false, fsOps = DEFAULT_FS_OPS, platform = process.platform } = {},
) {
  const dir = path.dirname(targetPath);
  await fsOps.mkdir(dir, { recursive: true });
  // 同目录定长隐藏临时文件名（24 字节），避免目标文件名接近 255 UTF-8 字节上限时拼接后缀触发 ENAMETOOLONG
  const tmp = path.join(dir, `.tydora-${crypto.randomBytes(6).toString("hex")}.tmp`);
  if (durable) {
    let fh = null;
    let writeErr = null;
    try {
      fh = await fsOps.open(tmp, "w");
      await fh.writeFile(content);
      await fh.sync();
    } catch (err) {
      writeErr = err;
    } finally {
      if (fh) {
        try {
          await fh.close();
        } catch (closeErr) {
          if (!writeErr) writeErr = closeErr;
        }
      }
    }
    if (writeErr) {
      await fsOps.unlink(tmp).catch(() => {});
      throw writeErr;
    }
    await fsOps.rename(tmp, targetPath);
    await syncDirStrict(dir, { fsOps, platform });
    return;
  }
  await fsOps.writeFile(tmp, content);
  await fsOps.rename(tmp, targetPath);
}

async function writeAtomic(targetPath, content, { durable = false } = {}) {
  return writeAtomicWithFs(targetPath, content, { durable });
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

function isCanonicalJournalPath(value) {
  return (
    isValidFolderPath(value) &&
    value.trim().length > 0 &&
    !/[\x7f]/.test(value) &&
    !/^[a-zA-Z]:/.test(value) &&
    !path.posix.isAbsolute(value) &&
    !path.win32.isAbsolute(value) &&
    path.posix.normalize(value) === value
  );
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

const META_FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const META_ALLOWED_KEYS = new Set(["owner", "published", "publishedAt", "pinned", "pinnedAt"]);

function hasDuplicateJsonObjectKeys(text) {
  const stack = [];
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') {
        inString = false;
        let j = i + 1;
        while (/\\s/.test(text[j] || "")) j++;
        if (text[j] === ":" && stack.length) {
          const key = JSON.parse(text.slice(stringStart, i + 1));
          if (stack[stack.length - 1].has(key)) return true;
          stack[stack.length - 1].add(key);
        }
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      stringStart = i;
    } else if (ch === "{") stack.push(new Set());
    else if (ch === "}") stack.pop();
  }
  return false;
}

function validateMetaValue(value) {
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    return "metadata must be null or a plain object";
  }
  for (const key of Object.keys(value)) {
    if (META_FORBIDDEN_KEYS.has(key) || !META_ALLOWED_KEYS.has(key)) {
      return `metadata contains unsupported key ${key}`;
    }
    const field = value[key];
    if (key === "owner" && typeof field !== "string") return "metadata.owner must be a string";
    if ((key === "published" || key === "pinned") && typeof field !== "boolean") {
      return `metadata.${key} must be a boolean`;
    }
    if ((key === "publishedAt" || key === "pinnedAt") &&
        !(typeof field === "number" && Number.isSafeInteger(field) && field >= 0)) {
      return `metadata.${key} must be a non-negative safe integer`;
    }
  }
  return null;
}

export async function createVaultStore({
  rootDir,
  staticDir,
  assetsDir,
  hooks = null,
  fsOps: customFsOps = null,
  platform = process.platform,
  nowFn = () => Date.now(),
  pdfMaxBytes = 50 * 1024 * 1024,
}) {
  const fsOps = customFsOps ? { ...DEFAULT_FS_OPS, ...customFsOps } : DEFAULT_FS_OPS;
  const syncDir = (dirPath) => syncDirStrict(dirPath, { fsOps, platform });
  const readFileStrict = (filePath) => readUtf8Strict(filePath, { fsOps });
  const writeAtomicBound = (targetPath, content, opts = {}) =>
    writeAtomicWithFs(targetPath, content, { ...opts, fsOps, platform });

  const vaultDir = path.join(rootDir, "vault");
  const historyDir = path.join(rootDir, ".history");
  const trashDir = path.join(rootDir, ".trash");
  const journalDir = path.join(rootDir, ".journal");
  const metaFile = path.join(rootDir, "meta.json");
  const markersFile = path.join(rootDir, "tree-markers.json");
  const templatesFile = path.join(rootDir, "templates.json");
  const themesFile = path.join(rootDir, "themes.json");
  const siteConfigFile = path.join(rootDir, "site.json");

  await fsOps.mkdir(vaultDir, { recursive: true });
  await fsOps.mkdir(historyDir, { recursive: true });
  await fsOps.mkdir(trashDir, { recursive: true });
  await fsOps.mkdir(staticDir, { recursive: true });
  await fsOps.mkdir(assetsDir, { recursive: true });

  let journalDirInitErr = null;
  try {
    const jStat = await fsOps.stat(journalDir);
    if (!jStat.isDirectory()) {
      const notDir = new Error(`ENOTDIR: ${journalDir} is not a directory`);
      notDir.code = "ENOTDIR";
      journalDirInitErr = notDir;
    }
  } catch (err) {
    if (err?.code === "ENOENT") {
      try {
        await fsOps.mkdir(journalDir, { recursive: true });
      } catch (mkErr) {
        journalDirInitErr = mkErr;
      }
    } else {
      journalDirInitErr = err;
    }
  }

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
    if (
      typeof relPath !== "string" ||
      !relPath.trim() ||
      relPath.includes("..") ||
      relPath.includes("\\") ||
      /[\x00-\x1f]/.test(relPath) ||
      !relPath.endsWith(TYDORA_EXT)
    ) {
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

  // 严格加载 meta.json：区分首次不存在(ENOENT)与读取失败(EIO/EACCES)/JSON损坏/非法结构，绝不静默重置为空对象
  let meta = {};
  const metaState = { ok: true, existed: false, error: null };
  try {
    const metaRead = await readFileStrict(metaFile);
    if (metaRead.exists) {
      metaState.existed = true;
      let parsedMeta;
      try {
        parsedMeta = JSON.parse(metaRead.content);
      } catch (jsonErr) {
        metaState.ok = false;
        metaState.error = `meta.json JSON parse error: ${jsonErr?.message || jsonErr}`;
      }
      if (metaState.ok) {
        if (!parsedMeta || typeof parsedMeta !== "object" || Array.isArray(parsedMeta)) {
          metaState.ok = false;
          metaState.error = "meta.json root must be a plain JSON object (got non-object or array)";
        } else {
          meta = parsedMeta;
        }
      }
    }
  } catch (ioErr) {
    metaState.ok = false;
    metaState.existed = true;
    metaState.error = `failed to read meta.json (${ioErr?.code || "ERR"}): ${ioErr?.message || ioErr}`;
  }

  if (!metaState.ok) {
    markQuarantined({
      journalPath: metaFile,
      reason: metaState.error,
    });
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
    if (globalQuarantine) assertNotQuarantined();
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
    if (globalQuarantine) assertNotQuarantined();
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

  let themesStore = { ...DEFAULT_SITE_THEME_CONFIG, customThemes: [] };
  try {
    const rawThemes = JSON.parse(await fsOps.readFile(themesFile, "utf8"));
    themesStore = normalizeSiteThemeConfig(rawThemes);
  } catch {
    themesStore = { ...DEFAULT_SITE_THEME_CONFIG, customThemes: [] };
  }

  function getThemes() {
    return {
      ...themesStore,
      customThemes: themesStore.customThemes.map((t) => ({
        ...t,
        colors: { ...t.colors },
        ...(t.overrides ? { overrides: { ...t.overrides } } : {}),
      })),
    };
  }

  async function saveThemes(next) {
    if (globalQuarantine) assertNotQuarantined();
    themesStore = normalizeSiteThemeConfig(next);
    await writeAtomic(themesFile, JSON.stringify(themesStore, null, 2) + "\n");
    return getThemes();
  }

  let siteConfigStore = { ...DEFAULT_SITE_CONFIG };
  try {
    const rawSite = JSON.parse(await fsOps.readFile(siteConfigFile, "utf8"));
    siteConfigStore = normalizeSiteConfig(rawSite);
  } catch {
    siteConfigStore = { ...DEFAULT_SITE_CONFIG };
  }

  function getSiteConfig() {
    return { ...siteConfigStore };
  }

  async function saveSiteConfig(next) {
    if (globalQuarantine) assertNotQuarantined();
    siteConfigStore = normalizeSiteConfig(next);
    await writeAtomic(siteConfigFile, JSON.stringify(siteConfigStore, null, 2) + "\n");
    return getSiteConfig();
  }

  async function saveMeta() {
    return withMetaLock(async () => {
      await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
    });
  }

  function assertSafeVaultPath(fullPath) {
    const resolvedVault = path.resolve(vaultDir);
    const resolvedTarget = path.resolve(fullPath);
    const rel = path.relative(resolvedVault, resolvedTarget);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
      const err = new Error("路径越界，已拒绝访问");
      err.code = "BAD_PATH";
      throw err;
    }
    if (Buffer.byteLength(resolvedTarget, "utf8") > FS_PATH_MAX_BYTES) {
      const err = new Error(FILENAME_TOO_LONG_MESSAGE);
      err.code = "FILENAME_TOO_LONG";
      throw err;
    }
    return resolvedTarget;
  }

  function docPathOf(slug) {
    return assertSafeVaultPath(path.join(vaultDir, slug + TYDORA_EXT));
  }

  function folderPathOf(dirPath) {
    return assertSafeVaultPath(path.join(vaultDir, dirPath));
  }

  function renameOwnerMarkerPath(dirPath, txId) {
    return path.join(folderPathOf(dirPath), `.tydora-rename-${txId}.owner`);
  }

  function renameDirOwnershipError(dir, message) {
    const err = new Error(`rename directory ownership unproven for ${dir}: ${message}`);
    err.code = "RENAME_DIR_OWNERSHIP_UNPROVEN";
    return err;
  }

  function directoryIdentityFromStat(dir, st) {
    const dev = typeof st.dev === "bigint" ? st.dev : null;
    const ino = typeof st.ino === "bigint" ? st.ino : null;
    if (dev === null || ino === null || dev < 0n || ino < 0n) {
      throw renameDirOwnershipError(dir, "lstat did not return bigint dev/ino");
    }
    return { dev: dev.toString(), ino: ino.toString() };
  }

  async function lstatRenameDirectory(dir, { allowMissing = false } = {}) {
    let current = null;
    for (const component of ancestorsAndSelf(dir)) {
      try {
        current = await fsOps.lstat(folderPathOf(component), { bigint: true });
      } catch (err) {
        if (allowMissing && err?.code === "ENOENT") return null;
        throw err;
      }
      if (current.isSymbolicLink()) {
        throw renameDirOwnershipError(dir, `symbolic link path component: ${component}`);
      }
      if (!current.isDirectory()) {
        const err = new Error(`ENOTDIR: rename path component is not a directory: ${component}`);
        err.code = "ENOTDIR";
        throw err;
      }
    }
    return current;
  }

  async function recordRenameDirectory(dir, role, { allowMissing = false } = {}) {
    const st = await lstatRenameDirectory(dir, { allowMissing });
    if (!st) return { path: dir, role, state: "missing", dev: null, ino: null };
    return {
      path: dir,
      role,
      state: "present",
      ...directoryIdentityFromStat(dir, st),
    };
  }

  function renameDirectoryRecord(journal, dir, role) {
    const record = journal.directoryOwnership?.find(
      (item) => item.path === dir && item.role === role,
    );
    if (!record) {
      throw renameDirOwnershipError(dir, `missing ${role} journal record`);
    }
    return record;
  }

  async function verifyRenameDirectoryRecord(record) {
    const st = await lstatRenameDirectory(record.path, { allowMissing: true });
    if (!st) return false;
    if (record.state !== "present") {
      throw renameDirOwnershipError(record.path, "directory exists but was recorded missing");
    }
    const actual = directoryIdentityFromStat(record.path, st);
    if (actual.dev !== record.dev || actual.ino !== record.ino) {
      throw renameDirOwnershipError(
        record.path,
        `directory identity changed (expected dev=${record.dev} ino=${record.ino}, actual dev=${actual.dev} ino=${actual.ino})`,
      );
    }
    return true;
  }

  async function removeOwnedRenameDir(record, txId, { index = 0 } = {}) {
    if (!(await verifyRenameDirectoryRecord(record))) return false;
    const fullDir = folderPathOf(record.path);
    const parentDir = path.dirname(fullDir);
    await invokeHook("folderRenameAfterDirOwnershipVerifiedBeforeRmdir", {
      txId,
      dir: record.path,
      role: record.role,
      index,
    });
    try {
      await fsOps.rmdir(fullDir);
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
      await syncDir(parentDir);
      return false;
    }
    await invokeHook("folderRenameAfterDirRmdirBeforeParentSync", {
      txId,
      dir: record.path,
      role: record.role,
      index,
    });
    await syncDir(parentDir);
    await invokeHook("folderRenameAfterDirParentSync", {
      txId,
      dir: record.path,
      role: record.role,
      index,
    });
    return true;
  }

  async function cleanupLegacyRenameOwnerMarkers(journal) {
    if (!journal.legacyMarkerCleanupPending) return;
    for (const record of journal.directoryOwnership) {
      if (!(await verifyRenameDirectoryRecord(record))) continue;
      const marker = renameOwnerMarkerPath(record.path, journal.txId);
      const markerRead = await readFileStrict(marker);
      if (!markerRead.exists) continue;
      if (markerRead.content !== journal.txId) {
        throw renameDirOwnershipError(record.path, "legacy marker content does not match txId");
      }
      await fsOps.unlink(marker);
      await syncDir(path.dirname(marker));
    }
  }

  async function migrateLegacyRenameJournal(journal, journalPath, sourceSubDirs, direction) {
    const planned = [
      ...journal.createdTargetDirs.map((dir) => ({ dir, role: "createdTargetDir" })),
      ...sourceSubDirs.map((dir) => ({ dir, role: "sourceDir" })),
    ];
    const directoryOwnership = [];
    for (const { dir, role } of planned) {
      const record = await recordRenameDirectory(dir, role, { allowMissing: true });
      if (record.state === "present") {
        const markerRead = await readFileStrict(renameOwnerMarkerPath(dir, journal.txId));
        if (markerRead.exists && markerRead.content !== journal.txId) {
          throw renameDirOwnershipError(dir, "legacy marker content does not match txId");
        }
        const deletionRequiresMarker =
          (direction === "rollback" && role === "createdTargetDir") ||
          (direction === "commit_cleanup" && role === "sourceDir");
        const rollbackSourceRequiresMarker =
          direction === "rollback" && role === "sourceDir" && journal.status !== "started";
        if ((deletionRequiresMarker || rollbackSourceRequiresMarker) && !markerRead.exists) {
          throw renameDirOwnershipError(dir, "legacy directory exists without its ownership marker");
        }
      }
      directoryOwnership.push(record);
    }
    const upgraded = {
      ...journal,
      schemaVersion: JOURNAL_SCHEMA_VERSION,
      sourceSubDirs,
      directoryOwnership,
      directoryOwnershipComplete: true,
      legacyMarkerCleanupPending: true,
      updatedAt: nowFn(),
    };
    const validationError = validateFolderRenameJournal(upgraded);
    if (validationError) {
      throw renameDirOwnershipError(journal.fromDir, `legacy migration rejected: ${validationError}`);
    }
    await writeAtomicBound(journalPath, JSON.stringify(upgraded, null, 2), { durable: true });
    return upgraded;
  }

  async function assertRenameTransactionPathsSafe(journal, sourceSubDirs) {
    const dirs = new Set([...journal.createdTargetDirs, ...sourceSubDirs]);
    for (const entry of journal.entries) {
      for (const ancestor of ancestorsOfSlug(entry.from)) dirs.add(ancestor);
      for (const ancestor of ancestorsOfSlug(entry.to)) dirs.add(ancestor);
    }
    for (const dir of dirs) {
      if (isCanonicalJournalPath(dir)) {
        await lstatRenameDirectory(dir, { allowMissing: true });
      }
    }
  }

  async function verifyJournalDirectoryOwnership(journal, direction) {
    for (const record of journal.directoryOwnership) {
      const exists = await verifyRenameDirectoryRecord(record);
      if (direction === "rollback" && record.role === "sourceDir" && !exists) {
        throw renameDirOwnershipError(record.path, "original source directory is missing during rollback");
      }
    }
    if (!journal.directoryOwnershipComplete) {
      for (const dir of journal.createdTargetDirs) {
        if (journal.directoryOwnership.some((record) => record.path === dir)) continue;
        if (await lstatRenameDirectory(dir, { allowMissing: true })) {
          throw renameDirOwnershipError(dir, "target directory exists before its identity was persisted");
        }
      }
    }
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
    await fsOps.mkdir(dir, { recursive: true });
    const tag = suffix ? `-${suffix}` : "";
    const sha256 = fullSha256(rawContent);
    const uniqueSuffix = durable ? `-${crypto.randomBytes(3).toString("hex")}` : "";
    const fileName = `${historyTimestamp()}-${sha256.slice(0, 8)}${uniqueSuffix}${tag}${TYDORA_EXT}`;
    const fullPath = path.join(dir, fileName);
    await writeAtomicBound(fullPath, rawContent, { durable });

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
      await searchIndex.upsert(slug, doc, meta[slug]);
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
      await searchIndex.upsert(slug, doc, meta[slug]);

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
      await searchIndex.remove(slug);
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
      await searchIndex.renameEntry(fromSlug, toSlug, doc);
      return { doc };
    });
  }

  async function listSlugsByPrefix(dirPrefix) {
    if (!isValidFolderPath(dirPrefix)) return [];
    const slugs = await walkSlugs();
    const prefix = `${dirPrefix}/`;
    return slugs.filter((s) => s.startsWith(prefix));
  }

  async function folderExists(dirPath) {
    if (!isValidFolderPath(dirPath)) return false;
    try {
      const st = await stat(folderPathOf(dirPath));
      return st.isDirectory();
    } catch {
      return false;
    }
  }

  async function createFolder(dirPath) {
    const v = validateSlug(dirPath, { kind: "folder" });
    if (!v.valid) {
      const err = new Error(v.message || "bad folder");
      if (v.code === "component_too_long" || v.code === "filename_too_long" || v.code === "path_too_long") {
        err.code = "FILENAME_TOO_LONG";
      }
      throw err;
    }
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
    if (!isValidFolderPath(fromDir) || !isValidFolderPath(toDir)) throw new Error("bad folder");
    const fromFull = folderPathOf(fromDir);
    const toFull = folderPathOf(toDir);
    await mkdir(path.dirname(toFull), { recursive: true });
    await rename(fromFull, toFull);
  }

  async function removeFolderDir(dirPath) {
    if (!isValidFolderPath(dirPath)) throw new Error("bad folder");
    const target = folderPathOf(dirPath);
    await rm(target, { recursive: true, force: true });
  }

  /**
   * 原子/崩溃可恢复文件夹重命名与移动（Journal Schema v3 状态机）：
   * 状态转换：started(source 身份) → in_progress(全部目录身份) → committing → committed（提交点）→ 清理完成（删除 journal）
   * 异常分支：started/in_progress/committing(未落盘meta) → 运行时回滚 → 成功删除 journal / 失败置 rollback_failed 并隔离
   */
  async function renameFolderBatch(fromDir, toDir, { checkPermissions } = {}) {
    const fromCheck = validateSlug(fromDir, { kind: "folder" });
    const toCheck = validateSlug(toDir, { kind: "folder" });
    if (!fromCheck.valid || !toCheck.valid || !isCanonicalJournalPath(fromDir) || !isCanonicalJournalPath(toDir)) {
      const failed = !toCheck.valid ? toCheck : fromCheck;
      const isTooLong =
        failed.code === "component_too_long" ||
        failed.code === "filename_too_long" ||
        failed.code === "path_too_long";
      return {
        status: 400,
        payload: {
          error: isTooLong ? "filename_too_long" : "bad folder",
          message: failed.message || "目录路径不合法",
        },
      };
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

      for (const nextSlug of targetSlugs) {
        const check = validateSlug(nextSlug, { kind: "doc" });
        if (!check.valid) {
          return {
            status: 400,
            payload: {
              error: "filename_too_long",
              message: check.message || FILENAME_TOO_LONG_MESSAGE,
            },
          };
        }
      }
      for (const nextSub of targetSubDirs) {
        const check = validateSlug(nextSub, { kind: "folder" });
        if (!check.valid) {
          return {
            status: 400,
            payload: {
              error: "filename_too_long",
              message: check.message || FILENAME_TOO_LONG_MESSAGE,
            },
          };
        }
      }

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

          const directoryOwnership = [];
          for (const sourceDir of sourceSubDirs) {
            directoryOwnership.push(await recordRenameDirectory(sourceDir, "sourceDir"));
          }
          let directoryOwnershipComplete = false;
          let currentStatus = "started";
          async function persistJournal(status, extra = {}) {
            currentStatus = status;
            await writeAtomicBound(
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
                  directoryOwnership,
                  directoryOwnershipComplete,
                  legacyMarkerCleanupPending: false,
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

            // 阶段 2：外部所有权记录完整 durable 落盘后才允许修改文档
            const syncedCreatedParents = new Set();
            for (const dirToEnsure of createdTargetDirs) {
              const fullDir = folderPathOf(dirToEnsure);
              await fsOps.mkdir(fullDir, { recursive: true });
              const parentDir = path.dirname(fullDir);
              if (!syncedCreatedParents.has(parentDir)) {
                await syncDir(parentDir);
                syncedCreatedParents.add(parentDir);
              }
              directoryOwnership.push(await recordRenameDirectory(dirToEnsure, "createdTargetDir"));
            }
            directoryOwnershipComplete = true;
            await invokeHook("folderRenameAfterDirIdentityBeforePersist", {
              txId,
              fromDir,
              toDir,
              directoryOwnership,
            });
            await persistJournal("in_progress");
            await invokeHook("folderRenameAfterMkdir", { txId, fromDir, toDir, createdTargetDirs });

            // 阶段 3：逐篇持久化移动（每一步落盘与目录同步后立即持久化 journal 状态）
            for (let i = 0; i < preparedEntries.length; i++) {
              const entry = preparedEntries[i];
              await invokeHook("folderRenameDoc", { from: entry.from, to: entry.to, index: i, txId });

              await writeAtomicBound(docPathOf(entry.to), entry.serializedTarget, { durable: true });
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
              await fsOps.unlink(docPathOf(entry.from));
              await syncDir(path.dirname(docPathOf(entry.from)));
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
              await writeAtomicBound(metaFile, JSON.stringify(meta, null, 2), { durable: true });
            });
            await invokeHook("folderRenameAfterMetaWriteBeforeCommitted", { txId, fromDir, toDir });

            // 阶段 5：明确提交点 —— 持久化 committed
            await persistJournal("committed");
            await invokeHook("folderRenameAfterCommittedBeforeCleanup", { txId, fromDir, toDir });

            // 阶段 6：提交后幂等清理（tombstone + rmdir 空源目录 + 同步父目录 + 仅持久化成功后删除 journal）
            for (const entry of preparedEntries) {
              recordTombstone(entry.from, entry.docId);
              clearTombstone(entry.to);
            }

            for (let i = 0; i < sourceSubDirs.length; i++) {
              const record = renameDirectoryRecord(
                { directoryOwnership },
                sourceSubDirs[i],
                "sourceDir",
              );
              await removeOwnedRenameDir(record, txId, { index: i });
            }
            await invokeHook("folderRenameAfterDirCleanupBeforeJournalUnlink", {
              txId,
              fromDir,
              toDir,
              journalPath,
            });

            try {
              await fsOps.unlink(journalPath);
              await syncDir(journalDir);
            } catch (unlinkErr) {
              if (unlinkErr?.code !== "ENOENT") {
                console.error(
                  `[folder rename] committed tx=${txId} failed to delete journal=${journalPath}; will clean up idempotently on restart:`,
                  unlinkErr,
                );
              }
            }

            await searchIndex.syncFolderMove(slugs, targetSlugs);
            return {
              status: 200,
              payload: { ok: true, moved: plan },
              publishedOldSlugs,
            };
          } catch (err) {
            // 若已到达 committed 状态后清理阶段出错，绝不回滚已提交事务
            if (currentStatus === "committed") {
              markQuarantined({
                journalPath,
                reason: `post-commit cleanup failed (${err?.code || "ERR"}): ${err?.message || err}`,
                txId,
                fromDir,
                toDir,
                slugs: [...slugs, ...targetSlugs],
              });
              console.error(
                `[folder rename] post-commit cleanup error for tx=${txId}; committed state preserved in ${journalPath}:`,
                err,
              );
              throw err;
            }

            // 未提交事务运行时回滚：严格按安全读取 + SHA-256 校验 + 目录持久化顺序回滚，禁止静默吞错
            const rollbackErrors = [];
            const foreignTargetSlugs = [];
            const throwRuntimeRollbackFailure = async (originalError) => {
              await persistJournal("rollback_failed", {
                originalError: String(originalError?.message || originalError),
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
                `Folder rename failed (${originalError?.message || originalError}) and rollback had ${rollbackErrors.length} error(s); recovery journal kept at ${journalPath}`,
              );
              combined.cause = originalError;
              combined.rollbackFailed = true;
              combined.rollbackErrors = rollbackErrors;
              combined.journalPath = journalPath;
              throw combined;
            };

            try {
              await verifyJournalDirectoryOwnership(
                { createdTargetDirs, directoryOwnership, directoryOwnershipComplete },
                "rollback",
              );
            } catch (ownershipErr) {
              rollbackErrors.push({
                step: "verify_dir_ownership",
                error: String(ownershipErr?.message || ownershipErr),
              });
              await throwRuntimeRollbackFailure(err);
            }

            for (let i = preparedEntries.length - 1; i >= 0; i--) {
              const entry = preparedEntries[i];
              try {
                const srcRead = await readFileStrict(docPathOf(entry.from));
                if (entry.sourceRemoved || !srcRead.exists) {
                  await invokeHook("folderRenameRollbackRestore", {
                    from: entry.from,
                    to: entry.to,
                    index: i,
                  });
                  await writeAtomicBound(docPathOf(entry.from), entry.rawContent, { durable: true });
                  entry.sourceRemoved = false;
                }
              } catch (rbErr) {
                rollbackErrors.push({
                  step: "restore_source",
                  slug: entry.from,
                  error: String(rbErr?.message || rbErr),
                });
              }

              try {
                const targetRead = await readFileStrict(docPathOf(entry.to));
                if (targetRead.exists && fullSha256(targetRead.content) === entry.targetSha256) {
                  await invokeHook("folderRenameRollbackCleanup", {
                    from: entry.from,
                    to: entry.to,
                    index: i,
                  });
                  await fsOps.unlink(docPathOf(entry.to));
                  await syncDir(path.dirname(docPathOf(entry.to)));
                  entry.targetWritten = false;
                } else if (targetRead.exists) {
                  foreignTargetSlugs.push(entry.to);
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

            try {
              await withMetaLock(async () => {
                for (const [k, v] of metaBackup) {
                  if (v === undefined) delete meta[k];
                  else meta[k] = v;
                }
                await invokeHook("folderRenameRollbackMeta", { fromDir, toDir });
                await writeAtomicBound(metaFile, JSON.stringify(meta, null, 2), { durable: true });
              });
            } catch (rbErr) {
              rollbackErrors.push({
                step: "restore_meta",
                error: String(rbErr?.message || rbErr),
              });
            }

            // source 永不删除；target 仅删除有外部身份记录且不保护 foreign-file 的空目录
            const sortedCreated = directoryOwnership
              .filter((record) => record.role === "createdTargetDir")
              .sort((a, b) => b.path.length - a.path.length);
            for (let i = 0; i < sortedCreated.length; i++) {
              const record = sortedCreated[i];
              if (foreignTargetSlugs.some((slug) => slug.startsWith(`${record.path}/`))) continue;
              try {
                await removeOwnedRenameDir(record, txId, { index: i });
              } catch (rmErr) {
                rollbackErrors.push({
                  step: "remove_created_dir",
                  dir: record.path,
                  error: String(rmErr?.message || rmErr),
                });
              }
            }

            if (rollbackErrors.length > 0) {
              await throwRuntimeRollbackFailure(err);
            }

            // 仅在全部回滚与目录同步均成功后，才删除临时 journal
            try {
              await fsOps.unlink(journalPath);
              await syncDir(journalDir);
            } catch (unlinkErr) {
              if (unlinkErr?.code !== "ENOENT") {
                console.error(
                  `[folder rename] rollback succeeded for tx=${txId} but failed to remove journal=${journalPath}:`,
                  unlinkErr,
                );
              }
            }
            await searchIndex.invalidate().catch(() => {});
            throw err;
          }
        },
      );
    });
  }

  /**
   * 校验单个持久化 journal 的 schema、路径归属前缀、唯一性与必需字段完整性：
   * - 阻断恶意 journal 指向事务目录之外的文件或目录；
   * - 拒绝重复/相互覆盖的 from/to 路径；
   * - 拒绝非法 txId 或路径穿越的 historySnapshotRelPath。
   */
  function validateFolderRenameJournal(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return "journal root is not a plain object";
    }
    const isLegacy = data.schemaVersion === LEGACY_JOURNAL_SCHEMA_VERSION;
    if (!isLegacy && data.schemaVersion !== JOURNAL_SCHEMA_VERSION) {
      return `unsupported schemaVersion=${String(data.schemaVersion)}`;
    }
    if (
      typeof data.txId !== "string" ||
      data.txId !== data.txId.trim() ||
      !/^[a-zA-Z0-9_-]{8,64}$/.test(data.txId)
    ) {
      return "invalid txId";
    }
    if (data.type !== "folder_rename") return `unsupported journal type=${String(data.type)}`;
    if (!VALID_JOURNAL_STATUSES.has(data.status)) return `invalid status=${String(data.status)}`;
    if (!isCanonicalJournalPath(data.fromDir) || !isCanonicalJournalPath(data.toDir)) {
      return "invalid fromDir/toDir";
    }
    if (data.fromDir === data.toDir || data.toDir.startsWith(`${data.fromDir}/`)) {
      return "invalid directory move relation";
    }
    if (!Array.isArray(data.entries) || data.entries.length === 0) return "missing or empty entries";

    const sourceSubDirs = data.sourceSubDirs === undefined && isLegacy ? [data.fromDir] : data.sourceSubDirs;
    if (!Array.isArray(data.createdTargetDirs) || !Array.isArray(sourceSubDirs)) {
      return "invalid directory sets";
    }
    if (
      !data.createdTargetDirs.every(isCanonicalJournalPath) ||
      !sourceSubDirs.every(
        (dir) =>
          isCanonicalJournalPath(dir) &&
          (dir === data.fromDir || dir.startsWith(`${data.fromDir}/`)),
      )
    ) {
      return "invalid createdTargetDirs/sourceSubDirs path";
    }

    const pathKey = (dir) => {
      const resolved = path.resolve(vaultDir, dir);
      return platform === "win32" ? resolved.normalize("NFKC").toLowerCase() : resolved;
    };
    const seenDirPaths = new Set();
    for (const dir of [...data.createdTargetDirs, ...sourceSubDirs]) {
      const key = pathKey(dir);
      if (seenDirPaths.has(key)) return `duplicate directory path: ${dir}`;
      seenDirPaths.add(key);
    }
    if (!sourceSubDirs.includes(data.fromDir)) return "sourceSubDirs must contain fromDir";

    if (!data.metaBackup || typeof data.metaBackup !== "object" || Array.isArray(data.metaBackup)) {
      return "missing metaBackup";
    }
    if (!data.metaTarget || typeof data.metaTarget !== "object" || Array.isArray(data.metaTarget)) {
      return "missing metaTarget";
    }

    const seenFrom = new Set();
    const seenTo = new Set();
    for (let i = 0; i < data.entries.length; i++) {
      const e = data.entries[i];
      if (!e || typeof e !== "object" || Array.isArray(e)) return `entry[${i}] is not an object`;
      if (!isCanonicalJournalPath(e.from) || !isCanonicalJournalPath(e.to)) {
        return `entry[${i}] has invalid from/to slug`;
      }
      if (!e.from.startsWith(`${data.fromDir}/`)) {
        return `entry[${i}].from outside fromDir`;
      }
      const expectedTo = `${data.toDir}${e.from.slice(data.fromDir.length)}`;
      if (e.to !== expectedTo) {
        return `entry[${i}].to does not match fromDir->toDir mapping`;
      }
      if (e.from === e.to || seenFrom.has(e.from) || seenTo.has(e.to)) {
        return `entry[${i}] has duplicate or self-overlapping path`;
      }
      seenFrom.add(e.from);
      seenTo.add(e.to);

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
    for (const toSlug of seenTo) {
      if (seenFrom.has(toSlug)) {
        return "entries from/to sets overlap";
      }
    }

    const allowedCreatedTargets = new Set(ancestorsAndSelf(data.toDir));
    for (const sourceDir of sourceSubDirs) {
      if (sourceDir !== data.fromDir) {
        allowedCreatedTargets.add(`${data.toDir}${sourceDir.slice(data.fromDir.length)}`);
      }
    }
    for (const toSlug of seenTo) {
      for (const ancestor of ancestorsOfSlug(toSlug)) {
        if (ancestor === data.toDir || ancestor.startsWith(`${data.toDir}/`)) {
          allowedCreatedTargets.add(ancestor);
        }
      }
    }
    for (const dir of data.createdTargetDirs) {
      if (!allowedCreatedTargets.has(dir)) return `createdTargetDirs outside transaction structure: ${dir}`;
    }

    if (!isLegacy) {
      if (
        !Array.isArray(data.directoryOwnership) ||
        typeof data.directoryOwnershipComplete !== "boolean" ||
        typeof data.legacyMarkerCleanupPending !== "boolean"
      ) {
        return "missing or invalid directoryOwnership metadata";
      }
      if (
        !data.directoryOwnershipComplete &&
        data.status !== "started" &&
        data.status !== "rollback_failed"
      ) {
        return "incomplete directoryOwnership after transaction start";
      }
      const recordsByRole = { createdTargetDir: new Set(), sourceDir: new Set() };
      const recordPathKeys = new Set();
      for (let i = 0; i < data.directoryOwnership.length; i++) {
        const record = data.directoryOwnership[i];
        if (!record || typeof record !== "object" || Array.isArray(record)) {
          return `directoryOwnership[${i}] is not an object`;
        }
        if (!isCanonicalJournalPath(record.path) || !(record.role in recordsByRole)) {
          return `directoryOwnership[${i}] has invalid path or role`;
        }
        const expectedSet = record.role === "createdTargetDir" ? data.createdTargetDirs : sourceSubDirs;
        if (!expectedSet.includes(record.path)) {
          return `directoryOwnership[${i}] path/role is outside its directory set`;
        }
        if (recordsByRole[record.role].has(record.path) || recordPathKeys.has(pathKey(record.path))) {
          return `directoryOwnership[${i}] has a duplicate path`;
        }
        recordsByRole[record.role].add(record.path);
        recordPathKeys.add(pathKey(record.path));
        if (record.state === "present") {
          if (
            typeof record.dev !== "string" ||
            typeof record.ino !== "string" ||
            !/^(0|[1-9][0-9]*)$/.test(record.dev) ||
            !/^(0|[1-9][0-9]*)$/.test(record.ino)
          ) {
            return `directoryOwnership[${i}] has invalid dev/ino`;
          }
        } else if (record.state === "missing") {
          if (record.dev !== null || record.ino !== null) {
            return `directoryOwnership[${i}] missing-state identity must be null`;
          }
        } else {
          return `directoryOwnership[${i}] has invalid state`;
        }
      }
      if (
        recordsByRole.sourceDir.size !== sourceSubDirs.length ||
        sourceSubDirs.some((dir) => !recordsByRole.sourceDir.has(dir))
      ) {
        return "directoryOwnership does not exactly cover sourceSubDirs";
      }
      if (
        data.directoryOwnershipComplete &&
        (recordsByRole.createdTargetDir.size !== data.createdTargetDirs.length ||
          data.createdTargetDirs.some((dir) => !recordsByRole.createdTargetDir.has(dir)))
      ) {
        return "directoryOwnership does not exactly cover createdTargetDirs";
      }
    }

    // metaBackup/metaTarget 只能覆盖本事务 entries 的 from/to 完整集合。
    // Journal 未经认证，不能让它借由额外键修改事务外文章。
    const allowedMetaKeys = new Set([...seenFrom, ...seenTo]);
    for (const [name, table] of [["metaBackup", data.metaBackup], ["metaTarget", data.metaTarget]]) {
      const keys = Object.keys(table);
      if (keys.some((key) => META_FORBIDDEN_KEYS.has(key) || !isCanonicalJournalPath(key))) {
        return `${name} contains an invalid or dangerous key`;
      }
      if (keys.length !== allowedMetaKeys.size || keys.some((key) => !allowedMetaKeys.has(key))) {
        return `${name} keys do not exactly match entries`;
      }
      for (const key of keys) {
        const valueErr = validateMetaValue(table[key]);
        if (valueErr) return `${name}[${key}] ${valueErr}`;
      }
    }
    for (const from of seenFrom) {
      if (data.metaTarget[from] !== null) return `metaTarget[${from}] must be null`;
      const to = data.entries.find((entry) => entry.from === from).to;
      if (!isPlainMetaEqual(data.metaTarget[to], data.metaBackup[from])) {
        return `metaTarget[${to}] does not match metaBackup[${from}]`;
      }
    }
    return null;
  }

  /**
   * 启动阶段自动扫描并恢复 `.journal/` 中全部遗留文件夹事务（在服务开始接收任何请求前执行）：
   * - P0-1：绝不吞掉 journalDir 初始化或 readdir 的 EACCES/EIO/ENOTDIR 错误（失败立即进入全局写隔离）；
   * - P0-2：对 source / target / history snapshot 统一使用 readFileStrict（仅 ENOENT 视为不存在，EIO/EACCES 立即隔离并保留现场）；
   * - P0-3：当 meta.json 加载异常或结构非法时绝不执行任何覆盖写入，保持全局隔离并保留全部 journal；
   * - P0-4：恢复中的文件写入、unlink、rmdir 与 meta 写入均严格同步目录后再删除 journal。
   */
  async function recoverPendingJournals() {
    if (journalDirInitErr) {
      markQuarantined({
        journalPath: journalDir,
        reason: `journal directory unavailable (${journalDirInitErr?.code || "ERR"}): ${journalDirInitErr?.message || journalDirInitErr}`,
      });
      return;
    }

    let rawFiles;
    try {
      rawFiles = await fsOps.readdir(journalDir);
    } catch (dirErr) {
      markQuarantined({
        journalPath: journalDir,
        reason: `failed to read journal directory (${dirErr?.code || "ERR"}): ${dirErr?.message || dirErr}`,
      });
      return;
    }

    const files = rawFiles.filter((f) => f.endsWith(".json")).sort();

    // Journal 只备份本次重命名的键。全库 meta 缺失时，即使这些键全为 null，
    // 也不能推断其他文档没有元数据；在处理第一份 Journal 前统一隔离。
    if (!metaState.ok || !metaState.existed) {
      if (!metaState.existed && files.length > 0) {
        markQuarantined({
          journalPath: journalDir,
          reason: "meta.json is missing while pending journals exist; a complete metadata backup is unavailable",
        });
      }
      for (const fileName of files) {
        markQuarantined({
          journalPath: path.join(journalDir, fileName),
          reason: `pending journal blocked because meta.json is ${metaState.existed ? `untrusted: ${metaState.error}` : "missing; a complete metadata backup is unavailable"}`,
        });
      }
      return;
    }

    for (const fileName of files) {
      const journalPath = path.join(journalDir, fileName);
      let rawText;
      let journal;
      try {
        const jRead = await readFileStrict(journalPath);
        if (!jRead.exists) continue;
        rawText = jRead.content;
        if (hasDuplicateJsonObjectKeys(rawText)) {
          throw new Error("duplicate JSON object key");
        }
        journal = JSON.parse(rawText);
      } catch (parseErr) {
        markQuarantined({
          journalPath,
          reason: `unreadable or unparseable journal JSON (${parseErr?.code || "PARSE"}): ${parseErr?.message || parseErr}`,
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
      // 多 journal 防互相覆盖：若任一涉及路径已被前序损坏/失败 journal 隔离，不得继续操作
      if (
        isPathQuarantined(journal.fromDir) ||
        isPathQuarantined(journal.toDir) ||
        allAffectedSlugs.some((s) => isPathQuarantined(s))
      ) {
        markQuarantined({
          journalPath,
          reason: "blocked by previously quarantined overlapping transaction",
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          slugs: allAffectedSlugs,
        });
        continue;
      }

      // 若 meta.json 缺失但事务备份期望存在非空元数据，不能凭空假定 meta 为空
      const backupHasNonNullMeta = Object.values(journal.metaBackup).some((v) => v !== null);
      if (!metaState.existed && backupHasNonNullMeta) {
        markQuarantined({
          journalPath,
          reason: "meta.json is missing while pending journal expects existing metadata entries",
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          slugs: allAffectedSlugs,
        });
        continue;
      }

      let sourceSubDirs =
        Array.isArray(journal.sourceSubDirs) && journal.sourceSubDirs.length > 0
          ? [...journal.sourceSubDirs].sort((a, b) => b.length - a.length)
          : [journal.fromDir];

      try {
        await assertRenameTransactionPathsSafe(journal, sourceSubDirs);
      } catch (pathErr) {
        markQuarantined({
          journalPath,
          reason: `unsafe transaction directory path (${pathErr?.code || "ERR"}): ${pathErr?.message || pathErr}`,
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          slugs: allAffectedSlugs,
        });
        continue;
      }

      // 阶段 1：严格全量探查磁盘真实状态（仅 ENOENT 视为不存在；EIO/EACCES 立即停止并隔离保留现场）
      const entryStates = [];
      let probeErr = null;
      for (const entry of journal.entries) {
        try {
          const srcRead = await readFileStrict(docPathOf(entry.from));
          const dstRead = await readFileStrict(docPathOf(entry.to));
          const snapFull = resolveHistorySnapshotPath(entry.historySnapshotRelPath);
          const snapRead = snapFull
            ? await readFileStrict(snapFull)
            : { exists: false, content: null };

          entryStates.push({
            entry,
            srcExists: srcRead.exists,
            srcMatches: srcRead.exists && fullSha256(srcRead.content) === entry.sourceSha256,
            dstExists: dstRead.exists,
            dstMatches: dstRead.exists && fullSha256(dstRead.content) === entry.targetSha256,
            snapRaw: snapRead.content,
            snapMatches: snapRead.exists && fullSha256(snapRead.content) === entry.sourceSha256,
          });
        } catch (ioErr) {
          probeErr = ioErr;
          break;
        }
      }

      if (probeErr) {
        markQuarantined({
          journalPath,
          reason: `failed to probe transaction files (${probeErr?.code || "ERR"}): ${probeErr?.message || probeErr}`,
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          slugs: allAffectedSlugs,
        });
        continue;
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

      try {
        if (journal.schemaVersion === LEGACY_JOURNAL_SCHEMA_VERSION) {
          journal = await migrateLegacyRenameJournal(journal, journalPath, sourceSubDirs, direction);
          sourceSubDirs = [...journal.sourceSubDirs].sort((a, b) => b.length - a.length);
        }
        await verifyJournalDirectoryOwnership(journal, direction);
      } catch (ownershipErr) {
        markQuarantined({
          journalPath,
          reason: `directory ownership verification failed (${ownershipErr?.code || "ERR"}): ${ownershipErr?.message || ownershipErr}`,
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          slugs: allAffectedSlugs,
        });
        continue;
      }

      if (direction === "commit_cleanup") {
        try {
          if (journal.status !== "committed") {
            const committedObj = { ...journal, status: "committed", updatedAt: nowFn() };
            await writeAtomicBound(journalPath, JSON.stringify(committedObj, null, 2), {
              durable: true,
            });
            journal = committedObj;
          }
          await cleanupLegacyRenameOwnerMarkers(journal);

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
              await writeAtomicBound(metaFile, JSON.stringify(meta, null, 2), { durable: true });
            }
          });

          // 仅删除 SHA-256 确认属于本事务的残留源文件并同步目录
          const syncedSrcUnlinkDirs = new Set();
          for (const st of entryStates) {
            if (st.srcExists && st.srcMatches) {
              const srcFull = docPathOf(st.entry.from);
              await fsOps.unlink(srcFull);
              const parentDir = path.dirname(srcFull);
              if (!syncedSrcUnlinkDirs.has(parentDir)) {
                await syncDir(parentDir);
                syncedSrcUnlinkDirs.add(parentDir);
              }
            }
            recordTombstone(st.entry.from, st.entry.docId);
            clearTombstone(st.entry.to);
          }

          // 外部证据随 journal 保留；仅删除身份一致的空源目录
          for (let i = 0; i < sourceSubDirs.length; i++) {
            const record = renameDirectoryRecord(journal, sourceSubDirs[i], "sourceDir");
            await removeOwnedRenameDir(record, journal.txId, { index: i });
          }

          await invokeHook("recoveryCommitBeforeJournalUnlink", {
            txId: journal.txId,
            fromDir: journal.fromDir,
            toDir: journal.toDir,
            journalPath,
          });
          await fsOps.unlink(journalPath);
          await syncDir(journalDir);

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
        await cleanupLegacyRenameOwnerMarkers(journal);

        // 1. 逆序恢复缺失的源文档（来自 SHA-256 验证通过的持久化 .history 快照，带文件与目录 fsync）
        for (let i = entryStates.length - 1; i >= 0; i--) {
          const st = entryStates[i];
          if (!st.srcExists) {
            await writeAtomicBound(docPathOf(st.entry.from), st.snapRaw, { durable: true });
          }
        }
        await invokeHook("recoveryRollbackAfterSourceRestore", {
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
        });

        // 2. 仅删除 SHA-256 严格匹配 targetSha256 的本事务目标文件并同步目标目录，绝不误删不相关用户文件
        const syncedDstUnlinkDirs = new Set();
        for (let i = entryStates.length - 1; i >= 0; i--) {
          const st = entryStates[i];
          if (st.dstExists && st.dstMatches) {
            const dstFull = docPathOf(st.entry.to);
            await fsOps.unlink(dstFull);
            const parentDir = path.dirname(dstFull);
            if (!syncedDstUnlinkDirs.has(parentDir)) {
              await syncDir(parentDir);
              syncedDstUnlinkDirs.add(parentDir);
            }
          }
          clearTombstone(st.entry.from);
        }
        await invokeHook("recoveryRollbackAfterTargetCleanup", {
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
        });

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
            await writeAtomicBound(metaFile, JSON.stringify(meta, null, 2), { durable: true });
          }
        });
        await invokeHook("recoveryRollbackAfterMetaRestore", {
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
        });

        // 4. source 永不删除；已知 foreign target 文件所在目录保留，其他目录必须为空且身份一致
        const foreignTargetSlugs = entryStates
          .filter((st) => st.dstExists && !st.dstMatches)
          .map((st) => st.entry.to);
        const sortedCreated = journal.directoryOwnership
          .filter((record) => record.role === "createdTargetDir")
          .sort((a, b) => b.path.length - a.path.length);
        for (let i = 0; i < sortedCreated.length; i++) {
          const record = sortedCreated[i];
          if (foreignTargetSlugs.some((slug) => slug.startsWith(`${record.path}/`))) continue;
          await removeOwnedRenameDir(record, journal.txId, { index: i });
        }
        await invokeHook("recoveryRollbackAfterDirCleanup", {
          txId: journal.txId,
          fromDir: journal.fromDir,
          toDir: journal.toDir,
          journalPath,
        });

        // 5. 所有持久化变更均落盘同步完成后，才删除 journal 并同步 journalDir
        await fsOps.unlink(journalPath);
        await syncDir(journalDir);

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
    if (recoveryReport.recovered.length > 0) {
      await searchIndex.invalidate().catch(() => {});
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
    const dirCheck = validateSlug(dirPath, { kind: "folder" });
    if (!dirCheck.valid) {
      const isTooLong =
        dirCheck.code === "component_too_long" ||
        dirCheck.code === "filename_too_long" ||
        dirCheck.code === "path_too_long";
      return {
        status: 400,
        payload: {
          error: isTooLong ? "filename_too_long" : "bad folder",
          message: dirCheck.message || "目录路径不合法",
        },
      };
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
        await searchIndex.removeMany(slugs);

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

  const searchIndex = createSearchIndex({
    rootDir,
    metaFile,
    walkSlugs: () => walkSlugs(),
    readDoc: (s) => readDoc(s),
    getMetaEntry: (s) => meta[s],
    writeAtomic: writeAtomicBound,
  });

  /**
   * 全库全文搜索（复用 shared/vault-search.ts：T1 字形折叠 + Ruby 三形 + `#标签 关键字`）：
   * - 优先走服务端增量索引（有界内存 + 多进程 generation 戳同步）；
   * - 索引异常或损坏时自动回退安全全量扫描并重建索引。
   */
  async function searchNotes(rawQuery, maxFiles = 50) {
    return searchIndex.search(rawQuery, maxFiles);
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
      let metadataTitle = "";
      let body = "";
      let updated = 0;
      try {
        const d = await readDoc(slug);
        title = d.title || slug;
        metadataTitle = d.title || "";
        body = d.body || "";
        updated = d.updated || 0;
      } catch {
        // fallback to file mtime
      }
      const { displayTitle } = resolveArticleTitle({ slug, metadataTitle, body });
      if (!updated) {
        const st = await stat(docPathOf(slug)).catch(() => null);
        updated = st ? st.mtimeMs : 0;
      }
      const entry = meta[slug];
      const isProt = isProtectedFn ? Boolean(isProtectedFn(slug)) : false;
      const isEncrypted = Boolean(entry?.encrypted && entry?.encryption?.keyHash);
      const maskedTitle = isEncrypted && typeof entry?.publicTitle === "string" && entry.publicTitle.trim()
        ? entry.publicTitle.trim()
        : "";
      list.push({
        slug,
        title: maskedTitle || title,
        displayTitle: maskedTitle || displayTitle,
        updated,
        published: !!entry?.published,
        pinned: !!entry?.pinned,
        pinnedAt: entry?.pinnedAt || 0,
        protected: isProt,
        encrypted: isEncrypted,
        canEdit: canEditFn ? Boolean(canEditFn(slug, entry)) : !isProt,
        isMine: isMineFn ? Boolean(isMineFn(slug, entry)) : false,
      });
    }
    // 置顶文档优先；同为置顶时按最近置顶时间，其次按更新时间。
    list.sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (b.pinnedAt || 0) - (a.pinnedAt || 0) ||
        b.updated - a.updated,
    );
    return list;
  }

  async function saveImageAsset(buffer, contentType, originalFilename) {
    if (globalQuarantine) assertNotQuarantined();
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

  async function savePaperAsset(stream, contentType, originalFilename, maxBytes) {
    if (globalQuarantine) assertNotQuarantined();
    const mime = String(contentType || "").split(";")[0].trim().toLowerCase();
    if (mime !== "application/pdf") return { error: "unsupported_pdf_type" };
    if (path.extname(String(originalFilename || "")).toLowerCase() !== ".pdf") {
      return { error: "unsupported_pdf_type" };
    }

    const incomingDir = path.join(assetsDir, "papers", ".incoming");
    await fsOps.mkdir(incomingDir, { recursive: true });
    const tempPath = path.join(incomingDir, `${crypto.randomUUID()}.tmp`);
    const hash = crypto.createHash("sha256");
    let handle = null;
    let size = 0;
    let signature = "";
    let completed = false;
    try {
      handle = await fsOps.open(tempPath, "w");
      for await (const chunk of stream) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (!buffer.length) continue;
        size += buffer.length;
        if (size > maxBytes) {
          const err = new Error("PDF exceeds configured size limit");
          err.code = "PDF_TOO_LARGE";
          throw err;
        }
        if (signature.length < 5) signature += buffer.toString("latin1", 0, 5 - signature.length);
        hash.update(buffer);
        await handle.writeFile(buffer);
      }
      if (size === 0) return { error: "empty file" };
      if (signature !== "%PDF-") return { error: "invalid_pdf_signature" };
      await handle.sync();
      await handle.close();
      handle = null;

      const sha256 = hash.digest("hex");
      const paperId = crypto.randomUUID();
      const targetDir = path.join(assetsDir, "papers", paperId);
      const filename = `${sha256}.pdf`;
      await fsOps.mkdir(targetDir, { recursive: true });
      await fsOps.rename(tempPath, path.join(targetDir, filename));
      completed = true;
      await syncDir(targetDir);
      return {
        filename,
        paperId,
        sha256,
        size,
        url: `/assets/papers/${paperId}/${filename}`,
      };
    } finally {
      if (handle) await handle.close().catch(() => {});
      if (!completed) await fsOps.unlink(tempPath).catch(() => {});
    }
  }

  async function statPaperAsset(rawName) {
    const name = String(rawName || "");
    if (
      !/^papers\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{64}\.pdf$/.test(name)
    ) {
      return null;
    }
    const fullPath = path.resolve(assetsDir, name);
    const root = path.resolve(assetsDir);
    if (!fullPath.startsWith(root + path.sep)) return null;
    try {
      const info = await fsOps.stat(fullPath);
      if (!info.isFile() || !Number.isSafeInteger(info.size)) return null;
      return { fullPath, size: info.size };
    } catch (err) {
      if (err?.code === "ENOENT") return null;
      throw err;
    }
  }

  const ASSET_URL_RE = /\/assets\/(?:papers\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{64}\.pdf|[^\s"'<>()\\]+)/gi;
  const PAPER_ASSET_PATH_RE = /^papers\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{64}\.pdf$/;

  async function collectAssetUsageMap() {
    const usage = new Map();
    const allNotes = await listNotes();
    for (const note of allNotes) {
      const slug = note.slug;
      let body = "";
      try {
        const doc = await readDoc(slug);
        body = doc?.body || "";
      } catch {
        continue;
      }
      if (!body.includes("/assets/")) continue;
      ASSET_URL_RE.lastIndex = 0;
      let match;
      while ((match = ASSET_URL_RE.exec(body)) !== null) {
        const rawUrl = match[0].replace(/[.,;:!?]+$/, "");
        let decoded = rawUrl;
        try {
          decoded = decodeURIComponent(rawUrl);
        } catch {
          // keep raw
        }
        let set = usage.get(decoded);
        if (!set) {
          set = new Set();
          usage.set(decoded, set);
        }
        set.add(slug);
      }
    }
    return usage;
  }

  async function listAssets() {
    const usage = await collectAssetUsageMap();
    const items = [];
    let rootEntries = [];
    try {
      rootEntries = await fsOps.readdir(assetsDir, { withFileTypes: true });
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }

    for (const entry of rootEntries) {
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      const ext = path.extname(entry.name).slice(1).toLowerCase();
      if (!EXT_TO_MIME[ext]) continue;
      const fullPath = path.join(assetsDir, entry.name);
      try {
        const info = await fsOps.stat(fullPath);
        if (!info.isFile()) continue;
        const url = `/assets/${entry.name}`;
        items.push({
          name: entry.name,
          filename: entry.name,
          kind: "image",
          url,
          size: info.size,
          updated: Math.round(info.mtimeMs),
          usedBy: Array.from(usage.get(url) || []).sort(),
        });
      } catch {
        continue;
      }
    }

    const papersRoot = path.join(assetsDir, "papers");
    let paperDirs = [];
    try {
      paperDirs = await fsOps.readdir(papersRoot, { withFileTypes: true });
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
    for (const dir of paperDirs) {
      if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
      const subDir = path.join(papersRoot, dir.name);
      let files = [];
      try {
        files = await fsOps.readdir(subDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith(".pdf")) continue;
        const relName = `papers/${dir.name}/${file.name}`;
        if (!PAPER_ASSET_PATH_RE.test(relName)) continue;
        try {
          const info = await fsOps.stat(path.join(subDir, file.name));
          if (!info.isFile()) continue;
          const url = `/assets/${relName}`;
          items.push({
            name: relName,
            filename: file.name,
            kind: "paper",
            url,
            size: info.size,
            updated: Math.round(info.mtimeMs),
            usedBy: Array.from(usage.get(url) || []).sort(),
          });
        } catch {
          continue;
        }
      }
    }

    items.sort((a, b) => b.updated - a.updated || a.name.localeCompare(b.name));
    return items;
  }

  async function deleteAsset(rawName, { force = false } = {}) {
    if (globalQuarantine) assertNotQuarantined();
    const name = String(rawName || "").replace(/^\/+/, "");
    if (!name || name.includes("..") || name.includes("\\")) {
      return { error: "invalid_asset_name" };
    }
    const isPaper = PAPER_ASSET_PATH_RE.test(name);
    const isRootImage = !name.includes("/") && !name.startsWith(".") && Boolean(EXT_TO_MIME[path.extname(name).slice(1).toLowerCase()]);
    if (!isPaper && !isRootImage) {
      return { error: "invalid_asset_name" };
    }

    const root = path.resolve(assetsDir);
    const fullPath = path.resolve(assetsDir, name);
    if (!fullPath.startsWith(root + path.sep)) {
      return { error: "invalid_asset_name" };
    }

    try {
      const info = await fsOps.stat(fullPath);
      if (!info.isFile()) return { error: "not_found" };
    } catch (err) {
      if (err?.code === "ENOENT") return { error: "not_found" };
      throw err;
    }

    const url = `/assets/${name}`;
    if (!force) {
      const usage = await collectAssetUsageMap();
      const usedBy = Array.from(usage.get(url) || []).sort();
      if (usedBy.length > 0) {
        return { error: "asset_in_use", usedBy };
      }
    }

    await fsOps.unlink(fullPath);
    if (isPaper) {
      const parentDir = path.dirname(fullPath);
      try {
        const rest = await fsOps.readdir(parentDir);
        if (rest.length === 0) await fsOps.rmdir(parentDir);
      } catch {
        // ignore cleanup failure
      }
    }
    return { ok: true, deleted: name };
  }

  // 在对外提供任何读写服务前完成全部遗留事务日志的启动恢复
  await recoverPendingJournals();

  return {
    vaultDir,
    historyDir,
    journalDir,
    staticDir,
    assetsDir,
    pdfMaxBytes,
    getMeta: () => meta,
    getMetaEntry: (slug) => meta[slug],
    setMetaEntry: async (slug, patch) => {
      assertNotQuarantined({ slugs: [slug] });
      await withMetaLock(async () => {
        meta[slug] = { ...(meta[slug] || {}), ...patch };
        await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
      });
      await searchIndex.updateMeta(slug, meta[slug]);
    },
    deleteMetaEntry: async (slug) => {
      assertNotQuarantined({ slugs: [slug] });
      await withMetaLock(async () => {
        delete meta[slug];
        await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
      });
      await searchIndex.updateMeta(slug, undefined);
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
    getThemes,
    saveThemes,
    getSiteConfig,
    saveSiteConfig,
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
    rebuildSearchIndex: () => searchIndex.rebuild(),
    getSearchIndexStats: () => searchIndex.getStats(),
    invalidateSearchIndex: () => searchIndex.invalidate(),
    _corruptSearchIndexForTest: () => searchIndex.simulateCorruptionForTest(),
    listNotes,
    saveImageAsset,
    readImageAsset,
    savePaperAsset,
    statPaperAsset,
    listAssets,
    deleteAsset,
    writeAtomic: writeAtomicBound,
    syncDir,
    readFileStrict,
  };
}
