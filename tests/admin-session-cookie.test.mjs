import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-session-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

function signCookieWithToken(token, payload) {
  const signingKey = crypto
    .createHash("sha256")
    .update(`tydora-cookie-v1:${token}`)
    .digest();
  const mac = crypto.createHmac("sha256", signingKey).update(payload).digest("base64url");
  return `${payload}.${mac}`;
}

function encodeV1Claims(claims) {
  return `v1.${Buffer.from(JSON.stringify(claims), "utf8").toString("base64url")}`;
}

test("P2-1: Admin session cookie enforces server-side exp, iat skew, signature, legacy cutover, and logout revocation across restart", async () => {
  const env = await createTempEnv();
  let currentNowMs = 1_800_000_000_000; // 1800000000s
  const sessionTtlSec = 3600; // 1 小时

  let server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: false,
    basePath: "",
    buildId: "dev",
    sessionMaxAgeSeconds: sessionTtlSec,
    nowFn: () => currentNowMs,
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const token = (await readFile(path.join(env.rootDir, "token"), "utf8")).trim();

    // 1. 正常登录签发结构化 v1 Cookie，且 Max-Age / Expires 与载荷 exp 一致
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers
      .getSetCookie()
      .find((c) => c.startsWith("tydora_session="));
    assert.ok(setCookie, "must issue tydora_session cookie");
    assert.match(setCookie, new RegExp(`Max-Age=${sessionTtlSec}\\b`));
    const expectedExpires = new Date((1_800_000_000 + sessionTtlSec) * 1000).toUTCString();
    assert.ok(
      setCookie.includes(`Expires=${expectedExpires}`),
      "Cookie Expires attribute must match server-side exp",
    );

    const cookiePair = setCookie.split(";")[0];
    const cookieVal = decodeURIComponent(cookiePair.slice("tydora_session=".length));
    assert.ok(cookieVal.startsWith("v1."), "cookie must use v1 structured payload");

    // 正常有效 Cookie 可访问管理员接口
    const okNotes = await fetch(`${base}/api/notes`, { headers: { cookie: cookiePair } });
    assert.equal(okNotes.status, 200);

    // 2. 篡改载荷（客户端试图自行延长 exp）或篡改签名 -> 401 拒绝
    const dotIdx = cookieVal.lastIndexOf(".");
    const rawMac = cookieVal.slice(dotIdx + 1);
    const extendedClaims = {
      v: 1,
      sub: "admin",
      iat: 1_800_000_000,
      exp: 1_800_000_000 + sessionTtlSec + 9999,
      sid: "0123456789abcdef0123456789abcdef",
    };
    const tamperedPayloadCookie = `tydora_session=${encodeURIComponent(`${encodeV1Claims(extendedClaims)}.${rawMac}`)}`;
    const tamperedRes = await fetch(`${base}/api/notes`, { headers: { cookie: tamperedPayloadCookie } });
    assert.equal(tamperedRes.status, 401, "tampered payload must be rejected");

    const badSigCookie = `tydora_session=${encodeURIComponent(`${cookieVal.slice(0, dotIdx)}.badmacvalue`)}`;
    const badSigRes = await fetch(`${base}/api/notes`, { headers: { cookie: badSigCookie } });
    assert.equal(badSigRes.status, 401, "tampered MAC must be rejected");

    // 3. 签名合法但已过期的 Cookie（推进服务端时钟超过 exp）-> 401 拒绝
    currentNowMs = (1_800_000_000 + sessionTtlSec) * 1000;
    const expiredByClock = await fetch(`${base}/api/notes`, { headers: { cookie: cookiePair } });
    assert.equal(expiredByClock.status, 401, "cookie must be rejected once now >= exp");

    // 恢复时钟，继续测试其他载荷边界
    currentNowMs = 1_800_000_000_000;

    // 显式构造签名合法但已过期的历史载荷
    const signedExpired = signCookieWithToken(
      token,
      encodeV1Claims({
        v: 1,
        sub: "admin",
        iat: 1_799_990_000,
        exp: 1_799_993_600,
        sid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      }),
    );
    const expiredPayloadRes = await fetch(`${base}/api/notes`, {
      headers: { cookie: `tydora_session=${encodeURIComponent(signedExpired)}` },
    });
    assert.equal(expiredPayloadRes.status, 401, "validly signed expired cookie must be rejected");

    // 4. iat 位于未来且超出容忍时钟偏差（> 300s）-> 401 拒绝
    const futureIat = signCookieWithToken(
      token,
      encodeV1Claims({
        v: 1,
        sub: "admin",
        iat: 1_800_000_000 + 600,
        exp: 1_800_000_000 + 600 + sessionTtlSec,
        sid: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      }),
    );
    const futureRes = await fetch(`${base}/api/notes`, {
      headers: { cookie: `tydora_session=${encodeURIComponent(futureIat)}` },
    });
    assert.equal(futureRes.status, 401, "future iat beyond skew tolerance must be rejected");

    // 5. 签名合法但 TTL 超过服务端上限 / 错误 sub -> 401 拒绝
    const overlongTtl = signCookieWithToken(
      token,
      encodeV1Claims({
        v: 1,
        sub: "admin",
        iat: 1_800_000_000,
        exp: 1_800_000_000 + sessionTtlSec + 10,
        sid: "cccccccccccccccccccccccccccccccc",
      }),
    );
    assert.equal(
      (await fetch(`${base}/api/notes`, { headers: { cookie: `tydora_session=${encodeURIComponent(overlongTtl)}` } })).status,
      401,
      "exp-iat exceeding configured TTL must be rejected",
    );

    const wrongSub = signCookieWithToken(
      token,
      encodeV1Claims({
        v: 1,
        sub: "guest",
        iat: 1_800_000_000,
        exp: 1_800_000_000 + 600,
        sid: "dddddddddddddddddddddddddddddddd",
      }),
    );
    assert.equal(
      (await fetch(`${base}/api/notes`, { headers: { cookie: `tydora_session=${encodeURIComponent(wrongSub)}` } })).status,
      401,
      "non-admin sub must be rejected",
    );

    // 6. 旧版本 admin:<ts>:<hex> Cookie 迁移行为：强制拒绝，要求重新登录换发 v1 结构化 Cookie
    const legacyCookie = signCookieWithToken(token, `admin:${currentNowMs}:deadbeefcafebabe`);
    const legacyRes = await fetch(`${base}/api/notes`, {
      headers: { cookie: `tydora_session=${encodeURIComponent(legacyCookie)}` },
    });
    assert.equal(legacyRes.status, 401, "legacy admin:... cookie without exp/sid must be rejected");

    // 7. 主动退出登录：清理浏览器 Cookie + 服务端撤销 sid，复制的旧 Cookie 不可重放（含重启后持久化）
    const stillValid = await fetch(`${base}/api/notes`, { headers: { cookie: cookiePair } });
    assert.equal(stillValid.status, 200);

    const logoutRes = await fetch(`${base}/api/auth/logout`, {
      method: "POST",
      headers: { cookie: cookiePair },
    });
    assert.equal(logoutRes.status, 200);
    const clearSetCookie = logoutRes.headers
      .getSetCookie()
      .find((c) => c.startsWith("tydora_session="));
    assert.ok(clearSetCookie);
    assert.match(clearSetCookie, /Max-Age=0\b/);
    assert.match(clearSetCookie, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);

    // 重放已撤销的旧 Cookie -> 401
    const replayRes = await fetch(`${base}/api/notes`, { headers: { cookie: cookiePair } });
    assert.equal(replayRes.status, 401, "revoked session cookie must be rejected after logout");
    const statusAfterLogout = await (
      await fetch(`${base}/api/auth/status`, { headers: { cookie: cookiePair } })
    ).json();
    assert.equal(statusAfterLogout.authenticated, false);

    // 重启服务后，撤销记录依然生效
    await new Promise((resolve) => server.close(resolve));
    server = await startBlogServer({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      port: 0,
      noAuth: false,
      basePath: "",
      buildId: "dev",
      sessionMaxAgeSeconds: sessionTtlSec,
      nowFn: () => currentNowMs,
    });
    const baseAfterRestart = `http://127.0.0.1:${server.address().port}`;
    const replayAfterRestart = await fetch(`${baseAfterRestart}/api/notes`, {
      headers: { cookie: cookiePair },
    });
    assert.equal(
      replayAfterRestart.status,
      401,
      "revoked sid must remain rejected after server restart",
    );

    // 重新登录生成全新 sid -> 正常通过
    const reloginRes = await fetch(`${baseAfterRestart}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(reloginRes.status, 200);
    const newCookie = reloginRes.headers
      .getSetCookie()
      .find((c) => c.startsWith("tydora_session="))
      .split(";")[0];
    assert.notEqual(newCookie, cookiePair);
    const newSessionOk = await fetch(`${baseAfterRestart}/api/notes`, {
      headers: { cookie: newCookie },
    });
    assert.equal(newSessionOk.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
