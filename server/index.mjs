/**
 * Tydora Blog HTTP 入口与路由分发：
 * - 鉴权：server/auth.mjs
 * - 存储：server/vault.mjs（含乐观锁冲突拦截与 `.history` 写前快照）
 * - 静态构建：server/ssg/builder.mjs（直接从 .tydora 源文件渲染）
 * - 前端版本一致性校验：拦截未刷新的旧浏览器标签页写请求（426 Upgrade Required）
 */
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile, stat } from "node:fs/promises";
import { isValidSlug } from "./dist/shared.mjs";
import { createAuthService } from "./auth.mjs";
import { createVaultStore } from "./vault.mjs";
import { createSsgBuilder } from "./ssg/builder.mjs";

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST_DIR = path.resolve(SERVER_DIR, "..", "web", "dist");
const BUILD_ID_FILE = path.join(SERVER_DIR, "dist", "build-id.json");

const ROOT = process.env.BLOG_ROOT || "/root/blog";
const STATIC = process.env.BLOG_STATIC || "/var/www/blog";
const ASSETS = process.env.BLOG_ASSETS || path.join(STATIC, "assets");
const PORT = Number(process.env.BLOG_PORT || 3082);
const HOST = process.env.BLOG_HOST || "127.0.0.1";
const NO_AUTH = process.env.BLOG_NO_AUTH === "1";
const BASE = (process.env.BLOG_BASE || "").replace(/\/+$/, "");
const ADMIN_TOKEN_FILE = (process.env.BLOG_ADMIN_TOKEN_FILE || "").trim();

