import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createVaultStore } from "../server/vault.mjs";
import { startBlogServer } from "../server/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.resolve(__dirname, "helpers", "crash-rename-worker.mjs");

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-crash-rec-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

function runCrashWorker(env, { fromDir, toDir, crashHook, crashIndex }) {
  const payload = JSON.stringify({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    fromDir,
    toDir,
    crashHook,
    crashIndex,
  });
  return spawnSync(process.execPath, [WORKER_SCRIPT, payload], {
    encoding: "utf8",
    timeout: 15_000,
  });
}

async function seedFolder(env, docs) {
  const vault = await createVaultStore({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
  });
  const seeded = {};
  for (const item of docs) {
    const res = await vault.createDoc(item.slug, { title: item.title, body: item.body });
    assert.equal(res.conflict, false, `seed ${item.slug} must succeed`);
    if (item.meta) {
      await vault.setMetaEntry(item.slug, item.meta);
    }
    seeded[item.slug] = res.doc;
  }
  return seeded;
}

async function readMetaJson(env) {
  try {
    return JSON.parse(await readFile(path.join(env.rootDir, "meta.json"), "utf8"));
  } catch {
    return {};
  }
}

async function listJournalFiles(env) {
  const files = await readdir(path.join(env.rootDir, ".journal")).catch(() => []);
  return files.filter((f) => f.endsWith(".json")).sort();
}

async function readPendingJournal(env) {
  const files = await listJournalFiles(env);
  assert.equal(files.length, 1, "expected exactly one pending journal");
  const journalPath = path.join(env.rootDir, ".journal", files[0]);
  return { journalPath, journal: JSON.parse(await readFile(journalPath, "utf8")) };
}

async function listRenameMarkers(env, relativeDir = "") {
  const fullDir = path.join(env.rootDir, "vault", relativeDir);
  let entries;
  try {
    entries = await readdir(fullDir, { withFileTypes: true });
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
  const markers = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith(".tydora-rename-") && entry.name.endsWith(".owner"))
    .map((entry) => path.join(relativeDir, entry.name));
  for (const entry of entries) {
    if (entry.isDirectory()) {
      markers.push(...await listRenameMarkers(env, path.join(relativeDir, entry.name)));
    }
  }
  return markers.sort();
}

async function installLegacyV2Journal(env, { withMarkers = true } = {}) {
  const { journalPath, journal } = await readPendingJournal(env);
  assert.equal(journal.schemaVersion, 3);
  if (withMarkers) {
    for (const dir of [...journal.createdTargetDirs, ...journal.sourceSubDirs]) {
      await writeFile(
        path.join(env.rootDir, "vault", dir, `.tydora-rename-${journal.txId}.owner`),
        journal.txId,
        "utf8",
      );
    }
  }
  const legacy = { ...journal, schemaVersion: 2 };
  delete legacy.directoryOwnership;
  delete legacy.directoryOwnershipComplete;
  delete legacy.legacyMarkerCleanupPending;
  await writeFile(journalPath, JSON.stringify(legacy, null, 2));
  return { journalPath, journal: legacy };
}

