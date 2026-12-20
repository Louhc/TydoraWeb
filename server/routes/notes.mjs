/**
 * 笔记 CRUD、置顶、只读保护、重命名与发布 API 路由：
 * - 创建（POST /api/notes）与更新（PUT /api/notes/:slug）语义严格分离；
 * - 强乐观锁（expectedRevision / If-Match）+ 文档生命周期 docId + 删除 tombstone 防复活；
 * - 全量接入统一目录/文档命名空间互斥锁与签名访客权限校验。
 */
import { resolveArticleTitle, validateSlug } from "../dist/shared.mjs";
import { readUtf8Body } from "../http-utils.mjs";
import {
  createEncryptionRecord,
  isValidEncryptionRecord,
  mintUnlockToken,
  verifyArticlePassword,
  verifyUnlockToken,
} from "../encryption.mjs";

function invalidSlugReply(check, fallbackMessage = "文章路径不合法") {
  const isTooLong =
    check.code === "filename_too_long" ||
    check.code === "component_too_long" ||
    check.code === "path_too_long";
  return {
    error: isTooLong ? "filename_too_long" : "bad slug",
    reason: check.code,
    message: check.message || fallbackMessage,
  };
}

function formatEtag(doc) {
  return `"${doc.docId}:${doc.revision}"`;
}

/**
 * 严格解析强 ETag If-Match 请求头（必须为完整 `"<docId>:<revision>"` 格式）：
 * - 拒绝弱 ETag (`W/...`)、通配符 (`*`)、仅数字 (`"1"`)、多值列表或缺失双引号的非法格式。
 */
function parseStrongIfMatch(rawHeader) {
  if (rawHeader === undefined) {
    return { present: false, valid: false };
  }
  const raw = String(rawHeader).trim();
  if (!raw || raw === "*" || /^W\//i.test(raw) || raw.includes(",")) {
    return { present: true, valid: false };
  }
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 5) {
    return { present: true, valid: false };
  }
  const inner = raw.slice(1, -1);
  if (inner.includes('"')) {
    return { present: true, valid: false };
  }
  const colonIdx = inner.lastIndexOf(":");
  if (colonIdx <= 0) {
    return { present: true, valid: false };
  }
  const docId = inner.slice(0, colonIdx);
  const revStr = inner.slice(colonIdx + 1);
  if (!/^[A-Za-z0-9:_-]{3,128}$/.test(docId) || !/^[1-9]\d*$/.test(revStr)) {
    return { present: true, valid: false };
  }
  const expectedRevision = Number(revStr);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    return { present: true, valid: false };
  }
  return { present: true, valid: true, expectedDocId: docId, expectedRevision };
}

