/**
 * 系统与辅助 API 路由：版本探针、登录/登出、图片上传、树标记、模板、全局搜索、全站重建。
 */
import { readRawBody, readUtf8Body } from "../http-utils.mjs";
import { validateSlug } from "../dist/shared.mjs";

export async function handlePublicSystemRoutes(ctx) {
  const { req, seg, auth, buildId, reply } = ctx;

  // 版本探针 GET /api/version
  if (req.method === "GET" && seg[0] === "version" && seg.length === 1) {
    reply(200, { buildId }, { "cache-control": "no-store" });
    return true;
  }

  // 鉴权状态探针 GET /api/auth/status
  if (req.method === "GET" && seg[0] === "auth" && seg[1] === "status" && seg.length === 2) {
    reply(
      200,
      {
        authRequired: !auth.noAuth,
        authenticated: auth.isAuthenticated(req),
      },
      { "cache-control": "no-store" },
    );
    return true;
  }

  // 登录签发 HttpOnly 会话 Cookie POST /api/auth/login
  if (req.method === "POST" && seg[0] === "auth" && seg[1] === "login" && seg.length === 2) {
    if (auth.noAuth) {
      reply(200, { ok: true, authRequired: false, authenticated: true });
      return true;
    }
    const body = JSON.parse(await readUtf8Body(req, 64 * 1024));
    const candidate = String(body?.token || "").trim();
    if (!auth.verifyInstanceToken(candidate)) {
      reply(401, { error: "invalid_token", message: "密钥无效，请核对后重试" });
      return true;
    }
    reply(
      200,
      { ok: true, authRequired: true, authenticated: true },
      { "cache-control": "no-store" },
      [auth.createSessionCookie(req)],
    );
    return true;
  }

  // 登出：服务端撤销当前会话 sid 并清理浏览器 HttpOnly Cookie POST /api/auth/logout
  if (req.method === "POST" && seg[0] === "auth" && seg[1] === "logout" && seg.length === 2) {
    await auth.revokeSessionCookie(req);
    reply(
      200,
      { ok: true },
      { "cache-control": "no-store" },
      [auth.clearSessionCookie(req)],
    );
    return true;
  }

  return false;
}

