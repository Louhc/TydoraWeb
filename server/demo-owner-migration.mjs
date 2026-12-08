/**
 * Demo 访客旧 owner 元数据盘点、安全迁移、备份恢复与管理员导出工具：
 * - 绝不把 owner 为空的历史文档自动归属给任意访客；
 * - 绝不信任客户端提交的旧 localStorage guestId 认领草稿；
 * - 历史无主文档统一安全归属至管理员（`__admin__`），旧格式访客 owner 归一化为只读哨兵 `legacy:<hash16>`；
 * - 迁移前整份原子备份原 meta.json / protected.json，支持幂等重跑、失败自动回滚与手工恢复备份；
 * - 提供管理员导出接口，便于对无法安全自动恢复的历史草稿进行人工核验与恢复。
 */
import crypto from "node:crypto";
import path from "node:path";
import { copyFile, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { ADMIN_OWNER, LEGACY_OWNER_PREFIX } from "./auth.mjs";
import { TYDORA_EXT, parseTydoraDocument } from "./dist/shared.mjs";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DEFAULT_FS = Object.freeze({
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
});

export function isSignedGuestUuid(owner) {
  return typeof owner === "string" && UUID_V4_RE.test(owner.trim());
}

export function normalizeLegacyOwner(legacyOwner) {
  const hash = crypto
    .createHash("sha256")
    .update(`tydora-legacy-demo-owner:${String(legacyOwner).trim()}`)
    .digest("hex")
    .slice(0, 16);
  return `${LEGACY_OWNER_PREFIX}${hash}`;
}

async function walkDocSlugs(fsOps, dir, base = "", out = []) {
  const entries = await fsOps.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) {
      await walkDocSlugs(fsOps, path.join(dir, e.name), rel, out);
    } else if (e.name.endsWith(TYDORA_EXT)) {
      out.push(rel.slice(0, -TYDORA_EXT.length));
    }
  }
  if (!base) {
    out.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }
  return out;
}

async function readOptionalUtf8(fsOps, filePath) {
  try {
    return { exists: true, content: await fsOps.readFile(filePath, "utf8") };
  } catch (err) {
    if (err?.code === "ENOENT") return { exists: false, content: null };
    throw err;
  }
}