export async function handleNoteRoutes(ctx) {
  const { req, seg, slugOf, vault, auth, ssg, guestId, isAdmin = false, buildId, reply, ensureFreshClient, enforceDemoRate } = ctx;
  const permOpts = { isAdmin };

  // 笔记列表 GET /api/notes（不下发明文 owner，改为下发 canEdit / isMine）
  if (req.method === "GET" && seg[0] === "notes" && seg.length === 1) {
    const list = await vault.listNotes({
      isProtected: (s) => auth.isProtected(s),
      canEdit: (s, entry) => auth.canEditNote(s, entry, true, guestId, permOpts),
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
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }

    const outcome = await vault.withNamespaceLock({ dirs: [slug], slugs: [slug] }, async () => {
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), false, guestId, permOpts);
      if (denied) return { denied };

      const createRes = await vault.createDoc(slug, {
        title: String(body.title || slug),
        body: String(body.md ?? ""),
      });
      if (createRes.conflict) {
        return { conflict: createRes };
      }

      // Demo 文档不记录访客 owner，创建后立即成为共享可编辑文档。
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
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }
    const doc = await vault.readDoc(slug).catch(() => null);
    if (!doc) {
      reply(404, { error: "not found" });
      return true;
    }
    const entry = vault.getMetaEntry(slug);
    const isEncrypted = Boolean(entry?.encrypted && isValidEncryptionRecord(entry.encryption));
    const unlockToken = String(req.headers["x-note-unlock"] || "").trim();
    const isLocked = isEncrypted && !verifyUnlockToken(unlockToken, slug, entry.encryption);
    const metadataTitle = doc.title || slug;
    const { displayTitle: realDisplayTitle } = resolveArticleTitle({
      slug,
      metadataTitle: doc.title || "",
      body: doc.body || "",
    });
    const publicTitle = isEncrypted && typeof entry?.publicTitle === "string" ? entry.publicTitle.trim() : "";
    const visibleTitle = isLocked && publicTitle ? publicTitle : realDisplayTitle;
    reply(
      200,
      {
        slug,
        title: isLocked && publicTitle ? publicTitle : metadataTitle,
        displayTitle: visibleTitle,
        md: isLocked ? "" : doc.body || "",
        created: doc.created,
        updated: doc.updated,
        revision: doc.revision,
        docId: doc.docId,
        encrypted: isEncrypted,
        locked: isLocked,
        canEdit: auth.canEditNote(slug, entry, true, guestId, permOpts),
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
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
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

    let expectedRevision;
    let expectedDocId;

    if (!wantForce) {
      const ifMatch = parseStrongIfMatch(req.headers["if-match"]);
      const hasBodyRev = body.expectedRevision !== undefined;
      const hasBodyDocId = body.expectedDocId !== undefined;
      const bodyRevValid =
        typeof body.expectedRevision === "number" &&
        Number.isSafeInteger(body.expectedRevision) &&
        body.expectedRevision >= 1;
      const bodyDocIdValid =
        typeof body.expectedDocId === "string" &&
        body.expectedDocId.trim().length > 0 &&
        body.expectedDocId.trim() === body.expectedDocId;

      if (ifMatch.present && !ifMatch.valid) {
        reply(428, {
          error: "invalid_if_match",
          message: 'If-Match 必须为包含 docId 与 revision 的完整强 ETag（格式 "<docId>:<revision>"）。',
        });
        return true;
      }

      if (ifMatch.present && ifMatch.valid) {
        if (hasBodyRev && (!bodyRevValid || body.expectedRevision !== ifMatch.expectedRevision)) {
          reply(400, {
            error: "precondition_conflict",
            message: "If-Match 请求头与请求体 expectedRevision 冲突，已拒绝写入。",
          });
          return true;
        }
        if (hasBodyDocId && (!bodyDocIdValid || body.expectedDocId !== ifMatch.expectedDocId)) {
          reply(400, {
            error: "precondition_conflict",
            message: "If-Match 请求头与请求体 expectedDocId 冲突，已拒绝写入。",
          });
          return true;
        }
        expectedRevision = ifMatch.expectedRevision;
        expectedDocId = ifMatch.expectedDocId;
      } else {
        expectedRevision = bodyRevValid ? body.expectedRevision : undefined;
        expectedDocId = bodyDocIdValid ? body.expectedDocId : undefined;
      }
    }

    const existingEntry = vault.getMetaEntry(slug);
    if (existingEntry?.encrypted && isValidEncryptionRecord(existingEntry.encryption)) {
      const unlockToken = String(req.headers["x-note-unlock"] || "").trim();
      if (!verifyUnlockToken(unlockToken, slug, existingEntry.encryption)) {
        reply(423, {
          error: "note_locked",
          message: "文章已加密，请先输入密码解锁后再保存。",
        });
        return true;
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
        auth.checkMutationPermission(slug, vault.getMetaEntry(slug), exists, guestId, permOpts),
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
        reason: writeRes.reason,
        message: "必须同时提供有效的文档版本号（expectedRevision）与生命周期标识（expectedDocId），或完整强 ETag If-Match。",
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
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      if (!(await vault.docExists(slug))) {
        return { status: 404, payload: { error: "not found", message: "文章不存在" } };
      }
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId, permOpts);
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
  // Demo 访客可开启保护，解除始终要求管理员会话或管理员 Bearer。
  if (req.method === "POST" && seg[0] === "notes" && seg[1] === "protect" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const slug = String(body.slug || "").trim();
    const wantProtected = Boolean(body.protected);
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      if (!(await vault.docExists(slug))) {
        return { status: 404, payload: { error: "not found", message: "文章不存在" } };
      }

      if (!isAdmin && (!auth.noAuth || !wantProtected)) {
        return {
          status: 403,
          payload: { error: "admin_required", message: "仅管理员可解除只读保护" },
        };
      }
      await auth.setProtected(slug, wantProtected);
      if (auth.noAuth) {
        await vault.setMetaEntry(slug, { owner: auth.ADMIN_OWNER });
      } else if (vault.getMetaEntry(slug)?.owner) {
        await vault.setMetaEntry(slug, { owner: "" });
      }
      console.log(`[protect] ${slug} protected=${wantProtected}`);
      return { status: 200, payload: { ok: true, slug, protected: wantProtected } };
    });

    reply(result.status, result.payload);
    return true;
  }

  // 开启/取消文章加密 POST /api/notes/encrypt
  // 开启需要可编辑权限与非空密码（密码仅单向派生，绝不明文保存）；取消仅管理员可操作。
  if (req.method === "POST" && seg[0] === "notes" && seg[1] === "encrypt" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate(1)) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const slug = String(body.slug || "").trim();
    const wantEncrypted = Boolean(body.encrypted);
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      if (!(await vault.docExists(slug))) {
        return { status: 404, payload: { error: "not found", message: "文章不存在" } };
      }
      const entry = vault.getMetaEntry(slug);
      if (wantEncrypted) {
        const denied = auth.checkMutationPermission(slug, entry, true, guestId, permOpts);
        if (denied) {
          return { status: denied.status, payload: { error: denied.error, message: denied.message } };
        }
        const password = typeof body.password === "string" ? body.password : "";
        if (!password || password.length > 200) {
          return { status: 400, payload: { error: "invalid_password", message: "请输入 1～200 位有效密码" } };
        }
        const publicTitle = typeof body.publicTitle === "string" ? body.publicTitle.trim().slice(0, 200) : "";
        const encryption = createEncryptionRecord(password);
        await vault.setMetaEntry(slug, { encrypted: true, encryption, publicTitle });
        const unlockToken = mintUnlockToken(slug, encryption);
        if (entry?.published) {
          await ssg.publishPost(slug);
        }
        console.log(`[encrypt] ${slug} encrypted=true`);
        return { status: 200, payload: { ok: true, slug, encrypted: true, publicTitle, unlockToken } };
      }

      if (!isAdmin) {
        return {
          status: 403,
          payload: { error: "admin_required", message: "仅管理员可取消文章加密" },
        };
      }
      await vault.setMetaEntry(slug, { encrypted: false, encryption: null, publicTitle: "" });
      if (entry?.published) {
        await ssg.publishPost(slug);
      }
      console.log(`[encrypt] ${slug} encrypted=false`);
      return { status: 200, payload: { ok: true, slug, encrypted: false, publicTitle: "" } };
    });

    reply(result.status, result.payload, { "cache-control": "no-store" });
    return true;
  }

  // 密码解锁加密文章 POST /api/notes/unlock
  if (req.method === "POST" && seg[0] === "notes" && seg[1] === "unlock" && seg.length === 2) {
    if (!enforceDemoRate(1)) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const slug = String(body.slug || "").trim();
    const password = typeof body.password === "string" ? body.password : "";
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }

    const doc = await vault.readDoc(slug).catch(() => null);
    if (!doc) {
      reply(404, { error: "not found", message: "文章不存在" });
      return true;
    }
    const entry = vault.getMetaEntry(slug);
    const isEncrypted = Boolean(entry?.encrypted && isValidEncryptionRecord(entry.encryption));
    let unlockToken = "";
    if (isEncrypted) {
      if (!verifyArticlePassword(entry.encryption, password)) {
        reply(403, { error: "wrong_password", message: "密码错误，请重试" }, { "cache-control": "no-store" });
        return true;
      }
      unlockToken = mintUnlockToken(slug, entry.encryption);
    }

    const metadataTitle = doc.title || slug;
    const { displayTitle } = resolveArticleTitle({
      slug,
      metadataTitle: doc.title || "",
      body: doc.body || "",
    });
    reply(
      200,
      {
        ok: true,
        unlockToken,
        note: {
          slug,
          title: metadataTitle,
          displayTitle,
          md: doc.body || "",
          created: doc.created,
          updated: doc.updated,
          revision: doc.revision,
          docId: doc.docId,
          encrypted: isEncrypted,
          locked: false,
          canEdit: auth.canEditNote(slug, entry, true, guestId, permOpts),
        },
      },
      { "cache-control": "no-store", etag: formatEtag(doc) },
    );
    return true;
  }

  // 重命名/移动单篇笔记 POST /api/notes/rename
  if (req.method === "POST" && seg[0] === "notes" && seg[1] === "rename" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate()) return true;

    const body = JSON.parse(await readUtf8Body(req));
    const from = String(body.from || "").trim();
    const to = String(body.to || "").trim();
    const nextTitle = typeof body.title === "string" ? body.title : undefined;
    const fromCheck = validateSlug(from, { kind: "doc" });
    const toCheck = validateSlug(to, { kind: "doc" });
    if (!fromCheck.valid || !toCheck.valid) {
      reply(400, invalidSlugReply(!toCheck.valid ? toCheck : fromCheck, "路径不合法"));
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

      const deniedFrom = auth.checkMutationPermission(from, vault.getMetaEntry(from), true, guestId, permOpts);
      if (deniedFrom) {
        return { status: deniedFrom.status, payload: { error: deniedFrom.error, message: deniedFrom.message } };
      }
      const deniedTo = auth.checkMutationPermission(to, vault.getMetaEntry(to), false, guestId, permOpts);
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
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId, permOpts);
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
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      const exists = await vault.docExists(slug);
      if (!exists) return { status: 404, payload: { error: "note not found" } };

      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId, permOpts);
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
    const slugCheck = validateSlug(slug, { kind: "doc" });
    if (!slugCheck.valid) {
      reply(400, invalidSlugReply(slugCheck));
      return true;
    }

    const result = await vault.withSlugLock(slug, async () => {
      const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId, permOpts);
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
