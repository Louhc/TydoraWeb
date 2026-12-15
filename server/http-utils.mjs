/**
 * HTTP 基础工具（JSON 响应、请求体读取、前端构建版本校验、安全静态文件服务）。
 */
import path from "node:path";
import { readFile, stat } from "node:fs/promises";

export const STATIC_MIME = {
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

/** 静态博客页严格 CSP（零 inline script，彻底阻断内联脚本执行） */
export const BLOG_HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

/** 编辑器工作台 CSP（允许 blob: 用于导出/预览与 data: 字体） */
export const EDITOR_HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

/** 图片/静态资产沙盒 CSP（防直开历史 SVG 执行脚本） */
export const ASSET_SANDBOX_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

export function mergeSetCookie(existing, extra) {
  const list = [];
  if (Array.isArray(existing)) list.push(...existing);
  else if (existing) list.push(existing);
  if (Array.isArray(extra)) list.push(...extra);
  else if (extra) list.push(extra);
  return list.length === 0 ? undefined : list.length === 1 ? list[0] : list;
}

export function sendJson(res, status, payload, { buildId = "dev", extraHeaders = {}, cookies = [] } = {}) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "x-app-build": buildId,
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  };
  const mergedCookie = mergeSetCookie(headers["set-cookie"], cookies);
  if (mergedCookie) {
    headers["set-cookie"] = mergedCookie;
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(payload));
}

export function readUtf8Body(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on("data", (chunk) => {
      if (settled) return;
      len += chunk.length;
      if (len > limit) {
        chunks.length = 0;
        const error = new Error("request body too large");
        error.code = "BODY_TOO_LARGE";
        fail(error);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", fail);
  });
}

export function readRawBody(req, limit = 16 * 1024 * 1024) {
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
 * - 带了 x-client-version 但与当前 buildId 不一致（vite dev 本地调试时允许 "dev"）→ 426
 * - 纯后端脚本/curl（无浏览器头且未传 x-client-version）放行，不破坏自动化脚本。
 */
export function checkClientBuildVersion(req, { buildId, noAuth }) {
  if (!buildId || buildId === "dev") return null;
  const clientBuild = String(req.headers["x-client-version"] || "").trim();
  const isBrowserReq = Boolean(
    req.headers["origin"] || req.headers["referer"] || req.headers["sec-fetch-mode"],
  );

  if (clientBuild) {
    if (clientBuild === buildId) return null;
    if (noAuth && clientBuild === "dev") return null;
    return {
      status: 426,
      payload: {
        error: "client_outdated",
        message: "后台已更新至新版本，已阻止旧页面写入，请刷新页面后再编辑。",
        clientBuildId: clientBuild,
        serverBuildId: buildId,
      },
    };
  }

  if (isBrowserReq) {
    return {
      status: 426,
      payload: {
        error: "client_outdated",
        message: "检测到旧版编辑器页面，已阻止写入，请强制刷新页面（Ctrl+Shift+R）。",
        serverBuildId: buildId,
      },
    };
  }

  return null;
}

export async function tryServeStaticFile(res, baseDir, relPath, { csp = "", status = 200, cacheControl: cacheControlOverride = "" } = {}) {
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
  const normalizedRelative = normalized.split(path.sep).join("/");
  const cacheControl = cacheControlOverride || (ext === ".html"
    ? "no-cache, no-store, must-revalidate"
    : normalizedRelative.startsWith("static/paper-reader/")
      ? "public, max-age=31536000, immutable"
      : "public, max-age=3600");
  const headers = {
    "content-type": STATIC_MIME[ext] || "application/octet-stream",
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
  };
  if (ext === ".html" && csp) {
    headers["content-security-policy"] = csp;
  }
  res.writeHead(status, headers);
  res.end(data);
  return true;
}
