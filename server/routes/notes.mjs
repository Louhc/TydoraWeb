/**
 * 笔记 CRUD、置顶、只读保护、重命名与发布 API 路由：
 * - 创建（POST /api/notes）与更新（PUT /api/notes/:slug）语义严格分离；
 * - 强乐观锁（expectedRevision / If-Match）+ 文档生命周期 docId + 删除 tombstone 防复活；
 * - 全量接入统一目录/文档命名空间互斥锁与签名访客权限校验。
 */
import { isValidSlug } from "../dist/shared.mjs";
import { readUtf8Body } from "../http-utils.mjs";

function formatEtag(doc) {
  return `"${doc.docId}:${doc.revision}"`;
}

function parseIfMatchHeader(rawHeader) {
  const raw = String(rawHeader || "").trim();
  if (!raw || raw === "*") return null;
  const cleaned = raw.replace(/^W\//i, "").replace(/^"|"$/g, "").trim();
  if (!cleaned) return null;
  const colonIdx = cleaned.lastIndexOf(":");
  if (colonIdx > 0) {
    const docId = cleaned.slice(0, colonIdx).trim();
    const revStr = cleaned.slice(colonIdx + 1).trim();
    if (/^[1-9]\d*$/.test(revStr)) {
      return { expectedDocId: docId || undefined, expectedRevision: Number(revStr) };
    }
    return null;
  }
  if (/^[1-9]\d*$/.test(cleaned)) {
    return { expectedDocId: undefined, expectedRevision: Number(cleaned) };
  }
  return null;
}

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

  // 显式创建新笔记 POST /api/notes（独立于更新语义，禁止覆盖已有文档）
  if (req.method === "POST" && seg[0] === "notes" && seg.length === 1) {
    if (!ensureFreshClient() || !enforceDemoRate(1)) return true;

    const bodyLimit = auth.noAuth ? 512 * 1024 : 16 * 1024 * 1024;
    const body = JSON.parse(await readUtf8Body(req, bodyLimit));
    const slug = String(body.slug || "").trim();
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug", message: "文章路径不合法" });
      return true;
    }

    const outcome = await vault.withNamespaceLock({ dirs: [slug], slugs: [slug] }, async () => {
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), false, guestId);
      if (denied) return { denied };

      const createRes = await vault.createDoc(slug, {
        title: String(body.title || slug),
        body: String(body.md ?? ""),
      });
      if (createRes.conflict) {
        return { conflict: createRes };
      }

      if (auth.noAuth && guestId) {
        await vault.setMetaEntry(slug, { owner: guestId });
      }
      return { ok: true, doc: createRes.doc };
    });

    if (outcome.denied) {
      reply(outcome.denied.status, { error: outcome.denied.error, message: outcome.denied.message });
      return true;
    }
    if (outcome.conflict) {
      const msg =
        outcome.conflict.reason === "folder_exists"
          ? `存在同名文件夹，无法创建文章：${slug}`
          : outcome.conflict.reason === "parent_is_doc"
            ? `父路径已存在同名文章，无法创建：${slug}`
            : `文章已存在：${slug}`;
      reply(409, { error: "already_exists", reason: outcome.conflict.reason, message: msg });
      return true;
    }

    const doc = outcome.doc;
    reply(
      201,
      {
        ok: true,
        slug,
        title: doc.title,
        created: doc.created,
        updated: doc.updated,
        revision: doc.revision,
        docId: doc.docId,
      },
      { etag: formatEtag(doc) },
    );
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
    reply(
      200,
      {
        slug,
        title: doc.title || slug,
        md: doc.body || "",
        created: doc.created,
        updated: doc.updated,
        revision: doc.revision,
        docId: doc.docId,
        canEdit: auth.canEditNote(slug, entry, true, guestId),
      },
      { etag: formatEtag(doc) },
    );
    return true;
  }

  // 更新单篇已有笔记 PUT /api/notes/:slug（严格更新语义：缺失文档不复活 + 强制 expectedRevision/If-Match + 管理员审计 force）
  if (req.method === "PUT" && seg[0] === "notes" && seg.length >= 2) {
    if (!ensureFreshClient((s) => console.warn(`[save blocked 426] slug=${slugOf(1)} client=${req.headers["x-client-version"] || "none"} server=${buildId} status=${s}`))) {
      return true;
    }
    if (!enforceDemoRate(1)) return true;

    const slug = slugOf(1);
    if (!isValidSlug(slug)) {
      reply(400, { error: "bad slug" });
      return true;
    }

    const bodyLimit = auth.noAuth ? 512 * 1024 : 16 * 1024 * 1024;
    const body = JSON.parse(await readUtf8Body(req, bodyLimit));

    const wantForce = body.force === true;
    let forceReason = "";
    if (wantForce) {
      if (!(await auth.hasAdminAccess(req))) {
        reply(403, {
          error: "forbidden",
          message: "仅管理员允许强制覆盖文档，普通请求不可绕过版本校验。",
        });
        return true;
      }
      forceReason = typeof body.forceReason === "string" ? body.forceReason.trim() : "";
      if (!forceReason) {
        reply(400, {
          error: "force_confirmation_required",
          message: "管理员强制覆盖必须提供明确的 forceReason 审计原因。",
        });
        return true;
      }
    }

    let expectedRevision = body.expectedRevision;
    let expectedDocId =
      typeof body.expectedDocId === "string" && body.expectedDocId.trim()
        ? body.expectedDocId.trim()
        : undefined;

    if (expectedRevision === undefined && req.headers["if-match"]) {
      const parsedIfMatch = parseIfMatchHeader(req.headers["if-match"]);
      if (parsedIfMatch) {
        expectedRevision = parsedIfMatch.expectedRevision;
        if (!expectedDocId && parsedIfMatch.expectedDocId) {
          expectedDocId = parsedIfMatch.expectedDocId;
        }
      }
    }

    const writeRes = await vault.updateDoc(slug, {
      title: String(body.title || slug),
      body: String(body.md ?? ""),
      expectedRevision,
      expectedDocId,
      force: wantForce,
      forceReason,
      checkPermission: (exists) =>
        auth.checkMutationPermission(slug, vault.getMetaEntry(slug), exists, guestId),
    });

    if (writeRes.denied) {
      reply(writeRes.denied.status, { error: writeRes.denied.error, message: writeRes.denied.message });
      return true;
    }
    if (writeRes.notFound) {
      reply(404, {
        error: writeRes.deleted ? "note_deleted" : "not_found",
        message: writeRes.deleted
          ? "该文章已被删除，已阻止延迟自动保存将其复活。"
          : "文章不存在，请使用新建文章接口创建。",
      });
      return true;
    }
    if (writeRes.preconditionRequired) {
      reply(428, {
        error: "precondition_required",
        message: "缺少有效的文档版本号（expectedRevision），已拒绝写入。",
        serverRevision: writeRes.serverRevision,
        serverDocId: writeRes.serverDocId,
        serverUpdated: writeRes.serverUpdated,
      });
      return true;
    }
    if (writeRes.conflict) {
      console.warn(
        `[save conflict 409] slug=${slug} reason=${writeRes.reason} expectedRev=${writeRes.expectedRevision} serverRev=${writeRes.serverRevision}`,
      );
      reply(409, {
        error: "conflict",
        reason: writeRes.reason,
        message:
          writeRes.reason === "doc_replaced"
            ? "该文章已被删除并重新创建，旧版保存请求已拦截。"
            : "该文章已在其他标签页或服务端更新，已阻止覆写。",
        serverRevision: writeRes.serverRevision,
        serverDocId: writeRes.serverDocId,
        serverUpdated: writeRes.serverUpdated,
        expectedRevision: writeRes.expectedRevision,
      });
      return true;
    }

    const doc = writeRes.doc;
    reply(
      200,
      {
        ok: true,
        updated: doc.updated,
        revision: doc.revision,
        docId: doc.docId,
      },
      { etag: formatEtag(doc) },
    );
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

    const result = await vault.withNamespaceLock({ dirs: [from, to], slugs: [from, to] }, async () => {
      if (!(await vault.docExists(from))) {
        return { status: 404, payload: { error: "not found", message: "原文章不存在" } };
      }
      if (from !== to && ((await vault.docExists(to)) || (await vault.folderExists(to)))) {
        return {
          status: 409,
          payload: { error: "already_exists", message: `目标位置已存在同名文章或文件夹：${to}` },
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
        payload: {
          ok: true,
          slug: to,
          title: doc.title,
          updated: doc.updated,
          revision: doc.revision,
          docId: doc.docId,
        },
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
    if (!ensureFreshClient() || !enforceDemoRate(2)) return true;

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
