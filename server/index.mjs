/**
 * Tydora Blog HTTP 入口与路由分发：
 * - 鉴权：server/auth.mjs
 * - 存储：server/vault.mjs
 * - 静态构建：server/ssg/builder.mjs（直接从 .tydora 源文件渲染，无浏览器 HTML 正则手术）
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

const ROOT = process.env.BLOG_ROOT || "/root/blog";
const STATIC = process.env.BLOG_STATIC || "/var/www/blog";
const ASSETS = process.env.BLOG_ASSETS || path.join(STATIC, "assets");
const PORT = Number(process.env.BLOG_PORT || 3082);
const HOST = process.env.BLOG_HOST || "127.0.0.1";
const NO_AUTH = process.env.BLOG_NO_AUTH === "1";
const BASE = (process.env.BLOG_BASE || "").replace(/\/+$/, "");

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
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

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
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
    ext === ".html" ? "no-cache" : "public, max-age=3600";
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
  });
  const ssg = createSsgBuilder({
    vault,
    staticDir: STATIC,
    basePath: BASE,
    noAuth: NO_AUTH,
  });

  // 启动时确保外链静态资源（tokens.css / prose.css / blog.css / blog.js / katex woff2）就绪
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
        if (!auth.isAuthenticated(req)) {
          return sendJson(res, 401, { error: "unauthorized" });
        }

        const seg = pathname.slice("/api/".length).split("/").filter(Boolean);
        const slugOf = (from) => seg.slice(from).map((s) => decodeURIComponent(s)).join("/");

        // 上传图片 POST /api/assets
        if (req.method === "POST" && seg[0] === "assets" && seg.length === 1) {
          const buf = await readRawBody(req);
          const origName = decodeURIComponent(String(req.headers["x-filename"] || ""));
          const result = await vault.saveImageAsset(buf, req.headers["content-type"], origName);
          if (result.error) return sendJson(res, 400, { error: result.error });
          return sendJson(res, 200, { ok: true, url: result.url, name: result.filename });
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

        // 写入/更新单篇笔记 PUT /api/notes/:slug
        if (req.method === "PUT" && seg[0] === "notes" && seg.length >= 2) {
          const slug = slugOf(1);
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const exists = await vault.docExists(slug);
          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), exists);
          if (denied) return sendJson(res, denied.status, { error: denied.error });

          const body = JSON.parse(await readUtf8Body(req));
          if (!exists) {
            await vault.setMetaEntry(slug, { owner: auth.guestOf(req) });
          }
          const saved = await vault.writeDoc(slug, {
            title: String(body.title || slug),
            body: String(body.md ?? ""),
          });
          return sendJson(res, 200, { ok: true, updated: saved.updated });
        }

        // 删除笔记 DELETE /api/notes/:slug
        if (req.method === "DELETE" && seg[0] === "notes" && seg.length >= 2) {
          const slug = slugOf(1);
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
          if (denied) return sendJson(res, denied.status, { error: denied.error });

          await vault.removeDoc(slug);
          await vault.deleteMetaEntry(slug);
          await ssg.removePostStatic(slug);
          return sendJson(res, 200, { ok: true });
        }

        // 发布单篇文章 POST /api/publish（服务端直读 .tydora 源文件渲染，不再接收浏览器 HTML）
        if (req.method === "POST" && seg[0] === "publish" && seg.length === 1) {
          const body = JSON.parse(await readUtf8Body(req));
          const slug = String(body.slug || "");
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const exists = await vault.docExists(slug);
          if (!exists) return sendJson(res, 404, { error: "note not found" });

          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
          if (denied) return sendJson(res, denied.status, { error: denied.error });

          await vault.setMetaEntry(slug, { published: true, publishedAt: Date.now() });
          const out = await ssg.publishPost(slug);
          console.log(`[publish] ${slug} -> ${out.bytes} bytes, ${out.words} words, tags=${JSON.stringify(out.tags)}`);
          return sendJson(res, 200, { ok: true, url: out.url, bytes: out.bytes });
        }

        // 取消发布 POST /api/unpublish/:slug
        if (req.method === "POST" && seg[0] === "unpublish" && seg.length >= 2) {
          const slug = slugOf(1);
          if (!isValidSlug(slug)) return sendJson(res, 400, { error: "bad slug" });
          const denied = auth.checkMutationPermission(req, slug, vault.getMetaEntry(slug), true);
          if (denied) return sendJson(res, denied.status, { error: denied.error });

          if (vault.getMetaEntry(slug)) {
            await vault.setMetaEntry(slug, { published: false });
          }
          await ssg.removePostStatic(slug);
          return sendJson(res, 200, { ok: true });
        }

        // 全量重建 POST /api/rebuild（服务端直读 .tydora 重建全部文章与索引）
        if (req.method === "POST" && seg[0] === "rebuild" && seg.length === 1) {
          const result = await ssg.rebuildAll();
          console.log(`[rebuild] rebuilt=${result.rebuilt} skipped=${result.skipped} assets=${result.assetVersion}`);
          return sendJson(res, 200, { ok: true, ...result });
        }

        return sendJson(res, 404, { error: "not found" });
      }

      // 3. 本地/独立运行时的静态文件服务（生产环境由 nginx 直接托管，仅反代 /api/）
      if (req.method === "GET" || req.method === "HEAD") {
        // 后台编辑器 /edit/ -> web/dist/
        if (pathname === "/edit" || pathname === "/edit/") {
          if (await tryServeStaticFile(res, WEB_DIST_DIR, "index.html")) return;
        } else if (pathname.startsWith("/edit/")) {
          const rel = pathname.slice("/edit/".length);
          if (await tryServeStaticFile(res, WEB_DIST_DIR, rel)) return;
          if (await tryServeStaticFile(res, WEB_DIST_DIR, "index.html")) return;
        }

        // 公网静态博客（STATIC 目录）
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
      console.log(`Tydora blog server listening on http://${HOST}:${PORT} (root=${ROOT}, static=${STATIC})`);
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
