import { createPrintRuntime } from "./slides/print-pdf.mjs";
/**
 * Tydora Blog HTTP 入口与路由分发：
 * - 鉴权与 Demo 签名访客会话：server/auth.mjs
 * - 存储与并发互斥锁：server/vault.mjs（per-slug mutex + 乐观锁冲突拦截 + `.history` 写前快照）
 * - 静态构建：server/ssg/builder.mjs（直接从 .tydora 源文件经 AST 白名单消毒渲染）
 * - 路由模块：server/routes/{system,notes,folders}.mjs
 */
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { parsePdfRange } from "./pdf-range.mjs";
import { createAuthService } from "./auth.mjs";
import { createVaultStore } from "./vault.mjs";
import { createSsgBuilder } from "./ssg/builder.mjs";
import {
  ASSET_SANDBOX_CSP,
  BLOG_HTML_CSP,
  EDITOR_HTML_CSP,
  checkClientBuildVersion,
  sendJson,
  tryServeStaticFile,
} from "./http-utils.mjs";
import { handlePublicSystemRoutes, handleSystemRoutes } from "./routes/system.mjs";
import { handleNoteRoutes } from "./routes/notes.mjs";
import { handleFolderRoutes } from "./routes/folders.mjs";

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = path.resolve(SERVER_DIR, "..", "web", "dist");
const BUILD_ID_FILE = path.join(SERVER_DIR, "dist", "build-id.json");

async function loadServerBuildId() {
  try {
    const raw = JSON.parse(await readFile(BUILD_ID_FILE, "utf8"));
    if (raw && typeof raw.buildId === "string" && raw.buildId.trim()) {
      return raw.buildId.trim();
    }
  } catch {
    // ignore
  }
  return "dev";
}

