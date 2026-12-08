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

    // 2. 更新已有文章但缺少 revision/docId 或非法值（0 / 负数 / 小数 / 字符串 / null / 仅传 revision 不传 docId）全部返回 428
    const invalidBodies = [
      { title: "无版本号", md: "bad" },
      { title: "仅传 revision 缺 docId", md: "bad", expectedRevision: 1 },
      { title: "仅传 docId 缺 revision", md: "bad", expectedDocId: winner.docId },
      { title: "docId 为数字", md: "bad", expectedRevision: 1, expectedDocId: 12345 },
      { title: "docId 为空串", md: "bad", expectedRevision: 1, expectedDocId: "" },
      { title: "docId 为空白", md: "bad", expectedRevision: 1, expectedDocId: "   " },
      { title: "docId 为 null", md: "bad", expectedRevision: 1, expectedDocId: null },
      { title: "docId 为对象", md: "bad", expectedRevision: 1, expectedDocId: { id: winner.docId } },
      { title: "零", md: "bad", expectedRevision: 0, expectedDocId: winner.docId },
      { title: "负数", md: "bad", expectedRevision: -1, expectedDocId: winner.docId },
      { title: "小数", md: "bad", expectedRevision: 1.5, expectedDocId: winner.docId },
      { title: "字符串", md: "bad", expectedRevision: "1", expectedDocId: winner.docId },
      { title: "null", md: "bad", expectedRevision: null, expectedDocId: winner.docId },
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

    // 4. 正确 expectedRevision + expectedDocId 更新成功，revision 严格递增为 2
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
      body: JSON.stringify({
        title: "旧覆写",
        md: "stale",
        expectedRevision: 1,
        expectedDocId: winner.docId,
      }),
    });
    assert.equal(staleUpdate.status, 409);
    const staleBody = await staleUpdate.json();
    assert.equal(staleBody.serverRevision, 2);

    // 6. 使用完整强 ETag If-Match 更新成功 -> revision 递增为 3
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

    // 7. 两个并发更新携带相同 revision=3 + docId -> 严格 1 成功 1 冲突
    const [p1, p2] = await Promise.all([
      fetch(`${base}/api/notes/strict-doc`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({
          title: "并发 1",
          md: "m1",
          expectedRevision: 3,
          expectedDocId: winner.docId,
        }),
      }),
      fetch(`${base}/api/notes/strict-doc`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({
          title: "并发 2",
          md: "m2",
          expectedRevision: 3,
          expectedDocId: winner.docId,
        }),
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

test("A4: mandatory docId lifecycle enforcement prevents revision-only bypass on recreated slug and validates strong If-Match ETag conflicts", async () => {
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
    const base = `http://127.0.0.1:${server.address().port}/demo`;

    // 1. 创建文章 A，revision=1，记录 docId=A
    const createA = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "lifecycle-slug", title: "文章 A", md: "A 的正文" }),
    });
    assert.equal(createA.status, 201);
    const docA = await createA.json();
    const cookie = extractCookieHeader(createA);
    assert.equal(docA.revision, 1);

    // 2. 删除文章 A
    const delA = await fetch(`${base}/api/notes/lifecycle-slug`, {
      method: "DELETE",
      headers: { cookie },
    });
    assert.equal(delA.status, 200);

    // 3. 创建同名文章 B，revision=1，记录 docId=B（与 A 不同）
    const createB = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "lifecycle-slug", title: "文章 B", md: "B 的神圣正文" }),
    });
    assert.equal(createB.status, 201);
    const docB = await createB.json();
    const etagB = createB.headers.get("etag");
    assert.equal(docB.revision, 1);
    assert.notEqual(docB.docId, docA.docId);

    // 4. 发送旧请求，仅携带 expectedRevision=1，不带 docId -> 必须返回 428，绝不能覆盖 B！
    const revOnlyPut = await fetch(`${base}/api/notes/lifecycle-slug`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ title: "试图绕过", md: "旧请求覆盖 B", expectedRevision: 1 }),
    });
    assert.equal(revOnlyPut.status, 428, "revision-only PUT without expectedDocId must be rejected with 428");

    // 5. 发送旧请求携带 docId=A + expectedRevision=1 -> 必须返回 409 doc_replaced
    const oldDocIdPut = await fetch(`${base}/api/notes/lifecycle-slug`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        title: "旧代覆盖",
        md: "旧代 A 覆写 B",
        expectedRevision: 1,
        expectedDocId: docA.docId,
      }),
    });
    assert.equal(oldDocIdPut.status, 409);
    const oldDocIdBody = await oldDocIdPut.json();
    assert.equal(oldDocIdBody.reason, "doc_replaced");

    // 6. 非法 ETag（弱 ETag、仅数字、通配符、缺引号、多值）全部被 428 拒绝
    const badEtags = [
      `W/"${docB.docId}:1"`,
      `"1"`,
      `*`,
      `${docB.docId}:1`,
      `"${docB.docId}:1", "${docA.docId}:1"`,
      `""`,
      `"bad-format"`,
    ];
    for (const bad of badEtags) {
      const r = await fetch(`${base}/api/notes/lifecycle-slug`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie, "if-match": bad },
        body: JSON.stringify({ title: "非法 ETag", md: "bad" }),
      });
      assert.equal(r.status, 428, `invalid If-Match ${bad} must be rejected with 428`);
    }

    // 7. If-Match 与请求体版本信息冲突 -> 必须返回 400，不得静默择一
    const conflictRev = await fetch(`${base}/api/notes/lifecycle-slug`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie, "if-match": etagB },
      body: JSON.stringify({ title: "头体冲突", md: "x", expectedRevision: 999 }),
    });
    assert.equal(conflictRev.status, 400);
    assert.equal((await conflictRev.json()).error, "precondition_conflict");

    const conflictDocId = await fetch(`${base}/api/notes/lifecycle-slug`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie, "if-match": etagB },
      body: JSON.stringify({ title: "头体冲突", md: "x", expectedDocId: docA.docId }),
    });
    assert.equal(conflictDocId.status, 400);
    assert.equal((await conflictDocId.json()).error, "precondition_conflict");

    // 8. 确认经过上述所有非法/旧代尝试后，B 的正文完全未被改动
    const checkB = await (
      await fetch(`${base}/api/notes/lifecycle-slug`, { headers: { cookie } })
    ).json();
    assert.equal(checkB.md, "B 的神圣正文");
    assert.equal(checkB.revision, 1);

    // 9. 使用完整强 If-Match ETag（或与 body 一致）更新 B 成功 -> revision=2
    const validIfMatch = await fetch(`${base}/api/notes/lifecycle-slug`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie, "if-match": etagB },
      body: JSON.stringify({
        title: "文章 B v2",
        md: "B 的合法更新",
        expectedRevision: 1,
        expectedDocId: docB.docId,
      }),
    });
    assert.equal(validIfMatch.status, 200);
    assert.equal((await validIfMatch.json()).revision, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
