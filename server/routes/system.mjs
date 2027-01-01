/**
 * 系统与辅助 API 路由：版本探针、登录/登出、Slides 临时渲染、图片上传、树标记、模板、全局搜索、全站重建。
 */
import { readRawBody, readUtf8Body } from "../http-utils.mjs";
import { mergeGuestFrontendThemeConfig, resolveArticleTitle, validateSlug } from "../dist/shared.mjs";
import { createPublishedWikiLinkResolver, renderSlideDeck } from "../ssg/render-slides.mjs";

import { printDocumentPdf, printPdf } from "../slides/print-pdf.mjs";
import { remotePdf } from "../slides/print-client.mjs";
import { buildDocumentPdfHtml } from "../export-doc.mjs";
import { downloadPaperPdfStream, resolvePaperMetadata } from "../paper-import.mjs";

let themeWriteChain = Promise.resolve();

function runThemeWriteExclusive(task) {
  const run = themeWriteChain.then(task, task);
  themeWriteChain = run.then(() => undefined, () => undefined);
  return run;
}

async function replyPdf(ctx, body) {
  const { res, reply, vault, buildId } = ctx;
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const timings = {};
    const options = { runtime: ctx.printRuntime, timings, signal: controller.signal, instance: vault, buildId };
    const socket = process.env.TYDORA_PRINT_SOCKET;
    const bytes = socket ? await remotePdf(socket, body, options) : await printPdf(body, options);
    if (!res.destroyed) {
      res.setHeader("Server-Timing", Object.entries(timings).map(([name, ms]) => name + ";dur=" + ms.toFixed(1)).join(", "));
      res.writeHead(200, { ...RENDER_NO_STORE, "content-type": "application/pdf", "content-length": bytes.length });
      res.end(bytes);
    }
  } catch (error) {
    if (res.destroyed) return;
    const status = [400, 413, 422, 503, 504].includes(error.status) ? error.status : 503;
    const overflow = error.code === "PDF_OVERFLOW";
    reply(status, status === 422 ? { error: "invalid_slides", diagnostics: [{
      code: error.code, page: error.page, severity: "error",
      reason: error.code === "PDF_FONT" ? "字体无法读取。" : overflow ? "内容超出页面。" : "文字校验失败。",
      remedy: error.code === "PDF_FONT" ? "请刷新后重试。" : overflow ? "请拆页或调整内容宽度后重试。" : "请检查字形与排版后重试。",
    }] } : { error: status === 400 ? "bad_request" : status === 413 ? "request_too_large" :
      status === 504 ? "print_timeout" : "print_unavailable" }, RENDER_NO_STORE);
  } finally { res.off("close", abort); }
}

const RENDER_NO_STORE = { "cache-control": "no-store" };

function isSameOriginRequest(req, isHttps) {
  if (String(req.headers["sec-fetch-site"] || "").toLowerCase() === "cross-site") return false;
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === (isHttps ? "https:" : "http:") && parsed.host === req.headers.host;
  } catch {
    return false;
  }
}

async function createRenderWikiResolver(vault, basePath) {
  const entries = [];
  for (const [slug, meta] of Object.entries(vault.getMeta())) {
    if (!meta?.published) continue;
    try {
      const doc = await vault.readDoc(slug);
      const { displayTitle } = resolveArticleTitle({
        slug,
        metadataTitle: typeof doc.title === "string" ? doc.title : "",
        body: doc.body || "",
      });
      entries.push({ slug, displayTitle });
    } catch {
      continue;
    }
  }
  return createPublishedWikiLinkResolver(entries, basePath);
}

function emptySlideDiagnostic(error) {
  return {
    code: "EMPTY_SLIDE",
    severity: "warning",
    ...(error.line ? { line: error.line } : {}),
    reason: error.message,
    remedy: "移除多余分隔符或补充页面内容后重试。",
  };
}

function configDiagnostic(error) {
  return {
    code: "INVALID_CONFIG",
    severity: "error",
    ...(error.line ? { line: error.line } : {}),
    reason: error.message,
    remedy: "修正源文中标记的 Slides 配置后重试。",
  };
}

function mathDiagnostic(slide) {
  return {
    code: "MATH_ERROR",
    severity: "error",
    page: slide.index + 1,
    reason: "数学公式渲染失败或仍有未处理的数学节点。",
    remedy: "检查该页公式语法后重试。",
  };
}

