/**
 * 笔记 CRUD、置顶、只读保护、重命名与发布 API 路由（全量接入 per-slug 互斥锁与签名访客权限校验）。
 */
import { isValidSlug } from "../dist/shared.mjs";
import { readUtf8Body } from "../http-utils.mjs";

export async function handleNoteRoutes(ctx) {
  const { req, seg, slugOf, vault, auth, ssg, guestId, buildId, reply, ensureFreshClient, enforceDemoRate } = ctx;

  // 笔记列表 GET /api/notes（不下发明文 owner，改为下发 canEdit / isMine）
  if (req.method === "GET" && seg[0] === "notes" && seg.length === 1) {
    const list = await vault.listNotes({
      isProtected: (s) => auth.isProtected(s),
      canEdit: (s, entry) => auth.canEditNote(s, entry, true, guestId),
      isMine: (_s, entry) => Boolean(entry?.owner && guestId && entry.owner === guestId),
    });
    reply(200, list);
    return true;
  }

  // 读取单篇笔记 GET /api/notes/:slug
  if (req.method === "GET" && seg[0] === "notes" && seg.length >= 2) {
    const slug = slugOf(1);
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug" });
      return true;
    }
    const doc = await vault.readDoc(slug).catch(() => null);
    if (!doc) {
      reply(404, { error: "not found" });
      return true;
    }
    const entry = vault.getMetaEntry(slug);
    reply(200, {
      slug,
      title: doc.title || slug,
      md: doc.body || "",
      created: doc.created,
      updated: doc.updated,
      canEdit: auth.canEditNote(slug, entry, true, guestId),
    });
    return true;
  }

  // 写入/更新单篇笔记 PUT /api/notes/:slug（per-slug 原子互斥锁 + 乐观锁冲突检测 + 写前历史快照）
  if (req.method === "PUT" && seg[0] === "notes" && seg.length >= 2) {
    if (!ensureFreshClient((s) => console.warn(`[save blocked 426] slug=${slugOf(1)} client=${req.headers["x-client-version"] || "none"} server=${buildId} status=${s}`))) {
      return true;
    }
    if (!enforceDemoRate()) return true;

    const slug = slugOf(1);
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug" });
      return true;
    }

    const bodyLimit = auth.noAuth ? 512 * 1024 : 16 * 1024 * 1024;
    const body = JSON.parse(await readUtf8Body(req, bodyLimit));
    const expectedUpdated =
      typeof body.expectedUpdated === "number" && Number.isFinite(body.expectedUpdated)
        ? body.expectedUpdated
        : undefined;

    const outcome = await vault.withSlugLock(slug, async () => {
      const exists = await vault.docExists(slug);
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), exists, guestId);
      if (denied) return { denied };

      const writeRes = await vault.writeDoc(slug, {
        title: String(body.title || slug),
        body: String(body.md ?? ""),
        expectedUpdated,
        force: Boolean(body.force),
      });

      if (writeRes.conflict) {
        return { conflict: writeRes };
      }

      if (!exists && auth.noAuth && guestId) {
        await vault.setMetaEntry(slug, { owner: guestId });
      }
      return { ok: true, updated: writeRes.doc.updated };
    });

    if (outcome.denied) {
      reply(outcome.denied.status, { error: outcome.denied.error, message: outcome.denied.message });
      return true;
    }
    if (outcome.conflict) {
      console.warn(
        `[save conflict 409] slug=${slug} expected=${outcome.conflict.expectedUpdated} server=${outcome.conflict.serverUpdated}`,
      );
      reply(409, {
        error: "conflict",
        message: "该文章已在其他标签页或服务端更新，已阻止覆写。",
        serverUpdated: outcome.conflict.serverUpdated,
        expectedUpdated: outcome.conflict.expectedUpdated,
      });
      return true;
    }

    reply(200, { ok: true, updated: outcome.updated });
    return true;
  }

  // 置顶/取消置顶文章 POST /api/notes/pin
  if (req.method === "POST" && seg[0] === "notes" && seg[1] === "pin" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const slug = String(body.slug || "").trim();
    const pinned = Boolean(body.pinned);
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug", message: "文章路径不合法" });
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      if (!(await vault.docExists(slug))) {
        return { status: 404, payload: { error: "not found", message: "文章不存在" } };
      }
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId);
      if (denied) {
        return { status: denied.status, payload: { error: denied.error, message: denied.message } };
      }
      const pinnedAt = pinned ? Date.now() : 0;
      await vault.setMetaEntry(slug, { pinned, pinnedAt });
      const needRebuild = Boolean(vault.getMetaEntry(slug)?.published);
      return { status: 200, payload: { ok: true, slug, pinned, pinnedAt }, needRebuild };
    });

    if (result.needRebuild) {
      await ssg.rebuildAll();
    }
    if (result.status === 200) console.log(`[pin] ${slug} pinned=${pinned}`);
    reply(result.status, result.payload);
    return true;
  }

  // 开启/解除只读保护 POST /api/notes/protect
  if (req.method === "POST" && seg[0] === "notes" && seg[1] === "protect" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const slug = String(body.slug || "").trim();
    const wantProtected = Boolean(body.protected);
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug", message: "文章路径不合法" });
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      if (!(await vault.docExists(slug))) {
        return { status: 404, payload: { error: "not found", message: "文章不存在" } };
      }

      if (wantProtected) {
        const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId);
        if (denied && !(await auth.verifyAdminToken(body.token))) {
          return {
            status: denied.status,
            payload: { error: denied.error, message: denied.message },
          };
        }
        await auth.setProtected(slug, true);
        if (vault.getMetaEntry(slug)?.owner) {
          await vault.setMetaEntry(slug, { owner: "" });
        }
        console.log(`[protect] ${slug} protected=true`);
        return { status: 200, payload: { ok: true, slug, protected: true } };
      }

      const tokenValid = await auth.verifyAdminToken(body.token);
      if (!tokenValid) {
        return {
          status: 403,
          payload: { error: "invalid_token", message: "管理密钥不正确，无法解除只读保护" },
        };
      }
      await auth.setProtected(slug, false);
      if (vault.getMetaEntry(slug)?.owner) {
        await vault.setMetaEntry(slug, { owner: "" });
      }
      console.log(`[protect] ${slug} protected=false`);
      return { status: 200, payload: { ok: true, slug, protected: false } };
    });

    reply(result.status, result.payload);
    return true;
  }

  // 重命名/移动单篇笔记 POST /api/notes/rename
  if (req.method === "POST" && seg[0] === "notes" && seg[1] === "rename" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const from = String(body.from || "").trim();
    const to = String(body.to || "").trim();
    const nextTitle = typeof body.title === "string" ? body.title : undefined;
    if (!isValidSlug(from) || !isValidSlug(to)) {
      reply(400, { error: "bad slug", message: "路径不合法" });
      return true;
    }

    const result = await vault.withMultiSlugLock([from, to], async () => {
      if (!(await vault.docExists(from))) {
        return { status: 404, payload: { error: "not found", message: "原文章不存在" } };
      }
      if (from !== to && (await vault.docExists(to))) {
        return {
          status: 409,
          payload: { error: "already_exists", message: `目标位置已存在同名文章：${to}` },
        };
      }

      const deniedFrom = auth.checkMutationPermission(from, vault.getMetaEntry(from), true, guestId);
      if (deniedFrom) {
        return { status: deniedFrom.status, payload: { error: deniedFrom.error, message: deniedFrom.message } };
      }
      const deniedTo = auth.checkMutationPermission(to, vault.getMetaEntry(to), false, guestId);
      if (deniedTo) {
        return { status: deniedTo.status, payload: { error: deniedTo.error, message: deniedTo.message } };
      }

      const wasPublished = Boolean(vault.getMetaEntry(from)?.published);
      const { doc } = await vault.renameDoc(from, to, { title: nextTitle });

      if (wasPublished) {
        if (from !== to) {
          await ssg.unlinkPostStaticFiles([from]);
        }
        await ssg.publishPost(to);
      }

      return {
        status: 200,
        payload: { ok: true, slug: to, title: doc.title, updated: doc.updated },
      };
    });

    reply(result.status, result.payload);
    return true;
  }

  // 删除笔记 DELETE /api/notes/:slug
  if (req.method === "DELETE" && seg[0] === "notes" && seg.length >= 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const slug = slugOf(1);
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug" });
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId);
      if (denied) {
        return { status: denied.status, payload: { error: denied.error, message: denied.message } };
      }
      await vault.removeDoc(slug);
      await vault.deleteMetaEntry(slug);
      await ssg.removePostStatic(slug);
      return { status: 200, payload: { ok: true } };
    });

    reply(result.status, result.payload);
    return true;
  }

  // 发布单篇文章 POST /api/publish
  if (req.method === "POST" && seg[0] === "publish" && seg.length === 1) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const slug = String(body.slug || "");
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug" });
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      const exists = await vault.docExists(slug);
      if (!exists) return { status: 404, payload: { error: "note not found" } };

      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId);
      if (denied) {
        return { status: denied.status, payload: { error: denied.error, message: denied.message } };
      }

      await vault.setMetaEntry(slug, { published: true, publishedAt: Date.now() });
      const out = await ssg.publishPost(slug);
      console.log(
        `[publish] ${slug} -> ${out.bytes} bytes, ${out.words} words, tags=${JSON.stringify(out.tags)}`,
      );
      return { status: 200, payload: { ok: true, url: out.url, bytes: out.bytes } };
    });

    reply(result.status, result.payload);
    return true;
  }

  // 取消发布 POST /api/unpublish/:slug
  if (req.method === "POST" && seg[0] === "unpublish" && seg.length >= 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const slug = slugOf(1);
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug" });
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId);
      if (denied) {
        return { status: denied.status, payload: { error: denied.error, message: denied.message } };
      }
      if (vault.getMetaEntry(slug)) {
        await vault.setMetaEntry(slug, { published: false });
      }
      await ssg.removePostStatic(slug);
      return { status: 200, payload: { ok: true } };
    });

    reply(result.status, result.payload);
    return true;
  }

  return false;
}
