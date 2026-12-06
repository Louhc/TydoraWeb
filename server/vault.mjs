/**
 * Vault 磁盘存储模块（`.tydora` v1 读写、原子落盘、meta 管理、静态图片资产存取）。
 */
import crypto from "node:crypto";
import path from "node:path";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import {
  TYDORA_EXT,
  createTydoraDocument,
  isValidSlug,
  parseTydoraDocument,
  serializeTydoraDocument,
} from "./dist/shared.mjs";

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

export async function createVaultStore({ rootDir, staticDir, assetsDir }) {
  const vaultDir = path.join(rootDir, "vault");
  const metaFile = path.join(rootDir, "meta.json");

  await mkdir(vaultDir, { recursive: true });
  await mkdir(staticDir, { recursive: true });
  await mkdir(assetsDir, { recursive: true });

  let meta = {};
  try {
    const loaded = JSON.parse(await readFile(metaFile, "utf8"));
    if (loaded && typeof loaded === "object") meta = loaded;
  } catch {
    meta = {};
  }

  async function saveMeta() {
    await writeAtomic(metaFile, JSON.stringify(meta, null, 2));
  }

  function docPathOf(slug) {
    return path.join(vaultDir, slug + TYDORA_EXT);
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

  async function writeDoc(slug, { title, body, created, updated }) {
    if (!isValidSlug(slug)) throw new Error("bad slug");
    let resolvedCreated = created;
    if (!resolvedCreated) {
      try {
        const existing = await readDoc(slug);
        if (existing.created) resolvedCreated = existing.created;
      } catch {
        // new file
      }
    }
    const doc = createTydoraDocument({
      title: String(title || slug),
      body: String(body ?? ""),
      created: resolvedCreated,
      updated: updated ?? Date.now(),
    });
    await writeAtomic(docPathOf(slug), serializeTydoraDocument(doc));
    return doc;
  }

  async function removeDoc(slug) {
    if (!isValidSlug(slug)) throw new Error("bad slug");
    await unlink(docPathOf(slug)).catch(() => {});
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
    readDoc,
    docExists,
    writeDoc,
    removeDoc,
    listNotes,
    saveImageAsset,
    readImageAsset,
    writeAtomic,
  };
}
