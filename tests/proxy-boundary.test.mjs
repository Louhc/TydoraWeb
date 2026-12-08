import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-proxy-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("Deploy proxy configs: Nginx listens strictly on loopback 3081 and Caddy overwrites X-Real-IP / X-Forwarded-Proto", async () => {
  const nginxConf = await readFile(path.join(REPO_ROOT, "deploy", "nginx", "homepage.conf"), "utf8");
  const caddyfile = await readFile(path.join(REPO_ROOT, "deploy", "caddy", "Caddyfile"), "utf8");

  // 禁止通配监听 3081
  assert.doesNotMatch(nginxConf, /^\s*listen\s+3081\s*;/m, "Nginx must not listen on wildcard IPv4 3081");
  assert.doesNotMatch(nginxConf, /^\s*listen\s+\[::\]:3081\s*;/m, "Nginx must not listen on wildcard IPv6 3081");

  // 强制回环监听
  assert.match(nginxConf, /^\s*listen\s+127\.0\.0\.1:3081\s*;/m, "Nginx must listen on 127.0.0.1:3081");
  assert.match(nginxConf, /^\s*set_real_ip_from\s+127\.0\.0\.1\s*;/m, "Nginx must trust loopback Caddy real_ip");
  assert.match(nginxConf, /^\s*real_ip_header\s+X-Real-IP\s*;/m, "Nginx must use X-Real-IP from Caddy");
  assert.match(nginxConf, /proxy_set_header\s+X-Real-IP\s+\$remote_addr\s*;/);

  // Caddy 必须覆盖转发头至 127.0.0.1:3081
  assert.match(caddyfile, /reverse_proxy\s+127\.0\.0\.1:3081/);
  assert.match(caddyfile, /header_up\s+X-Forwarded-Proto\s+\{scheme\}/);
  assert.match(caddyfile, /header_up\s+X-Real-IP\s+\{remote_host\}/);
});

test("Cookie security attributes: Secure/HttpOnly/SameSite/Path respect trusted HTTPS proxy vs direct HTTP", async () => {
  const prodEnv = await createTempEnv();
  const demoEnv = await createTempEnv();

  const prodServer = await startBlogServer({
    rootDir: prodEnv.rootDir,
    staticDir: prodEnv.staticDir,
    assetsDir: prodEnv.assetsDir,
    port: 0,
    noAuth: false,
    basePath: "",
    buildId: "dev",
  });

  const demoServer = await startBlogServer({
    rootDir: demoEnv.rootDir,
    staticDir: demoEnv.staticDir,
    assetsDir: demoEnv.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });

  try {
    const prodBase = `http://127.0.0.1:${prodServer.address().port}`;
    const demoBase = `http://127.0.0.1:${demoServer.address().port}/demo`;
    const prodToken = (await readFile(path.join(prodEnv.rootDir, "token"), "utf8")).trim();

    // 1. Prod 经可信 HTTPS 反代登录 -> tydora_session 含 HttpOnly + SameSite=Strict + Path=/api + Secure
    const httpsLogin = await fetch(`${prodBase}/api/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-proto": "https",
        "x-real-ip": "198.51.100.42",
      },
      body: JSON.stringify({ token: prodToken }),
    });
    assert.equal(httpsLogin.status, 200);
    const prodCookieHttps = httpsLogin.headers
      .getSetCookie()
      .find((c) => c.startsWith("tydora_session="));
    assert.ok(prodCookieHttps);
    assert.match(prodCookieHttps, /HttpOnly/i);
    assert.match(prodCookieHttps, /SameSite=Strict/i);
    assert.match(prodCookieHttps, /Path=\/api\b/i);
    assert.match(prodCookieHttps, /;\s*Secure\b/i);

    // 2. Prod 本地 HTTP 直连（无 X-Forwarded-Proto）-> 不设 Secure，避免本地 HTTP 无法携带 Cookie
    const httpLogin = await fetch(`${prodBase}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: prodToken }),
    });
    assert.equal(httpLogin.status, 200);
    const prodCookieHttp = httpLogin.headers
      .getSetCookie()
      .find((c) => c.startsWith("tydora_session="));
    assert.ok(prodCookieHttp);
    assert.doesNotMatch(prodCookieHttp, /;\s*Secure\b/i);

    // 3. Demo 经可信 HTTPS 反代访问 -> tydora_demo_guest 含 HttpOnly + SameSite=Lax + Path=/demo/api + Secure
    const demoHttps = await fetch(`${demoBase}/api/notes`, {
      headers: {
        "x-forwarded-proto": "https",
        "x-real-ip": "198.51.100.42",
      },
    });
    assert.equal(demoHttps.status, 200);
    const guestCookieHttps = demoHttps.headers
      .getSetCookie()
      .find((c) => c.startsWith("tydora_demo_guest="));
    assert.ok(guestCookieHttps);
    assert.match(guestCookieHttps, /HttpOnly/i);
    assert.match(guestCookieHttps, /SameSite=Lax/i);
    assert.match(guestCookieHttps, /Path=\/demo\/api\b/i);
    assert.match(guestCookieHttps, /;\s*Secure\b/i);
  } finally {
    await new Promise((resolve) => prodServer.close(resolve));
    await new Promise((resolve) => demoServer.close(resolve));
    await rm(prodEnv.tmp, { recursive: true, force: true });
    await rm(demoEnv.tmp, { recursive: true, force: true });
  }
});
