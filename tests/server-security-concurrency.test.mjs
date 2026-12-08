import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";

function extractCookieHeader(res) {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-test-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("Demo mode: per-slug mutex prevents concurrent expectedUpdated overwrite, enforces signed guest cookie, blocks external rebuild and SVG upload", async () => {
  const env = await createTempEnv();
  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    // 1. Guest A 通过 POST /api/notes 创建文章并获得服务端签名的 HttpOnly Cookie + revision/docId
    const createRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "race-doc", title: "并发测试", md: "初始内容" }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.ok, true);
    assert.equal(typeof created.updated, "number");
    assert.equal(created.revision, 1);
    assert.ok(typeof created.docId === "string" && created.docId.length > 0);

    const rawSetCookies = createRes.headers.getSetCookie();
    assert.ok(
      rawSetCookies.some((c) => c.startsWith("tydora_demo_guest=") && /HttpOnly/i.test(c)),
      "server must issue HttpOnly signed guest cookie",
    );
    const cookieA = extractCookieHeader(createRes);

    // 2. 并发回归测试：两个并发 PUT 携带相同的 expectedRevision，必须严格 1 成功 1 冲突（409）
    const [r1, r2] = await Promise.all([
      fetch(`${base}/api/notes/race-doc`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({
          title: "并发测试",
          md: "版本 A",
          expectedRevision: created.revision,
          expectedDocId: created.docId,
        }),
      }),
      fetch(`${base}/api/notes/race-doc`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({
          title: "并发测试",
          md: "版本 B",
          expectedRevision: created.revision,
          expectedDocId: created.docId,
        }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], "concurrent same-version writes must yield exactly one 200 and one 409");

    const historyFiles = await readdir(path.join(env.rootDir, ".history", "race-doc"));
    assert.ok(historyFiles.length >= 1, "must record pre-write history snapshot");

    // 3. 列表不可见明文 owner，且共享 Demo 不依赖访客身份做文档授权
    const listRes = await fetch(`${base}/api/notes`);
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    const item = list.find((n) => n.slug === "race-doc");
    assert.ok(item);
    assert.equal("owner" in item, false, "GET /api/notes must not expose plaintext owner");
    assert.equal(item.canEdit, true, "shared demo note must be editable by every guest");

    const spoofRes = await fetch(`${base}/api/notes/race-doc`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "x-guest-id": "spoofed-id",
        cookie: "tydora_demo_guest=forged.badmac",
      },
      body: JSON.stringify({ title: "被篡改", md: "恶意覆盖" }),
    });
    assert.equal(spoofRes.status, 428, "optimistic locking still requires a revision, independent of guest identity");

    // 4. POST /api/rebuild 拒绝外部反代请求，允许本机直连
    const extRebuild = await fetch(`${base}/api/rebuild`, {
      method: "POST",
      headers: { "x-real-ip": "203.0.113.10" },
    });
    assert.equal(extRebuild.status, 403, "proxied public rebuild must be blocked");

    const localRebuild = await fetch(`${base}/api/rebuild`, { method: "POST" });
    assert.equal(localRebuild.status, 200, "direct loopback rebuild must succeed");

    // 5. 禁止上传 SVG 脚本图片
    const svgRes = await fetch(`${base}/api/assets`, {
      method: "POST",
      headers: {
        "content-type": "image/svg+xml",
        "x-filename": "evil.svg",
        cookie: cookieA,
      },
      body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    });
    assert.equal(svgRes.status, 400, "SVG upload must be rejected");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Prod mode: HttpOnly session cookie auth and strict zero-inline-script SSG output with mobile TOC", async () => {
  const env = await createTempEnv();
  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: false,
    basePath: "",
    buildId: "dev",
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const token = (await readFile(path.join(env.rootDir, "token"), "utf8")).trim();

    // 未登录访问 API -> 401
    const unauth = await fetch(`${base}/api/notes`);
    assert.equal(unauth.status, 401);

    // 通过 /api/auth/login 换取 HttpOnly Cookie
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const setCookies = loginRes.headers.getSetCookie();
    assert.ok(
      setCookies.some((c) => c.startsWith("tydora_session=") && /HttpOnly/i.test(c) && /Path=\/api/i.test(c)),
      "prod login must set Path=/api HttpOnly cookie",
    );
    const sessionCookie = extractCookieHeader(loginRes);

    // 仅凭 Cookie（无 Bearer 头）创建并发布含 XSS 与目录的文章
    const createNoteRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessionCookie },
      body: JSON.stringify({
        slug: "hello-csp",
        title: "CSP 验证",
        md: "## 第一章\n\n安全正文 <a href=\"jav&#x61;script:alert(1)\">click</a>\n\n## 第二章\n\n{{Ruby|東京|とうきょう}}",
      }),
    });
    assert.equal(createNoteRes.status, 201);

    const pubRes = await fetch(`${base}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessionCookie },
      body: JSON.stringify({ slug: "hello-csp" }),
    });
    assert.equal(pubRes.status, 200);

    // 获取静态 HTML 验证：严格 CSP 响应头 + 零可执行内联 <script> + 移动端折叠目录
    const pageRes = await fetch(`${base}/hello-csp.html`);
    assert.equal(pageRes.status, 200);
    const csp = pageRes.headers.get("content-security-policy") || "";
    assert.match(csp, /script-src 'self'/, "static HTML must enforce script-src 'self'");

    const html = await pageRes.text();
    // 允许 <script src="..."> 与 <script id="blog-index" type="application/json">，禁止任何可执行内联脚本
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const [, attrs, body] of scriptTags) {
      const isExternal = /\bsrc\s*=/i.test(attrs);
      const isJson = /\btype\s*=\s*["']application\/json["']/i.test(attrs);
      assert.ok(isExternal || isJson, `unexpected inline executable script: <script${attrs}>${body.slice(0, 40)}`);
    }
    assert.doesNotMatch(html, /javascript:/i);
    assert.match(html, /class="mobile-toc"/, "article with headings must render mobile collapsible TOC");
    assert.match(html, /<ruby class="md-ruby">東京/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
