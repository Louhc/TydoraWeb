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

function normalizeIp(raw) {
  let ip = String(raw || "").trim();
  if (!ip) return "";
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  if (ip.toLowerCase().startsWith("::ffff:")) {
    ip = ip.slice(7);
  }
  return ip.toLowerCase();
}

function parseTrustedProxies(explicit) {
  if (Array.isArray(explicit)) {
    return new Set(explicit.map(normalizeIp).filter(Boolean));
  }
  if (typeof explicit === "string") {
    return new Set(
      explicit
        .split(",")
        .map(normalizeIp)
        .filter(Boolean),
    );
  }
  const envVal = process.env.BLOG_TRUSTED_PROXIES;
  if (typeof envVal === "string") {
    return new Set(
      envVal
        .split(",")
        .map(normalizeIp)
        .filter(Boolean),
    );
  }
  // 默认仅信任本机回环反向代理（Caddy / Nginx）
  return new Set(["127.0.0.1", "::1"]);
}

function isValidHeaderIp(candidate) {
  if (!candidate || candidate.length > 64) return false;
  if (/[\s,;]/.test(candidate)) return false;
  return /^[0-9a-f:.]+$/i.test(candidate);
}

export const RATE_LIMIT_DEFAULTS = Object.freeze({
  windowMs: 60_000,
  ipMaxWrites: 180,
  guestMaxWrites: 90,
  globalMaxWrites: 1200,
  maxBuckets: 2000,
});

const EXPLICIT_DISABLE_STRINGS = new Set(["off", "disabled", "false", "0"]);

function parseStrictRateField(raw, { name, defaultValue, min, max, allowDisable = false }) {
  if (raw === undefined) {
    return defaultValue;
  }

  if (allowDisable) {
    if (raw === false || raw === 0) {
      return null;
    }
    if (typeof raw === "string" && EXPLICIT_DISABLE_STRINGS.has(raw.trim().toLowerCase())) {
      return null;
    }
  }

  let parsed = NaN;
  if (typeof raw === "number") {
    if (Number.isFinite(raw) && Number.isInteger(raw)) {
      parsed = raw;
    }
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isSafeInteger(n)) {
        parsed = n;
      }
    }
  }

  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    console.warn(
      `[rate-limit config] invalid ${name}=${JSON.stringify(String(raw))}; falling back to safe default ${defaultValue}`,
    );
    return defaultValue;
  }
  return parsed;
}

/**
 * 统一解析并校验 Demo 限流配置（绝不因 NaN / Infinity / 负数 / 非法字符串导致 fail-open 或内存上限失效）：
 * - windowMs 与 maxBuckets 不可关闭，非法值强制回退安全默认值；
 * - ipMaxWrites / guestMaxWrites / globalMaxWrites 仅接受显式 `0` / `false` / `"off"` / `"disabled"` 关闭，
 *   其余任何非法配置（NaN、Infinity、负数、非数字字符串等）一律回退安全默认值。
 */
export function parseRateLimitConfig(overrides = {}, env = process.env) {
  const cfg = overrides && typeof overrides === "object" ? overrides : {};
  const legacyEnv = env?.BLOG_RATE_LIMIT;

  const windowMs = parseStrictRateField(cfg.windowMs ?? env?.BLOG_RATE_WINDOW_MS, {
    name: "windowMs",
    defaultValue: RATE_LIMIT_DEFAULTS.windowMs,
    min: 1_000,
    max: 86_400_000,
    allowDisable: false,
  });

  const maxBuckets = parseStrictRateField(cfg.maxBuckets ?? env?.BLOG_RATE_MAX_BUCKETS, {
    name: "maxBuckets",
    defaultValue: RATE_LIMIT_DEFAULTS.maxBuckets,
    min: 1,
    max: 1_000_000,
    allowDisable: false,
  });

  const ipMaxWrites = parseStrictRateField(
    cfg.ipMaxWrites ?? env?.BLOG_RATE_LIMIT_IP ?? legacyEnv,
    {
      name: "ipMaxWrites",
      defaultValue: RATE_LIMIT_DEFAULTS.ipMaxWrites,
      min: 1,
      max: 1_000_000,
      allowDisable: true,
    },
  );

  const guestMaxWrites = parseStrictRateField(
    cfg.guestMaxWrites ?? env?.BLOG_RATE_LIMIT_GUEST ?? legacyEnv,
    {
      name: "guestMaxWrites",
      defaultValue: RATE_LIMIT_DEFAULTS.guestMaxWrites,
      min: 1,
      max: 1_000_000,
      allowDisable: true,
    },
  );

  const globalMaxWrites = parseStrictRateField(
    cfg.globalMaxWrites ?? env?.BLOG_RATE_LIMIT_GLOBAL,
    {
      name: "globalMaxWrites",
      defaultValue: RATE_LIMIT_DEFAULTS.globalMaxWrites,
      min: 1,
      max: 10_000_000,
      allowDisable: true,
    },
  );

  return {
    windowMs,
    maxBuckets,
    ipMaxWrites,
    guestMaxWrites,
    globalMaxWrites,
  };
}