let SERVER_BUILD_ID = "dev";
try {
  const raw = JSON.parse(await readFile(BUILD_ID_FILE, "utf8"));
  if (raw && typeof raw.buildId === "string" && raw.buildId.trim()) {
    SERVER_BUILD_ID = raw.buildId.trim();
  }
} catch {
  SERVER_BUILD_ID = "dev";
}

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
};

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "x-app-build": SERVER_BUILD_ID,
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function readUtf8Body(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    req.on("data", (chunk) => {
      chunks.push(chunk);
      len += chunk.length;
      if (len > limit) {
        reject(new Error("request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function readRawBody(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    req.on("data", (chunk) => {
      chunks.push(chunk);
      len += chunk.length;
      if (len > limit) {
        reject(new Error("request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * 校验浏览器写请求的前端构建版本：
 * - 来自浏览器（带 origin / referer / sec-fetch-mode）但缺少 x-client-version（例如部署前遗留的旧 bundle.js）→ 426
 * - 带了 x-client-version 但与当前 SERVER_BUILD_ID 不一致（vite dev 本地调试时允许 "dev"）→ 426
 * - 纯后端脚本/curl（无浏览器头且未传 x-client-version）放行，不破坏自动化脚本。
 */
function checkClientBuildVersion(req) {
  if (!SERVER_BUILD_ID || SERVER_BUILD_ID === "dev") return null;
  const clientBuild = String(req.headers["x-client-version"] || "").trim();
  const isBrowserReq = Boolean(
    req.headers["origin"] || req.headers["referer"] || req.headers["sec-fetch-mode"],
  );

  if (clientBuild) {
    if (clientBuild === SERVER_BUILD_ID) return null;
    if (NO_AUTH && clientBuild === "dev") return null;
    return {
      status: 426,
      payload: {
        error: "client_outdated",
        message: "后台已更新至新版本，已阻止旧页面写入，请刷新页面后再编辑。",
        clientBuildId: clientBuild,
        serverBuildId: SERVER_BUILD_ID,
      },
    };
  }

  if (isBrowserReq) {
    return {
      status: 426,
      payload: {
        error: "client_outdated",
        message: "检测到旧版编辑器页面，已阻止写入，请强制刷新页面（Ctrl+Shift+R）。",
        serverBuildId: SERVER_BUILD_ID,
      },
    };
  }

  return null;
}

async function tryServeStaticFile(res, baseDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return false;
  }
  const normalized = path.normalize(decoded).replace(/^([/\\])+/, "");
  const fullPath = path.resolve(baseDir, normalized);
  const rootResolved = path.resolve(baseDir);
  if (fullPath !== rootResolved && !fullPath.startsWith(rootResolved + path.sep)) {
    return false;
  }

  let target = fullPath;
  const st = await stat(target).catch(() => null);
  if (!st) return false;
  if (st.isDirectory()) {
    target = path.join(target, "index.html");
    const indexStat = await stat(target).catch(() => null);
    if (!indexStat || !indexStat.isFile()) return false;
  } else if (!st.isFile()) {
    return false;
  }

  const ext = path.extname(target).toLowerCase();
  const data = await readFile(target);
  const cacheControl =
    ext === ".html" ? "no-cache, no-store, must-revalidate" : "public, max-age=3600";
  res.writeHead(200, {
    "content-type": STATIC_MIME[ext] || "application/octet-stream",
    "cache-control": cacheControl,
  });
  res.end(data);
  return true;
}

export async function startBlogServer() {
  const vault = await createVaultStore({
    rootDir: ROOT,
    staticDir: STATIC,
    assetsDir: ASSETS,
  });
  const auth = await createAuthService({
    rootDir: ROOT,
    noAuth: NO_AUTH,
    adminTokenFile: ADMIN_TOKEN_FILE,
  });
  const ssg = createSsgBuilder({
    vault,
    staticDir: STATIC,
    basePath: BASE,
    noAuth: NO_AUTH,
  });

  // 启动时确保外链静态资源就绪
  await ssg.ensureAssets(true);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      let pathname = url.pathname;
      if (BASE && pathname.startsWith(BASE + "/")) {
        pathname = pathname.slice(BASE.length);
      } else if (BASE && pathname === BASE) {
        pathname = "/";
      }

      // 1. 图片静态资产 GET /assets/:name
      if (req.method === "GET" && pathname.startsWith("/assets/")) {
        let name;
        try {
          name = decodeURIComponent(pathname.slice("/assets/".length));
        } catch {
          return sendJson(res, 400, { error: "bad asset" });
        }
        const asset = await vault.readImageAsset(name);
        if (!asset) return sendJson(res, 404, { error: "not found" });
        res.writeHead(200, {
          "content-type": asset.mime,
          "cache-control": "public, max-age=3600",
        });
        return res.end(asset.data);
      }

      // 2. REST API（/api/*）
      if (pathname.startsWith("/api/")) {
        const seg = pathname.slice("/api/".length).split("/").filter(Boolean);

        // 版本探针 GET /api/version（供前端检测服务端是否已部署新版本）
        if (req.method === "GET" && seg[0] === "version" && seg.length === 1) {
          return sendJson(
            res,
            200,
            { buildId: SERVER_BUILD_ID },
            { "cache-control": "no-store" },
          );
        }

        // 鉴权状态探针 GET /api/auth/status（供全屏登录页探测是否需要密钥及校验当前密钥）
        if (req.method === "GET" && seg[0] === "auth" && seg[1] === "status" && seg.length === 2) {
          return sendJson(
            res,
            200,
            {
              authRequired: !auth.noAuth,
              authenticated: auth.isAuthenticated(req),
            },
            { "cache-control": "no-store" },
          );
        }

        if (!auth.isAuthenticated(req)) {
          return sendJson(res, 401, { error: "unauthorized" });
        }

        const slugOf = (from) => seg.slice(from).map((s) => decodeURIComponent(s)).join("/");

        // 上传图片 POST /api/assets
        if (req.method === "POST" && seg[0] === "assets" && seg.length === 1) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);
          const buf = await readRawBody(req);
          const origName = decodeURIComponent(String(req.headers["x-filename"] || ""));
          const result = await vault.saveImageAsset(buf, req.headers["content-type"], origName);
          if (result.error) return sendJson(res, 400, { error: result.error });
          return sendJson(res, 200, { ok: true, url: result.url, name: result.filename });
        }

        // 文件树折叠/星标状态 GET/PUT /api/tree-markers（跨设备同步）
        if (req.method === "GET" && seg[0] === "tree-markers" && seg.length === 1) {
          return sendJson(res, 200, vault.getTreeMarkers(), { "cache-control": "no-store" });
        }

        if (req.method === "PUT" && seg[0] === "tree-markers" && seg.length === 1) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);
          const body = JSON.parse(await readUtf8Body(req));
          const saved = await vault.saveTreeMarkers(body);
          return sendJson(res, 200, { ok: true, ...saved });
        }

        // 自定义新建文章模板 GET/PUT /api/templates（跨设备同步）
        if (req.method === "GET" && seg[0] === "templates" && seg.length === 1) {
          return sendJson(res, 200, vault.getTemplates(), { "cache-control": "no-store" });
        }

        if (req.method === "PUT" && seg[0] === "templates" && seg.length === 1) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);
          const body = JSON.parse(await readUtf8Body(req));
          const saved = await vault.saveTemplates(body);
          return sendJson(res, 200, { ok: true, ...saved });
        }

        // 文件夹列表 GET /api/folders（包含空文件夹，支持文件树展示新建空目录）
        if (req.method === "GET" && seg[0] === "folders" && seg.length === 1) {
          const folders = await vault.listFolders();
          return sendJson(res, 200, folders);
        }

        // 创建文件夹 POST /api/folders
        if (req.method === "POST" && seg[0] === "folders" && seg.length === 1) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const body = JSON.parse(await readUtf8Body(req));
          const dir = String(body.dir || "").trim();
          if (!isValidSlug(dir)) {
            return sendJson(res, 400, { error: "bad folder", message: "目录路径不合法" });
          }
          if (await vault.docExists(dir)) {
            return sendJson(res, 409, {
              error: "already_exists",
              message: `存在同名文章，无法创建文件夹：${dir}`,
            });
          }
          const created = await vault.createFolder(dir);
          return sendJson(res, 200, { ok: true, dir: created.dir, existed: created.existed });
        }

        // 全库全文搜索 GET /api/search?q=...
        if (req.method === "GET" && seg[0] === "search" && seg.length === 1) {
          const q = url.searchParams.get("q") || "";
          const data = await vault.searchNotes(q);
          return sendJson(res, 200, data);
        }

        // 笔记列表 GET /api/notes
        if (req.method === "GET" && seg[0] === "notes" && seg.length === 1) {
          const list = await vault.listNotes((s) => auth.isProtected(s));
          return sendJson(res, 200, list);
        }

        // 读取单篇笔记 GET /api/notes/:slug
        if (req.method === "GET" && seg[0] === "notes" && seg.length >= 2) {
          const slug = slugOf(1);
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const doc = await vault.readDoc(slug).catch(() => null);
          if (!doc) return sendJson(res, 404, { error: "not found" });
          return sendJson(res, 200, {
            slug,
            title: doc.title || slug,
            md: doc.body || "",
            created: doc.created,
            updated: doc.updated,
          });
        }

        // 写入/更新单篇笔记 PUT /api/notes/:slug（带旧版拦截 + 乐观锁冲突检测 + 写前历史快照）
        if (req.method === "PUT" && seg[0] === "notes" && seg.length >= 2) {
          const stale = checkClientBuildVersion(req);
          if (stale) {
            console.warn(`[save blocked 426] slug=${slugOf(1)} client=${req.headers["x-client-version"] || "none"} server=${SERVER_BUILD_ID}`);
            return sendJson(res, stale.status, stale.payload);
          }

          const slug = slugOf(1);
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const exists = await vault.docExists(slug);
          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), exists);
          if (denied) {
            return sendJson(res, denied.status, { error: denied.error, message: denied.message });
          }

          const body = JSON.parse(await readUtf8Body(req));
          const expectedUpdated =
            typeof body.expectedUpdated === "number" && Number.isFinite(body.expectedUpdated)
              ? body.expectedUpdated
              : undefined;

          const writeRes = await vault.writeDoc(slug, {
            title: String(body.title || slug),
            body: String(body.md ?? ""),
            expectedUpdated,
            force: Boolean(body.force),
          });

          if (writeRes.conflict) {
            console.warn(
              `[save conflict 409] slug=${slug} expected=${writeRes.expectedUpdated} server=${writeRes.serverUpdated}`,
            );
            return sendJson(res, 409, {
              error: "conflict",
              message: "该文章已在其他标签页或服务端更新，已阻止覆写。",
              serverUpdated: writeRes.serverUpdated,
              expectedUpdated: writeRes.expectedUpdated,
            });
          }

          if (!exists) {
            await vault.setMetaEntry(slug, { owner: auth.guestOf(req) });
          }
          return sendJson(res, 200, { ok: true, updated: writeRes.doc.updated });
        }

        // 置顶/取消置顶文章 POST /api/notes/pin
        if (req.method === "POST" && seg[0] === "notes" && seg[1] === "pin" && seg.length === 2) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const body = JSON.parse(await readUtf8Body(req));
          const slug = String(body.slug || "").trim();
          const pinned = Boolean(body.pinned);
          if (!isValidSlug(slug)) {
            return sendJson(res, 400, { error: "bad slug", message: "文章路径不合法" });
          }
          if (!(await vault.docExists(slug))) {
            return sendJson(res, 404, { error: "not found", message: "文章不存在" });
          }
          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
          if (denied) {
            return sendJson(res, denied.status, { error: denied.error, message: denied.message });
          }

          const pinnedAt = pinned ? Date.now() : 0;
          await vault.setMetaEntry(slug, { pinned, pinnedAt });
          if (vault.getMetaEntry(slug)?.published) {
            await ssg.rebuildAll();
          }
          console.log(`[pin] ${slug} pinned=${pinned}`);
          return sendJson(res, 200, { ok: true, slug, pinned, pinnedAt });
        }

        // 开启/解除只读保护 POST /api/notes/protect（解除保护必须显式校验管理 Token）
        if (req.method === "POST" && seg[0] === "notes" && seg[1] === "protect" && seg.length === 2) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const body = JSON.parse(await readUtf8Body(req));
          const slug = String(body.slug || "").trim();
          const wantProtected = Boolean(body.protected);
          if (!isValidSlug(slug)) {
            return sendJson(res, 400, { error: "bad slug", message: "文章路径不合法" });
          }
          if (!(await vault.docExists(slug))) {
            return sendJson(res, 404, { error: "not found", message: "文章不存在" });
          }

          if (wantProtected) {
            // 开启只读保护：未受保护时允许作者本人或持有效管理密钥者锁定
            const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
            if (denied && !(await auth.verifyAdminToken(body.token))) {
              return sendJson(res, denied.status, {
                error: denied.error,
                message: denied.message,
              });
            }
            await auth.setProtected(slug, true);
            if (vault.getMetaEntry(slug)?.owner) {
              await vault.setMetaEntry(slug, { owner: "" });
            }
            console.log(`[protect] ${slug} protected=true`);
            return sendJson(res, 200, { ok: true, slug, protected: true });
          }

          // 解除只读保护：强制校验请求体中显式输入的管理密钥
          const tokenValid = await auth.verifyAdminToken(body.token);
          if (!tokenValid) {
            return sendJson(res, 403, {
              error: "invalid_token",
              message: "管理密钥不正确，无法解除只读保护",
            });
          }
          await auth.setProtected(slug, false);
          if (vault.getMetaEntry(slug)?.owner) {
            await vault.setMetaEntry(slug, { owner: "" });
          }
          console.log(`[protect] ${slug} protected=false`);
          return sendJson(res, 200, { ok: true, slug, protected: false });
        }

        // 重命名/移动单篇笔记 POST /api/notes/rename
        if (req.method === "POST" && seg[0] === "notes" && seg[1] === "rename" && seg.length === 2) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const body = JSON.parse(await readUtf8Body(req));
          const from = String(body.from || "").trim();
          const to = String(body.to || "").trim();
          const nextTitle = typeof body.title === "string" ? body.title : undefined;
          if (!isValidSlug(from) || !isValidSlug(to)) {
            return sendJson(res, 400, { error: "bad slug", message: "路径不合法" });
          }
          if (!(await vault.docExists(from))) {
            return sendJson(res, 404, { error: "not found", message: "原文章不存在" });
          }
          if (from !== to && (await vault.docExists(to))) {
            return sendJson(res, 409, {
              error: "already_exists",
              message: `目标位置已存在同名文章：${to}`,
            });
          }

          const deniedFrom = auth.checkMutationPermission(req, from, vault.getMetaEntry(from), true);
          if (deniedFrom) return sendJson(res, deniedFrom.status, { error: deniedFrom.error, message: deniedFrom.message });
          const deniedTo = auth.checkMutationPermission(req, to, vault.getMetaEntry(to), false);
          if (deniedTo) return sendJson(res, deniedTo.status, { error: deniedTo.error, message: deniedTo.message });

          const wasPublished = Boolean(vault.getMetaEntry(from)?.published);
          const { doc } = await vault.renameDoc(from, to, { title: nextTitle });

          if (wasPublished) {
            if (from !== to) {
              await ssg.unlinkPostStaticFiles([from]);
            }
            await ssg.publishPost(to);
          }

          return sendJson(res, 200, {
            ok: true,
            slug: to,
            title: doc.title,
            updated: doc.updated,
          });
        }

        // 重命名/移动文件夹 POST /api/folders/rename
        if (req.method === "POST" && seg[0] === "folders" && seg[1] === "rename" && seg.length === 2) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const body = JSON.parse(await readUtf8Body(req));
          const from = String(body.from || "").trim();
          const to = String(body.to || "").trim();
          if (!isValidSlug(from) || !isValidSlug(to)) {
            return sendJson(res, 400, { error: "bad folder", message: "目录路径不合法" });
          }
          if (from === to) {
            return sendJson(res, 200, { ok: true, moved: [] });
          }
          if (to.startsWith(`${from}/`)) {
            return sendJson(res, 400, { error: "invalid_move", message: "不能将文件夹移动到自身子目录下" });
          }

          const slugs = await vault.listSlugsByPrefix(from);
          if (slugs.length === 0) {
            if (!(await vault.folderExists(from))) {
              return sendJson(res, 404, { error: "not found", message: "原文件夹不存在" });
            }
            if (await vault.folderExists(to)) {
              return sendJson(res, 409, {
                error: "already_exists",
                message: `目标位置已存在同名文件夹：${to}`,
              });
            }
            await vault.renameEmptyFolder(from, to);
            return sendJson(res, 200, { ok: true, moved: [] });
          }

          const movingSet = new Set(slugs);
          const plan = [];
          for (const oldSlug of slugs) {
            const newSlug = `${to}${oldSlug.slice(from.length)}`;
            if (!isValidSlug(newSlug)) {
              return sendJson(res, 400, { error: "bad slug", message: `目标路径不合法：${newSlug}` });
            }
            if (!movingSet.has(newSlug) && (await vault.docExists(newSlug))) {
              return sendJson(res, 409, {
                error: "already_exists",
                message: `目标位置已存在同名文章：${newSlug}`,
              });
            }
            const deniedFrom = auth.checkMutationPermission(req, oldSlug, vault.getMetaEntry(oldSlug), true);
            if (deniedFrom) return sendJson(res, deniedFrom.status, { error: deniedFrom.error });
            const deniedTo = auth.checkMutationPermission(req, newSlug, vault.getMetaEntry(newSlug), false);
            if (deniedTo) return sendJson(res, deniedTo.status, { error: deniedTo.error });
            plan.push({ from: oldSlug, to: newSlug });
          }

          // 连同其下的空子目录一并迁移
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

          return sendJson(res, 200, { ok: true, moved: plan });
        }

        // 删除文件夹及其内全部笔记 POST /api/folders/delete
        if (req.method === "POST" && seg[0] === "folders" && seg[1] === "delete" && seg.length === 2) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const body = JSON.parse(await readUtf8Body(req));
          const dir = String(body.dir || "").trim();
          if (!isValidSlug(dir)) {
            return sendJson(res, 400, { error: "bad folder", message: "目录路径不合法" });
          }

          const slugs = await vault.listSlugsByPrefix(dir);
          if (slugs.length === 0) {
            if (!(await vault.folderExists(dir))) {
              return sendJson(res, 404, { error: "not found", message: "文件夹不存在" });
            }
            await vault.removeFolderDir(dir);
            return sendJson(res, 200, { ok: true, deleted: [] });
          }

          // 预检所有文章权限，避免部分删除
          for (const slug of slugs) {
            const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
            if (denied) return sendJson(res, denied.status, { error: denied.error });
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

          return sendJson(res, 200, { ok: true, deleted: slugs });
        }

        // 删除笔记 DELETE /api/notes/:slug
        if (req.method === "DELETE" && seg[0] === "notes" && seg.length >= 2) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const slug = slugOf(1);
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
          if (denied) return sendJson(res, denied.status, { error: denied.error, message: denied.message });

          await vault.removeDoc(slug);
          await vault.deleteMetaEntry(slug);
          await ssg.removePostStatic(slug);
          return sendJson(res, 200, { ok: true });
        }

        // 发布单篇文章 POST /api/publish
        if (req.method === "POST" && seg[0] === "publish" && seg.length === 1) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const body = JSON.parse(await readUtf8Body(req));
          const slug = String(body.slug || "");
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const exists = await vault.docExists(slug);
          if (!exists) return sendJson(res, 404, { error: "note not found" });

          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
          if (denied) return sendJson(res, denied.status, { error: denied.error, message: denied.message });

          await vault.setMetaEntry(slug, { published: true, publishedAt: Date.now() });
          const out = await ssg.publishPost(slug);
          console.log(`[publish] ${slug} -> ${out.bytes} bytes, ${out.words} words, tags=${JSON.stringify(out.tags)}`);
          return sendJson(res, 200, { ok: true, url: out.url, bytes: out.bytes });
        }

        // 取消发布 POST /api/unpublish/:slug
        if (req.method === "POST" && seg[0] === "unpublish" && seg.length >= 2) {
          const stale = checkClientBuildVersion(req);
          if (stale) return sendJson(res, stale.status, stale.payload);

          const slug = slugOf(1);
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
          if (denied) return sendJson(res, denied.status, { error: denied.error, message: denied.message });

          if (vault.getMetaEntry(slug)) {
            await vault.setMetaEntry(slug, { published: false });
          }
          await ssg.removePostStatic(slug);
          return sendJson(res, 200, { ok: true });
        }

        // 全量重建 POST /api/rebuild（支持运维 curl 直接调用）
        if (req.method === "POST" && seg[0] === "rebuild" && seg.length === 1) {
          const result = await ssg.rebuildAll();
          console.log(`[rebuild] rebuilt=${result.rebuilt} skipped=${result.skipped} assets=${result.assetVersion}`);
          return sendJson(res, 200, { ok: true, ...result });
        }

        return sendJson(res, 404, { error: "not found" });
      }

      // 3. 本地/独立运行时的静态文件服务
      if (req.method === "GET" || req.method === "HEAD") {
        if (pathname === "/edit" || pathname === "/edit/") {
          if (await tryServeStaticFile(res, WEB_DIST_DIR, "index.html")) return;
        } else if (pathname.startsWith("/edit/")) {
          const rel = pathname.slice("/edit/".length);
          if (await tryServeStaticFile(res, WEB_DIST_DIR, rel)) return;
          if (await tryServeStaticFile(res, WEB_DIST_DIR, "index.html")) return;
        }

        const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        if (await tryServeStaticFile(res, STATIC, rel)) return;
        if (!rel.endsWith(".html") && (await tryServeStaticFile(res, STATIC, rel + ".html"))) return;
      }

      return sendJson(res, 404, { error: "not found" });
    } catch (err) {
      console.error("[server error]", err);
      return sendJson(res, 500, { error: String(err?.message || err) });
    }
  });

  await new Promise((resolve) => {
    server.listen(PORT, HOST, () => {
      console.log(
        `Tydora blog server listening on http://${HOST}:${PORT} (build=${SERVER_BUILD_ID}, root=${ROOT}, static=${STATIC})`,
      );
      resolve();
    });
  });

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
