/**
 * 鉴权与权限控制模块（Token / Guest / Protected 只读保护）。
 */
import crypto from "node:crypto";
import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";

export async function createAuthService({ rootDir, noAuth = false }) {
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
      protectedSlugs = new Set(raw.map(String));
    }
  } catch {
    // 无 protected.json 时默认空集合
  }

  function guestOf(req) {
    return String(req.headers["x-guest-id"] || "");
  }

  function isAuthenticated(req) {
    if (noAuth) return true;
    return (req.headers["authorization"] || "") === `Bearer ${token}`;
  }

  function isProtected(slug) {
    return protectedSlugs.has(slug);
  }

  /**
   * 校验写/删/发布权限，不通过时返回 `{ status, error }`，通过返回 `null`。
   */
  function checkMutationPermission(req, slug, metaEntry, exists) {
    if (isProtected(slug)) {
      return { status: 403, error: "read-only demo" };
    }
    const guest = guestOf(req);
    const owner = metaEntry?.owner || "";
    if (exists && owner && owner !== guest) {
      return { status: 403, error: "not owner" };
    }
    return null;
  }

  return {
    noAuth,
    guestOf,
    isAuthenticated,
    isProtected,
    checkMutationPermission,
  };
}