async function writeAtomic(fsOps, targetPath, content) {
  const dir = path.dirname(targetPath);
  await fsOps.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.tydora-mig-${crypto.randomBytes(6).toString("hex")}.tmp`);
  await fsOps.writeFile(tmp, content, "utf8");
  await fsOps.rename(tmp, targetPath);
}

function classifyMeta(slugs, meta, protectedSet) {
  const docSet = new Set(slugs);
  const signedGuestOwned = [];
  const legacyFormatOwners = [];
  const migratedAdminOwned = [];
  const migratedLegacyOwned = [];
  const unownedNonProtected = [];
  const protectedDocs = [];
  const ownerGroups = new Map();

  for (const slug of slugs) {
    const isProt = protectedSet.has(slug);
    if (isProt) protectedDocs.push(slug);
    const owner = String(meta[slug]?.owner || "").trim();

    if (owner) {
      const grp = ownerGroups.get(owner) || [];
      grp.push(slug);
      ownerGroups.set(owner, grp);
    }

    if (!owner) {
      if (!isProt) unownedNonProtected.push(slug);
    } else if (owner === ADMIN_OWNER) {
      migratedAdminOwned.push(slug);
    } else if (owner.startsWith(LEGACY_OWNER_PREFIX)) {
      migratedLegacyOwned.push(slug);
    } else if (isSignedGuestUuid(owner)) {
      signedGuestOwned.push(slug);
    } else {
      legacyFormatOwners.push({ slug, owner });
    }
  }

  const sharedOwners = {};
  for (const [owner, list] of ownerGroups.entries()) {
    if (list.length > 1) {
      sharedOwners[owner] = list;
    }
  }

  const orphanMetaSlugs = Object.keys(meta)
    .filter((k) => !docSet.has(k))
    .sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));

  return {
    totalDocs: slugs.length,
    protectedDocs,
    signedGuestOwned,
    legacyFormatOwners: legacyFormatOwners.map((x) => x.slug),
    migratedAdminOwned,
    migratedLegacyOwned,
    unownedNonProtected,
    sharedOwners,
    orphanMetaSlugs,
  };
}

/**
 * 盘点 Demo Vault 文档归属分布（只读）。
 */
export async function auditDemoOwnership({ rootDir, fsOps: customFs = null }) {
  const fsOps = customFs ? { ...DEFAULT_FS, ...customFs } : DEFAULT_FS;
  const vaultDir = path.join(rootDir, "vault");
  const metaFile = path.join(rootDir, "meta.json");
  const protectedFile = path.join(rootDir, "protected.json");

  const slugs = await walkDocSlugs(fsOps, vaultDir);
  const metaRaw = await readOptionalUtf8(fsOps, metaFile);
  const protRaw = await readOptionalUtf8(fsOps, protectedFile);

  const meta = metaRaw.exists ? JSON.parse(metaRaw.content) : {};
  const protList = protRaw.exists ? JSON.parse(protRaw.content) : [];
  const protectedSet = new Set(Array.isArray(protList) ? protList.map(String).filter(Boolean) : []);

  return classifyMeta(slugs, meta, protectedSet);
}

/**
 * 安全迁移 Demo 旧 owner 元数据：
 * - `dryRun: true`（默认）：只输出对比变更计划，不写入磁盘；
 * - `dryRun: false`：先原子备份原 meta.json / protected.json，再执行迁移；中途失败自动回滚备份。
 */
export async function migrateDemoOwners({
  rootDir,
  dryRun = true,
  protectUnowned = false,
  fsOps: customFs = null,
} = {}) {
  const fsOps = customFs ? { ...DEFAULT_FS, ...customFs } : DEFAULT_FS;
  const vaultDir = path.join(rootDir, "vault");
  const metaFile = path.join(rootDir, "meta.json");
  const protectedFile = path.join(rootDir, "protected.json");
  const migrationsDir = path.join(rootDir, ".migrations");

  const slugs = await walkDocSlugs(fsOps, vaultDir);
  const metaRaw = await readOptionalUtf8(fsOps, metaFile);
  const protRaw = await readOptionalUtf8(fsOps, protectedFile);

  const originalMeta = metaRaw.exists ? JSON.parse(metaRaw.content) : {};
  const originalProtList = protRaw.exists ? JSON.parse(protRaw.content) : [];
  const protectedSet = new Set(
    Array.isArray(originalProtList) ? originalProtList.map(String).filter(Boolean) : [],
  );

  const auditBefore = classifyMeta(slugs, originalMeta, protectedSet);

  const nextMeta = {};
  for (const [k, v] of Object.entries(originalMeta)) {
    nextMeta[k] = v && typeof v === "object" ? { ...v } : v;
  }
  const nextProtectedSet = new Set(protectedSet);
  const changes = [];

  for (const slug of slugs) {
    const isProt = protectedSet.has(slug);
    const prevEntry = nextMeta[slug] && typeof nextMeta[slug] === "object" ? nextMeta[slug] : {};
    const prevOwner = String(prevEntry.owner || "").trim();

    if (isProt) {
      // 已在 protected.json 的内置示例或受保护文章：确保 owner 不留空或旧格式，统一标为管理员所有
      if (!prevOwner || (!isSignedGuestUuid(prevOwner) && prevOwner !== ADMIN_OWNER && !prevOwner.startsWith(LEGACY_OWNER_PREFIX))) {
        nextMeta[slug] = { ...prevEntry, owner: ADMIN_OWNER };
        changes.push({
          slug,
          action: "normalize_protected_owner",
          fromOwner: prevOwner,
          toOwner: ADMIN_OWNER,
          addedProtected: false,
        });
      }
      continue;
    }

    if (!prevOwner) {
      // 历史无主文档：默认归管理员所有（绝不开放给任意访客）
      nextMeta[slug] = { ...prevEntry, owner: ADMIN_OWNER };
      let addedProtected = false;
      if (protectUnowned && !nextProtectedSet.has(slug)) {
        nextProtectedSet.add(slug);
        addedProtected = true;
      }
      changes.push({
        slug,
        action: "claim_unowned_to_admin",
        fromOwner: "",
        toOwner: ADMIN_OWNER,
        addedProtected,
      });
      continue;
    }

    if (prevOwner === ADMIN_OWNER || prevOwner.startsWith(LEGACY_OWNER_PREFIX) || isSignedGuestUuid(prevOwner)) {
      // 已经是新签名 UUID 或已迁移状态，保持不变（幂等）
      continue;
    }

    // 旧版客户端 localStorage 访客 ID：哈希归一化为只读 legacy:<hash16>
    const migratedOwner = normalizeLegacyOwner(prevOwner);
    nextMeta[slug] = { ...prevEntry, owner: migratedOwner };
    changes.push({
      slug,
      action: "migrate_legacy_guest_owner",
      fromOwnerKind: "legacy_plaintext",
      toOwner: migratedOwner,
      addedProtected: false,
    });
  }

  const auditAfter = classifyMeta(slugs, nextMeta, nextProtectedSet);

  if (dryRun || changes.length === 0) {
    return {
      applied: false,
      dryRun: Boolean(dryRun),
      backupPath: null,
      totalDocs: slugs.length,
      changedCount: changes.length,
      changes,
      auditBefore,
      auditAfter,
    };
  }

  // 1. 写入完整备份（包含原始字节内容与存在标记）
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").replace("Z", "");
  const backupPath = path.join(
    migrationsDir,
    `demo-owner-backup-${stamp}-${crypto.randomBytes(3).toString("hex")}.json`,
  );
  const backupPayload = {
    version: 1,
    createdAt: new Date().toISOString(),
    rootDir,
    meta: metaRaw,
    protected: protRaw,
  };
  await writeAtomic(fsOps, backupPath, JSON.stringify(backupPayload, null, 2) + "\n");

  // 2. 落盘变更；任意写入异常自动从备份恢复原状
  const protectedChanged = nextProtectedSet.size !== protectedSet.size;
  try {
    await writeAtomic(fsOps, metaFile, JSON.stringify(nextMeta, null, 2) + "\n");
    if (protectedChanged) {
      const sortedProt = Array.from(nextProtectedSet).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
      await writeAtomic(fsOps, protectedFile, JSON.stringify(sortedProt, null, 2) + "\n");
    }
  } catch (err) {
    await restoreDemoOwnerBackup({ rootDir, backupPath, fsOps }).catch(() => {});
    err.backupPath = backupPath;
    throw err;
  }

  return {
    applied: true,
    dryRun: false,
    backupPath,
    totalDocs: slugs.length,
    changedCount: changes.length,
    changes,
    auditBefore,
    auditAfter,
  };
}

/**
 * 从迁移备份完整恢复原始 meta.json 与 protected.json。
 */
export async function restoreDemoOwnerBackup({ rootDir, backupPath, fsOps: customFs = null }) {
  const fsOps = customFs ? { ...DEFAULT_FS, ...customFs } : DEFAULT_FS;
  const metaFile = path.join(rootDir, "meta.json");
  const protectedFile = path.join(rootDir, "protected.json");

  const raw = JSON.parse(await fsOps.readFile(backupPath, "utf8"));
  if (!raw || typeof raw !== "object" || raw.version !== 1) {
    throw new Error("invalid demo owner migration backup file");
  }

  if (raw.meta?.exists) {
    await writeAtomic(fsOps, metaFile, raw.meta.content);
  } else {
    await fsOps.unlink(metaFile).catch((e) => {
      if (e?.code !== "ENOENT") throw e;
    });
  }

  if (raw.protected?.exists) {
    await writeAtomic(fsOps, protectedFile, raw.protected.content);
  } else {
    await fsOps.unlink(protectedFile).catch((e) => {
      if (e?.code !== "ENOENT") throw e;
    });
  }

  return { restored: true, backupPath };
}

/**
 * 管理员导出无法自动恢复所有权的旧版/无主 Demo 草稿（便于人工核验与恢复）。
 */
export async function exportLegacyDemoDrafts({ rootDir, outDir, fsOps: customFs = null }) {
  const fsOps = customFs ? { ...DEFAULT_FS, ...customFs } : DEFAULT_FS;
  const vaultDir = path.join(rootDir, "vault");
  const metaFile = path.join(rootDir, "meta.json");
  const protectedFile = path.join(rootDir, "protected.json");

  const slugs = await walkDocSlugs(fsOps, vaultDir);
  const metaRaw = await readOptionalUtf8(fsOps, metaFile);
  const protRaw = await readOptionalUtf8(fsOps, protectedFile);
  const meta = metaRaw.exists ? JSON.parse(metaRaw.content) : {};
  const protList = protRaw.exists ? JSON.parse(protRaw.content) : [];
  const protectedSet = new Set(Array.isArray(protList) ? protList.map(String).filter(Boolean) : []);

  await fsOps.mkdir(outDir, { recursive: true });
  const exported = [];

  for (const slug of slugs) {
    const owner = String(meta[slug]?.owner || "").trim();
    const isLegacyOrAdminUnowned =
      !protectedSet.has(slug) &&
      (!owner || owner === ADMIN_OWNER || owner.startsWith(LEGACY_OWNER_PREFIX) || !isSignedGuestUuid(owner));
    if (!isLegacyOrAdminUnowned) continue;

    const srcFile = path.join(vaultDir, `${slug}${TYDORA_EXT}`);
    const dstFile = path.join(outDir, "docs", `${slug}${TYDORA_EXT}`);
    await fsOps.mkdir(path.dirname(dstFile), { recursive: true });
    await fsOps.copyFile(srcFile, dstFile);

    let title = slug;
    let updated = 0;
    try {
      const doc = parseTydoraDocument(await fsOps.readFile(srcFile, "utf8"));
      title = doc.title || slug;
      updated = doc.updated || 0;
    } catch {
      // ignore parse issue
    }

    exported.push({
      slug,
      title,
      updated,
      ownerState: !owner
        ? "unowned"
        : owner === ADMIN_OWNER
          ? "admin_owned"
          : owner.startsWith(LEGACY_OWNER_PREFIX)
            ? "legacy_migrated"
            : "legacy_unmigrated",
      published: Boolean(meta[slug]?.published),
      relativeFile: `docs/${slug}${TYDORA_EXT}`,
    });
  }

  const manifestPath = path.join(outDir, "manifest.json");
  await writeAtomic(
    fsOps,
    manifestPath,
    JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        count: exported.length,
        items: exported,
      },
      null,
      2,
    ) + "\n",
  );

  return { count: exported.length, manifestPath, items: exported };
}
