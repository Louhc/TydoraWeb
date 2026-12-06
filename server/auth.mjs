/**
 * 鉴权与权限控制模块（HttpOnly HMAC 会话 Cookie / Bearer Token / Demo 签名访客会话 / Protected 只读保护 / 限流）。
 */
import crypto from "node:crypto";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

const SESSION_COOKIE = "tydora_session";
const GUEST_COOKIE = "tydora_demo_guest";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 天

function safeTokenEqual(a, b) {
  const s1 = String(a || "").trim();
  const s2 = String(b || "").trim();
  if (!s1 || !s2) return false;
  const buf1 = Buffer.from(s1, "utf8");
  const buf2 = Buffer.from(s2, "utf8");
  if (buf1.length !== buf2.length) return false;
  return crypto.timingSafeEqual(buf1, buf2);
}

async function writeAtomic(targetPath, content) {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, content);
  await rename(tmp, targetPath);
}

function parseCookies(req) {
  const map = new Map();
  const raw = String(req.headers?.cookie || "");
  if (!raw) return map;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        map.set(k, decodeURIComponent(v));
      } catch {
        map.set(k, v);
      }
    }
  }
  return map;
}

function isHttpsRequest(req) {
  const proto = String(req.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return proto === "https" || Boolean(req.socket?.encrypted);
}

function formatCookie(name, value, { cookiePath = "/api", sameSite = "Strict", maxAge = COOKIE_MAX_AGE, secure = false }) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${cookiePath}`,
    "HttpOnly",
    `SameSite=${sameSite}`,
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function extractBearer(req) {
  const header = String(req.headers?.["authorization"] || "");
  if (!header.startsWith("Bearer ")) return "";
  return header.slice(7).trim();
}

function isDirectLoopback(req) {
  const addr = String(req.socket?.remoteAddress || "");
  const isLoop = addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  if (!isLoop) return false;
  // 若经过反向代理（Nginx/Caddy 注入了转发头），则视为外部公网请求，不按本机直连放行
  if (req.headers?.["x-real-ip"] || req.headers?.["x-forwarded-for"] || req.headers?.["forwarded"]) {
    return false;
  }
  return true;
}

export async function createAuthService({
  rootDir,
  noAuth = false,
  adminTokenFile = "",
  basePath = "",
}) {
  const tokenFile = path.join(rootDir, "token");
  const protectedFile = path.join(rootDir, "protected.json");
  const normalizedBase = String(basePath || "").replace(/\/+$/, "");
  const apiCookiePath = `${normalizedBase}/api`;

  let token = "";
  try {
    token = (await readFile(tokenFile, "utf8")).trim();
  } catch {
    token = crypto.randomBytes(24).toString("hex");
    await mkdir(rootDir, { recursive: true });
    await writeFile(tokenFile, token + "\n");
  }

  // 从实例 token 派生专用 HMAC 密钥，确保 Cookie 中绝不出现明文主密钥
  const signingKey = crypto
    .createHash("sha256")
    .update(`tydora-cookie-v1:${token}`)
    .digest();

  function signPayload(payload) {
    const mac = crypto.createHmac("sha256", signingKey).update(payload).digest("base64url");
    return `${payload}.${mac}`;
  }

  function verifySigned(raw) {
    const str = String(raw || "");
    const dot = str.lastIndexOf(".");
    if (dot <= 0) return null;
    const payload = str.slice(0, dot);
    const mac = str.slice(dot + 1);
    const expected = crypto.createHmac("sha256", signingKey).update(payload).digest("base64url");
    if (!safeTokenEqual(mac, expected)) return null;
    return payload;
  }

  let protectedSlugs = new Set();
  try {
    const raw = JSON.parse(await readFile(protectedFile, "utf8"));
    if (Array.isArray(raw)) {
      protectedSlugs = new Set(raw.map(String).filter(Boolean));
    }
  } catch {
    // 无 protected.json 时默认空集合
  }

  async function saveProtected() {
    const list = Array.from(protectedSlugs).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
    await writeAtomic(protectedFile, JSON.stringify(list, null, 2) + "\n");
  }

  function hasValidSessionCookie(req) {
    const cookies = parseCookies(req);
    const raw = cookies.get(SESSION_COOKIE);
    if (!raw) return false;
    const payload = verifySigned(raw);
    return Boolean(payload && payload.startsWith("admin:"));
  }

  function createSessionCookie(req) {
    const payload = `admin:${Date.now()}:${crypto.randomBytes(8).toString("hex")}`;
    return formatCookie(SESSION_COOKIE, signPayload(payload), {
      cookiePath: apiCookiePath,
      sameSite: "Strict",
      maxAge: COOKIE_MAX_AGE,
      secure: isHttpsRequest(req),
    });
  }

  function clearSessionCookie(req) {
    return formatCookie(SESSION_COOKIE, "", {
      cookiePath: apiCookiePath,
      sameSite: "Strict",
      maxAge: 0,
      secure: isHttpsRequest(req),
    });
  }

  /**
   * 校验当前请求是否通过基础鉴权（正式版支持 HttpOnly Cookie 或 Bearer Token，Demo 免鉴权）。
   */
  function isAuthenticated(req) {
    if (noAuth) return true;
    const bearer = extractBearer(req);
    if (bearer && safeTokenEqual(bearer, token)) return true;
    return hasValidSessionCookie(req);
  }

  /**
   * 显式校验管理密钥（用于登录、解除只读保护、全站重建等高危操作）：
   * - 匹配当前实例 `rootDir/token`；
   * - 若配置了 `BLOG_ADMIN_TOKEN_FILE`（如 demo 指向 prod 的 `/root/blog/token`），同时支持该主密钥。
   */
  async function verifyAdminToken(candidate) {
    const clean = String(candidate || "").trim();
    if (!clean) return false;
    if (safeTokenEqual(clean, token)) return true;
    if (adminTokenFile) {
      try {
        const extra = (await readFile(adminTokenFile, "utf8")).trim();
        if (safeTokenEqual(clean, extra)) return true;
      } catch {
        // 读取失败则忽略
      }
    }
    return false;
  }

  /** 校验是否具备实例登录密钥（仅允许本实例 token 用于 prod 登录） */
  function verifyInstanceToken(candidate) {
    return safeTokenEqual(candidate, token);
  }

  /**
   * 判断请求是否具备管理员权限（用于 Demo 下的管理操作或 `/api/rebuild`）。
   */
  async function hasAdminAccess(req) {
    const bearer = extractBearer(req);
    if (bearer && (await verifyAdminToken(bearer))) return true;
    if (!noAuth && hasValidSessionCookie(req)) return true;
    return false;
  }

  /**
   * `POST /api/rebuild` 权限判定：
   * - 持有管理员密钥或正式版有效会话 Cookie；
   * - 或来自本机 Loopback 直连（无反代头，兼容 `deploy-remote.sh` 运维脚本）。
   */
  async function canRebuild(req) {
    if (await hasAdminAccess(req)) return true;
    return isDirectLoopback(req);
  }

  /**
   * 解析或签发 Demo 服务端签名访客身份（彻底取代客户端可伪造的 `x-guest-id`）：
   * - 正式版返回空 guestId；
   * - Demo 版校验 `HttpOnly` 签名 Cookie `tydora_demo_guest`，缺失或伪造时自动签发新 ID。
   */
  function resolveGuest(req) {
    if (!noAuth) return { guestId: "", setCookie: null };
    const cookies = parseCookies(req);
    const raw = cookies.get(GUEST_COOKIE);
    const verified = raw ? verifySigned(raw) : null;
    if (verified && /^[a-zA-Z0-9_-]{8,64}$/.test(verified)) {
      return { guestId: verified, setCookie: null };
    }
    const freshId = crypto.randomUUID();
    const setCookie = formatCookie(GUEST_COOKIE, signPayload(freshId), {
      cookiePath: apiCookiePath,
      sameSite: "Lax",
      maxAge: COOKIE_MAX_AGE,
      secure: isHttpsRequest(req),
    });
    return { guestId: freshId, setCookie };
  }

  function isProtected(slug) {
    return protectedSlugs.has(slug);
  }

  function listProtected() {
    return Array.from(protectedSlugs).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }

  async function setProtected(slug, enabled) {
    if (enabled) {
      protectedSlugs.add(slug);
    } else {
      protectedSlugs.delete(slug);
    }
    await saveProtected();
    return protectedSlugs.has(slug);
  }

  function canEditNote(slug, metaEntry, exists, guestId) {
    if (isProtected(slug)) return false;
    const owner = metaEntry?.owner || "";
    if (exists && owner && owner !== guestId) return false;
    return true;
  }

  /**
   * 校验写/删/发布/置顶权限，不通过时返回 `{ status, error, message }`，通过返回 `null`。
   */
  function checkMutationPermission(slug, metaEntry, exists, guestId) {
    if (isProtected(slug)) {
      return {
        status: 403,
        error: "protected",
        message: "该文章已开启只读保护，请前往设置输入 Token 解除后再修改",
      };
    }
    const owner = metaEntry?.owner || "";
    if (exists && owner && owner !== guestId) {
      return { status: 403, error: "not owner", message: "无权修改他人创建的草稿" };
    }
    return null;
  }

  // Demo 写接口轻量滑动窗口限流（防止匿名刷写/磁盘滥用）
  const rateBuckets = new Map();
  const RATE_WINDOW_MS = 60_000;
  const RATE_MAX_WRITES = Number(process.env.BLOG_RATE_LIMIT ?? 120);

  function checkDemoRateLimit(req, guestId) {
    if (!noAuth || !Number.isFinite(RATE_MAX_WRITES) || RATE_MAX_WRITES <= 0) return null;
    const ip = String(req.headers?.["x-real-ip"] || req.socket?.remoteAddress || "anon").trim();
    const key = `${ip}:${guestId || "anon"}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key) || [];
    const recent = bucket.filter((ts) => now - ts < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX_WRITES) {
      rateBuckets.set(key, recent);
      return {
        status: 429,
        error: "rate_limited",
        message: "Demo 环境写入过于频繁，请稍后再试。",
      };
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    // 定期惰性清理旧键，防止内存增长
    if (rateBuckets.size > 2000) {
      for (const [k, list] of rateBuckets) {
        if (!list.length || now - list[list.length - 1] >= RATE_WINDOW_MS) {
          rateBuckets.delete(k);
        }
      }
    }
    return null;
  }

  return {
    noAuth,
    isAuthenticated,
    verifyInstanceToken,
    verifyAdminToken,
    hasAdminAccess,
    canRebuild,
    createSessionCookie,
    clearSessionCookie,
    resolveGuest,
    isProtected,
    listProtected,
    setProtected,
    canEditNote,
    checkMutationPermission,
    checkDemoRateLimit,
  };
}