test("Crash Recovery A: process crashes after target file write and before source unlink -> restart rolls back cleanly with no duplicates", async () => {
  const env = await createTempEnv();
  try {
    const seeded = await seedFolder(env, [
      { slug: "src-a/alpha", title: "Alpha", body: "alpha-original-body", meta: { owner: "g1", published: true } },
      { slug: "src-a/beta", title: "Beta", body: "beta-original-body", meta: { owner: "g1" } },
    ]);
    const metaBefore = await readMetaJson(env);

    // 子进程在写入 dst-a/alpha 后、unlink src-a/alpha 前直接 process.exit(77)
    const child = runCrashWorker(env, {
      fromDir: "src-a",
      toDir: "dst-a",
      crashHook: "folderRenameAfterTargetWrite",
      crashIndex: 0,
    });
    assert.equal(child.status, 77, `worker must crash with exit 77, stderr=${child.stderr}`);

    // 验证崩溃现场确实遗留了重复文件与未完成 journal
    const crashedJournals = await listJournalFiles(env);
    assert.equal(crashedJournals.length, 1);
    const crashedJournalObj = JSON.parse(
      await readFile(path.join(env.rootDir, ".journal", crashedJournals[0]), "utf8"),
    );
    assert.equal(crashedJournalObj.schemaVersion, 3);
    assert.equal(crashedJournalObj.directoryOwnershipComplete, true);
    assert.ok(crashedJournalObj.directoryOwnership.some((r) => r.role === "createdTargetDir" && r.dev && r.ino));
    assert.equal(crashedJournalObj.status, "in_progress");
    assert.equal(crashedJournalObj.entries[0].targetWritten, true);
    assert.equal(crashedJournalObj.entries[0].sourceRemoved, false);

    // 模拟进程重启：重新创建 VaultStore 触发启动恢复
    const recoveredVault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });

    const report = recoveredVault.getRecoveryReport();
    assert.equal(report.quarantined.length, 0);
    assert.equal(report.recovered.length, 1);
    assert.equal(report.recovered[0].action, "rolled_back");

    // 验证无重复文档、原始内容与 docId 完好、meta.json 还原、journal 清理完毕、无误伤 tombstone
    const notes = await recoveredVault.listNotes();
    assert.equal(notes.length, 2);
    assert.deepEqual(notes.map((n) => n.slug).sort(), ["src-a/alpha", "src-a/beta"]);
    assert.equal(await recoveredVault.docExists("dst-a/alpha"), false);
    assert.equal(await recoveredVault.folderExists("dst-a"), false);

    const alpha = await recoveredVault.readDoc("src-a/alpha");
    assert.equal(alpha.body, "alpha-original-body");
    assert.equal(alpha.docId, seeded["src-a/alpha"].docId);
    assert.deepEqual(await readMetaJson(env), metaBefore);
    assert.equal(recoveredVault.getTombstone("src-a/alpha"), null);
    assert.equal((await listJournalFiles(env)).length, 0);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Crash Recovery B: process crashes right after source unlink and BEFORE sourceRemoved is persisted -> restart restores source from durable .history snapshot", async () => {
  const env = await createTempEnv();
  try {
    const seeded = await seedFolder(env, [
      { slug: "src-b/only", title: "Only", body: "critical-content-must-survive", meta: { owner: "g2", pinned: true } },
    ]);
    const metaBefore = await readMetaJson(env);

    // 子进程在 unlink(src-b/only) 之后、persistJournal(sourceRemoved=true) 之前立刻崩溃
    const child = runCrashWorker(env, {
      fromDir: "src-b",
      toDir: "dst-b",
      crashHook: "folderRenameAfterSourceUnlinkBeforePersist",
      crashIndex: 0,
    });
    assert.equal(child.status, 77, `worker must crash with exit 77, stderr=${child.stderr}`);

    // 确认磁盘上 journal 的 sourceRemoved 仍是 false，但源文件确实已被 unlink
    const journals = await listJournalFiles(env);
    assert.equal(journals.length, 1);
    const jObj = JSON.parse(await readFile(path.join(env.rootDir, ".journal", journals[0]), "utf8"));
    assert.equal(jObj.entries[0].sourceRemoved, false, "crash happened before sourceRemoved persistence");

    // 进程重启恢复（完全无原进程内存）
    const recoveredVault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });

    const report = recoveredVault.getRecoveryReport();
    assert.equal(report.quarantined.length, 0);
    assert.equal(report.recovered.length, 1);
    assert.equal(report.recovered[0].action, "rolled_back");

    // 源文档必须通过 .history 快照逐字节恢复，目标文档已清理，meta.json 完整一致
    assert.equal(await recoveredVault.docExists("src-b/only"), true);
    assert.equal(await recoveredVault.docExists("dst-b/only"), false);
    const restored = await recoveredVault.readDoc("src-b/only");
    assert.equal(restored.body, "critical-content-must-survive");
    assert.equal(restored.docId, seeded["src-b/only"].docId);
    assert.equal(restored.revision, seeded["src-b/only"].revision);
    assert.deepEqual(await readMetaJson(env), metaBefore);
    assert.equal((await listJournalFiles(env)).length, 0);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Crash Recovery C: process crashes mid-batch after moving 2 of 3 nested docs -> restart restores all 3 docs, hierarchy, and meta.json", async () => {
  const env = await createTempEnv();
  try {
    const seeded = await seedFolder(env, [
      { slug: "src-c/one", title: "One", body: "body-1", meta: { owner: "g3" } },
      { slug: "src-c/nested/two", title: "Two", body: "body-2", meta: { owner: "g3", published: true } },
      { slug: "src-c/nested/three", title: "Three", body: "body-3", meta: { owner: "g3" } },
    ]);
    const metaBefore = await readMetaJson(env);

    // 移动到第 2 篇完成后（index=1）崩溃，第 3 篇尚未移动
    const child = runCrashWorker(env, {
      fromDir: "src-c",
      toDir: "dst-c",
      crashHook: "folderRenameAfterDocMoved",
      crashIndex: 1,
    });
    assert.equal(child.status, 77, `worker must crash with exit 77, stderr=${child.stderr}`);

    const recoveredVault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });

    const report = recoveredVault.getRecoveryReport();
    assert.equal(report.quarantined.length, 0);
    assert.equal(report.recovered[0].action, "rolled_back");

    const notes = await recoveredVault.listNotes();
    assert.deepEqual(
      notes.map((n) => n.slug).sort(),
      ["src-c/nested/three", "src-c/nested/two", "src-c/one"],
    );
    assert.deepEqual(await recoveredVault.listFolders(), ["src-c", "src-c/nested"]);
    for (const slug of Object.keys(seeded)) {
      const doc = await recoveredVault.readDoc(slug);
      assert.equal(doc.body, seeded[slug].body);
      assert.equal(doc.docId, seeded[slug].docId);
    }
    assert.deepEqual(await readMetaJson(env), metaBefore);
    assert.equal((await listJournalFiles(env)).length, 0);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Crash Recovery D & E: crash right after meta.json write (before committed) AND crash during post-commit cleanup both roll forward idempotently without rollback", async () => {
  // D: meta.json 刚刚落盘、尚未写入 committed 前崩溃
  {
    const env = await createTempEnv();
    try {
      const seeded = await seedFolder(env, [
        { slug: "src-d/doc1", title: "D1", body: "d1-body", meta: { owner: "g4", published: true } },
        { slug: "src-d/sub/doc2", title: "D2", body: "d2-body", meta: { owner: "g4" } },
      ]);

      const child = runCrashWorker(env, {
        fromDir: "src-d",
        toDir: "dst-d",
        crashHook: "folderRenameAfterMetaWriteBeforeCommitted",
      });
      assert.equal(child.status, 77, `worker must crash with exit 77, stderr=${child.stderr}`);

      const journals = await listJournalFiles(env);
      assert.equal(journals.length, 1);
      const jObj = JSON.parse(await readFile(path.join(env.rootDir, ".journal", journals[0]), "utf8"));
      assert.equal(jObj.status, "committing");

      const recoveredVault = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const report = recoveredVault.getRecoveryReport();
      assert.equal(report.quarantined.length, 0);
      assert.equal(report.recovered[0].action, "committed_cleanup");

      // 全部文档在目标目录，源目录与 journal 已清理，meta.json 与 tombstone 精确一致
      const notes = await recoveredVault.listNotes();
      assert.deepEqual(notes.map((n) => n.slug).sort(), ["dst-d/doc1", "dst-d/sub/doc2"]);
      assert.equal(await recoveredVault.folderExists("src-d"), false);
      assert.equal((await recoveredVault.readDoc("dst-d/doc1")).docId, seeded["src-d/doc1"].docId);
      assert.equal((await recoveredVault.readDoc("dst-d/sub/doc2")).docId, seeded["src-d/sub/doc2"].docId);

      const metaAfter = await readMetaJson(env);
      assert.equal(metaAfter["src-d/doc1"], undefined);
      assert.equal(metaAfter["dst-d/doc1"]?.published, true);
      assert.equal(metaAfter["dst-d/sub/doc2"]?.owner, "g4");

      // tombstone 仅为源路径生成且 docId 准确，目标路径不得有 tombstone
      assert.equal(recoveredVault.getTombstone("src-d/doc1")?.docId, seeded["src-d/doc1"].docId);
      assert.equal(recoveredVault.getTombstone("dst-d/doc1"), null);
      assert.equal((await listJournalFiles(env)).length, 0);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }

  // E: 已持久化 committed，清理源目录后、删除 journal 前崩溃 -> 重启幂等完成清理，绝不回滚已提交事务
  {
    const env = await createTempEnv();
    try {
      const seeded = await seedFolder(env, [
        { slug: "src-e/item", title: "Item", body: "committed-body", meta: { owner: "g5" } },
      ]);

      const child = runCrashWorker(env, {
        fromDir: "src-e",
        toDir: "dst-e",
        crashHook: "folderRenameAfterDirCleanupBeforeJournalUnlink",
      });
      assert.equal(child.status, 77, `worker must crash with exit 77, stderr=${child.stderr}`);

      const journals = await listJournalFiles(env);
      assert.equal(journals.length, 1);
      const jObj = JSON.parse(await readFile(path.join(env.rootDir, ".journal", journals[0]), "utf8"));
      assert.equal(jObj.status, "committed");

      const recoveredVault = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const report = recoveredVault.getRecoveryReport();
      assert.equal(report.quarantined.length, 0);
      assert.equal(report.recovered[0].action, "committed_cleanup");

      assert.equal(await recoveredVault.docExists("dst-e/item"), true);
      assert.equal(await recoveredVault.docExists("src-e/item"), false);
      assert.equal((await recoveredVault.readDoc("dst-e/item")).body, "committed-body");
      assert.equal((await recoveredVault.readDoc("dst-e/item")).docId, seeded["src-e/item"].docId);
      assert.equal((await listJournalFiles(env)).length, 0);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

test("Crash Recovery F: corrupted journal JSON and missing/corrupted recovery snapshot are quarantined without destructive cleanup and block writes", async () => {
  // F1: 损坏的截断 JSON journal -> 不静默跳过，不删文件与 journal，启用全局写隔离（HTTP 503）
  {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [
        { slug: "safe/note", title: "Safe", body: "must-stay-intact" },
      ]);
      const badJournalPath = path.join(env.rootDir, ".journal", "rename-corrupt.json");
      await writeFile(badJournalPath, "{ truncated invalid json");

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
        const report = server._services.vault.getRecoveryReport();
        // 缺失 meta.json 且存在遗留 Journal 时，先记录全局隔离，再保留逐个 Journal 隔离记录。
        assert.equal(report.quarantined.length, 2);
        assert.equal(report.globalQuarantine, true);
        // 损坏 journal 必须保留供人工恢复
        assert.equal((await listJournalFiles(env)).includes("rename-corrupt.json"), true);

        const base = `http://127.0.0.1:${server.address().port}/demo`;
        // 只读检查仍可工作，确保运维可导出原文
        const readRes = await fetch(`${base}/api/notes/safe/note`);
        assert.equal(readRes.status, 200);
        assert.equal((await readRes.json()).md, "must-stay-intact");

        // 任何写操作必须被隔离阻断（503 recovery_quarantined）
        const writeRes = await fetch(`${base}/api/notes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug: "safe/new", title: "New", md: "blocked" }),
        });
        assert.equal(writeRes.status, 503);
        assert.equal((await writeRes.json()).error, "recovery_quarantined");
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }

  // F2: 合法 in_progress journal 遇到崩溃，且 .history 快照缺失 -> 绝不删除 dst 目标文件，保留现场并隔离受影响目录
  {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [
        { slug: "src-f/doc", title: "F", body: "only-copy-now-at-dst", meta: { owner: "g6" } },
        { slug: "unrelated/ok", title: "OK", body: "untouched" },
      ]);

      const child = runCrashWorker(env, {
        fromDir: "src-f",
        toDir: "dst-f",
        crashHook: "folderRenameAfterSourceUnlinkBeforePersist",
        crashIndex: 0,
      });
      assert.equal(child.status, 77);

      // 故意破坏该事务依赖的 .history 快照，模拟缺少恢复依据
      const journals = await listJournalFiles(env);
      const jObj = JSON.parse(await readFile(path.join(env.rootDir, ".journal", journals[0]), "utf8"));
      const snapPath = path.join(env.rootDir, ".history", jObj.entries[0].historySnapshotRelPath);
      await unlink(snapPath);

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
        const vault = server._services.vault;
        const report = vault.getRecoveryReport();
        assert.equal(report.quarantined.length, 1);
        assert.equal(report.globalQuarantine, false);

        // 目标文件作为唯一存活副本，绝不可被盲目清理！journal 也必须保留现场
        assert.equal(await vault.docExists("dst-f/doc"), true);
        assert.equal((await vault.readDoc("dst-f/doc")).body, "only-copy-now-at-dst");
        assert.equal((await listJournalFiles(env)).length, 1);

        // 受影响目录写入被 503 隔离，不相关目录不受影响
        const base = `http://127.0.0.1:${server.address().port}/demo`;
        const blockedRes = await fetch(`${base}/api/notes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug: "dst-f/another", title: "Blocked", md: "x" }),
        });
        assert.equal(blockedRes.status, 503);

        const unrelatedRes = await fetch(`${base}/api/notes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug: "unrelated/new", title: "Allowed", md: "ok" }),
        });
        assert.equal(unrelatedRes.status, 201);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

test("Crash Recovery G: repeated restarts (3x) and repeated recovery on the same journal are completely idempotent", async () => {
  const env = await createTempEnv();
  try {
    const seeded = await seedFolder(env, [
      { slug: "src-g/a", title: "A", body: "a-body", meta: { owner: "g7", published: true } },
    ]);
    const metaBefore = await readMetaJson(env);

    const child = runCrashWorker(env, {
      fromDir: "src-g",
      toDir: "dst-g",
      crashHook: "folderRenameAfterSourceUnlinkBeforePersist",
      crashIndex: 0,
    });
    assert.equal(child.status, 77);

    // 备份一份 journal 内容以测试“恢复后若 journal 意外重放”的幂等性
    const journals = await listJournalFiles(env);
    const journalPath = path.join(env.rootDir, ".journal", journals[0]);
    const journalRaw = await readFile(journalPath, "utf8");

    // 第 1 次重启：正常回滚恢复
    const v1 = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(v1.getRecoveryReport().recovered.length, 1);
    assert.equal((await listJournalFiles(env)).length, 0);

    // 模拟崩溃在恢复完成但 journal 未删掉的情况：把同一 journal 放回磁盘并连续重启第 2、3 次
    await writeFile(journalPath, journalRaw);
    const v2 = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(v2.getRecoveryReport().quarantined.length, 0);
    assert.equal(v2.getRecoveryReport().recovered.length, 1);

    // 第 3 次正常重启（无 journal）
    const v3 = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(v3.getRecoveryReport().recovered.length, 0);
    assert.equal(v3.getRecoveryReport().quarantined.length, 0);

    const notes = await v3.listNotes();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].slug, "src-g/a");
    const doc = await v3.readDoc("src-g/a");
    assert.equal(doc.body, "a-body");
    assert.equal(doc.docId, seeded["src-g/a"].docId);
    assert.deepEqual(await readMetaJson(env), metaBefore);
    assert.equal((await listJournalFiles(env)).length, 0);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Crash Recovery H: unrelated files outside transaction and independent pre-existing files at target parent are never deleted or overwritten", async () => {
  const env = await createTempEnv();
  try {
    const seeded = await seedFolder(env, [
      { slug: "other-area/stay", title: "Stay", body: "outside-precious-data", meta: { owner: "other-u", published: true } },
      { slug: "target-parent/preexisting", title: "Pre", body: "target-parent-independent-data", meta: { owner: "pre-u" } },
      { slug: "move-me/one", title: "One", body: "move-one-body", meta: { owner: "mover" } },
    ]);

    const child = runCrashWorker(env, {
      fromDir: "move-me",
      toDir: "target-parent/moved",
      crashHook: "folderRenameAfterTargetWrite",
      crashIndex: 0,
    });
    assert.equal(child.status, 77);

    // 进一步测试：如果崩溃期间目标文件被替换为不相关独立内容（SHA-256 与事务 targetSha256 不匹配），回滚绝不可误删它！
    const independentTargetPath = path.join(env.rootDir, "vault", "target-parent", "moved", "one.tydora");
    const originalTargetRaw = await readFile(independentTargetPath, "utf8");
    const independentContent = JSON.stringify({
      format: "tydora",
      version: 1,
      title: "Independent",
      created: 1700000000000,
      updated: 1700000000001,
      revision: 1,
      docId: "independent-doc-id",
      body: "foreign-user-data-do-not-delete",
    });
    await writeFile(independentTargetPath, independentContent);

    const recoveredVault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(recoveredVault.getRecoveryReport().quarantined.length, 0);

    // 1. 事务外部文件与 meta 100% 完好
    const stayDoc = await recoveredVault.readDoc("other-area/stay");
    assert.equal(stayDoc.body, "outside-precious-data");
    assert.equal(stayDoc.docId, seeded["other-area/stay"].docId);

    // 2. 目标父目录原有文件与 meta 100% 完好（target-parent 目录未被误删）
    const preDoc = await recoveredVault.readDoc("target-parent/preexisting");
    assert.equal(preDoc.body, "target-parent-independent-data");
    assert.equal(preDoc.docId, seeded["target-parent/preexisting"].docId);

    // 3. SHA-256 不匹配的不相关目标文件被完整保留，绝未误删！
    const foreignCheck = await readFile(independentTargetPath, "utf8");
    assert.equal(foreignCheck, independentContent);
    assert.notEqual(foreignCheck, originalTargetRaw);

    // 4. 源文档与 meta.json 中不相关键完全完整
    const srcDoc = await recoveredVault.readDoc("move-me/one");
    assert.equal(srcDoc.body, "move-one-body");
    const metaAfter = await readMetaJson(env);
    assert.equal(metaAfter["other-area/stay"]?.owner, "other-u");
    assert.equal(metaAfter["target-parent/preexisting"]?.owner, "pre-u");
    assert.equal(metaAfter["move-me/one"]?.owner, "mover");
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("Crash Recovery state transitions: crash at started, after mkdir, and at committing-before-meta-write all roll back cleanly", async () => {
  for (const [label, hook] of [
    ["started", "folderRenameAfterJournalStarted"],
    ["after_mkdir", "folderRenameAfterMkdir"],
    ["committing_before_meta", "folderRenameAfterCommittingBeforeMetaWrite"],
  ]) {
    const env = await createTempEnv();
    try {
      const seeded = await seedFolder(env, [
        { slug: `st-${label}/doc`, title: "Doc", body: `body-${label}`, meta: { owner: `u-${label}` } },
      ]);
      const metaBefore = await readMetaJson(env);

      const child = runCrashWorker(env, {
        fromDir: `st-${label}`,
        toDir: `dst-${label}`,
        crashHook: hook,
      });
      assert.equal(child.status, 77, `${label}: worker must crash with exit 77, stderr=${child.stderr}`);

      const recovered = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const report = recovered.getRecoveryReport();
      assert.equal(report.quarantined.length, 0, `${label}: must not quarantine`);
      assert.equal(report.recovered.length, 1, `${label}: must recover 1 tx`);
      assert.equal(report.recovered[0].action, "rolled_back", `${label}: uncommitted state must roll back`);

      assert.equal(await recovered.docExists(`st-${label}/doc`), true);
      assert.equal(await recovered.docExists(`dst-${label}/doc`), false);
      assert.equal(await recovered.folderExists(`dst-${label}`), false);
      assert.equal((await recovered.readDoc(`st-${label}/doc`)).body, `body-${label}`);
      assert.equal((await recovered.readDoc(`st-${label}/doc`)).docId, seeded[`st-${label}/doc`].docId);
      assert.deepEqual(await readMetaJson(env), metaBefore);
      assert.equal((await listJournalFiles(env)).length, 0);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});


for (const stage of [
  {
    label: "P1-C Test A: crash after ownership verification and before rmdir",
    hook: "folderRenameAfterDirOwnershipVerifiedBeforeRmdir",
    directoryRemoved: false,
  },
  {
    label: "P1-C Test B: crash after rmdir and before parent fsync",
    hook: "folderRenameAfterDirRmdirBeforeParentSync",
    directoryRemoved: true,
  },
  {
    label: "P1-C Test C: crash after parent fsync and before journal unlink",
    hook: "folderRenameAfterDirCleanupBeforeJournalUnlink",
    directoryRemoved: true,
  },
]) {
  test(`${stage.label}; restart finishes committed cleanup idempotently`, async () => {
    const env = await createTempEnv();
    try {
      const id = stage.directoryRemoved ? (stage.hook.includes("Journal") ? "c" : "b") : "a";
      const fromDir = `p1c-${id}-src`;
      const toDir = `p1c-${id}-dst`;
      await seedFolder(env, [
        { slug: `${fromDir}/doc`, title: "P1-C", body: `body-${id}`, meta: { owner: "p1c", published: true } },
      ]);
      const child = runCrashWorker(env, { fromDir, toDir, crashHook: stage.hook });
      assert.equal(child.status, 77, `${stage.label}: stderr=${child.stderr}`);

      const { journal } = await readPendingJournal(env);
      assert.equal(journal.schemaVersion, 3);
      assert.equal(journal.status, "committed");
      const sourceRecord = journal.directoryOwnership.find(
        (record) => record.path === fromDir && record.role === "sourceDir",
      );
      assert.equal(sourceRecord.state, "present");
      assert.match(sourceRecord.dev, /^(0|[1-9][0-9]*)$/);
      assert.match(sourceRecord.ino, /^(0|[1-9][0-9]*)$/);

      const sourceFull = path.join(env.rootDir, "vault", fromDir);
      if (stage.directoryRemoved) {
        await assert.rejects(() => lstat(sourceFull), (err) => err?.code === "ENOENT");
      } else {
        const current = await lstat(sourceFull, { bigint: true });
        assert.equal(current.dev.toString(), sourceRecord.dev);
        assert.equal(current.ino.toString(), sourceRecord.ino);
      }

      let unexpectedRmdirCalls = 0;
      const recovered = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
        ...(stage.directoryRemoved ? {
          fsOps: {
            rmdir: async () => {
              unexpectedRmdirCalls++;
              throw new Error("already removed directory must not be removed again");
            },
          },
        } : {}),
      });
      const report = recovered.getRecoveryReport();
      assert.equal(report.quarantined.length, 0, JSON.stringify(report.quarantined));
      assert.equal(report.recovered.length, 1);
      assert.equal(report.recovered[0].action, "committed_cleanup");
      assert.equal((await recovered.readDoc(`${toDir}/doc`)).body, `body-${id}`);
      assert.equal(await recovered.folderExists(fromDir), false);
      assert.equal((await listJournalFiles(env)).length, 0);
      assert.equal(unexpectedRmdirCalls, 0, "missing directories must be skipped without a second rmdir");
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  });
}

test("P1-C fail-closed: crash after mkdir/lstat but before target identity persistence quarantines the unproven directory", async () => {
  const env = await createTempEnv();
  try {
    await seedFolder(env, [{ slug: "p1c-window-src/doc", title: "Doc", body: "original", meta: { owner: "window" } }]);
    const child = runCrashWorker(env, {
      fromDir: "p1c-window-src",
      toDir: "p1c-window-dst",
      crashHook: "folderRenameAfterDirIdentityBeforePersist",
    });
    assert.equal(child.status, 77, child.stderr);
    const { journal } = await readPendingJournal(env);
    assert.equal(journal.status, "started");
    assert.equal(journal.directoryOwnershipComplete, false);
    assert.equal(journal.directoryOwnership.some((r) => r.role === "createdTargetDir"), false);
    assert.equal(await lstat(path.join(env.rootDir, "vault", "p1c-window-dst")).then((st) => st.isDirectory()), true);

    const recovered = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(recovered.getRecoveryReport().quarantined.length, 1);
    assert.match(recovered.getRecoveryReport().quarantined[0].reason, /before its identity was persisted/);
    assert.equal((await listJournalFiles(env)).length, 1);
    assert.equal(await recovered.folderExists("p1c-window-dst"), true);
    assert.equal((await recovered.readDoc("p1c-window-src/doc")).body, "original");
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P1-C Test D: runtime rollback restores documents/meta and leaves no source or target marker", async () => {
  const env = await createTempEnv();
  try {
    const seeded = await seedFolder(env, [
      { slug: "p1c-rb-src/one", title: "One", body: "one-original", meta: { owner: "rb", published: true } },
      { slug: "p1c-rb-src/nested/two", title: "Two", body: "two-original", meta: { owner: "rb", pinned: true } },
    ]);
    const metaBefore = await readFile(path.join(env.rootDir, "meta.json"), "utf8");
    let failRename = true;
    const vault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      hooks: {
        folderRenameBeforeUnlink: async ({ index }) => {
          if (failRename && index === 0) {
            const err = new Error("EACCES: forced runtime rollback");
            err.code = "EACCES";
            throw err;
          }
        },
      },
    });
    await assert.rejects(
      () => vault.renameFolderBatch("p1c-rb-src", "p1c-rb-dst"),
      (err) => err?.code === "EACCES",
    );
    failRename = false;
    assert.equal(vault.getRecoveryReport().quarantined.length, 0);
    assert.equal(await vault.folderExists("p1c-rb-src"), true);
    assert.equal(await vault.folderExists("p1c-rb-src/nested"), true);
    assert.equal(await vault.folderExists("p1c-rb-dst"), false);
    assert.deepEqual(await listRenameMarkers(env), []);
    assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaBefore);
    for (const [slug, original] of Object.entries(seeded)) {
      assert.equal((await vault.readDoc(slug)).body, original.body);
      assert.equal((await vault.readDoc(slug)).docId, original.docId);
    }
    assert.equal((await listJournalFiles(env)).length, 0);

    const restarted = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(restarted.getRecoveryReport().quarantined.length, 0);
    assert.equal(restarted.getRecoveryReport().recovered.length, 0);
    assert.deepEqual(await listRenameMarkers(env), []);
    assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaBefore);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P1-C Test E: crash, rollback recovery, and a second rename complete without residual transaction state", async () => {
  const env = await createTempEnv();
  try {
    const seeded = await seedFolder(env, [
      { slug: "p1c-twice-src/doc", title: "Doc", body: "twice-original", meta: { owner: "twice", published: true } },
    ]);
    const child = runCrashWorker(env, {
      fromDir: "p1c-twice-src",
      toDir: "p1c-twice-tmp",
      crashHook: "folderRenameAfterSourceUnlinkBeforePersist",
      crashIndex: 0,
    });
    assert.equal(child.status, 77, child.stderr);
    const recovered = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(recovered.getRecoveryReport().quarantined.length, 0);
    assert.equal((await recovered.readDoc("p1c-twice-src/doc")).docId, seeded["p1c-twice-src/doc"].docId);
    assert.deepEqual(await listRenameMarkers(env), []);

    const second = await recovered.renameFolderBatch("p1c-twice-src", "p1c-twice-final");
    assert.equal(second.status, 200);
    assert.equal(await recovered.docExists("p1c-twice-src/doc"), false);
    assert.equal(await recovered.folderExists("p1c-twice-src"), false);
    assert.equal((await recovered.readDoc("p1c-twice-final/doc")).body, "twice-original");
    assert.equal((await readMetaJson(env))["p1c-twice-final/doc"]?.published, true);
    assert.deepEqual(await listRenameMarkers(env), []);
    assert.equal((await listJournalFiles(env)).length, 0);

    const restarted = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(restarted.getRecoveryReport().quarantined.length, 0);
    assert.equal(restarted.getRecoveryReport().recovered.length, 0);
    assert.deepEqual(await listRenameMarkers(env), []);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P1-C Test F: forged directory sets, identities, duplicates and traversal quarantine without touching any file", async () => {
  const cases = [
    {
      label: "outside createdTargetDirs",
      mutate: async (journal, env) => {
        const dir = "outside-empty";
        const st = await lstat(path.join(env.rootDir, "vault", dir), { bigint: true });
        journal.createdTargetDirs.push(dir);
        journal.directoryOwnership.push({ path: dir, role: "createdTargetDir", state: "present", dev: st.dev.toString(), ino: st.ino.toString() });
      },
    },
    {
      label: "outside sourceSubDirs",
      mutate: async (journal, env) => {
        const dir = "outside-empty";
        const st = await lstat(path.join(env.rootDir, "vault", dir), { bigint: true });
        journal.sourceSubDirs.push(dir);
        journal.directoryOwnership.push({ path: dir, role: "sourceDir", state: "present", dev: st.dev.toString(), ino: st.ino.toString() });
      },
    },
    {
      label: "modified identity",
      mutate: async (journal) => {
        const record = journal.directoryOwnership.find((item) => item.role === "createdTargetDir");
        record.dev = (BigInt(record.dev) + 1n).toString();
      },
    },
    {
      label: "duplicate path",
      mutate: async (journal) => {
        const record = journal.directoryOwnership.find((item) => item.role === "createdTargetDir");
        journal.createdTargetDirs.push(record.path);
        journal.directoryOwnership.push({ ...record });
      },
    },
    {
      label: "path traversal",
      mutate: async (journal) => {
        const record = journal.directoryOwnership.find((item) => item.role === "createdTargetDir");
        journal.createdTargetDirs[0] = "../outside-empty";
        record.path = "../outside-empty";
      },
    },
    {
      label: "equivalent non-canonical path",
      mutate: async (journal) => {
        const record = journal.directoryOwnership.find((item) => item.role === "createdTargetDir");
        journal.createdTargetDirs[0] = "p1c-forge-dst/./";
        record.path = "p1c-forge-dst/./";
      },
    },
  ];

  for (const tc of cases) {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [
        { slug: "p1c-forge-src/doc", title: "Doc", body: "source-precious", meta: { owner: "src" } },
        { slug: "outside/secret", title: "Secret", body: "outside-precious", meta: { owner: "outside", published: true } },
      ]);
      await mkdir(path.join(env.rootDir, "vault", "outside-empty"));
      const child = runCrashWorker(env, {
        fromDir: "p1c-forge-src",
        toDir: "p1c-forge-dst",
        crashHook: "folderRenameAfterTargetWrite",
        crashIndex: 0,
      });
      assert.equal(child.status, 77, `${tc.label}: ${child.stderr}`);
      const { journalPath, journal } = await readPendingJournal(env);
      await tc.mutate(journal, env);
      await writeFile(journalPath, JSON.stringify(journal, null, 2));
      const sourceRaw = await readFile(path.join(env.rootDir, "vault", "p1c-forge-src", "doc.tydora"), "utf8");
      const targetRaw = await readFile(path.join(env.rootDir, "vault", "p1c-forge-dst", "doc.tydora"), "utf8");
      const outsideRaw = await readFile(path.join(env.rootDir, "vault", "outside", "secret.tydora"), "utf8");
      const metaRaw = await readFile(path.join(env.rootDir, "meta.json"), "utf8");

      const recovered = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const report = recovered.getRecoveryReport();
      assert.equal(report.quarantined.length, 1, `${tc.label}: must quarantine`);
      assert.equal(report.recovered.length, 0, tc.label);
      assert.equal((await listJournalFiles(env)).length, 1, `${tc.label}: journal must remain`);
      assert.equal(await readFile(path.join(env.rootDir, "vault", "p1c-forge-src", "doc.tydora"), "utf8"), sourceRaw, tc.label);
      assert.equal(await readFile(path.join(env.rootDir, "vault", "p1c-forge-dst", "doc.tydora"), "utf8"), targetRaw, tc.label);
      assert.equal(await readFile(path.join(env.rootDir, "vault", "outside", "secret.tydora"), "utf8"), outsideRaw, tc.label);
      assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaRaw, tc.label);
      assert.equal((await lstat(path.join(env.rootDir, "vault", "outside-empty"))).isDirectory(), true, tc.label);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

test("P1-C Test F symlink: a transaction path linked outside the vault is quarantined and external content is unchanged", async () => {
  const env = await createTempEnv();
  try {
    await seedFolder(env, [{ slug: "p1c-link-src/doc", title: "Doc", body: "link-source", meta: { owner: "link" } }]);
    const outside = path.join(env.tmp, "outside-vault");
    await mkdir(outside);
    await writeFile(path.join(outside, "keep.txt"), "external-must-not-change");
    const child = runCrashWorker(env, {
      fromDir: "p1c-link-src",
      toDir: "p1c-link-dst",
      crashHook: "folderRenameAfterTargetWrite",
      crashIndex: 0,
    });
    assert.equal(child.status, 77, child.stderr);
    const target = path.join(env.rootDir, "vault", "p1c-link-dst");
    await rename(target, `${target}-original`);
    await symlink(outside, target, process.platform === "win32" ? "junction" : "dir");

    const recovered = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(recovered.getRecoveryReport().quarantined.length, 1);
    assert.match(recovered.getRecoveryReport().quarantined[0].reason, /symbolic link/);
    assert.equal((await listJournalFiles(env)).length, 1);
    assert.equal((await lstat(target)).isSymbolicLink(), true);
    assert.equal(await readFile(path.join(outside, "keep.txt"), "utf8"), "external-must-not-change");
    assert.equal((await recovered.readDoc("p1c-link-src/doc")).body, "link-source");
    assert.equal((await recovered.readDoc("p1c-link-dst-original/doc")).body, "link-source");
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P1-C Test G: replacing an owned directory during the transaction quarantines runtime and restart cleanup", async () => {
  const env = await createTempEnv();
  try {
    await seedFolder(env, [{ slug: "p1c-replaced-src/doc", title: "Doc", body: "committed-target", meta: { owner: "replace" } }]);
    const source = path.join(env.rootDir, "vault", "p1c-replaced-src");
    let replacementDone = false;
    const runtime = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      hooks: {
        folderRenameAfterCommittedBeforeCleanup: async ({ fromDir }) => {
          if (fromDir !== "p1c-replaced-src") return;
          await rename(source, `${source}-original`);
          await mkdir(source);
          await writeFile(path.join(source, "foreign.txt"), "replacement-must-survive");
          replacementDone = true;
        },
      },
    });
    await assert.rejects(
      () => runtime.renameFolderBatch("p1c-replaced-src", "p1c-replaced-dst"),
      (err) => err?.code === "RENAME_DIR_OWNERSHIP_UNPROVEN",
    );
    assert.equal(replacementDone, true);
    assert.equal(runtime.getRecoveryReport().quarantined.length, 1);

    const { journal } = await readPendingJournal(env);
    const originalRecord = journal.directoryOwnership.find((record) => record.role === "sourceDir");
    const replacement = await lstat(source, { bigint: true });
    assert.notEqual(replacement.ino.toString(), originalRecord.ino);
    const targetRaw = await readFile(path.join(env.rootDir, "vault", "p1c-replaced-dst", "doc.tydora"), "utf8");
    const metaRaw = await readFile(path.join(env.rootDir, "meta.json"), "utf8");

    const recovered = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    const report = recovered.getRecoveryReport();
    assert.equal(report.quarantined.length, 1);
    assert.match(report.quarantined[0].reason, /identity changed/);
    assert.equal((await listJournalFiles(env)).length, 1);
    assert.equal(await readFile(path.join(source, "foreign.txt"), "utf8"), "replacement-must-survive");
    assert.equal((await lstat(`${source}-original`)).isDirectory(), true);
    assert.equal(await readFile(path.join(env.rootDir, "vault", "p1c-replaced-dst", "doc.tydora"), "utf8"), targetRaw);
    assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaRaw);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P1-C Test G rollback: target replacement is detected before any document or metadata rollback write", async () => {
  const env = await createTempEnv();
  try {
    await seedFolder(env, [{ slug: "p1c-rb-replace-src/doc", title: "Doc", body: "rollback-source", meta: { owner: "rb-replace" } }]);
    const target = path.join(env.rootDir, "vault", "p1c-rb-replace-dst");
    const sourceRaw = await readFile(path.join(env.rootDir, "vault", "p1c-rb-replace-src", "doc.tydora"), "utf8");
    const metaRaw = await readFile(path.join(env.rootDir, "meta.json"), "utf8");
    const runtime = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      hooks: {
        folderRenameAfterTargetWrite: async ({ to }) => {
          if (to !== "p1c-rb-replace-dst/doc") return;
          await rename(target, `${target}-original`);
          await mkdir(target);
          await writeFile(path.join(target, "foreign.txt"), "rollback-replacement-survives");
        },
        folderRenameBeforeUnlink: async () => {
          const err = new Error("EIO: force rollback after target replacement");
          err.code = "EIO";
          throw err;
        },
      },
    });
    await assert.rejects(
      () => runtime.renameFolderBatch("p1c-rb-replace-src", "p1c-rb-replace-dst"),
      (err) => err?.rollbackFailed === true && err.rollbackErrors.some((item) => item.step === "verify_dir_ownership"),
    );
    const { journal } = await readPendingJournal(env);
    assert.equal(journal.status, "rollback_failed");
    assert.equal(await readFile(path.join(target, "foreign.txt"), "utf8"), "rollback-replacement-survives");
    assert.match(await readFile(path.join(`${target}-original`, "doc.tydora"), "utf8"), /rollback-source/);
    assert.equal(await readFile(path.join(env.rootDir, "vault", "p1c-rb-replace-src", "doc.tydora"), "utf8"), sourceRaw);
    assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaRaw);

    const restarted = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(restarted.getRecoveryReport().quarantined.length, 1);
    assert.match(restarted.getRecoveryReport().quarantined[0].reason, /identity changed/);
    assert.equal(await readFile(path.join(target, "foreign.txt"), "utf8"), "rollback-replacement-survives");
    assert.equal(await readFile(path.join(env.rootDir, "vault", "p1c-rb-replace-src", "doc.tydora"), "utf8"), sourceRaw);
    assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaRaw);
    assert.equal((await listJournalFiles(env)).length, 1);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P1-C Test H: lstat EIO/EACCES/ENOTDIR are not ENOENT and preserve committed data plus journal", async () => {
  for (const code of ["EIO", "EACCES", "ENOTDIR"]) {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [{ slug: "p1c-io-src/doc", title: "Doc", body: "committed-io-body" }]);
      const child = runCrashWorker(env, {
        fromDir: "p1c-io-src",
        toDir: "p1c-io-dst",
        crashHook: "folderRenameAfterCommittedBeforeCleanup",
      });
      assert.equal(child.status, 77, `${code}: ${child.stderr}`);
      const source = path.resolve(env.rootDir, "vault", "p1c-io-src");
      const targetRaw = await readFile(path.join(env.rootDir, "vault", "p1c-io-dst", "doc.tydora"), "utf8");
      const recovered = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
        fsOps: {
          lstat: async (target, ...args) => {
            if (path.resolve(String(target)) === source) {
              const err = new Error(`${code}: injected ownership probe failure`);
              err.code = code;
              throw err;
            }
            return lstat(target, ...args);
          },
        },
      });
      const report = recovered.getRecoveryReport();
      assert.equal(report.quarantined.length, 1, code);
      assert.match(report.quarantined[0].reason, new RegExp(code));
      assert.equal((await listJournalFiles(env)).length, 1, `${code}: journal must remain`);
      assert.equal((await lstat(source)).isDirectory(), true, `${code}: source must not be removed`);
      assert.equal(await readFile(path.join(env.rootDir, "vault", "p1c-io-dst", "doc.tydora"), "utf8"), targetRaw, code);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

test("P1-C Test H: ENOTEMPTY preserves the journal and foreign file without recursive deletion", async () => {
  const env = await createTempEnv();
  try {
    await seedFolder(env, [{ slug: "p1c-nonempty-src/doc", title: "Doc", body: "committed-nonempty" }]);
    const child = runCrashWorker(env, {
      fromDir: "p1c-nonempty-src",
      toDir: "p1c-nonempty-dst",
      crashHook: "folderRenameAfterCommittedBeforeCleanup",
    });
    assert.equal(child.status, 77, child.stderr);
    const foreign = path.join(env.rootDir, "vault", "p1c-nonempty-src", "foreign.txt");
    await writeFile(foreign, "do-not-recursively-delete");
    const recovered = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(recovered.getRecoveryReport().quarantined.length, 1);
    assert.match(recovered.getRecoveryReport().quarantined[0].reason, /ENOTEMPTY/);
    assert.equal((await listJournalFiles(env)).length, 1);
    assert.equal(await readFile(foreign, "utf8"), "do-not-recursively-delete");
    assert.equal((await recovered.readDoc("p1c-nonempty-dst/doc")).body, "committed-nonempty");
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P1-C Test I: valid v2 rollback journals migrate, restore data, and remove legacy source/target markers", async () => {
  const env = await createTempEnv();
  try {
    const seeded = await seedFolder(env, [
      { slug: "p1c-v2-rb-src/doc", title: "Doc", body: "v2-rollback-body", meta: { owner: "v2", published: true } },
    ]);
    const metaBefore = await readFile(path.join(env.rootDir, "meta.json"), "utf8");
    const child = runCrashWorker(env, {
      fromDir: "p1c-v2-rb-src",
      toDir: "p1c-v2-rb-dst",
      crashHook: "folderRenameAfterSourceUnlinkBeforePersist",
      crashIndex: 0,
    });
    assert.equal(child.status, 77, child.stderr);
    await installLegacyV2Journal(env);
    assert.equal((await listRenameMarkers(env)).length, 2);

    const recovered = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    const report = recovered.getRecoveryReport();
    assert.equal(report.quarantined.length, 0, JSON.stringify(report.quarantined));
    assert.equal(report.recovered[0].action, "rolled_back");
    assert.equal((await recovered.readDoc("p1c-v2-rb-src/doc")).body, "v2-rollback-body");
    assert.equal((await recovered.readDoc("p1c-v2-rb-src/doc")).docId, seeded["p1c-v2-rb-src/doc"].docId);
    assert.equal(await recovered.folderExists("p1c-v2-rb-dst"), false);
    assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaBefore);
    assert.deepEqual(await listRenameMarkers(env), []);
    assert.equal((await listJournalFiles(env)).length, 0);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P1-C Test I: valid v2 committed journals recover whether source cleanup already ran or not", async () => {
  for (const sourceAlreadyRemoved of [false, true]) {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [{ slug: "p1c-v2-commit-src/doc", title: "Doc", body: "v2-committed-body", meta: { owner: "v2c" } }]);
      const child = runCrashWorker(env, {
        fromDir: "p1c-v2-commit-src",
        toDir: "p1c-v2-commit-dst",
        crashHook: "folderRenameAfterCommittedBeforeCleanup",
      });
      assert.equal(child.status, 77, child.stderr);
      const { journal } = await installLegacyV2Journal(env);
      if (sourceAlreadyRemoved) {
        await unlink(path.join(env.rootDir, "vault", "p1c-v2-commit-src", `.tydora-rename-${journal.txId}.owner`));
        const { rmdir } = await import("node:fs/promises");
        await rmdir(path.join(env.rootDir, "vault", "p1c-v2-commit-src"));
      }
      const recovered = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const report = recovered.getRecoveryReport();
      assert.equal(report.quarantined.length, 0, `${sourceAlreadyRemoved}: ${JSON.stringify(report.quarantined)}`);
      assert.equal(report.recovered[0].action, "committed_cleanup");
      assert.equal((await recovered.readDoc("p1c-v2-commit-dst/doc")).body, "v2-committed-body");
      assert.equal(await recovered.folderExists("p1c-v2-commit-src"), false);
      assert.deepEqual(await listRenameMarkers(env), []);
      assert.equal((await listJournalFiles(env)).length, 0);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

test("P1-C Test I: missing/corrupt v2 markers quarantine without deleting files or upgrading away evidence", async () => {
  for (const corruption of ["missing-target", "missing-source", "corrupt-source"]) {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [{ slug: "p1c-v2-bad-src/doc", title: "Doc", body: "v2-bad-body", meta: { owner: "v2bad" } }]);
      const child = runCrashWorker(env, {
        fromDir: "p1c-v2-bad-src",
        toDir: "p1c-v2-bad-dst",
        crashHook: "folderRenameAfterTargetWrite",
        crashIndex: 0,
      });
      assert.equal(child.status, 77, child.stderr);
      const { journalPath, journal } = await installLegacyV2Journal(env);
      const markerDir = corruption === "missing-target" ? "p1c-v2-bad-dst" : "p1c-v2-bad-src";
      const marker = path.join(env.rootDir, "vault", markerDir, `.tydora-rename-${journal.txId}.owner`);
      if (corruption.startsWith("missing-")) await unlink(marker);
      else await writeFile(marker, "another-transaction", "utf8");
      const sourceRaw = await readFile(path.join(env.rootDir, "vault", "p1c-v2-bad-src", "doc.tydora"), "utf8");
      const targetRaw = await readFile(path.join(env.rootDir, "vault", "p1c-v2-bad-dst", "doc.tydora"), "utf8");
      const metaRaw = await readFile(path.join(env.rootDir, "meta.json"), "utf8");

      const recovered = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      assert.equal(recovered.getRecoveryReport().quarantined.length, 1, corruption);
      assert.match(recovered.getRecoveryReport().quarantined[0].reason, /ownership marker|marker content/);
      assert.equal(JSON.parse(await readFile(journalPath, "utf8")).schemaVersion, 2, `${corruption}: failed migration must retain v2 evidence`);
      assert.equal(await readFile(path.join(env.rootDir, "vault", "p1c-v2-bad-src", "doc.tydora"), "utf8"), sourceRaw);
      assert.equal(await readFile(path.join(env.rootDir, "vault", "p1c-v2-bad-dst", "doc.tydora"), "utf8"), targetRaw);
      assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaRaw);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

test("P1-C Test I: v2 started journal without mkdir or markers remains safely recoverable", async () => {
  const env = await createTempEnv();
  try {
    await seedFolder(env, [{ slug: "p1c-v2-started-src/doc", title: "Doc", body: "v2-started-body", meta: { owner: "v2-started" } }]);
    const child = runCrashWorker(env, {
      fromDir: "p1c-v2-started-src",
      toDir: "p1c-v2-started-dst",
      crashHook: "folderRenameAfterJournalStarted",
    });
    assert.equal(child.status, 77, child.stderr);
    await installLegacyV2Journal(env, { withMarkers: false });
    const recovered = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });
    assert.equal(recovered.getRecoveryReport().quarantined.length, 0);
    assert.equal(recovered.getRecoveryReport().recovered[0].action, "rolled_back");
    assert.equal((await recovered.readDoc("p1c-v2-started-src/doc")).body, "v2-started-body");
    assert.equal(await recovered.folderExists("p1c-v2-started-dst"), false);
    assert.equal((await listJournalFiles(env)).length, 0);
    assert.deepEqual(await listRenameMarkers(env), []);
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});
