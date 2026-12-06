/**
 * 文件夹管理 API 路由（列表、新建、重命名/移动、递归删除，带多 slug 排序锁防并发竞态）。
 */
import { isValidSlug } from "../dist/shared.mjs";
import { readUtf8Body } from "../http-utils.mjs";

export async function handleFolderRoutes(ctx) {
  const { req, seg, vault, auth, ssg, guestId, reply, ensureFreshClient, enforceDemoRate } = ctx;

  // 文件夹列表 GET /api/folders
  if (req.method === "GET" && seg[0] === "folders" && seg.length === 1) {
    const folders = await vault.listFolders();
    reply(200, folders);
    return true;
  }

  // 创建文件夹 POST /api/folders
  if (req.method === "POST" && seg[0] === "folders" && seg.length === 1) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const dir = String(body.dir || "").trim();
    if (!isValidSlug(dir)) {
      reply(400, { error: "bad folder", message: "目录路径不合法" });
      return true;
    }
    if (await vault.docExists(dir)) {
      reply(409, { error: "already_exists", message: `存在同名文章，无法创建文件夹：${dir}` });
      return true;
    }
    const created = await vault.createFolder(dir);
    reply(200, { ok: true, dir: created.dir, existed: created.existed });
    return true;
  }

  // 重命名/移动文件夹 POST /api/folders/rename
  if (req.method === "POST" && seg[0] === "folders" && seg[1] === "rename" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const from = String(body.from || "").trim();
    const to = String(body.to || "").trim();
    if (!isValidSlug(from) || !isValidSlug(to)) {
      reply(400, { error: "bad folder", message: "目录路径不合法" });
      return true;
    }
    if (from === to) {
      reply(200, { ok: true, moved: [] });
      return true;
    }
    if (to.startsWith(`${from}/`)) {
      reply(400, { error: "invalid_move", message: "不能将文件夹移动到自身子目录下" });
      return true;
    }

    const slugs = await vault.listSlugsByPrefix(from);
    if (slugs.length === 0) {
      if (!(await vault.folderExists(from))) {
        reply(404, { error: "not found", message: "原文件夹不存在" });
        return true;
      }
      if (await vault.folderExists(to)) {
        reply(409, { error: "already_exists", message: `目标位置已存在同名文件夹：${to}` });
        return true;
      }
      await vault.renameEmptyFolder(from, to);
      reply(200, { ok: true, moved: [] });
      return true;
    }

    const allTargetSlugs = slugs.map((oldSlug) => `${to}${oldSlug.slice(from.length)}`);
    const result = await vault.withMultiSlugLock([...slugs, ...allTargetSlugs], async () => {
      const movingSet = new Set(slugs);
      const plan = [];
      for (const oldSlug of slugs) {
        const newSlug = `${to}${oldSlug.slice(from.length)}`;
        if (!isValidSlug(newSlug)) {
          return { status: 400, payload: { error: "bad slug", message: `目标路径不合法：${newSlug}` } };
        }
        if (!movingSet.has(newSlug) && (await vault.docExists(newSlug))) {
          return {
            status: 409,
            payload: { error: "already_exists", message: `目标位置已存在同名文章：${newSlug}` },
          };
        }
        const deniedFrom = auth.checkMutationPermission(oldSlug, vault.getMetaEntry(oldSlug), true, guestId);
        if (deniedFrom) return { status: deniedFrom.status, payload: { error: deniedFrom.error } };
        const deniedTo = auth.checkMutationPermission(newSlug, vault.getMetaEntry(newSlug), false, guestId);
        if (deniedTo) return { status: deniedTo.status, payload: { error: deniedTo.error } };
        plan.push({ from: oldSlug, to: newSlug });
      }

      const allDirs = await vault.listFolders();
      const subDirs = allDirs.filter((d) => d.startsWith(`${from}/`));

      const publishedOldSlugs = [];
      for (const item of plan) {
        if (vault.getMetaEntry(item.from)?.published) {
          publishedOldSlugs.push(item.from);
        }
        await vault.renameDoc(item.from, item.to);
      }

      for (const sub of subDirs) {
        await vault.createFolder(`${to}${sub.slice(from.length)}`);
      }
      if (await vault.folderExists(from)) {
        await vault.removeFolderDir(from);
      }

      if (publishedOldSlugs.length > 0) {
        await ssg.unlinkPostStaticFiles(publishedOldSlugs);
        await ssg.rebuildAll();
      }

      return { status: 200, payload: { ok: true, moved: plan } };
    });

    reply(result.status, result.payload);
    return true;
  }

  // 删除文件夹及其内全部笔记 POST /api/folders/delete
  if (req.method === "POST" && seg[0] === "folders" && seg[1] === "delete" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const dir = String(body.dir || "").trim();
    if (!isValidSlug(dir)) {
      reply(400, { error: "bad folder", message: "目录路径不合法" });
      return true;
    }

    const slugs = await vault.listSlugsByPrefix(dir);
    if (slugs.length === 0) {
      if (!(await vault.folderExists(dir))) {
        reply(404, { error: "not found", message: "文件夹不存在" });
        return true;
      }
      await vault.removeFolderDir(dir);
      reply(200, { ok: true, deleted: [] });
      return true;
    }

    const result = await vault.withMultiSlugLock(slugs, async () => {
      for (const slug of slugs) {
        const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId);
        if (denied) return { status: denied.status, payload: { error: denied.error } };
      }

      const publishedSlugs = [];
      for (const slug of slugs) {
        if (vault.getMetaEntry(slug)?.published) publishedSlugs.push(slug);
        await vault.removeDoc(slug);
        await vault.deleteMetaEntry(slug);
      }
      if (await vault.folderExists(dir)) {
        await vault.removeFolderDir(dir);
      }

      if (publishedSlugs.length > 0) {
        await ssg.unlinkPostStaticFiles(publishedSlugs);
        await ssg.rebuildAll();
      }

      return { status: 200, payload: { ok: true, deleted: slugs } };
    });

    reply(result.status, result.payload);
    return true;
  }

  return false;
}
