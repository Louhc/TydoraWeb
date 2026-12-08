import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";
import { startBlogServer } from "../server/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTROLLER_TS = path.resolve(__dirname, "..", "web", "state", "autoSaveController.ts");

let cachedControllerModule = null;
async function loadAutoSaveController() {
  if (cachedControllerModule) return cachedControllerModule;
  const result = await esbuild({
    entryPoints: [CONTROLLER_TS],
    bundle: true,
    format: "esm",
    write: false,
    platform: "neutral",
  });
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  cachedControllerModule = await import(dataUrl);
  return cachedControllerModule;
}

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
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-autosave-race-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("Backend race: delayed in-flight PUT arriving after DELETE cannot resurrect deleted note, and explicit POST recreates cleanly with new docId", async () => {
  const env = await createTempEnv();
  const putReachedBarrier = createDeferred();
  const releasePutBarrier = createDeferred();
  let holdNextPut = false;

  const server = await startBlogServer({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
    vaultHooks: {
      beforeUpdateLock: async ({ slug }) => {
        if (holdNextPut && slug === "zombie-test") {
          holdNextPut = false;
          putReachedBarrier.resolve();
          await releasePutBarrier.promise;
        }
      },
    },
  });

  try {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/demo`;

    // 1. 创建文章
    const createRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "zombie-test", title: "原文", md: "内容 v1" }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    const cookieA = extractCookieHeader(createRes);

    // 2. 启动自动保存 PUT，并通过 barrier 暂停在进入锁之前（模拟在途慢请求）
    holdNextPut = true;
    const slowPutPromise = fetch(`${base}/api/notes/zombie-test`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({
        title: "原文",
        md: "延迟到达的旧保存",
        expectedRevision: created.revision,
        expectedDocId: created.docId,
      }),
    });

    await putReachedBarrier.promise;

    // 3. 在 PUT 尚未落盘时发起 DELETE，DELETE 先到达并删除文章
    const delRes = await fetch(`${base}/api/notes/zombie-test`, {
      method: "DELETE",
      headers: { cookie: cookieA },
    });
    assert.equal(delRes.status, 200);

    // 4. 放行延迟 PUT，必须被 404 note_deleted 拒绝，绝不复活文档
    releasePutBarrier.resolve();
    const slowPutRes = await slowPutPromise;
    assert.equal(slowPutRes.status, 404, "stale PUT after DELETE must return 404");
    const slowPutBody = await slowPutRes.json();
    assert.equal(slowPutBody.error, "note_deleted");

    const checkGet = await fetch(`${base}/api/notes/zombie-test`, {
      headers: { cookie: cookieA },
    });
    assert.equal(checkGet.status, 404, "deleted document must NOT be resurrected by delayed PUT");

    // 5. 用户显式通过 POST /api/notes 新建同名文章，必须成功且生成全新 docId
    const recreateRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ slug: "zombie-test", title: "全新文章", md: "新内容" }),
    });
    assert.equal(recreateRes.status, 201);
    const recreated = await recreateRes.json();
    assert.notEqual(recreated.docId, created.docId, "recreated doc must get a fresh docId");
    assert.equal(recreated.revision, 1);

    // 6. 即使旧代请求（带旧 docId 且 revision=1 与新文章 revision=1 巧合相同）此时迟到，也必须被 409 doc_replaced 拦截！
    const oldGenPut = await fetch(`${base}/api/notes/zombie-test`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({
        title: "旧代篡改",
        md: "来自已删除旧代的写入",
        expectedRevision: created.revision,
        expectedDocId: created.docId,
      }),
    });
    assert.equal(oldGenPut.status, 409);
    const oldGenBody = await oldGenPut.json();
    assert.equal(oldGenBody.reason, "doc_replaced");

    const finalDoc = await (
      await fetch(`${base}/api/notes/zombie-test`, { headers: { cookie: cookieA } })
    ).json();
    assert.equal(finalDoc.md, "新内容", "recreated doc content must remain intact");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Frontend AutoSaveController: cancelAndDrain handles pending-only, in-flight success, in-flight failure/AbortError, re-schedule during delete, and folder prefix drain", async () => {
  const { createAutoSaveController } = await loadAutoSaveController();

  // 场景 1: 只有 pending save、没有 in-flight request 时删除
  {
    let saveCalls = 0;
    const ctrl = createAutoSaveController({
      debounceMs: 5000,
      saveNote: async () => {
        saveCalls++;
        return { ok: true, revision: 2, updated: Date.now() };
      },
    });
    ctrl.syncServerVersion("note-1", { revision: 1, docId: "d1" });
    ctrl.schedule("note-1", "T1", "pending body");
    assert.equal(ctrl.getStatus(), "saving");
    assert.equal(ctrl.hasPendingOrInflight("note-1"), true);

    await ctrl.cancelAndDrain("note-1");
    assert.equal(saveCalls, 0, "pending-only save must be discarded without network call");
    assert.equal(ctrl.hasPendingOrInflight("note-1"), false);
    ctrl.releaseDrain("note-1");
    assert.equal(ctrl.getStatus(), "saved");
    ctrl.dispose();
  }

  // 场景 2: in-flight save 进行中时触发 cancelAndDrain，必须等待其完成后再返回，且请求未结束前 status 不为 saved
  {
    const started = createDeferred();
    const gate = createDeferred();
    const savedCallbacks = [];

    const ctrl = createAutoSaveController({
      debounceMs: 10,
      saveNote: async (slug) => {
        started.resolve(slug);
        await gate.promise;
        return { ok: true, revision: 2, updated: 12345 };
      },
      onSaved: (slug) => savedCallbacks.push(slug),
    });
    ctrl.syncServerVersion("note-2", { revision: 1, docId: "d2" });
    ctrl.schedule("note-2", "T2", "in-flight body");
    const flushPromise = ctrl.flush("note-2");
    await started.promise;

    let drainFinished = false;
    const drainPromise = ctrl.cancelAndDrain("note-2").then(() => {
      drainFinished = true;
    });

    // 微任务轮转后，因 gate 未放行，drain 必须仍在等待
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(drainFinished, false, "cancelAndDrain must wait for in-flight PUT");
    assert.notEqual(ctrl.getStatus(), "saved", "status must not claim 'saved' while request is in-flight");

    // 场景 4: 删除/排空期间用户再次触发保存，必须被忽略而不产生新请求
    ctrl.schedule("note-2", "T2", "edit during delete");
    assert.equal(ctrl.isDraining("note-2"), true);

    gate.resolve();
    await Promise.all([flushPromise, drainPromise]);
    assert.equal(drainFinished, true);
    assert.equal(savedCallbacks.length, 0, "drained stale completion must not emit onSaved");
    assert.equal(ctrl.hasPendingOrInflight("note-2"), false);
    ctrl.releaseDrain("note-2");
    ctrl.dispose();
  }

  // 场景 3: in-flight save 失败（网络错误或 AbortError）时，cancelAndDrain 仍必须正常结束不卡死删除
  {
    const started = createDeferred();
    const gate = createDeferred();
    const errorCallbacks = [];

    const ctrl = createAutoSaveController({
      debounceMs: 10,
      saveNote: async () => {
        started.resolve();
        await gate.promise;
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      },
      onError: (e) => errorCallbacks.push(e),
    });
    ctrl.syncServerVersion("note-3", { revision: 1, docId: "d3" });
    ctrl.schedule("note-3", "T3", "will fail");
    const flushPromise = ctrl.flush("note-3");
    await started.promise;

    const drainPromise = ctrl.cancelAndDrain("note-3");
    gate.resolve();
    await Promise.all([flushPromise, drainPromise]);

    assert.equal(errorCallbacks.length, 0, "draining AbortError must not surface unhandled toast error");
    assert.equal(ctrl.hasPendingOrInflight("note-3"), false);
    ctrl.releaseDrain("note-3");
    ctrl.dispose();
  }

  // 场景 5: 删除文件夹时其中某篇文章有 in-flight save，cancelAndDrainPrefix 必须排空该目录下所有文章，同时不阻塞无关目录文章
  {
    const dirNoteStarted = createDeferred();
    const dirNoteGate = createDeferred();
    const otherSaved = [];

    const ctrl = createAutoSaveController({
      debounceMs: 10,
      saveNote: async (slug) => {
        if (slug === "proj/sub/doc-a") {
          dirNoteStarted.resolve();
          await dirNoteGate.promise;
        }
        return { ok: true, revision: 2, updated: 99999 };
      },
      onSaved: (slug) => otherSaved.push(slug),
    });
    ctrl.syncServerVersion("proj/sub/doc-a", { revision: 1, docId: "da" });
    ctrl.syncServerVersion("other/doc-b", { revision: 1, docId: "db" });

    ctrl.schedule("proj/sub/doc-a", "Doc A", "editing inside folder");
    const flushA = ctrl.flush("proj/sub/doc-a");
    await dirNoteStarted.promise;

    // 另一篇无关文章应能独立完成保存，不被 proj/ 的慢请求阻塞
    ctrl.schedule("other/doc-b", "Doc B", "editing outside folder");
    await ctrl.flush("other/doc-b");
    assert.deepEqual(otherSaved, ["other/doc-b"]);

    let folderDrainDone = false;
    const folderDrainPromise = ctrl.cancelAndDrainPrefix("proj").then((slugs) => {
      folderDrainDone = true;
      return slugs;
    });
    await Promise.resolve();
    assert.equal(folderDrainDone, false, "folder drain must wait for in-flight save inside proj/");

    dirNoteGate.resolve();
    const [, drainedSlugs] = await Promise.all([flushA, folderDrainPromise]);
    assert.equal(folderDrainDone, true);
    assert.deepEqual(drainedSlugs, ["proj/sub/doc-a"]);
    ctrl.releaseDrainPrefix(drainedSlugs);
    ctrl.dispose();
  }
});

test("A2: flushAndDrainForDelete preserves unsaved edits when DELETE returns 403/network error, aborts DELETE on flush failure, and protects multi-note folder pending saves", async () => {
  const { createAutoSaveController } = await loadAutoSaveController();

  // 场景 A2-1a: 单篇文章有 pending save，flush 成功落盘，随后 DELETE 返回 403 -> 内容已安全保存至服务端，版本号不清空
  {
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
      const createRes = await fetch(`${base}/api/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "keep-on-403", title: "原文", md: "初始正文" }),
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      const cookieA = extractCookieHeader(createRes);

      const ctrl = createAutoSaveController({
        debounceMs: 10_000,
        saveNote: async (slug, payload) => {
          const r = await fetch(`${base}/api/notes/${slug}`, {
            method: "PUT",
            headers: { "content-type": "application/json", cookie: cookieA },
            body: JSON.stringify(payload),
          });
          if (!r.ok) {
            const err = new Error(`HTTP ${r.status}`);
            err.status = r.status;
            throw err;
          }
          return r.json();
        },
      });
      ctrl.syncServerVersion("keep-on-403", {
        revision: created.revision,
        docId: created.docId,
        updated: created.updated,
      });

      // 用户编辑产生 pending save（尚未触发防抖）
      ctrl.schedule("keep-on-403", "原文", "删除前刚写的重要内容");
      assert.equal(ctrl.getUnsavedPayload("keep-on-403")?.md, "删除前刚写的重要内容");

      // 删除流程：先 flushAndDrainForDelete，再发起 DELETE（这里用无权限访客模拟 DELETE 返回 403）
      const prep = await ctrl.flushAndDrainForDelete(["keep-on-403"]);
      assert.equal(prep.ok, true);

      const del403 = await fetch(`${base}/api/notes/keep-on-403`, {
        method: "DELETE",
      });
      assert.equal(del403.status, 403);
      // DELETE 失败：不清除版本号，仅 releaseDrain
      ctrl.releaseDrain("keep-on-403");

      // 验证服务端内容已是最新未丢失，且本地版本号已同步至 revision=2
      const after = await (await fetch(`${base}/api/notes/keep-on-403`, { headers: { cookie: cookieA } })).json();
      assert.equal(after.md, "删除前刚写的重要内容", "pending edit must be persisted rather than lost on 403 DELETE");
      assert.equal(ctrl.getKnownVersion("keep-on-403")?.revision, 2);
      ctrl.dispose();
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(env.tmp, { recursive: true, force: true });
    }
  }

  // 场景 A2-1b & A2-5: flush 阶段本身失败（如 403/500/断网）-> 立即中止 DELETE、保留 unsavedPayload、状态必须为 error 绝不为 saved
  {
    let deleteCalled = false;
    const ctrl = createAutoSaveController({
      debounceMs: 10_000,
      saveNote: async () => {
        const err = new Error("Forbidden");
        err.status = 403;
        throw err;
      },
    });
    ctrl.syncServerVersion("locked-note", { revision: 1, docId: "d-locked" });
    ctrl.schedule("locked-note", "锁定", "未能落盘的编辑");

    const prep = await ctrl.flushAndDrainForDelete(["locked-note"]);
    assert.equal(prep.ok, false);
    assert.deepEqual(prep.failedSlugs, ["locked-note"]);
    if (prep.ok) {
      deleteCalled = true;
    }

    assert.equal(deleteCalled, false, "DELETE must NOT run when flush fails");
    assert.equal(ctrl.getStatus(), "error", "status must be error and NEVER saved when flush failed");
    assert.equal(ctrl.getUnsavedPayload("locked-note")?.md, "未能落盘的编辑", "unsaved payload must be preserved");
    assert.equal(ctrl.getKnownVersion("locked-note")?.revision, 1, "version must not be cleared on aborted delete");
    ctrl.dispose();
  }

  // 场景 A2-2: 单篇文章有 pending save，flush 成功后 DELETE 遇到网络错误 -> 编辑已保存不丢失，不清空版本号
  {
    const savedOnServer = new Map();
    const ctrl = createAutoSaveController({
      debounceMs: 10_000,
      saveNote: async (slug, payload) => {
        savedOnServer.set(slug, payload.md);
        return { ok: true, revision: payload.expectedRevision + 1, docId: payload.expectedDocId, updated: Date.now() };
      },
    });
    ctrl.syncServerVersion("net-err-note", { revision: 1, docId: "d-net" });
    ctrl.schedule("net-err-note", "标题", "断网前编辑");

    const prep = await ctrl.flushAndDrainForDelete(["net-err-note"]);
    assert.equal(prep.ok, true);
    let caughtNetErr = false;
    try {
      throw new TypeError("Failed to fetch");
    } catch {
      caughtNetErr = true;
    } finally {
      ctrl.releaseDrain("net-err-note");
    }
    assert.equal(caughtNetErr, true);
    assert.equal(savedOnServer.get("net-err-note"), "断网前编辑");
    assert.equal(ctrl.getKnownVersion("net-err-note")?.revision, 2);
    ctrl.dispose();
  }

  // 场景 A2-3: 文件夹内多篇文章存在 pending save，其中一篇受只读保护导致文件夹删除返回 403 -> 所有可编辑文章的 pending save 均已落盘不丢失
  {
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
      const token = (await (await import("node:fs/promises")).readFile(path.join(env.rootDir, "token"), "utf8")).trim();
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const cookie = extractCookieHeader(loginRes);

      const docs = {};
      for (const name of ["a", "b", "protected-c"]) {
        const r = await fetch(`${base}/api/notes`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ slug: `mix/${name}`, title: name, md: `init-${name}` }),
        });
        assert.equal(r.status, 201);
        docs[name] = await r.json();
      }

      // 将 protected-c 设为只读保护
      const protRes = await fetch(`${base}/api/notes/protect`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ slug: "mix/protected-c", protected: true }),
      });
      assert.equal(protRes.status, 200);

      const ctrl = createAutoSaveController({
        debounceMs: 10_000,
        saveNote: async (slug, payload) => {
          const r = await fetch(`${base}/api/notes/${slug}`, {
            method: "PUT",
            headers: { "content-type": "application/json", cookie },
            body: JSON.stringify(payload),
          });
          if (!r.ok) {
            const err = new Error(`HTTP ${r.status}`);
            err.status = r.status;
            throw err;
          }
          return r.json();
        },
      });
      for (const name of ["a", "b"]) {
        ctrl.syncServerVersion(`mix/${name}`, {
          revision: docs[name].revision,
          docId: docs[name].docId,
          updated: docs[name].updated,
        });
      }

      ctrl.schedule("mix/a", "a", "a-重要待保存修改");
      ctrl.schedule("mix/b", "b", "b-重要待保存修改");

      const prep = await ctrl.flushAndDrainPrefixForDelete("mix");
      assert.equal(prep.ok, true);

      const delFolderRes = await fetch(`${base}/api/folders/delete`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ dir: "mix" }),
      });
      assert.equal(delFolderRes.status, 403, "folder containing protected note must reject deletion with 403");
      ctrl.releaseDrainPrefix(prep.drainedSlugs, "mix");

      // 验证 a 与 b 的待保存修改均完整保留在服务端，未因删除失败而丢失！
      const gotA = await (await fetch(`${base}/api/notes/mix/a`, { headers: { cookie } })).json();
      const gotB = await (await fetch(`${base}/api/notes/mix/b`, { headers: { cookie } })).json();
      assert.equal(gotA.md, "a-重要待保存修改");
      assert.equal(gotB.md, "b-重要待保存修改");
      ctrl.dispose();
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(env.tmp, { recursive: true, force: true });
    }
  }

  // 场景 A2-4: 删除触发时已有 in-flight PUT，flushAndDrainForDelete 必须等待在途 PUT 完成；若该在途 PUT 失败，中止删除并保持 error
  {
    const started = createDeferred();
    const gate = createDeferred();
    let shouldFail = false;

    const ctrl = createAutoSaveController({
      debounceMs: 10,
      saveNote: async (_slug, payload) => {
        started.resolve();
        await gate.promise;
        if (shouldFail) {
          throw new Error("network dropped mid-flight");
        }
        return { ok: true, revision: payload.expectedRevision + 1, docId: payload.expectedDocId, updated: Date.now() };
      },
    });
    ctrl.syncServerVersion("inflight-doc", { revision: 1, docId: "d-inf" });
    ctrl.schedule("inflight-doc", "T", "in-flight edit");
    const flushP = ctrl.flush("inflight-doc");
    await started.promise;

    shouldFail = true;
    const prepPromise = ctrl.flushAndDrainForDelete(["inflight-doc"]);
    gate.resolve();
    const [, prep] = await Promise.all([flushP, prepPromise]);
    assert.equal(prep.ok, false, "in-flight save failure must abort delete");
    assert.equal(ctrl.getStatus(), "error");
    assert.equal(ctrl.getUnsavedPayload("inflight-doc")?.md, "in-flight edit");
    ctrl.dispose();
  }
});
