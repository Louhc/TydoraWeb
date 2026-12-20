import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createEncryptionRecord,
  encryptStaticPayload,
  verifyArticlePassword,
} from "../server/encryption.mjs";
import { startBlogServer } from "../server/index.mjs";

test("encryption record never stores plaintext password and verifies in constant time", () => {
  const secret = "My-Super-Secret-Pass-2026!";
  const rec = createEncryptionRecord(secret);
  const serialized = JSON.stringify(rec);
  assert.doesNotMatch(serialized, /My-Super-Secret-Pass-2026!/);
  assert.equal(verifyArticlePassword(rec, secret), true);
  assert.equal(verifyArticlePassword(rec, "wrong-password"), false);
  assert.equal(verifyArticlePassword(rec, ""), false);

  const payload = encryptStaticPayload(rec, { bodyHtml: "<p>机密正文内容</p>", hasMath: false });
  const payloadStr = JSON.stringify(payload);
  assert.doesNotMatch(payloadStr, /机密正文内容/);
  assert.doesNotMatch(payloadStr, /My-Super-Secret-Pass-2026!/);
  assert.equal(payload.key, undefined);
  assert.equal(payload.keyHash, undefined);
});

test("article encryption API enforces admin-only disable, locks GET/PUT/search, and encrypts published HTML", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-enc-api-"));
  const rootDir = path.join(tmp, "blog");
  const staticDir = path.join(tmp, "static");
  const adminToken = "test-admin-secret-token-123456";
  const adminTokenFile = path.join(tmp, "admin.token");
  await writeFile(adminTokenFile, `${adminToken}\n`, "utf8");
  const server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    adminTokenFile,
    buildId: "dev",
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { "content-type": "application/json", "x-client-version": "dev" };
    const secretNeedle = "TOP_SECRET_PLAIN_CONTENT_987654";
    const password = "Vault-Password-42!";

    // 1. Create & publish note
    const created = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        slug: "secret-note",
        title: "机密笔记",
        md: `---\ntitle: 机密笔记\ntags: [private]\n---\n\n${secretNeedle}\n`,
      }),
    });
    assert.equal(created.status, 201);
    const createdData = await created.json();

    const pub = await fetch(`${base}/api/publish`, {
      method: "POST",
      headers,
      body: JSON.stringify({ slug: "secret-note" }),
    });
    assert.equal(pub.status, 200);

    // 2. Enable encryption with custom publicTitle to hide real title
    const encRes = await fetch(`${base}/api/notes/encrypt`, {
      method: "POST",
      headers,
      body: JSON.stringify({ slug: "secret-note", encrypted: true, password, publicTitle: "私密日记 #1" }),
    });
    assert.equal(encRes.status, 200);
    const encData = await encRes.json();
    assert.equal(encData.encrypted, true);
    assert.equal(encData.publicTitle, "私密日记 #1");
    assert.ok(encData.unlockToken);

    // Verify meta.json does NOT contain plaintext password
    const metaRaw = await readFile(path.join(rootDir, "meta.json"), "utf8");
    assert.doesNotMatch(metaRaw, /Vault-Password-42!/);

    // 3. List notes exposes encrypted=true and masked publicTitle without leaking encryption object or real title
    const list = await (await fetch(`${base}/api/notes`)).json();
    const item = list.find((n) => n.slug === "secret-note");
    assert.equal(item.encrypted, true);
    assert.equal(item.displayTitle, "私密日记 #1");
    assert.equal(item.encryption, undefined);

    // 4. GET without unlock token returns locked=true, masked title, and empty md
    const lockedGet = await (await fetch(`${base}/api/notes/secret-note`)).json();
    assert.equal(lockedGet.encrypted, true);
    assert.equal(lockedGet.locked, true);
    assert.equal(lockedGet.displayTitle, "私密日记 #1");
    assert.equal(lockedGet.md, "");

    // 5. PUT without unlock token is blocked (423)
    const lockedPut = await fetch(`${base}/api/notes/secret-note`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        title: "机密笔记",
        md: "overwrite attempt",
        expectedRevision: createdData.revision,
        expectedDocId: createdData.docId,
      }),
    });
    assert.equal(lockedPut.status, 423);

    // 6. Global search does not leak encrypted note
    const search = await (await fetch(`${base}/api/search?q=${encodeURIComponent(secretNeedle)}`)).json();
    assert.equal(search.results.some((r) => r.slug === "secret-note"), false);

    // 7. Published static HTML & home page show publicTitle and do NOT contain real title, plaintext content or password
    const postHtml = await readFile(path.join(staticDir, "secret-note.html"), "utf8");
    const homeHtml = await readFile(path.join(staticDir, "index.html"), "utf8");
    assert.match(postHtml, /data-encrypted-gate="1"/);
    assert.match(postHtml, /id="tydora-encrypted-payload"/);
    assert.match(postHtml, /私密日记 #1/);
    assert.doesNotMatch(postHtml, /机密笔记/);
    assert.doesNotMatch(postHtml, new RegExp(secretNeedle));
    assert.doesNotMatch(postHtml, /Vault-Password-42!/);
    assert.match(homeHtml, /私密日记 #1/);
    assert.doesNotMatch(homeHtml, /机密笔记/);
    assert.doesNotMatch(homeHtml, new RegExp(secretNeedle));
    assert.match(homeHtml, /此文章已加密，输入密码后查看/);

    // 8. Wrong password rejected (403); right password unlocks (200)
    const badUnlock = await fetch(`${base}/api/notes/unlock`, {
      method: "POST",
      headers,
      body: JSON.stringify({ slug: "secret-note", password: "wrong" }),
    });
    assert.equal(badUnlock.status, 403);

    const okUnlock = await fetch(`${base}/api/notes/unlock`, {
      method: "POST",
      headers,
      body: JSON.stringify({ slug: "secret-note", password }),
    });
    assert.equal(okUnlock.status, 200);
    const unlocked = await okUnlock.json();
    assert.equal(unlocked.note.locked, false);
    assert.match(unlocked.note.md, new RegExp(secretNeedle));

    // 9. GET with unlock token returns plaintext md
    const authedGet = await (await fetch(`${base}/api/notes/secret-note`, {
      headers: { "x-note-unlock": unlocked.unlockToken },
    })).json();
    assert.equal(authedGet.locked, false);
    assert.match(authedGet.md, new RegExp(secretNeedle));

    // 10. Non-admin CANNOT disable encryption (403)
    const guestDisable = await fetch(`${base}/api/notes/encrypt`, {
      method: "POST",
      headers,
      body: JSON.stringify({ slug: "secret-note", encrypted: false }),
    });
    assert.equal(guestDisable.status, 403);

    // 11. Admin CAN disable encryption (200) and static HTML is restored
    const adminDisable = await fetch(`${base}/api/notes/encrypt`, {
      method: "POST",
      headers: { ...headers, authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ slug: "secret-note", encrypted: false }),
    });
    assert.equal(adminDisable.status, 200);
    const restoredHtml = await readFile(path.join(staticDir, "secret-note.html"), "utf8");
    assert.match(restoredHtml, new RegExp(secretNeedle));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
});