export async function handleSystemRoutes(ctx) {
  const { req, url, seg, vault, auth, ssg, guestId, isAdmin = false, reply, ensureFreshClient, enforceDemoRate } = ctx;

  // 上传图片 POST /api/assets
  if (req.method === "POST" && seg[0] === "assets" && seg.length === 1) {
    if (!ensureFreshClient() || !enforceDemoRate(2)) return true;
    const limit = auth.noAuth ? 4 * 1024 * 1024 : 16 * 1024 * 1024;
    const buf = await readRawBody(req, limit);
    const origName = decodeURIComponent(String(req.headers["x-filename"] || ""));
    const result = await vault.saveImageAsset(buf, req.headers["content-type"], origName);
    if (result.error) {
      reply(400, { error: result.error });
      return true;
    }
    reply(200, { ok: true, url: result.url, name: result.filename });
    return true;
  }

  // 上传论文 PDF：流式落盘，Demo 仅管理员且必须拥有目标文档修改权限。
  if (req.method === "POST" && seg[0] === "assets" && seg[1] === "paper" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate(4)) return true;
    if (auth.noAuth && !isAdmin) {
      req.resume();
      reply(403, { error: "forbidden", message: "Demo 访客不可上传 PDF，仅管理员可添加或替换论文文件。" });
      return true;
    }

    let slug = "";
    let originalFilename = "";
    try {
      slug = decodeURIComponent(String(req.headers["x-note-slug"] || ""));
      originalFilename = decodeURIComponent(String(req.headers["x-filename"] || ""));
    } catch {
      req.resume();
      reply(400, { error: "bad_request", message: "文件名或文档路径编码不正确" });
      return true;
    }
    if (!validateSlug(slug, { kind: "doc" }).valid || !(await vault.docExists(slug))) {
      req.resume();
      reply(404, { error: "note_not_found", message: "目标论文笔记不存在" });
      return true;
    }
    const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId, { isAdmin });
    if (denied) {
      req.resume();
      reply(denied.status, { error: denied.error, message: denied.message });
      return true;
    }

    const maxBytes = vault.pdfMaxBytes;
    const declaredLength = Number(req.headers["content-length"] || 0);
    if (declaredLength > maxBytes) {
      req.resume();
      reply(413, { error: "pdf_too_large", message: `PDF 不能超过 ${Math.floor(maxBytes / 1024 / 1024)} MB` });
      return true;
    }
    try {
      const result = await vault.savePaperAsset(req, req.headers["content-type"], originalFilename, maxBytes);
      if (result.error) {
        const status = result.error === "PDF_TOO_LARGE" ? 413 : 400;
        reply(status, { error: result.error, message: "仅支持具有有效 PDF 文件签名的 .pdf 文件" });
        return true;
      }
      reply(201, {
        ok: true,
        url: result.url,
        name: result.filename,
        paperId: result.paperId,
        pdfHash: result.sha256,
        size: result.size,
      });
    } catch (err) {
      if (err?.code === "PDF_TOO_LARGE") {
        reply(413, { error: "pdf_too_large", message: `PDF 不能超过 ${Math.floor(maxBytes / 1024 / 1024)} MB` });
        return true;
      }
      throw err;
    }
    return true;
  }

  // 文件树折叠/星标状态 GET/PUT /api/tree-markers
  if (req.method === "GET" && seg[0] === "tree-markers" && seg.length === 1) {
    reply(200, vault.getTreeMarkers(), { "cache-control": "no-store" });
    return true;
  }

  if (req.method === "PUT" && seg[0] === "tree-markers" && seg.length === 1) {
    if (!ensureFreshClient()) return true;
    // Demo 模式下折叠与星标仅保存在访客浏览器本地，防止匿名访客互相污染全局文件树状态
    if (auth.noAuth && !(await auth.hasAdminAccess(req))) {
      const body = JSON.parse(await readUtf8Body(req, 256 * 1024));
      reply(200, {
        ok: true,
        localOnly: true,
        folded: Array.isArray(body?.folded) ? body.folded : [],
        starred: Array.isArray(body?.starred) ? body.starred : [],
        initialized: true,
      });
      return true;
    }
    const body = JSON.parse(await readUtf8Body(req));
    const saved = await vault.saveTreeMarkers(body);
    reply(200, { ok: true, ...saved });
    return true;
  }

  // 自定义新建文章模板 GET/PUT /api/templates
  if (req.method === "GET" && seg[0] === "templates" && seg.length === 1) {
    reply(200, vault.getTemplates(), { "cache-control": "no-store" });
    return true;
  }

  if (req.method === "PUT" && seg[0] === "templates" && seg.length === 1) {
    if (!ensureFreshClient()) return true;
    if (auth.noAuth && !(await auth.hasAdminAccess(req))) {
      const body = JSON.parse(await readUtf8Body(req, 512 * 1024));
      reply(200, {
        ok: true,
        localOnly: true,
        templates: Array.isArray(body?.templates) ? body.templates : [],
        defaultTemplateId: String(body?.defaultTemplateId || "blank"),
        initialized: true,
      });
      return true;
    }
    const body = JSON.parse(await readUtf8Body(req));
    const saved = await vault.saveTemplates(body);
    reply(200, { ok: true, ...saved });
    return true;
  }

  // 全库全文搜索 GET /api/search?q=...
  if (req.method === "GET" && seg[0] === "search" && seg.length === 1) {
    const q = url.searchParams.get("q") || "";
    const data = await vault.searchNotes(q);
    reply(200, data);
    return true;
  }

  // 全量重建 POST /api/rebuild（严格限制为管理员或本机 Loopback 运维直连）
  if (req.method === "POST" && seg[0] === "rebuild" && seg.length === 1) {
    const allowed = await auth.canRebuild(req);
    if (!allowed) {
      console.warn(`[rebuild blocked 403] guest=${auth.redactGuestId(guestId)}`);
      reply(403, { error: "forbidden", message: "仅允许管理员或本机运维触发全量重建" });
      return true;
    }
    const result = await ssg.rebuildAll();
    console.log(`[rebuild] rebuilt=${result.rebuilt} skipped=${result.skipped} assets=${result.assetVersion}`);
    reply(200, { ok: true, ...result });
    return true;
  }

  return false;
}
