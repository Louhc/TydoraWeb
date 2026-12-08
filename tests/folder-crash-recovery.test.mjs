import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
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
    assert.equal(crashedJournalObj.schemaVersion, 2);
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