/**
 * 固定窗口有界内存限流桶：
 * - 每 key O(1) 内存（仅存 windowStart 与 count）；
 * - 插入前仅按预算扫描最多 64 条最旧桶进行惰性回收，杜绝 O(N) 全表扫描；
 * - 触达 maxBuckets 硬上限时采用安全降级（拒绝新桶而非无界增长或放行）；
 * - 仅当 limit === null（显式关闭）时放行；异常非有限 limit 防御性 fail-closed。
 */
function createBoundedBucketStore({ windowMs, maxBuckets }) {
  const safeWindowMs =
    Number.isSafeInteger(windowMs) && windowMs >= 1_000 ? windowMs : RATE_LIMIT_DEFAULTS.windowMs;
  const safeMaxBuckets =
    Number.isSafeInteger(maxBuckets) && maxBuckets >= 1
      ? maxBuckets
      : RATE_LIMIT_DEFAULTS.maxBuckets;
  const buckets = new Map();
  const SWEEP_BUDGET = 64;

  function sweepExpired(now, budget = SWEEP_BUDGET) {
    let checked = 0;
    for (const [key, entry] of buckets) {
      if (checked++ >= budget) break;
      if (now - entry.windowStart >= safeWindowMs) {
        buckets.delete(key);
      }
    }
  }

  function inspect(key, cost, limit, now) {
    if (limit === null) {
      return { allowed: true, retryAfter: 0 };
    }
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) {
      return {
        allowed: false,
        retryAfter: Math.max(1, Math.ceil(safeWindowMs / 1000)),
        degraded: true,
      };
    }
    const existing = buckets.get(key);
    if (existing) {
      const expired = now - existing.windowStart >= safeWindowMs;
      const currentCount = expired ? 0 : existing.count;
      const windowStart = expired ? now : existing.windowStart;
      if (currentCount + cost > limit) {
        const retryAfter = Math.max(1, Math.ceil((windowStart + safeWindowMs - now) / 1000));
        return { allowed: false, retryAfter };
      }
      return { allowed: true, retryAfter: 0 };
    }

    if (buckets.size >= safeMaxBuckets) {
      sweepExpired(now, SWEEP_BUDGET);
      if (buckets.size >= safeMaxBuckets) {
        return {
          allowed: false,
          retryAfter: Math.max(1, Math.ceil(safeWindowMs / 1000)),
          degraded: true,
        };
      }
    }

    if (cost > limit) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil(safeWindowMs / 1000)) };
    }
    return { allowed: true, retryAfter: 0 };
  }

  function commit(key, cost, now) {
    const existing = buckets.get(key);
    if (existing) {
      const expired = now - existing.windowStart >= safeWindowMs;
      const next = expired
        ? { windowStart: now, count: cost }
        : { windowStart: existing.windowStart, count: existing.count + cost };
      // 刷新至队尾，保持最旧访问在前以便有界清理
      buckets.delete(key);
      buckets.set(key, next);
      return;
    }
    if (buckets.size >= safeMaxBuckets) {
      sweepExpired(now, SWEEP_BUDGET);
      if (buckets.size >= safeMaxBuckets) return;
    }
    buckets.set(key, { windowStart: now, count: cost });
  }

  return {
    inspect,
    commit,
    size: () => buckets.size,
  };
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
  trustedProxies,
  rateLimit = {},
  nowFn = () => Date.now(),
}) {
  const tokenFile = path.join(rootDir, "token");
  const protectedFile = path.join(rootDir, "protected.json");
  const normalizedBase = String(basePath || "").replace(/\/+$/, "");
  const apiCookiePath = `${normalizedBase}/api`;
  const trustedProxySet = parseTrustedProxies(trustedProxies);

  function isTrustedProxy(req) {
    const remote = normalizeIp(req.socket?.remoteAddress);
    return Boolean(remote && trustedProxySet.has(remote));
  }

  function isHttpsRequest(req) {
    if (Boolean(req.socket?.encrypted)) return true;
    if (!isTrustedProxy(req)) return false;
    const proto = String(req.headers?.["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    return proto === "https";
  }

  function resolveClientIp(req) {
    const remote = normalizeIp(req.socket?.remoteAddress);
    if (remote && trustedProxySet.has(remote)) {
      const realIp = normalizeIp(req.headers?.["x-real-ip"]);
      if (isValidHeaderIp(realIp)) {
        return realIp;
      }
      const xff = String(req.headers?.["x-forwarded-for"] || "");
      if (xff) {
        const parts = xff
          .split(",")
          .map(normalizeIp)
          .filter(isValidHeaderIp);
        // 从右向左寻找首个非可信代理 IP，防止客户端伪造前置 XFF 项
        for (let i = parts.length - 1; i >= 0; i--) {
          if (!trustedProxySet.has(parts[i])) {
            return parts[i];
          }
        }
        if (parts.length > 0) return parts[0];
      }
    }
    return remote || "unknown";
  }

  function redactGuestId(guestId) {
    const str = String(guestId || "").trim();
    if (!str) return "none";
    return str.length <= 8 ? `${str.slice(0, 4)}***` : `${str.slice(0, 8)}...`;
  }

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
    if (!noAuth) return { guestId: "", setCookie: null, isNew: false };
    const cookies = parseCookies(req);
    const raw = cookies.get(GUEST_COOKIE);
    const verified = raw ? verifySigned(raw) : null;
    if (verified && /^[a-zA-Z0-9_-]{8,64}$/.test(verified)) {
      return { guestId: verified, setCookie: null, isNew: false };
    }
    const freshId = crypto.randomUUID();
    const setCookie = formatCookie(GUEST_COOKIE, signPayload(freshId), {
      cookiePath: apiCookiePath,
      sameSite: "Lax",
      maxAge: COOKIE_MAX_AGE,
      secure: isHttpsRequest(req),
    });
    return { guestId: freshId, setCookie, isNew: true };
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

  // Demo 三层有界限流（全局保护 + IP 级独立桶 + 已签名访客级独立桶）
  const parsedRate = parseRateLimitConfig(rateLimit, process.env);
  const RATE_WINDOW_MS = parsedRate.windowMs;
  const IP_MAX_WRITES = parsedRate.ipMaxWrites;
  const GUEST_MAX_WRITES = parsedRate.guestMaxWrites;
  const GLOBAL_MAX_WRITES = parsedRate.globalMaxWrites;
  const MAX_BUCKETS = parsedRate.maxBuckets;

  const ipBuckets = createBoundedBucketStore({ windowMs: RATE_WINDOW_MS, maxBuckets: MAX_BUCKETS });
  const guestBuckets = createBoundedBucketStore({ windowMs: RATE_WINDOW_MS, maxBuckets: MAX_BUCKETS });
  const globalBucket = { windowStart: 0, count: 0 };

  function inspectGlobal(cost, now) {
    if (GLOBAL_MAX_WRITES === null) {
      return { allowed: true, retryAfter: 0 };
    }
    if (typeof GLOBAL_MAX_WRITES !== "number" || !Number.isFinite(GLOBAL_MAX_WRITES) || GLOBAL_MAX_WRITES <= 0) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil(RATE_WINDOW_MS / 1000)) };
    }
    const expired = globalBucket.windowStart === 0 || now - globalBucket.windowStart >= RATE_WINDOW_MS;
    const count = expired ? 0 : globalBucket.count;
    const start = expired ? now : globalBucket.windowStart;
    if (count + cost > GLOBAL_MAX_WRITES) {
      const retryAfter = Math.max(1, Math.ceil((start + RATE_WINDOW_MS - now) / 1000));
      return { allowed: false, retryAfter };
    }
    return { allowed: true, retryAfter: 0 };
  }

  function commitGlobal(cost, now) {
    if (GLOBAL_MAX_WRITES === null) return;
    if (globalBucket.windowStart === 0 || now - globalBucket.windowStart >= RATE_WINDOW_MS) {
      globalBucket.windowStart = now;
      globalBucket.count = cost;
    } else {
      globalBucket.count += cost;
    }
  }

  function checkDemoRateLimit(req, guestOrId, options = {}) {
    if (!noAuth) return null;
    const cost = Math.max(1, Math.floor(Number(options.cost ?? 1) || 1));
    const now = nowFn();

    const guestId =
      typeof guestOrId === "string"
        ? guestOrId
        : typeof guestOrId?.guestId === "string"
          ? guestOrId.guestId
          : "";
    const isNewGuest = typeof guestOrId === "object" && guestOrId ? Boolean(guestOrId.isNew) : false;

    // 1. 全局保护阈值
    const globalCheck = inspectGlobal(cost, now);
    if (!globalCheck.allowed) {
      return {
        status: 429,
        error: "rate_limited",
        scope: "global",
        retryAfter: globalCheck.retryAfter,
        message: "Demo 环境当前写入流量较高，请稍后再试。",
      };
    }

    // 2. IP 级限流（完全独立于 guestId / Cookie，防无 Cookie 或伪造 Cookie 绕过）
    const clientIp = resolveClientIp(req);
    const ipCheck = ipBuckets.inspect(clientIp, cost, IP_MAX_WRITES, now);
    if (!ipCheck.allowed) {
      return {
        status: 429,
        error: "rate_limited",
        scope: "ip",
        retryAfter: ipCheck.retryAfter,
        message: "Demo 环境写入过于频繁，请稍后再试。",
      };
    }

    // 3. 访客级限流（仅对已校验签名的存量访客 Cookie 建桶，防止无 Cookie 泛洪污染 guest Map）
    const shouldTrackGuest = Boolean(guestId && !isNewGuest);
    if (shouldTrackGuest) {
      const guestCheck = guestBuckets.inspect(guestId, cost, GUEST_MAX_WRITES, now);
      if (!guestCheck.allowed) {
        return {
          status: 429,
          error: "rate_limited",
          scope: "guest",
          retryAfter: guestCheck.retryAfter,
          message: "Demo 环境写入过于频繁，请稍后再试。",
        };
      }
    }

    // 全部检查通过后再统一扣减额度（避免单访客超限误伤同 NAT 下共享 IP 的其他正常用户）
    commitGlobal(cost, now);
    ipBuckets.commit(clientIp, cost, now);
    if (shouldTrackGuest) {
      guestBuckets.commit(guestId, cost, now);
    }
    return null;
  }

  function getRateLimitStats() {
    return {
      ipBucketCount: ipBuckets.size(),
      guestBucketCount: guestBuckets.size(),
      maxBuckets: MAX_BUCKETS,
      windowMs: RATE_WINDOW_MS,
      ipMaxWrites: IP_MAX_WRITES,
      guestMaxWrites: GUEST_MAX_WRITES,
      globalMaxWrites: GLOBAL_MAX_WRITES,
    };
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
    getRateLimitStats,
    resolveClientIp,
    isHttpsRequest,
    isTrustedProxy,
    redactGuestId,
  };
}
