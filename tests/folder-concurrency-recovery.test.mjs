import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function extractCookieHeader(res) {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-folder-race-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("Folder race 1 & 2: directory lock serializes folder delete / rename against concurrent note creation inside the folder", async () => {
  const env = await createTempEnv();
  const deleteLockEntered = createDeferred();
  const releaseDeleteLock = createDeferred();
  const renameLockEntered = createDeferred();
  const releaseRenameLock = createDeferred();

  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    vaultHooks: {
      afterFolderDeleteDirLock: async ({ dirPath }) => {
        if (dirPath === "proj-del") {
          deleteLockEntered.resolve();
          await releaseDeleteLock.promise;
        }
      },
      afterFolderRenameDirLock: async ({ fromDir }) => {
        if (fromDir === "proj-ren") {
          renameLockEntered.resolve();
          await releaseRenameLock.promise;
        }
      },
    },
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    // 初始化两个文件夹及文章
    const c1 = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "proj-del/a", title: "A", md: "alpha" }),
    });
    assert.equal(c1.status, 201);
    const cookieA = extractCookieHeader(c1);

    const c2 = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ slug: "proj-ren/a", title: "A", md: "alpha" }),
    });
    assert.equal(c2.status, 201);

    // 场景 1: 文件夹删除已持目录锁，此时并发创建 proj-del/new-note
    // 旧实现会先枚举再删，导致 new-note 写入后随父目录一起被 rm -rf 误删！
    // 新实现中 POST /api/notes 必须等待 dir:proj-del 锁释放，删除完成后再写入，new-note 完好保留！
    const delPromise = fetch(`${base}/api/folders/delete`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ dir: "proj-del" }),
    });
    await deleteLockEntered.promise;

    let createDuringDeleteSettled = false;
    const createDuringDeletePromise = fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ slug: "proj-del/new-note", title: "并发新建", md: "绝不能丢失" }),
    }).then((r) => {
      createDuringDeleteSettled = true;
      return r;
    });

    // 验证新建文章被目录锁阻塞，不会在删除进行中偷偷写入
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(createDuringDeleteSettled, false, "POST /api/notes must block on dir lock while folder delete holds it");

    releaseDeleteLock.resolve();
    const [delRes, newRes] = await Promise.all([delPromise, createDuringDeletePromise]);
    assert.equal(delRes.status, 200);
    assert.equal(newRes.status, 201);

    // 验证旧文章已删，并发新建文章完好无损！
    const oldCheck = await fetch(`${base}/api/notes/proj-del/a`, { headers: { cookie: cookieA } });
    assert.equal(oldCheck.status, 404);
    const newCheck = await fetch(`${base}/api/notes/proj-del/new-note`, { headers: { cookie: cookieA } });
    assert.equal(newCheck.status, 200, "concurrently created note must NOT be wiped by folder delete");
    assert.equal((await newCheck.json()).md, "绝不能丢失");

    // 场景 2: 文件夹重命名 proj-ren -> proj-ren-v2 持目录锁时并发创建 proj-ren/c
    const renPromise = fetch(`${base}/api/folders/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ from: "proj-ren", to: "proj-ren-v2" }),
    });
    await renameLockEntered.promise;

    let createDuringRenameSettled = false;
    const createDuringRenamePromise = fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ slug: "proj-ren/c", title: "C", md: "并发创建不丢失" }),
    }).then((r) => {
      createDuringRenameSettled = true;
      return r;
    });

    await Promise.resolve();
    await Promise.resolve();
    assert.equal(createDuringRenameSettled, false, "POST /api/notes must wait for folder rename dir lock");

    releaseRenameLock.resolve();
    const [renRes, newDuringRenRes] = await Promise.all([renPromise, createDuringRenamePromise]);
    assert.equal(renRes.status, 200);
    assert.equal(newDuringRenRes.status, 201);

    // proj-ren-v2/a 搬移成功，且 proj-ren/c 完整存在（既不丢失也不损坏）
    assert.equal((await fetch(`${base}/api/notes/proj-ren-v2/a`, { headers: { cookie: cookieA } })).status, 200);
    assert.equal((await fetch(`${base}/api/notes/proj-ren/c`, { headers: { cookie: cookieA } })).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Folder race 3, 4 & 5: empty folder rename vs same-name create, concurrent moves to same target, and reverse-order multi-dir operations never deadlock", async () => {
  const env = await createTempEnv();
  const emptyRenameEntered = createDeferred();
  const releaseEmptyRename = createDeferred();

  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    vaultHooks: {
      beforeEmptyFolderRename: async ({ fromDir }) => {
        if (fromDir === "empty-src") {
          emptyRenameEntered.resolve();
          await releaseEmptyRename.promise;
        }
      },
    },
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    // 场景 3: 空文件夹重命名 empty-src -> empty-dst 与并发创建同名文件夹 empty-dst
    const mk = await fetch(`${base}/api/folders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dir: "empty-src" }),
    });
    assert.equal(mk.status, 200);
    const cookieA = extractCookieHeader(mk);

    const renEmptyPromise = fetch(`${base}/api/folders/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ from: "empty-src", to: "empty-dst" }),
    });
    await emptyRenameEntered.promise;

    const createSameNamePromise = fetch(`${base}/api/folders`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ dir: "empty-dst" }),
    });

    releaseEmptyRename.resolve();
    const [rEmpty, rCreate] = await Promise.all([renEmptyPromise, createSameNamePromise]);
    assert.equal(rEmpty.status, 200);
    assert.equal(rCreate.status, 200);
    const createJson = await rCreate.json();
    assert.equal(createJson.existed, true, "concurrent createFolder after locked rename must observe target already exists");

    // 场景 4: 两个并发移动请求目标路径相同（src1 -> shared-target 与 src2 -> shared-target）
    for (const s of ["src1/note", "src2/note"]) {
      const r = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ slug: s, title: s, md: `content of ${s}` }),
      });
      assert.equal(r.status, 201);
    }

    const [m1, m2] = await Promise.all([
      fetch(`${base}/api/folders/rename`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ from: "src1", to: "shared-target" }),
      }),
      fetch(`${base}/api/folders/rename`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ from: "src2", to: "shared-target" }),
      }),
    ]);
    const moveStatuses = [m1.status, m2.status].sort((a, b) => a - b);
    assert.deepEqual(moveStatuses, [200, 409], "two concurrent moves to same target must yield exactly one 200 and one 409");

    // 场景 5: 反向多目录锁（dir-x -> dir-y 与 dir-y -> dir-x 并发）必须无死锁快速完成
    for (const s of ["dir-x/item", "dir-y/item"]) {
      const r = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ slug: s, title: s, md: s }),
      });
      assert.equal(r.status, 201);
    }

    const reverseOps = Promise.all([
      fetch(`${base}/api/folders/rename`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ from: "dir-x", to: "dir-y" }),
      }),
      fetch(`${base}/api/folders/rename`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ from: "dir-y", to: "dir-x" }),
      }),
    ]);
    let deadlockTimer;
    const timeoutGuard = new Promise((_, reject) => {
      deadlockTimer = setTimeout(() => reject(new Error("deadlock detected on reverse-order folder locks")), 3000);
    });
    let rev1;
    let rev2;
    try {
      [rev1, rev2] = await Promise.race([reverseOps, timeoutGuard]);
    } finally {
      clearTimeout(deadlockTimer);
    }
    assert.ok([200, 409].includes(rev1.status));
    assert.ok([200, 409].includes(rev2.status));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Folder transaction 6: mid-batch filesystem failure during folder rename and folder delete rolls back cleanly", async () => {
  const env = await createTempEnv();
  let failRenameOnSecond = false;
  let failDeleteMeta = false;

  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    vaultHooks: {
      folderRenameDoc: async ({ index }) => {
        if (failRenameOnSecond && index === 1) {
          throw new Error("EIO: simulated disk write failure");
        }
      },
      folderDeleteMetaCommit: async () => {
        if (failDeleteMeta) {
          throw new Error("EIO: simulated meta commit failure");
        }
      },
    },
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    // 创建 3 篇文章
    let cookieA = "";
    for (const name of ["doc-1", "doc-2", "doc-3"]) {
      const r = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(cookieA ? { cookie: cookieA } : {}) },
        body: JSON.stringify({ slug: `batch/${name}`, title: name, md: `body-${name}` }),
      });
      assert.equal(r.status, 201);
      if (!cookieA) cookieA = extractCookieHeader(r);
    }

    // 模拟批量移动第 2 篇时磁盘故障 -> 返回 500，但所有 3 篇原文与 meta 完整回滚到 batch/，目标 batch-moved/ 不留半成品
    failRenameOnSecond = true;
    const failedRename = await fetch(`${base}/api/folders/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ from: "batch", to: "batch-moved" }),
    });
    assert.equal(failedRename.status, 500);
    failRenameOnSecond = false;

    for (const name of ["doc-1", "doc-2", "doc-3"]) {
      const orig = await fetch(`${base}/api/notes/batch/${name}`, { headers: { cookie: cookieA } });
      assert.equal(orig.status, 200, `batch/${name} must be restored after rollback`);
      assert.equal((await orig.json()).md, `body-${name}`);
      const ghost = await fetch(`${base}/api/notes/batch-moved/${name}`, { headers: { cookie: cookieA } });
      assert.equal(ghost.status, 404, `batch-moved/${name} must not remain after rollback`);
    }

    // 模拟文件夹删除提交 meta.json 失败 -> 必须从 .trash 原子恢复整个目录
    failDeleteMeta = true;
    const failedDelete = await fetch(`${base}/api/folders/delete`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ dir: "batch" }),
    });
    assert.equal(failedDelete.status, 500);
    failDeleteMeta = false;

    for (const name of ["doc-1", "doc-2", "doc-3"]) {
      const restored = await fetch(`${base}/api/notes/batch/${name}`, { headers: { cookie: cookieA } });
      assert.equal(restored.status, 200, `batch/${name} must be restored from .trash after delete failure`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Folder protection 7: protected note inside folder rejects entire folder rename and delete atomically", async () => {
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

    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookieHeader(loginRes);

    for (const name of ["open-doc", "locked-doc"]) {
      const r = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ slug: `guarded/${name}`, title: name, md: `md-${name}` }),
      });
      assert.equal(r.status, 201);
    }

    // 保护其中一篇
    const protRes = await fetch(`${base}/api/notes/protect`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ slug: "guarded/locked-doc", protected: true }),
    });
    assert.equal(protRes.status, 200);

    // 尝试移动文件夹 -> 必须整体 403，且 open-doc 也保持原位未被半途搬走
    const renRes = await fetch(`${base}/api/folders/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ from: "guarded", to: "guarded-new" }),
    });
    assert.equal(renRes.status, 403);
    assert.equal((await fetch(`${base}/api/notes/guarded/open-doc`, { headers: { cookie } })).status, 200);
    assert.equal((await fetch(`${base}/api/notes/guarded-new/open-doc`, { headers: { cookie } })).status, 404);

    // 尝试删除文件夹 -> 必须整体 403，且 open-doc 与 locked-doc 均完好
    const delRes = await fetch(`${base}/api/folders/delete`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ dir: "guarded" }),
    });
    assert.equal(delRes.status, 403);
    assert.equal((await fetch(`${base}/api/notes/guarded/open-doc`, { headers: { cookie } })).status, 200);
    assert.equal((await fetch(`${base}/api/notes/guarded/locked-doc`, { headers: { cookie } })).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("A3: journal records entry before unlink so target-written + source-unlink-failed rolls back completely; rollback failure retains recovery journal and surfaces error", async () => {
  const env = await createTempEnv();
  let failUnlinkOnFirst = false;
  let failRollbackCleanup = false;

  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    vaultHooks: {
      folderRenameBeforeUnlink: async ({ index }) => {
        if (failUnlinkOnFirst && index === 0) {
          throw new Error("EACCES: simulated source unlink failure after target write");
        }
      },
      folderRenameRollbackCleanup: async ({ index }) => {
        if (failRollbackCleanup && index === 0) {
          throw new Error("EIO: simulated rollback target cleanup failure");
        }
      },
    },
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}/demo`;

    const c1 = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "j-src/first", title: "第一篇", md: "first-body" }),
    });
    assert.equal(c1.status, 201);
    const cookieA = extractCookieHeader(c1);

    const c2 = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ slug: "j-src/second", title: "第二篇", md: "second-body" }),
    });
    assert.equal(c2.status, 201);

    // 写入一条元数据（置顶），确保 meta.json 存在并在回滚前后可校验一致性
    const pinRes = await fetch(`${base}/api/notes/pin`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ slug: "j-src/first", pinned: true }),
    });
    assert.equal(pinRes.status, 200);

    const metaBefore = await readFile(path.join(env.rootDir, "meta.json"), "utf8");

    // 场景 1: 第一个文档目标已写成功，随后源 unlink 失败 -> 必须回滚删除目标文件、保留源文档与一致的 meta.json
    failUnlinkOnFirst = true;
    const res1 = await fetch(`${base}/api/folders/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ from: "j-src", to: "j-dst" }),
    });
    assert.equal(res1.status, 500);
    failUnlinkOnFirst = false;

    // 目标文件与目标目录都不应残留
    assert.equal((await fetch(`${base}/api/notes/j-dst/first`, { headers: { cookie: cookieA } })).status, 404);
    assert.equal((await fetch(`${base}/api/notes/j-dst/second`, { headers: { cookie: cookieA } })).status, 404);

    // 源文档完整无损
    const orig1 = await fetch(`${base}/api/notes/j-src/first`, { headers: { cookie: cookieA } });
    assert.equal(orig1.status, 200);
    assert.equal((await orig1.json()).md, "first-body");
    const orig2 = await fetch(`${base}/api/notes/j-src/second`, { headers: { cookie: cookieA } });
    assert.equal(orig2.status, 200);
    assert.equal((await orig2.json()).md, "second-body");

    // meta.json 与操作前一致
    const metaAfter = await readFile(path.join(env.rootDir, "meta.json"), "utf8");
    assert.deepEqual(JSON.parse(metaAfter), JSON.parse(metaBefore));

    // 回滚成功后 .journal 不留垃圾文件
    const journalsAfterCleanRb = await readdir(server._services.vault.journalDir);
    assert.equal(journalsAfterCleanRb.length, 0);

    // 场景 2: 模拟回滚本身失败 -> 绝不能伪装成功，必须返回 500 并保留带 rollback_failed 的持久化恢复 journal
    failUnlinkOnFirst = true;
    failRollbackCleanup = true;
    const res2 = await fetch(`${base}/api/folders/rename`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ from: "j-src", to: "j-dst-2" }),
    });
    assert.equal(res2.status, 500);
    const res2Body = await res2.json();
    assert.match(String(res2Body.error || ""), /rollback/i, "error must surface rollback failure explicitly");
    failUnlinkOnFirst = false;
    failRollbackCleanup = false;

    const retainedJournals = await readdir(server._services.vault.journalDir);
    assert.equal(retainedJournals.length, 1, "failed rollback must retain recovery journal file on disk");
    const journalContent = JSON.parse(
      await readFile(path.join(server._services.vault.journalDir, retainedJournals[0]), "utf8"),
    );
    assert.equal(journalContent.status, "rollback_failed");
    assert.ok(Array.isArray(journalContent.rollbackErrors) && journalContent.rollbackErrors.length >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
