/**
 * 鉴权与权限控制模块（Token / Guest / Protected 只读保护）。
 */
import crypto from "node:crypto";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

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

export async function createAuthService({ rootDir, noAuth = false, adminTokenFile = "" }) {
  const tokenFile = path.join(rootDir, "token");
  const protectedFile = path.join(rootDir, "protected.json");

  let token = "";
  try {
    token = (await readFile(tokenFile, "utf8")).trim();
  } catch {
    token = crypto.randomBytes(24).toString("hex");
    await writeFile(tokenFile, token + "\n");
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

  function guestOf(req) {
    return String(req.headers["x-guest-id"] || "");
  }

  function isAuthenticated(req) {
    if (noAuth) return true;
    const header = String(req.headers["authorization"] || "");
    if (!header.startsWith("Bearer ")) return false;
    return safeTokenEqual(header.slice(7), token);
  }

  /**
   * 显式校验管理密钥（用于解除只读保护等高危操作，绝不复用浏览器免鉴权/登录头静默放行）：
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

  /**
   * 校验写/删/发布/置顶权限，不通过时返回 `{ status, error, message }`，通过返回 `null`。
   */
  function checkMutationPermission(req, slug, metaEntry, exists) {
    if (isProtected(slug)) {
      return {
        status: 403,
        error: "protected",
        message: "该文章已开启只读保护，请前往设置输入 Token 解除后再修改",
      };
    }
    const guest = guestOf(req);
    const owner = metaEntry?.owner || "";
    if (exists && owner && owner !== guest) {
      return { status: 403, error: "not owner", message: "无权修改他人创建的草稿" };
    }
    return null;
  }

  return {
    noAuth,
    guestOf,
    isAuthenticated,
    verifyAdminToken,
    isProtected,
    listProtected,
    setProtected,
    checkMutationPermission,
  };
}
