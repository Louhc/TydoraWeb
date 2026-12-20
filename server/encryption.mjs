/**
 * 文章密码加密工具（PBKDF2-SHA256 + AES-256-GCM + 会话解锁令牌）。
 *
 * 安全设计：
 * - 密码仅用于一次性 PBKDF2-SHA256（210,000 次迭代）派生 256-bit 密钥，绝不以明文存储、记录或返回；
 * - 即便管理员直接读取 `.meta.json`，也无法从单向派生结果还原明文密码；
 * - 静态发布的加密文章页面不含任何正文明文与派生密钥，仅包含随机 salt / iv 与 AES-256-GCM 密文，
 *   读者在浏览器中通过 WebCrypto PBKDF2 + AES-GCM 本地解密；
 * - 后台查看加密文章通过服务端常量时间校验密码后签发短期 HMAC 解锁令牌，令牌不含密码。
 */
import crypto from "node:crypto";

export const PBKDF2_ITERATIONS = 210_000;
export const UNLOCK_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 天免重复输入密码

export function isValidEncryptionRecord(rec) {
  return Boolean(
    rec &&
      typeof rec === "object" &&
      rec.v === 1 &&
      typeof rec.salt === "string" &&
      /^[0-9a-f]{32}$/i.test(rec.salt) &&
      Number.isInteger(rec.iterations) &&
      rec.iterations >= 100_000 &&
      typeof rec.keyHash === "string" &&
      /^[0-9a-f]{64}$/i.test(rec.keyHash) &&
      typeof rec.key === "string" &&
      rec.key.length > 0,
  );
}

function deriveKey(password, saltHex, iterations) {
  return crypto.pbkdf2Sync(
    String(password),
    Buffer.from(saltHex, "hex"),
    iterations,
    32,
    "sha256",
  );
}

function hashKey(keyBuf) {
  return crypto.createHash("sha256").update(keyBuf).digest("hex");
}

/** 从用户输入的明文密码生成单向加密元数据记录（绝不保存明文密码） */
export function createEncryptionRecord(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const keyBuf = deriveKey(password, salt, PBKDF2_ITERATIONS);
  return {
    v: 1,
    salt,
    iterations: PBKDF2_ITERATIONS,
    keyHash: hashKey(keyBuf),
    key: keyBuf.toString("base64"),
  };
}

/** 常量时间校验用户输入密码是否匹配 */
export function verifyArticlePassword(rec, password) {
  if (!isValidEncryptionRecord(rec) || typeof password !== "string" || !password) {
    return false;
  }
  const candidateBuf = deriveKey(password, rec.salt, rec.iterations);
  const candidateHash = Buffer.from(hashKey(candidateBuf), "hex");
  const expectedHash = Buffer.from(rec.keyHash, "hex");
  if (candidateHash.length !== expectedHash.length) return false;
  return crypto.timingSafeEqual(candidateHash, expectedHash);
}

/** 使用 AES-256-GCM 加密静态发布载荷，输出与浏览器 WebCrypto 兼容的 JSON 对象（不含密钥与明文） */
export function encryptStaticPayload(rec, payloadObj) {
  if (!isValidEncryptionRecord(rec)) {
    throw new Error("invalid encryption record");
  }
  const keyBuf = Buffer.from(rec.key, "base64");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv);
  const plaintext = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    v: 1,
    salt: rec.salt,
    iterations: rec.iterations,
    iv: iv.toString("base64"),
    ct: Buffer.concat([encrypted, authTag]).toString("base64"),
  };
}

/** 签发 30 天后台会话解锁令牌（以文章派生密钥签名、绑定 slug 与 keyHash，重启不失效且不含密码） */
export function mintUnlockToken(slug, rec) {
  if (!isValidEncryptionRecord(rec)) return "";
  const exp = Date.now() + UNLOCK_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ slug, keyHash: rec.keyHash, exp }), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", Buffer.from(rec.key, "base64")).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

/** 校验后台会话解锁令牌 */
export function verifyUnlockToken(token, slug, rec) {
  if (typeof token !== "string" || !token || !slug || !isValidEncryptionRecord(rec)) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto.createHmac("sha256", Buffer.from(rec.key, "base64")).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return (
      parsed.slug === slug &&
      parsed.keyHash === rec.keyHash &&
      typeof parsed.exp === "number" &&
      parsed.exp > Date.now()
    );
  } catch {
    return false;
  }
}