export async function startBlogServer(overrides = {}) {
  const ROOT = overrides.rootDir ?? process.env.BLOG_ROOT ?? "/root/blog";
  const STATIC = overrides.staticDir ?? process.env.BLOG_STATIC ?? "/var/www/blog";
  const ASSETS = overrides.assetsDir ?? process.env.BLOG_ASSETS ?? path.join(STATIC, "assets");
  const PORT = overrides.port !== undefined ? Number(overrides.port) : Number(process.env.BLOG_PORT || 3082);
  const HOST = overrides.host ?? process.env.BLOG_HOST ?? "127.0.0.1";
  const NO_AUTH = overrides.noAuth !== undefined ? Boolean(overrides.noAuth) : process.env.BLOG_NO_AUTH === "1";
  const BASE = String(overrides.basePath ?? process.env.BLOG_BASE ?? "").replace(/\/+$/, "");
  const SITE_ORIGIN = String(overrides.siteOrigin ?? process.env.BLOG_SITE_ORIGIN ?? "https://louhc.cn").replace(/\/+$/, "");
  const ADMIN_TOKEN_FILE = String(overrides.adminTokenFile ?? process.env.BLOG_ADMIN_TOKEN_FILE ?? "").trim();
  const buildId = overrides.buildId ?? (await loadServerBuildId());
  const staticCacheControl = buildId === "dev" ? "no-cache, no-store, must-revalidate" : "";

  const vault = await createVaultStore({
    rootDir: ROOT,
    staticDir: STATIC,
    assetsDir: ASSETS,
    hooks: overrides.vaultHooks,
    fsOps: overrides.vaultFsOps,
    platform: overrides.platform,
    nowFn: overrides.nowFn,
    pdfMaxBytes: overrides.pdfMaxBytes ?? Number(process.env.BLOG_PDF_MAX_BYTES || 50 * 1024 * 1024),
  });
  const auth = await createAuthService({
    rootDir: ROOT,
    noAuth: NO_AUTH,
    adminTokenFile: ADMIN_TOKEN_FILE,
    adminTokenHash: process.env.BLOG_ADMIN_TOKEN_SHA256,
    basePath: BASE,
    trustedProxies: overrides.trustedProxies,
    rateLimit: overrides.rateLimit,
    sessionMaxAgeSeconds: overrides.sessionMaxAgeSeconds,
    nowFn: overrides.nowFn,
  });
  const ssg = createSsgBuilder({
    vault,
    staticDir: STATIC,
    basePath: BASE,
    noAuth: NO_AUTH,
    siteOrigin: SITE_ORIGIN,
  });

  await ssg.ensureAssets(true);

  const printRuntime = createPrintRuntime();
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      let pathname = url.pathname;
      if (BASE && pathname.startsWith(BASE + "/")) {
        pathname = pathname.slice(BASE.length);
      } else if (BASE && pathname === BASE) {
        pathname = "/";
      }

      // 1. 静态资产；论文 PDF 使用独立流式 Range 分支，其余历史图片保持原行为。
      if ((req.method === "GET" || req.method === "HEAD") && pathname.startsWith("/assets/")) {
        let name;
        try {
          name = decodeURIComponent(pathname.slice("/assets/".length));
        } catch {
          return sendJson(res, 400, { error: "bad asset" }, { buildId });
        }
        if (name.startsWith("papers/")) {
          const asset = await vault.statPaperAsset(name);
          if (!asset) return sendJson(res, 404, { error: "not found" }, { buildId });
          const range = parsePdfRange(req.headers.range, asset.size);
          const headers = {
            "content-type": "application/pdf",
            "accept-ranges": "bytes",
            "cache-control": "public, max-age=31536000, immutable",
            "x-content-type-options": "nosniff",
          };
          if (range.kind === "invalid" || range.kind === "unsatisfiable") {
            res.writeHead(416, { ...headers, "content-range": `bytes */${asset.size}` });
            return res.end();
          }
          if (range.kind === "range") {
            const length = range.end - range.start + 1;
            res.writeHead(206, {
              ...headers,
              "content-length": length,
              "content-range": `bytes ${range.start}-${range.end}/${asset.size}`,
            });
            if (req.method === "HEAD") return res.end();
            const stream = createReadStream(asset.fullPath, { start: range.start, end: range.end });
            stream.on("error", () => res.destroy());
            stream.pipe(res);
            return;
          }
          res.writeHead(200, { ...headers, "content-length": asset.size });
          if (req.method === "HEAD") return res.end();
          const stream = createReadStream(asset.fullPath);
          stream.on("error", () => res.destroy());
          stream.pipe(res);
          return;
        }
        if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" }, { buildId });
        const asset = await vault.readImageAsset(name);
        if (!asset) return sendJson(res, 404, { error: "not found" }, { buildId });
        res.writeHead(200, {
          "content-type": asset.mime,
          "cache-control": "public, max-age=3600",
          "x-content-type-options": "nosniff",
          "content-security-policy": ASSET_SANDBOX_CSP,
        });
        return res.end(asset.data);
      }

      // 2. REST API（/api/*）
      if (pathname.startsWith("/api/")) {
        const seg = pathname.slice("/api/".length).split("/").filter(Boolean);
        const guest = auth.resolveGuest(req);
        const pendingCookies = guest.setCookie ? [guest.setCookie] : [];

        const noStore = req.method === "POST" && seg[0] === "slides" && ["render", "pdf"].includes(seg[1]) && seg.length === 2;
        const reply = (status, payload, extraHeaders = {}, extraCookies = []) => {
          sendJson(res, status, payload, {
            buildId,
            extraHeaders: { ...(noStore ? { "cache-control": "no-store" } : {}), ...extraHeaders },
            cookies: [...pendingCookies, ...extraCookies],
          });
        };

        const isAdmin = await auth.hasAdminAccess(req);
        const ctx = {
          printRuntime,
          req,
          res,
          url,
          seg,
          slugOf: (from) => seg.slice(from).map((s) => decodeURIComponent(s)).join("/"),
          vault,
          auth,
          ssg,
          guestId: guest.guestId,
          isAdmin,
          buildId,
          basePath: BASE,
          reply,
          ensureFreshClient: (onBlocked) => {
            const stale = checkClientBuildVersion(req, { buildId, noAuth: NO_AUTH });
            if (stale) {
              if (onBlocked) onBlocked(stale.status);
              reply(stale.status, stale.payload);
              return false;
            }
            return true;
          },
          enforceDemoRate: (cost = 1) => {
            const limited = auth.checkDemoRateLimit(req, guest, { cost });
            if (limited) {
              const extraHeaders = limited.retryAfter
                ? { "retry-after": String(limited.retryAfter) }
                : {};
              reply(
                limited.status,
                {
                  error: limited.error,
                  scope: limited.scope,
                  message: limited.message,
                },
                extraHeaders,
              );
              return false;
            }
            return true;
          },
        };

        // 2a. 公开系统路由（版本、鉴权状态、登录/登出）
        if (await handlePublicSystemRoutes(ctx)) return;

        // 2b. 鉴权门禁（正式版校验 HttpOnly Session Cookie 或 Bearer Token）
        if (!auth.isAuthenticated(req)) {
          return reply(401, { error: "unauthorized" });
        }

        // 2c. 受保护业务路由分发
        if (await handleSystemRoutes(ctx)) return;
        if (await handleFolderRoutes(ctx)) return;
        if (await handleNoteRoutes(ctx)) return;

        return reply(404, { error: "not found" });
      }

      // 3. 本地/独立运行时的静态文件服务（含相对 301 重定向与严格 CSP）
      if (req.method === "GET" || req.method === "HEAD") {
        if (pathname === "/edit") {
          res.writeHead(301, { location: `${BASE}/edit/` });
          return res.end();
        }
        if (pathname === "/edit/") {
          if (await tryServeStaticFile(res, WEB_DIST_DIR, "index.html", { csp: EDITOR_HTML_CSP, cacheControl: staticCacheControl })) return;
        } else if (pathname.startsWith("/edit/")) {
          const rel = pathname.slice("/edit/".length);
          if (await tryServeStaticFile(res, WEB_DIST_DIR, rel, { csp: EDITOR_HTML_CSP, cacheControl: staticCacheControl })) return;
          if (await tryServeStaticFile(res, WEB_DIST_DIR, "index.html", { csp: EDITOR_HTML_CSP, cacheControl: staticCacheControl })) return;
        }

        const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        if (await tryServeStaticFile(res, STATIC, rel, { csp: BLOG_HTML_CSP, cacheControl: staticCacheControl })) return;
        if (!rel.endsWith(".html") && (await tryServeStaticFile(res, STATIC, rel + ".html", { csp: BLOG_HTML_CSP, cacheControl: staticCacheControl }))) {
          return;
        }
        if (await tryServeStaticFile(res, STATIC, "404.html", { csp: BLOG_HTML_CSP, status: 404, cacheControl: staticCacheControl })) return;
      }

      return sendJson(res, 404, { error: "not found" }, { buildId });
    } catch (err) {
      if (err?.code === "ENAMETOOLONG" || err?.code === "FILENAME_TOO_LONG") {
        return sendJson(
          res,
          400,
          { error: "filename_too_long", message: "文件名过长，请缩短名称后重试。" },
          { buildId },
        );
      }
      if (err?.code === "RECOVERY_QUARANTINED") {
        console.error("[server quarantined 503]", err.message);
        return sendJson(
          res,
          503,
          { error: "recovery_quarantined", message: String(err.message) },
          { buildId },
        );
      }
      console.error("[server error]", err);
      return sendJson(res, 500, { error: String(err?.message || err) }, { buildId });
    }
  });

  await new Promise((resolve) => {
    server.listen(PORT, HOST, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
      console.log(
        `Tydora blog server listening on http://${HOST}:${actualPort} (build=${buildId}, root=${ROOT}, static=${STATIC})`,
      );
      resolve();
    });
  });

  server.once("close", () => void printRuntime.close());
  server._services = { auth, vault, ssg };
  return server;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  startBlogServer().catch((err) => {
    console.error("[fatal]", err);
    process.exit(1);
  });
}
