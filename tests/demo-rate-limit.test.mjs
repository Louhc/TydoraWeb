import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { createAuthService } from "../server/auth.mjs";
import { startBlogServer } from "../server/index.mjs";

function extractCookieHeader(res) {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-ratelimit-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("Demo rate limit: unauthenticated requests without cookies or with forged cookies cannot bypass IP limit, and recover after window expires", async () => {
  const env = await createTempEnv();
  let fakeNow = 1_700_000_000_000;
  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    nowFn: () => fakeNow,
    rateLimit: {
      windowMs: 60_000,
      ipMaxWrites: 4,
      guestMaxWrites: 3,
      globalMaxWrites: 100,
      maxBuckets: 50,
    },
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    // 1. 同一 IP 不带 Cookie 连续写请求，超过 IP 阈值（4）后必须返回 429
    for (let i = 0; i < 4; i++) {
      const res = await fetch(`${base}/api/folders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.10",
        },
        body: JSON.stringify({ dir: `nocookie-${i}` }),
      });
      assert.equal(res.status, 200, `request #${i + 1} should pass`);
    }

    const blockedNoCookie = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": "198.51.100.10",
      },
      body: JSON.stringify({ dir: "nocookie-blocked" }),
    });
    assert.equal(blockedNoCookie.status, 429, "5th cookie-less request from same IP must be 429");
    const blockedBody = await blockedNoCookie.json();
    assert.equal(blockedBody.scope, "ip");
    assert.ok(Number(blockedNoCookie.headers.get("retry-after")) >= 1);

    // 2. 每次换不同的伪造 guest Cookie，仍受同一 IP 桶限制，不能绕过
    for (let i = 0; i < 3; i++) {
      const forged = await fetch(`${base}/api/folders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.10",
          cookie: `tydora_demo_guest=forged-${i}.badmac${i}`,
        },
        body: JSON.stringify({ dir: `forged-${i}` }),
      });
      assert.equal(forged.status, 429, "forged cookie must not bypass IP limit");
    }

    // 无 Cookie 泛洪不应污染 guestBuckets
    assert.equal(
      server._services.auth.getRateLimitStats().guestBucketCount,
      0,
      "unverified/fresh guests must not pollute guest bucket map",
    );

    // 3. 时间窗口过期后，合法请求立即恢复
    fakeNow += 60_001;
    const recovered = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": "198.51.100.10",
      },
      body: JSON.stringify({ dir: "recovered-dir" }),
    });
    assert.equal(recovered.status, 200, "IP limit must recover after window expires");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Demo rate limit: verified guest cookie is limited by guest bucket independently of IP ceiling", async () => {
  const env = await createTempEnv();
  let fakeNow = 1_700_000_000_000;
  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    nowFn: () => fakeNow,
    rateLimit: {
      windowMs: 60_000,
      ipMaxWrites: 10,
      guestMaxWrites: 2,
      globalMaxWrites: 100,
      maxBuckets: 50,
    },
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    // 先获取合法签名访客 Cookie（GET 不扣写额度，但会签发 Cookie）
    const initRes = await fetch(`${base}/api/notes`, {
      headers: { "x-real-ip": "198.51.100.20" },
    });
    assert.equal(initRes.status, 200);
    const cookieA = extractCookieHeader(initRes);
    assert.ok(cookieA.includes("tydora_demo_guest="));

    // Guest A 连续写入 2 次成功，第 3 次触发访客级限流（此时 IP 额度远未耗尽）
    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${base}/api/folders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "198.51.100.20",
          cookie: cookieA,
        },
        body: JSON.stringify({ dir: `guest-a-${i}` }),
      });
      assert.equal(r.status, 200);
    }

    const guestBlocked = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": "198.51.100.20",
        cookie: cookieA,
      },
      body: JSON.stringify({ dir: "guest-a-blocked" }),
    });
    assert.equal(guestBlocked.status, 429);
    const body = await guestBlocked.json();
    assert.equal(body.scope, "guest");

    // 同一共享 IP 下的另一正常访客 Guest B 仍可写入（不被 Guest A 误伤）
    const guestB = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": "198.51.100.20",
      },
      body: JSON.stringify({ dir: "guest-b-ok" }),
    });
    assert.equal(guestB.status, 200, "another guest on shared NAT IP should not be blocked by Guest A's guest limit");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Trusted proxy IP & HTTPS boundary: untrusted socket ignores spoofed X-Real-IP / X-Forwarded-For / X-Forwarded-Proto", async () => {
  const env = await createTempEnv();
  let fakeNow = 1_700_000_000_000;

  // 1. 单元测试：默认信任 127.0.0.1，来自公网直连 IP 时必须忽略伪造转发头
  const auth = await createAuthService({
    rootDir: env.rootDir,
    noAuth: true,
    basePath: "/demo",
    nowFn: () => fakeNow,
  });

  const untrustedReq = {
    socket: { remoteAddress: "203.0.113.55", encrypted: false },
    headers: {
      "x-real-ip": "10.0.0.1",
      "x-forwarded-for": "10.0.0.2",
      "x-forwarded-proto": "https",
    },
  };
  assert.equal(auth.resolveClientIp(untrustedReq), "203.0.113.55");
  assert.equal(auth.isHttpsRequest(untrustedReq), false);

  const trustedReq = {
    socket: { remoteAddress: "::ffff:127.0.0.1", encrypted: false },
    headers: {
      "x-real-ip": "198.51.100.88",
      "x-forwarded-proto": "https",
    },
  };
  assert.equal(auth.resolveClientIp(trustedReq), "198.51.100.88");
  assert.equal(auth.isHttpsRequest(trustedReq), true);

  // 2. 集成测试：无信任代理配置（trustedProxies=[]）时，HTTP 客户端伪造不同 X-Real-IP 无法绕过 IP 限流
  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    trustedProxies: [],
    nowFn: () => fakeNow,
    rateLimit: {
      windowMs: 60_000,
      ipMaxWrites: 2,
      guestMaxWrites: 10,
      globalMaxWrites: 100,
      maxBuckets: 50,
    },
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    for (let i = 0; i < 2; i++) {
      const r = await fetch(`${base}/api/folders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": `198.51.100.${i + 1}`,
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({ dir: `direct-${i}` }),
      });
      assert.equal(r.status, 200);
      // 非可信来源伪造 X-Forwarded-Proto: https 时，Cookie 不应带 Secure
      const cookies = r.headers.getSetCookie();
      assert.ok(
        cookies.every((c) => !/;\s*Secure\b/i.test(c)),
        "spoofed X-Forwarded-Proto from untrusted socket must not set Secure cookie",
      );
    }

    // 第 3 次即便继续伪造新的 X-Real-IP，因 socket 为 127.0.0.1 且未信任代理，仍命中同一 IP 桶 -> 429
    const spoofBlocked = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": "198.51.100.99",
      },
      body: JSON.stringify({ dir: "direct-blocked" }),
    });
    assert.equal(spoofBlocked.status, 429, "untrusted socket spoofing X-Real-IP must not bypass IP limit");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Demo rate limit: bucket Map obeys hard maxBuckets memory ceiling and degrades safely under key flood", async () => {
  const env = await createTempEnv();
  let fakeNow = 1_700_000_000_000;
  const MAX_BUCKETS = 10;

  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    nowFn: () => fakeNow,
    rateLimit: {
      windowMs: 60_000,
      ipMaxWrites: 5,
      guestMaxWrites: 5,
      globalMaxWrites: 500,
      maxBuckets: MAX_BUCKETS,
    },
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    let allowedCount = 0;
    let rejectedCount = 0;
    for (let i = 0; i < 30; i++) {
      const r = await fetch(`${base}/api/folders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ dir: `flood-${i}` }),
      });
      if (r.status === 200) allowedCount++;
      else if (r.status === 429) rejectedCount++;
    }

    assert.equal(allowedCount, MAX_BUCKETS, "only up to maxBuckets active IP keys should be admitted");
    assert.equal(rejectedCount, 20, "overflow keys must be safely rejected with 429");
    const stats = server._services.auth.getRateLimitStats();
    assert.ok(
      stats.ipBucketCount <= MAX_BUCKETS,
      `ipBucketCount (${stats.ipBucketCount}) must never exceed maxBuckets (${MAX_BUCKETS})`,
    );

    // 窗口过期后，新请求应惰性清理旧桶并恢复正常接入
    fakeNow += 60_001;
    const afterExpiry = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": "203.0.113.200",
      },
      body: JSON.stringify({ dir: "flood-recovered" }),
    });
    assert.equal(afterExpiry.status, 200);
    assert.ok(server._services.auth.getRateLimitStats().ipBucketCount <= MAX_BUCKETS);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
