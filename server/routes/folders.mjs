/**
 * 文件夹管理 API 路由：
 * - 先获取目录命名空间锁，再重新枚举目录内容并获取文档锁（防并发新建文章被误删或遗漏）；
 * - 重命名使用操作 journal 事务回滚，删除使用同文件系统 `.trash` 原子暂存与失败恢复；
 * - 任一受保护/他人草稿位于目标目录内时整体拒绝，杜绝静默绕过权限保护。
 */
import { validateSlug } from "../dist/shared.mjs";
import { readUtf8Body } from "../http-utils.mjs";

export async function handleFolderRoutes(ctx) {
  const { req, seg, vault, auth, ssg, guestId, isAdmin = false, reply, ensureFreshClient, enforceDemoRate } = ctx;
  const permOpts = { isAdmin };

  // 文件夹列表 GET /api/folders
  if (req.method === "GET" && seg[0] === "folders" && seg.length === 1) {
    const folders = await vault.listFolders();
    reply(200, folders);
    return true;
  }

  // 创建文件夹 POST /api/folders（在命名空间锁内校验同名文档冲突）
  if (req.method === "POST" && seg[0] === "folders" && seg.length === 1) {
    if (!ensureFreshClient() || !enforceDemoRate(1)) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const dir = String(body.dir || "").trim();
    const dirCheck = validateSlug(dir, { kind: "folder" });
    if (!dirCheck.valid) {
      const isTooLong =
        dirCheck.code === "component_too_long" ||
        dirCheck.code === "filename_too_long" ||
        dirCheck.code === "path_too_long";
      reply(400, {
        error: isTooLong ? "filename_too_long" : "bad folder",
        reason: dirCheck.code,
        message: dirCheck.message || "目录路径不合法",
      });
      return true;
    }

    const created = await vault.createFolder(dir);
    if (created.conflict) {
      const msg =
        created.reason === "parent_is_doc"
          ? `父路径存在同名文章，无法创建文件夹：${dir}`
          : `存在同名文章，无法创建文件夹：${dir}`;
      reply(409, { error: "already_exists", message: msg });
      return true;
    }
    reply(200, { ok: true, dir: created.dir, existed: created.existed });
    return true;
  }

  // 重命名/移动文件夹 POST /api/folders/rename
  if (req.method === "POST" && seg[0] === "folders" && seg[1] === "rename" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate(3)) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const from = String(body.from || "").trim();
    const to = String(body.to || "").trim();

    const result = await vault.renameFolderBatch(from, to, {
      checkPermissions: (oldSlug, newSlug) => {
        const deniedFrom = auth.checkMutationPermission(
          oldSlug,
          vault.getMetaEntry(oldSlug),
          true,
          guestId,
          permOpts,
        );
        if (deniedFrom) return deniedFrom;
        return auth.checkMutationPermission(newSlug, vault.getMetaEntry(newSlug), false, guestId, permOpts);
      },
    });

    if (result.status === 200 && result.publishedOldSlugs?.length > 0) {
      await ssg.unlinkPostStaticFiles(result.publishedOldSlugs);
      await ssg.rebuildAll();
    }

    reply(result.status, result.payload);
    return true;
  }

  // 删除文件夹及其内全部笔记 POST /api/folders/delete
  if (req.method === "POST" && seg[0] === "folders" && seg[1] === "delete" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate(3)) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const dir = String(body.dir || "").trim();

    const result = await vault.deleteFolderBatch(dir, {
      checkPermissions: (slug) =>
        auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId, permOpts),
    });

    if (result.status === 200 && result.publishedSlugs?.length > 0) {
      await ssg.unlinkPostStaticFiles(result.publishedSlugs);
      await ssg.rebuildAll();
    }

    reply(result.status, result.payload);
    return true;
  }

  return false;
}