export function hasMathFailure(html) {
  return /class=["'][^"']*(?:katex-error|math-error)/.test(html)
    || /<[^>]+\sdata-type=["'](?:inline|block|display)-math["']/.test(html)
    || /<[^>]+\sdata-latex=/.test(html);
}

export async function handlePublicSystemRoutes(ctx) {
  const { req, seg, auth, buildId, reply } = ctx;

  // 版本探针 GET /api/version
  if (req.method === "GET" && seg[0] === "version" && seg.length === 1) {
    reply(200, { buildId }, { "cache-control": "no-store" });
    return true;
  }

  // 一言代理 GET /api/hitokoto（同源代理 https://v1.hitokoto.cn/，满足严格 connect-src 'self' CSP）
  if (req.method === "GET" && seg[0] === "hitokoto" && seg.length === 1) {
    const upstreamUrl = String(process.env.TYDORA_HITOKOTO_URL || "https://v1.hitokoto.cn/?encode=json").trim();
    try {
      const upstream = await fetch(upstreamUrl, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(4000),
      });
      if (!upstream.ok) {
        reply(502, { error: "hitokoto_unavailable" }, { "cache-control": "no-store" });
        return true;
      }
      const data = await upstream.json();
      const hitokoto = typeof data?.hitokoto === "string" ? data.hitokoto.trim() : "";
      if (!hitokoto) {
        reply(502, { error: "hitokoto_invalid" }, { "cache-control": "no-store" });
        return true;
      }
      const from = typeof data?.from === "string" ? data.from.trim() : "";
      const fromWho = typeof data?.from_who === "string" ? data.from_who.trim() : "";
      const uuid = typeof data?.uuid === "string" ? data.uuid.trim() : "";
      reply(
        200,
        { hitokoto, from, from_who: fromWho, uuid },
        { "cache-control": "no-store" },
      );
    } catch {
      reply(502, { error: "hitokoto_unavailable" }, { "cache-control": "no-store" });
    }
    return true;
  }

  // 鉴权状态探针 GET /api/auth/status
  if (req.method === "GET" && seg[0] === "auth" && seg[1] === "status" && seg.length === 2) {
    reply(
      200,
      {
        authRequired: !auth.noAuth,
        authenticated: auth.isAuthenticated(req),
        isAdmin: await auth.hasAdminAccess(req),
      },
      { "cache-control": "no-store" },
    );
    return true;
  }

  // 登录签发 HttpOnly 会话 Cookie POST /api/auth/login
  if (req.method === "POST" && seg[0] === "auth" && seg[1] === "login" && seg.length === 2) {
    if (auth.noAuth) {
      const raw = await readUtf8Body(req, 64 * 1024);
      const body = raw.trim() ? JSON.parse(raw) : {};
      const candidate = String(body?.token || "").trim();
      if (!candidate) {
        reply(
          200,
          { ok: true, authRequired: false, authenticated: true, isAdmin: await auth.hasAdminAccess(req) },
          { "cache-control": "no-store" },
        );
        return true;
      }
      if (!(await auth.verifyAdminToken(candidate))) {
        reply(401, { error: "invalid_token", message: "管理员密钥无效，请核对后重试" });
        return true;
      }
      reply(
        200,
        { ok: true, authRequired: false, authenticated: true, isAdmin: true },
        { "cache-control": "no-store" },
        [auth.createSessionCookie(req)],
      );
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
      { ok: true, authRequired: true, authenticated: true, isAdmin: true },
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
  const { req, url, seg, vault, auth, ssg, guestId, isAdmin = false, basePath = "", reply, ensureFreshClient, enforceDemoRate } = ctx;

  if (req.method === "POST" && seg[0] === "export" && seg[1] === "pdf" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate(1)) return true;
    if (!isSameOriginRequest(req, auth.isHttpsRequest(req))) {
      req.resume();
      reply(403, { error: "cross_origin" }, RENDER_NO_STORE);
      return true;
    }
    const contentType = String(req.headers["content-type"] || "").toLowerCase().split(";", 1)[0].trim();
    if (contentType !== "application/json") {
      req.resume();
      reply(400, { error: "bad_request" }, RENDER_NO_STORE);
      return true;
    }
    const limit = auth.noAuth ? 2 * 1024 * 1024 : 16 * 1024 * 1024;
    const declaredLength = Number(req.headers["content-length"] || 0);
    if (Number.isFinite(declaredLength) && declaredLength > limit) {
      req.resume();
      reply(413, { error: "request_too_large" }, RENDER_NO_STORE);
      return true;
    }
    let body;
    try {
      body = JSON.parse(await readUtf8Body(req, limit));
    } catch (error) {
      req.resume();
      reply(error?.code === "BODY_TOO_LARGE" ? 413 : 400, {
        error: error?.code === "BODY_TOO_LARGE" ? "request_too_large" : "bad_request",
      }, RENDER_NO_STORE);
      return true;
    }
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.markdown !== "string") {
      reply(400, { error: "bad_request" }, RENDER_NO_STORE);
      return true;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    ctx.res.once("close", abort);
    try {
      const wikiLinkResolver = await createRenderWikiResolver(vault, basePath);
      const docJob = await buildDocumentPdfHtml({
        markdown: body.markdown,
        title: typeof body.title === "string" ? body.title : "",
        date: typeof body.date === "string" ? body.date : "",
        theme: body.theme === "dark" ? "dark" : "light",
        showHeader: body.showHeader !== false,
        marginMm: Number.isFinite(body.marginMm) ? Number(body.marginMm) : 18,
        basePath,
        assetsDir: vault.assetsDir || "",
        wikiLinkResolver,
      });
      const timings = {};
      const options = {
        runtime: ctx.printRuntime,
        timings,
        signal: controller.signal,
        instance: vault,
        buildId: ctx.buildId,
        endpoint: "/print-doc",
      };
      const socket = process.env.TYDORA_PRINT_SOCKET;
      const bytes = socket
        ? await remotePdf(socket, { html: docJob.html, marginMm: docJob.marginMm }, options)
        : await printDocumentPdf({ html: docJob.html, marginMm: docJob.marginMm }, options);
      if (!ctx.res.destroyed) {
        ctx.res.setHeader(
          "Server-Timing",
          Object.entries(timings).map(([name, ms]) => name + ";dur=" + ms.toFixed(1)).join(", "),
        );
        ctx.res.writeHead(200, {
          ...RENDER_NO_STORE,
          "content-type": "application/pdf",
          "content-length": bytes.length,
        });
        ctx.res.end(bytes);
      }
    } catch (error) {
      if (!ctx.res.destroyed) {
        const status = [400, 413, 503, 504].includes(error?.status) ? error.status : 503;
        reply(status, {
          error: status === 400 ? "bad_request"
            : status === 413 ? "request_too_large"
              : status === 504 ? "print_timeout"
                : "print_unavailable",
        }, RENDER_NO_STORE);
      }
    } finally {
      ctx.res.off("close", abort);
    }
    return true;
  }

  if (req.method === "POST" && seg[0] === "slides" && ["render", "pdf"].includes(seg[1]) && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate(1)) return true;
    if (!isSameOriginRequest(req, auth.isHttpsRequest(req))) {
      req.resume();
      reply(403, { error: "cross_origin" }, RENDER_NO_STORE);
      return true;
    }
    const contentType = String(req.headers["content-type"] || "").toLowerCase().split(";", 1)[0].trim();
    if (contentType !== "application/json") {
      req.resume();
      reply(400, { error: "bad_request" }, RENDER_NO_STORE);
      return true;
    }

    const limit = seg[1] === "pdf" ? 24 * 1024 * 1024 : auth.noAuth ? 512 * 1024 : 16 * 1024 * 1024;
    const declaredLength = Number(req.headers["content-length"] || 0);
    if (Number.isFinite(declaredLength) && declaredLength > limit) {
      req.resume();
      reply(413, { error: "request_too_large" }, RENDER_NO_STORE);
      return true;
    }

    let body;
    try {
      body = JSON.parse(await readUtf8Body(req, limit));
    } catch (error) {
      req.resume();
      reply(error?.code === "BODY_TOO_LARGE" ? 413 : 400, {
        error: error?.code === "BODY_TOO_LARGE" ? "request_too_large" : "bad_request",
      }, RENDER_NO_STORE);
      return true;
    }
    if (seg[1] === "pdf") {
      await replyPdf(ctx, body);
      return true;
    }
    const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body).sort() : [];
    if (
      !body || typeof body !== "object" || Array.isArray(body)
      || keys.length !== 2 || keys[0] !== "markdown" || keys[1] !== "resolvedTheme"
      || typeof body.markdown !== "string"
      || (body.resolvedTheme !== "light" && body.resolvedTheme !== "dark")
    ) {
      reply(400, { error: "bad_request" }, RENDER_NO_STORE);
      return true;
    }

    try {
      const wikiLinkResolver = await createRenderWikiResolver(vault, basePath);
      const result = renderSlideDeck(body.markdown, { basePath, wikiLinkResolver });
      const warnings = result.errors.filter((error) => error.code === "EMPTY_SLIDE").map(emptySlideDiagnostic);
      const configDiagnostics = result.errors.filter((error) => error.code !== "EMPTY_SLIDE").map(configDiagnostic);
      const diagnostics = [...warnings, ...configDiagnostics];
      if (!configDiagnostics.length && result.slides.length === 0) {
        diagnostics.push({
          code: "EMPTY_DECK",
          severity: "error",
          ...(warnings[0]?.line ? { line: warnings[0].line } : {}),
          reason: "没有可导出的有效 Slide。",
          remedy: "添加至少一页非空内容后重试。",
        });
      }
      if (configDiagnostics.length || result.slides.length === 0) {
        reply(422, { error: "invalid_slides", diagnostics }, RENDER_NO_STORE);
        return true;
      }
      const mathDiagnostics = result.slides.filter((slide) => hasMathFailure(slide.html)).map(mathDiagnostic);
      if (mathDiagnostics.length) {
        reply(422, { error: "invalid_slides", diagnostics: [...warnings, ...mathDiagnostics] }, RENDER_NO_STORE);
        return true;
      }
      reply(200, { theme: result.meta.theme === "auto" ? body.resolvedTheme : result.meta.theme, slides: result.slides, warnings }, RENDER_NO_STORE);
    } catch {
      reply(500, { error: "render_failed" }, RENDER_NO_STORE);
    }
    return true;
  }

  // 列出静态资源 GET /api/assets
  if (req.method === "GET" && seg[0] === "assets" && seg.length === 1) {
    const assets = await vault.listAssets();
    reply(200, { assets }, { "cache-control": "no-store" });
    return true;
  }

  // 删除静态资源 DELETE /api/assets/:name（支持 papers/<id>/<hash>.pdf）
  if (req.method === "DELETE" && seg[0] === "assets" && seg.length >= 2) {
    if (!ensureFreshClient() || !enforceDemoRate(2)) return true;
    if (auth.noAuth && !isAdmin) {
      reply(403, { error: "forbidden", message: "Demo 访客不可删除资源，仅管理员可清理。" });
      return true;
    }
    let name = "";
    try {
      name = seg.slice(1).map((part) => decodeURIComponent(part)).join("/");
    } catch {
      reply(400, { error: "invalid_asset_name", message: "资源路径编码无效" });
      return true;
    }
    const force = url.searchParams.get("force") === "1" || url.searchParams.get("force") === "true";
    const result = await vault.deleteAsset(name, { force });
    if (result.error === "invalid_asset_name") {
      reply(400, { error: result.error, message: "无效的资源路径" });
      return true;
    }
    if (result.error === "not_found") {
      reply(404, { error: result.error, message: "资源不存在" });
      return true;
    }
    if (result.error === "asset_in_use") {
      reply(409, {
        error: result.error,
        usedBy: result.usedBy,
        message: `该资源正被 ${result.usedBy.length} 篇文章引用`,
      });
      return true;
    }
    reply(200, { ok: true, deleted: result.deleted });
    return true;
  }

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

  // 解析论文元数据（IACR ePrint / arXiv / DOI）：仅查白名单官方接口
  if (req.method === "POST" && seg[0] === "papers" && seg[1] === "resolve" && seg.length === 2) {
    if (!ensureFreshClient() || !enforceDemoRate(4)) return true;
    let body;
    try {
      body = JSON.parse(await readUtf8Body(req, 16 * 1024));
    } catch {
      reply(400, { error: "bad_json", message: "请求体格式无效" });
      return true;
    }
    try {
      const paper = await resolvePaperMetadata(body?.query);
      reply(200, { ok: true, paper }, { "cache-control": "no-store" });
    } catch (err) {
      const status = typeof err?.status === "number" ? err.status : 502;
      reply(status, {
        error: err?.code || "paper_resolve_failed",
        message: err?.message || "获取论文元数据失败",
      });
    }
    return true;
  }

  // 从白名单来源（IACR / arXiv）流式下载 PDF 并落盘关联到目标论文笔记
  if (req.method === "POST" && seg[0] === "assets" && seg[1] === "paper" && seg[2] === "import" && seg.length === 3) {
    if (!ensureFreshClient() || !enforceDemoRate(4)) return true;
    if (auth.noAuth && !isAdmin) {
      req.resume();
      reply(403, { error: "forbidden", message: "Demo 访客不可导入 PDF，仅管理员可添加或替换论文文件。" });
      return true;
    }
    let body;
    try {
      body = JSON.parse(await readUtf8Body(req, 16 * 1024));
    } catch {
      reply(400, { error: "bad_json", message: "请求体格式无效" });
      return true;
    }
    const slug = String(body?.slug || "").trim();
    const source = String(body?.source || "").trim();
    const id = String(body?.id || "").trim();
    if (!validateSlug(slug, { kind: "doc" }).valid || !(await vault.docExists(slug))) {
      reply(404, { error: "note_not_found", message: "目标论文笔记不存在" });
      return true;
    }
    const denied = auth.checkMutationPermission(slug, vault.getMetaEntry(slug), true, guestId, { isAdmin });
    if (denied) {
      reply(denied.status, { error: denied.error, message: denied.message });
      return true;
    }
    const maxBytes = vault.pdfMaxBytes;
    try {
      const downloaded = await downloadPaperPdfStream(source, id, { maxBytes });
      const result = await vault.savePaperAsset(downloaded.stream, "application/pdf", downloaded.filename, maxBytes);
      if (result.error) {
        const status = result.error === "PDF_TOO_LARGE" ? 413 : 400;
        reply(status, { error: result.error, message: "远端文件不是有效的 PDF" });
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
      const status = typeof err?.status === "number" ? err.status : 502;
      reply(status, {
        error: err?.code || "paper_pdf_import_failed",
        message: err?.message || "导入论文 PDF 失败",
        ...(err?.pdfUrl ? { pdfUrl: err.pdfUrl } : {}),
      });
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

  // 全站主题配置：GET 只读；PUT prod 由登录管理员写全量；demo 访客仅写前台 frontend（保留服务端工作台配对，自定义主题仅增量合并），写后串行重建静态资源
  if (req.method === "GET" && seg[0] === "themes" && seg.length === 1) {
    reply(200, vault.getThemes(), { "cache-control": "no-store" });
    return true;
  }

  if (req.method === "PUT" && seg[0] === "themes" && seg.length === 1) {
    if (!ensureFreshClient() || !enforceDemoRate(auth.noAuth ? 15 : 3)) return true;
    let body;
    try {
      body = JSON.parse(await readUtf8Body(req, 256 * 1024));
    } catch {
      reply(400, { error: "bad_json", message: "主题配置 JSON 格式无效" });
      return true;
    }
    const guestFrontendOnly = Boolean(auth.noAuth && !isAdmin);
    const saved = await runThemeWriteExclusive(async () => {
      const input = guestFrontendOnly ? mergeGuestFrontendThemeConfig(vault.getThemes(), body) : body;
      const nextSaved = await vault.saveThemes(input);
      try {
        await ctx.ssg?.rebuildAll?.();
      } catch (err) {
        console.warn("[themes] rebuild after theme save failed:", err?.message || err);
      }
      return nextSaved;
    });
    reply(200, guestFrontendOnly ? { ok: true, ...saved, frontendOnlySync: true } : { ok: true, ...saved });
    return true;
  }

  // 站点通用配置（博客名、副标题/一言、页脚、备案等）：GET 只读；PUT 仅管理员可写并重建静态页
  if (req.method === "GET" && seg[0] === "site-config" && seg.length === 1) {
    reply(200, vault.getSiteConfig(), { "cache-control": "no-store" });
    return true;
  }

  if (req.method === "PUT" && seg[0] === "site-config" && seg.length === 1) {
    if (!ensureFreshClient() || !enforceDemoRate(3)) return true;
    if (auth.noAuth && !isAdmin) {
      reply(403, { error: "forbidden", message: "Demo 访客不可修改公网站点配置。" });
      return true;
    }
    let body;
    try {
      body = JSON.parse(await readUtf8Body(req, 64 * 1024));
    } catch {
      reply(400, { error: "bad_json", message: "站点配置 JSON 格式无效" });
      return true;
    }
    const saved = await vault.saveSiteConfig(body);
    try {
      await ctx.ssg?.rebuildAll?.();
    } catch (err) {
      console.warn("[site-config] rebuild after save failed:", err?.message || err);
    }
    reply(200, { ok: true, ...saved });
    return true;
  }

  // 全库全文搜索 GET /api/search?q=...（加密文章不暴露正文明文片段）
  if (req.method === "GET" && seg[0] === "search" && seg.length === 1) {
    const q = url.searchParams.get("q") || "";
    const data = await vault.searchNotes(q);
    if (Array.isArray(data?.results)) {
      data.results = data.results.filter((item) => !vault.getMetaEntry(item.slug)?.encrypted);
    }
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
