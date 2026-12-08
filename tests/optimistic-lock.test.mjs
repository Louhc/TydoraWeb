import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";

function extractCookieHeader(res) {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-optlock-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("Optimistic lock (Demo mode): rejects missing/invalid revision, enforces 409 on stale revision, separates POST create vs PUT update, and blocks guest force=true", async () => {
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

    // 0. PUT 不允许隐式新建不存在的文章 -> 404
    const putMissing = await fetch(`${base}/api/notes/non-existent`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "X", md: "Y", expectedRevision: 1 }),
    });
    assert.equal(putMissing.status, 404, "PUT on missing slug must return 404 instead of creating");

    // 1. 两个并发 POST /api/notes 创建同一 slug -> 严格 1 个 201 + 1 个 409
    const [c1, c2] = await Promise.all([
      fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "strict-doc", title: "创建 A", md: "初稿 A" }),
      }),
      fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "strict-doc", title: "创建 B", md: "初稿 B" }),
      }),
    ]);
    assert.deepEqual([c1.status, c2.status].sort((a, b) => a - b), [201, 409]);
    const winnerRes = c1.status === 201 ? c1 : c2;
    const winner = await winnerRes.json();
    const cookieA = extractCookieHeader(winnerRes);
    assert.equal(winner.revision, 1);
    assert.ok(winner.docId);

    // 2. 更新已有文章但缺少 revision 或非法值（0 / 负数 / 小数 / 字符串 / null）全部返回 428
    const invalidBodies = [
      { title: "无版本号", md: "bad" },
      { title: "零", md: "bad", expectedRevision: 0 },
      { title: "负数", md: "bad", expectedRevision: -1 },
      { title: "小数", md: "bad", expectedRevision: 1.5 },
      { title: "字符串", md: "bad", expectedRevision: "1" },
      { title: "null", md: "bad", expectedRevision: null },
    ];
    for (const payload of invalidBodies) {
      const r = await fetch(`${base}/api/notes/strict-doc`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 428, `invalid payload ${JSON.stringify(payload)} must be rejected with 428`);
      const body = await r.json();
      assert.equal(body.error, "precondition_required");
      assert.equal(body.serverRevision, 1);
    }

    // 3. 普通访客传 force: true 不能绕过乐观锁，返回 403
    const guestForce = await fetch(`${base}/api/notes/strict-doc`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ title: "强覆", md: "恶搞", force: true, forceReason: "guest bypass" }),
    });
    assert.equal(guestForce.status, 403, "Demo guest must never be allowed to use force: true");

    // 4. 正确 expectedRevision 更新成功，revision 严格递增为 2
    const okUpdate = await fetch(`${base}/api/notes/strict-doc`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({
        title: "版本 2",
        md: "正文 v2",
        expectedRevision: 1,
        expectedDocId: winner.docId,
      }),
    });
    assert.equal(okUpdate.status, 200);
    const u2 = await okUpdate.json();
    assert.equal(u2.revision, 2);
    const etag2 = okUpdate.headers.get("etag");
    assert.ok(etag2 && etag2.includes(":2"));

    // 5. 使用旧 revision (1) 更新 -> 409 Conflict 并返回最新 serverRevision=2
    const staleUpdate = await fetch(`${base}/api/notes/strict-doc`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ title: "旧覆写", md: "stale", expectedRevision: 1 }),
    });
    assert.equal(staleUpdate.status, 409);
    const staleBody = await staleUpdate.json();
    assert.equal(staleBody.serverRevision, 2);

    // 6. 使用 HTTP If-Match ETag 更新成功 -> revision 递增为 3
    const ifMatchUpdate = await fetch(`${base}/api/notes/strict-doc`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        cookie: cookieA,
        "if-match": etag2,
      },
      body: JSON.stringify({ title: "版本 3", md: "正文 v3 via If-Match" }),
    });
    assert.equal(ifMatchUpdate.status, 200);
    assert.equal((await ifMatchUpdate.json()).revision, 3);

    // 7. 两个并发更新携带相同 revision=3 -> 严格 1 成功 1 冲突
    const [p1, p2] = await Promise.all([
      fetch(`${base}/api/notes/strict-doc`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ title: "并发 1", md: "m1", expectedRevision: 3 }),
      }),
      fetch(`${base}/api/notes/strict-doc`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ title: "并发 2", md: "m2", expectedRevision: 3 }),
      }),
    ]);
    assert.deepEqual([p1.status, p2.status].sort((a, b) => a - b), [200, 409]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Optimistic lock (Prod mode): admin force overwrite requires explicit forceReason and writes audit + history; legacy .tydora files without revision migrate seamlessly", async () => {
  const env = await createTempEnv();

  // 预先在 vault 目录写入一份不带 revision / docId 的历史 .tydora v1 文档
  await mkdir(path.join(env.rootDir, "vault"), { recursive: true });
  await writeFile(
    path.join(env.rootDir, "vault", "legacy-note.tydora"),
    JSON.stringify(
      {
        format: "tydora",
        version: 1,
        title: "历史旧文档",
        created: 1700000000000,
        updated: 1700000001000,
        body: "没有 revision 字段的旧内容",
      },
      null,
      2,
    ),
  );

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

    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookieHeader(loginRes);

    // 1. 读取旧文档：服务端自动补齐 revision=1 与稳定 legacy docId，不破坏磁盘文件
    const getLegacy = await fetch(`${base}/api/notes/legacy-note`, { headers: { cookie } });
    assert.equal(getLegacy.status, 200);
    const legacyDetail = await getLegacy.json();
    assert.equal(legacyDetail.revision, 1);
    assert.ok(legacyDetail.docId && legacyDetail.docId.startsWith("legacy:"));

    // 2. 使用补齐后的 revision=1 正常保存 -> 成功升级至 revision=2 并持久化 docId
    const upgradeRes = await fetch(`${base}/api/notes/legacy-note`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        title: "历史旧文档（已编辑）",
        md: "升级后的正文",
        expectedRevision: legacyDetail.revision,
        expectedDocId: legacyDetail.docId,
      }),
    });
    assert.equal(upgradeRes.status, 200);
    const upgraded = await upgradeRes.json();
    assert.equal(upgraded.revision, 2);
    assert.equal(upgraded.docId, legacyDetail.docId);

    // 3. 管理员强制覆盖缺少 forceReason -> 400
    const forceNoReason = await fetch(`${base}/api/notes/legacy-note`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ title: "强覆无原因", md: "x", force: true }),
    });
    assert.equal(forceNoReason.status, 400);

    // 4. 管理员提供合法会话 + 明确 forceReason -> 200 成功、记录 force 历史快照与审计日志
    const forceOk = await fetch(`${base}/api/notes/legacy-note`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        title: "管理员强制修复",
        md: "修复后的最终正文",
        force: true,
        forceReason: "manual conflict recovery by admin",
      }),
    });
    assert.equal(forceOk.status, 200);
    const forced = await forceOk.json();
    assert.equal(forced.revision, 3);

    const auditLog = server._services.vault.getAuditLog();
    assert.equal(auditLog.length, 1);
    assert.equal(auditLog[0].action, "force_overwrite");
    assert.equal(auditLog[0].slug, "legacy-note");
    assert.equal(auditLog[0].prevRevision, 2);
    assert.equal(auditLog[0].nextRevision, 3);

    const historyFiles = await readdir(path.join(env.rootDir, ".history", "legacy-note"));
    assert.ok(
      historyFiles.some((f) => f.includes("-force.tydora")),
      "admin force overwrite must save a dedicated -force history snapshot",
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
