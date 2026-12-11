import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { createVaultStore } from "../server/vault.mjs";
import { startBlogServer } from "../server/index.mjs";

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-search-idx-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

test("P2-6: Search index stays consistent across create, update, rename, delete, folder ops, restart, multi-process sync, and corruption fallback", async () => {
  const env = await createTempEnv();
  try {
    const vault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });

    // 1. 新建文章（含 Ruby 注音与层级标签）-> 索引立即命中
    const c1 = await vault.createDoc("guides/tokyo", {
      title: "東京夜行",
      body: "---\ntags: [travel/japan]\n---\n\n漫步在 {{Ruby|東京|とうきょう}} 的霓虹街头。",
    });
    assert.equal(c1.conflict, false);

    // 冷启动首次检索建立索引
    const byRt = await vault.searchNotes("とうきょう");
    assert.equal(byRt.totalFiles, 1);
    assert.equal(byRt.results[0].slug, "guides/tokyo");
    assert.equal(byRt.results[0].published, false);

    // 繁简等价折叠（简体「东京」命中繁体「東京」）
    const byFold = await vault.searchNotes("东京");
    assert.equal(byFold.totalFiles, 1);
    assert.equal(byFold.results[0].slug, "guides/tokyo");

    // 层级标签查询 `#travel` 命中 `travel/japan`
    const byTag = await vault.searchNotes("#travel");
    assert.equal(byTag.totalFiles, 1);
    assert.equal(byTag.results[0].slug, "guides/tokyo");

    const statsAfterCold = vault.getSearchIndexStats();
    assert.equal(statsAfterCold.initialized, true);
    assert.equal(statsAfterCold.entryCount, 1);
    assert.equal(statsAfterCold.rebuildCount, 1);

    // 2. 更新正文与元数据 -> 增量更新，无需全量 rebuild
    await vault.updateDoc("guides/tokyo", {
      title: "東京夜行（修订）",
      body: "---\ntags: [travel/japan]\n---\n\n新增关键词 kyoto-lantern-signal。",
      expectedRevision: c1.doc.revision,
      expectedDocId: c1.doc.docId,
    });
    await vault.setMetaEntry("guides/tokyo", { published: true });

    const byNewKw = await vault.searchNotes("kyoto-lantern-signal");
    assert.equal(byNewKw.totalFiles, 1);
    assert.equal(byNewKw.results[0].published, true);
    assert.equal((await vault.searchNotes("とうきょう")).totalFiles, 0, "old body text must be evicted from index");
    assert.equal(vault.getSearchIndexStats().rebuildCount, 1, "incremental updates must not trigger full rebuild");

    // 3. 单篇重命名 -> 旧 slug 移除，新 slug 立即生效
    await vault.renameDoc("guides/tokyo", "guides/kyoto", { title: "京都夜行" });
    const afterRename = await vault.searchNotes("kyoto-lantern-signal");
    assert.equal(afterRename.totalFiles, 1);
    assert.equal(afterRename.results[0].slug, "guides/kyoto");
    assert.equal((await vault.searchNotes("guides/tokyo")).totalFiles, 0);

    // 4. 批量文件夹重命名与批量文件夹删除 -> 受影响索引同步一致
    await vault.createDoc("guides/osaka", {
      title: "大阪美食",
      body: "章鱼烧与 osaka-takoyaki-marker。",
    });
    const renameFolderRes = await vault.renameFolderBatch("guides", "trips");
    assert.equal(renameFolderRes.status, 200);
    const afterFolderRename = await vault.searchNotes("osaka-takoyaki-marker");
    assert.equal(afterFolderRename.totalFiles, 1);
    assert.equal(afterFolderRename.results[0].slug, "trips/osaka");
    assert.equal((await vault.searchNotes("kyoto-lantern-signal")).results[0].slug, "trips/kyoto");

    const delFolderRes = await vault.deleteFolderBatch("trips");
    assert.equal(delFolderRes.status, 200);
    assert.equal((await vault.searchNotes("osaka-takoyaki-marker")).totalFiles, 0);
    assert.equal((await vault.searchNotes("kyoto-lantern-signal")).totalFiles, 0);

    // 5. 多进程一致性：第二个独立 Vault 实例写入文档，第一个实例自动检测 generation 变更并同步
    const workerB = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    await workerB.createDoc("shared/cross-proc", {
      title: "跨进程文档",
      body: "multi-process-freshness-sentinel",
    });

    const crossHit = await vault.searchNotes("multi-process-freshness-sentinel");
    assert.equal(crossHit.totalFiles, 1, "process A must detect external modification by process B");
    assert.equal(crossHit.results[0].slug, "shared/cross-proc");
    assert.ok(vault.getSearchIndexStats().externalSyncCount >= 1);

    // 6. 索引损坏自动回退安全全量扫描，随后自动重建恢复高速路径
    vault._corruptSearchIndexForTest();
    const fallbackRes = await vault.searchNotes("multi-process-freshness-sentinel");
    assert.equal(fallbackRes.totalFiles, 1, "corrupted index must fall back to safe full scan without losing results");
    assert.equal(fallbackRes.results[0].slug, "shared/cross-proc");
    const statsAfterFallback = vault.getSearchIndexStats();
    assert.equal(statsAfterFallback.fallbackScanCount, 1);
    assert.equal(statsAfterFallback.corrupted, false, "index must auto-recover after fallback scan");
    assert.equal(statsAfterFallback.initialized, true);

    // 后续查询重新走索引高速路径（不再增加 fallbackScanCount）
    const indexedAgain = await vault.searchNotes("multi-process-freshness-sentinel");
    assert.equal(indexedAgain.totalFiles, 1);
    assert.equal(vault.getSearchIndexStats().fallbackScanCount, 1);

    // 7. 删除单篇文档 -> 索引同步清理
    await vault.removeDoc("shared/cross-proc");
    assert.equal((await vault.searchNotes("multi-process-freshness-sentinel")).totalFiles, 0);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P2-6: GET /api/search integration reflects live create, update, rename, and delete immediately", async () => {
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

    const cRes = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "search-api-doc",
        title: "索引接口测试",
        md: "---\ntags: [searchtag]\n---\n#legacy\n\ninitial-unique-needle-42",
      }),
    });
    assert.equal(cRes.status, 201);
    const created = await cRes.json();
    const cookie = cRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

    const s1 = await (await fetch(`${base}/api/search?q=${encodeURIComponent("#searchtag initial-unique-needle-42")}`)).json();
    assert.equal(s1.totalFiles, 1);
    assert.equal(s1.results[0].slug, "search-api-doc");
    const searchTag = async (tag) => (await (await fetch(`${base}/api/search?q=%23${tag}`)).json()).totalFiles;
    assert.equal(await searchTag("legacy"), 0);

    const uRes = await fetch(`${base}/api/notes/search-api-doc`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        title: "索引接口测试",
        md: "---\ntags:\n  - revised\n---\n#searchtag\n\nupdated-unique-needle-99",
        expectedRevision: created.revision,
        expectedDocId: created.docId,
      }),
    });
    assert.equal(uRes.status, 200);
    assert.equal(await searchTag("searchtag"), 0);
    assert.equal(await searchTag("revised"), 1);

    const sOld = await (await fetch(`${base}/api/search?q=initial-unique-needle-42`)).json();
    assert.equal(sOld.totalFiles, 0);
    const sNew = await (await fetch(`${base}/api/search?q=updated-unique-needle-99`)).json();
    assert.equal(sNew.totalFiles, 1);

    const dRes = await fetch(`${base}/api/notes/search-api-doc`, {
      method: "DELETE",
      headers: { cookie },
    });
    assert.equal(dRes.status, 200);

    const sDel = await (await fetch(`${base}/api/search?q=updated-unique-needle-99`)).json();
    assert.equal(sDel.totalFiles, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});
