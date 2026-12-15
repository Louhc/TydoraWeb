import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startBlogServer } from "../server/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function extractCookieHeader(res) {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-protect-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("P2-2: Demo enables protection without admin key like Prod; unlocking still requires admin key; protected notes block all mutations", async () => {
  const env = await createTempEnv();
  const extraAdminTokenFile = path.join(env.tmp, "prod-admin-token");
  const prodAdminToken = "prod-master-secret-token-for-demo-admin";
  await writeFile(extraAdminTokenFile, `${prodAdminToken}\n`, "utf8");

  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    adminTokenFile: extraAdminTokenFile,
    buildId: "dev",
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}/demo`;

    // 1. 普通 Demo 访客创建一篇草稿
    const createRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "box/guest-draft", title: "访客草稿", md: "原始草稿内容" }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    const guestCookie = extractCookieHeader(createRes);

    // 2. Demo 模式下无需管理密钥即可直接开启只读保护（与 Prod 行为一致）
    const guestLock = await fetch(`${base}/api/notes/protect`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: guestCookie },
      body: JSON.stringify({ slug: "box/guest-draft", protected: true }),
    });
    assert.equal(guestLock.status, 200, "Demo should allow enabling protection without admin key");
    assert.equal((await guestLock.json()).protected, true);

    // 3. 开启只读保护后，编辑/置顶/移动/删除/发布/取消发布/目录变更全部被 403 拒绝
    const editProtected = await fetch(`${base}/api/notes/box/guest-draft`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${prodAdminToken}`,
      },
      body: JSON.stringify({
        title: "尝试改写受保护文章",
        md: "forbidden",
        expectedRevision: created.revision,
        expectedDocId: created.docId,
      }),
    });
    assert.equal(editProtected.status, 403);

    const pinProtected = await fetch(`${base}/api/notes/pin`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${prodAdminToken}` },
      body: JSON.stringify({ slug: "box/guest-draft", pinned: true }),
    });
    assert.equal(pinProtected.status, 403);

    const renameProtected = await fetch(`${base}/api/notes/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${prodAdminToken}` },
      body: JSON.stringify({ from: "box/guest-draft", to: "box/moved-draft" }),
    });
    assert.equal(renameProtected.status, 403);

    const publishProtected = await fetch(`${base}/api/publish`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${prodAdminToken}` },
      body: JSON.stringify({ slug: "box/guest-draft" }),
    });
    assert.equal(publishProtected.status, 403);

    const unpublishProtected = await fetch(`${base}/api/unpublish/box/guest-draft`, {
      method: "POST",
      headers: { authorization: `Bearer ${prodAdminToken}` },
    });
    assert.equal(unpublishProtected.status, 403);

    const deleteProtected = await fetch(`${base}/api/notes/box/guest-draft`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${prodAdminToken}` },
    });
    assert.equal(deleteProtected.status, 403);

    const renameFolderProtected = await fetch(`${base}/api/folders/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${prodAdminToken}` },
      body: JSON.stringify({ from: "box", to: "box-moved" }),
    });
    assert.equal(renameFolderProtected.status, 403);

    const deleteFolderProtected = await fetch(`${base}/api/folders/delete`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${prodAdminToken}` },
      body: JSON.stringify({ dir: "box" }),
    });
    assert.equal(deleteFolderProtected.status, 403);

    // 4. 未提供管理密钥或提供错误密钥时，不能解除只读保护
    const guestUnlockNoToken = await fetch(`${base}/api/notes/protect`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: guestCookie },
      body: JSON.stringify({ slug: "box/guest-draft", protected: false }),
    });
    assert.equal(guestUnlockNoToken.status, 403);

    const guestUnlock = await fetch(`${base}/api/notes/protect`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: guestCookie },
      body: JSON.stringify({ slug: "box/guest-draft", protected: false, token: "wrong" }),
    });
    assert.equal(guestUnlock.status, 403);

    // 5. 提供有效管理密钥（body.token）解除保护后：普通访客与管理员都可继续共享编辑
    const adminUnlock = await fetch(`${base}/api/notes/protect`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: guestCookie },
      body: JSON.stringify({ slug: "box/guest-draft", protected: false, token: prodAdminToken }),
    });
    assert.equal(adminUnlock.status, 200);
    assert.equal((await adminUnlock.json()).protected, false);

    const guestAfterUnlock = await fetch(`${base}/api/notes/box/guest-draft`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: guestCookie },
      body: JSON.stringify({
        title: "访客继续编辑",
        md: "unlocked and editable",
        expectedRevision: created.revision,
        expectedDocId: created.docId,
      }),
    });
    assert.equal(guestAfterUnlock.status, 200, "unlocked demo note remains shared-editable");
    const guestEditedAgain = await guestAfterUnlock.json();

    const adminAfterUnlock = await fetch(`${base}/api/notes/box/guest-draft`, {
      method: "PUT",
      headers: { "content-type": "application/json", authorization: `Bearer ${prodAdminToken}` },
      body: JSON.stringify({
        title: "管理员更新",
        md: "admin edit ok",
        expectedRevision: guestEditedAgain.revision,
        expectedDocId: guestEditedAgain.docId,
      }),
    });
    assert.equal(adminAfterUnlock.status, 200, "admin can edit after unlocking");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P2-2: Prod and Demo share identical protection UI flow (no-token enable, token-gated unlock)", async () => {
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
    const base = `http://127.0.0.1:${server.address().port}`;
    const token = (await readFile(path.join(env.rootDir, "token"), "utf8")).trim();

    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookieHeader(loginRes);

    const createRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "prod-doc", title: "正式文章", md: "正式内容" }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();

    // 正式版已登录管理员无需重复输入 token 即可开启只读保护
    const lockRes = await fetch(`${base}/api/notes/protect`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "prod-doc", protected: true }),
    });
    assert.equal(lockRes.status, 200);

    // 解除保护仍需核对管理 token 防误触
    const unlockBad = await fetch(`${base}/api/notes/protect`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "prod-doc", protected: false, token: "wrong" }),
    });
    assert.equal(unlockBad.status, 403);

    const unlockOk = await fetch(`${base}/api/notes/protect`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "prod-doc", protected: false, token }),
    });
    assert.equal(unlockOk.status, 200);

    const editAfter = await fetch(`${base}/api/notes/prod-doc`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        title: "正式文章（解锁后编辑）",
        md: "正常保存",
        expectedRevision: created.revision,
        expectedDocId: created.docId,
      }),
    });
    assert.equal(editAfter.status, 200);

    // 前端 UI 校验：Demo 与 Prod 使用一致的免密钥「开启只读保护」入口，解除仍统一要求输入管理密钥
    const sidebarSrc = await readFile(path.join(REPO_ROOT, "web", "features", "sidebar", "Sidebar.tsx"), "utf8");
    const rightDrawerSrc = await readFile(path.join(REPO_ROOT, "web", "features", "inspector", "RightDrawer.tsx"), "utf8");
    assert.doesNotMatch(sidebarSrc, /!IS_DEMO[\s\S]{0,120}开启只读保护/, "Sidebar must not gate enable protection menu behind !IS_DEMO");
    assert.match(sidebarSrc, /label:\s*"开启只读保护"/, "Sidebar must expose enable protection menu item");
    assert.doesNotMatch(rightDrawerSrc, /data-enable-protect-token="1"/, "RightDrawer must not require an admin token input to enable protection");
    assert.doesNotMatch(rightDrawerSrc, /\bIS_DEMO\b/, "RightDrawer protection UI must not branch on IS_DEMO");
    assert.match(rightDrawerSrc, /data-enable-protect=\{!currentNote\?\.protected \? "1" : undefined\}/, "Only unprotected notes expose the enable switch");
    assert.match(rightDrawerSrc, /currentNote\?\.protected && activeSlug && onUnlockProtection/, "RightDrawer must unlock only the current protected note");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
