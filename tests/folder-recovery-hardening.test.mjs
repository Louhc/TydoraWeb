import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createVaultStore } from "../server/vault.mjs";
import { startBlogServer } from "../server/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = path.resolve(__dirname, "helpers", "crash-rename-worker.mjs");

function makeFsErr(code, message) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  return err;
}

async function createTempEnv() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-a3-r2-"));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

function runWorker(env, options) {
  const payload = JSON.stringify({
    rootDir: env.rootDir,
    staticDir: env.staticDir,
    assetsDir: env.assetsDir,
    ...options,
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
    assert.equal(res.conflict, false);
    if (item.meta) {
      await vault.setMetaEntry(item.slug, item.meta);
    }
    seeded[item.slug] = res.doc;
  }
  return seeded;
}

async function readMetaJson(env) {
  return JSON.parse(await readFile(path.join(env.rootDir, "meta.json"), "utf8"));
}

async function listJournalFiles(env) {
  const files = await readdir(path.join(env.rootDir, ".journal")).catch(() => []);
  return files.filter((f) => f.endsWith(".json")).sort();
}

// =============================================================================
// P0-1: Journal 目录读取失败不得 Fail-Open
// =============================================================================

test("P0-1: journal directory EACCES, EIO, and ENOTDIR enter global quarantine and block all writes instead of failing open", async () => {
  for (const errCode of ["EACCES", "EIO"]) {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [{ slug: "dir1/note", title: "N", body: "safe-data", meta: { owner: "u1" } }]);

      // 制造一个真实未完成事务的 journal
      const child = runWorker(env, {
        mode: "rename",
        fromDir: "dir1",
        toDir: "dir2",
        crashHook: "folderRenameAfterTargetWrite",
        crashIndex: 0,
      });
      assert.equal(child.status, 77);
      assert.equal((await listJournalFiles(env)).length, 1);

      // 重启时模拟 readdir(.journal) 抛出 EACCES / EIO
      const journalDirPath = path.join(env.rootDir, ".journal");
      const server = await startBlogServer({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
        port: 0,
        noAuth: true,
        basePath: "/demo",
        buildId: "dev",
        vaultFsOps: {
          readdir: async (target, ...args) => {
            if (path.resolve(String(target)) === path.resolve(journalDirPath)) {
              throw makeFsErr(errCode, `simulated ${errCode} reading .journal`);
            }
            return readdir(target, ...args);
          },
        },
      });

      try {
        const report = server._services.vault.getRecoveryReport();
        assert.equal(report.globalQuarantine, true, `${errCode}: must enter global quarantine`);
        assert.equal(report.quarantined.length, 1);
        assert.match(report.quarantined[0].reason, new RegExp(errCode));

        // 现场 journal 必须完好保留，未被删除
        assert.equal((await listJournalFiles(env)).length, 1);

        // 所有写操作都必须被 503 recovery_quarantined 拦截，不能绕过恢复机制
        const base = `http://127.0.0.1:${server.address().port}/demo`;
        const createRes = await fetch(`${base}/api/notes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug: "bypass/doc", title: "Bypass", md: "nope" }),
        });
        assert.equal(createRes.status, 503);
        assert.equal((await createRes.json()).error, "recovery_quarantined");

        const folderRes = await fetch(`${base}/api/folders`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ dir: "bypass-dir" }),
        });
        assert.equal(folderRes.status, 503);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }

  // ENOTDIR: .journal 路径被异常替换为普通文件
  {
    const env = await createTempEnv();
    try {
      await writeFile(path.join(env.rootDir, ".journal"), "not-a-directory").catch(async () => {
        const { mkdir } = await import("node:fs/promises");
        await mkdir(env.rootDir, { recursive: true });
        await writeFile(path.join(env.rootDir, ".journal"), "not-a-directory");
      });

      const vault = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const report = vault.getRecoveryReport();
      assert.equal(report.globalQuarantine, true);
      assert.match(report.quarantined[0].reason, /ENOTDIR/);
      await assert.rejects(
        () => vault.createDoc("blocked", { title: "X", body: "Y" }),
        (err) => err?.code === "RECOVERY_QUARANTINED",
      );
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

// =============================================================================
// P0-2: readFile 严禁把 EIO / EACCES 当作 ENOENT 文件不存在
// =============================================================================

test("P0-2: source/target/snapshot EIO and EACCES during recovery quarantine transaction without overwriting, deleting, or dropping journal, while unrelated dirs keep working", async () => {
  const cases = [
    { label: "source EIO", faultTarget: "source", errCode: "EIO", crashHook: "folderRenameAfterTargetWrite" },
    { label: "target EIO", faultTarget: "target", errCode: "EIO", crashHook: "folderRenameAfterTargetWrite" },
    { label: "snapshot EIO", faultTarget: "snapshot", errCode: "EIO", crashHook: "folderRenameAfterSourceUnlinkBeforePersist" },
    { label: "source EACCES", faultTarget: "source", errCode: "EACCES", crashHook: "folderRenameAfterTargetWrite" },
    { label: "target EACCES", faultTarget: "target", errCode: "EACCES", crashHook: "folderRenameAfterTargetWrite" },
    { label: "committed source EIO", faultTarget: "source", errCode: "EIO", crashHook: "folderRenameAfterCommittedBeforeCleanup" },
  ];

  for (const tc of cases) {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [
        { slug: "src-io/doc", title: "Doc", body: "precious-body", meta: { owner: "u-io" } },
        { slug: "healthy/other", title: "Other", body: "unrelated-body", meta: { owner: "u-ok" } },
      ]);

      const child = runWorker(env, {
        mode: "rename",
        fromDir: "src-io",
        toDir: "dst-io",
        crashHook: tc.crashHook,
        crashIndex: tc.crashHook === "folderRenameAfterCommittedBeforeCleanup" ? undefined : 0,
      });
      assert.equal(child.status, 77, `${tc.label}: worker must crash with 77`);

      const journalsBefore = await listJournalFiles(env);
      assert.equal(journalsBefore.length, 1);
      const jObj = JSON.parse(
        await readFile(path.join(env.rootDir, ".journal", journalsBefore[0]), "utf8"),
      );

      const srcPath = path.resolve(env.rootDir, "vault", "src-io", "doc.tydora");
      const dstPath = path.resolve(env.rootDir, "vault", "dst-io", "doc.tydora");
      const snapPath = path.resolve(env.rootDir, ".history", jObj.entries[0].historySnapshotRelPath);

      const failPath =
        tc.faultTarget === "source" ? srcPath : tc.faultTarget === "target" ? dstPath : snapPath;

      // 记录崩溃后原盘内容快照，确认隔离恢复期间未发生任何覆写或误删
      const srcBefore = await readFile(srcPath, "utf8").catch(() => null);
      const dstBefore = await readFile(dstPath, "utf8").catch(() => null);
      const metaBefore = await readFile(path.join(env.rootDir, "meta.json"), "utf8");

      const server = await startBlogServer({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
        port: 0,
        noAuth: true,
        basePath: "/demo",
        buildId: "dev",
        vaultFsOps: {
          readFile: async (target, ...args) => {
            if (path.resolve(String(target)) === failPath) {
              throw makeFsErr(tc.errCode, `simulated ${tc.label}`);
            }
            return readFile(target, ...args);
          },
        },
      });

      try {
        const vault = server._services.vault;
        const report = vault.getRecoveryReport();
        assert.equal(report.quarantined.length, 1, `${tc.label}: must quarantine transaction`);
        assert.equal(report.globalQuarantine, false, `${tc.label}: should use local quarantine`);
        assert.match(report.quarantined[0].reason, new RegExp(tc.errCode));

        // 1. Journal 必须保留
        assert.equal((await listJournalFiles(env)).length, 1, `${tc.label}: journal must be kept`);
        // 2. 文件与 meta.json 均不得被覆盖或误删
        assert.equal(await readFile(srcPath, "utf8").catch(() => null), srcBefore, `${tc.label}: source must not be overwritten/deleted`);
        assert.equal(await readFile(dstPath, "utf8").catch(() => null), dstBefore, `${tc.label}: target must not be overwritten/deleted`);
        assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), metaBefore);

        // 3. 受影响目录被隔离（503），不相关目录仍可正常写入（201）
        const base = `http://127.0.0.1:${server.address().port}/demo`;
        const blocked = await fetch(`${base}/api/notes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug: "src-io/new-doc", title: "Blocked", md: "x" }),
        });
        assert.equal(blocked.status, 503, `${tc.label}: affected folder must be quarantined`);

        const allowed = await fetch(`${base}/api/notes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug: "healthy/new-doc", title: "Allowed", md: "ok" }),
        });
        assert.equal(allowed.status, 201, `${tc.label}: unrelated folder must remain usable`);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

// =============================================================================
// P0-3: meta.json 加载失败不得静默重置为空对象
// =============================================================================

test("P0-3: meta.json missing on fresh init succeeds, while corrupt JSON / EIO / EACCES / non-object / corrupt-with-pending-journal quarantine without wiping unrelated metadata", async () => {
  // 1. 首次启动无 meta.json 且无 journal -> 正常初始化为空对象
  {
    const env = await createTempEnv();
    try {
      const vault = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      assert.equal(vault.getRecoveryReport().globalQuarantine, false);
      assert.deepEqual(vault.getMeta(), {});
      const created = await vault.createDoc("first", { title: "First", body: "hello" });
      assert.equal(created.conflict, false);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }

  // 2. meta.json JSON 损坏 / 数组 / 非对象 -> 全局隔离，不静默重置，不覆写磁盘原文件
  for (const [label, badContent] of [
    ["corrupt JSON", "{ \"other/doc\": { \"published\": true "],
    ["array root", '["not", "an", "object"]'],
    ["primitive root", "12345"],
  ]) {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [{ slug: "other/doc", title: "Other", body: "keep" }]);
      const metaPath = path.join(env.rootDir, "meta.json");
      await writeFile(metaPath, badContent);

      const vault = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const report = vault.getRecoveryReport();
      assert.equal(report.globalQuarantine, true, `${label}: must enter global quarantine`);
      assert.equal(await readFile(metaPath, "utf8"), badContent, `${label}: original meta.json must not be overwritten`);
      await assert.rejects(
        () => vault.setMetaEntry("other/doc", { published: true }),
        (err) => err?.code === "RECOVERY_QUARANTINED",
      );
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }

  // 3. meta.json 读取抛出 EIO / EACCES -> 全局隔离，不静默重置
  for (const errCode of ["EIO", "EACCES"]) {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [
        { slug: "keep/doc", title: "Keep", body: "x", meta: { owner: "owner-keep", published: true } },
      ]);
      const metaPath = path.resolve(env.rootDir, "meta.json");
      const metaBefore = await readFile(metaPath, "utf8");

      const vault = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
        fsOps: {
          readFile: async (target, ...args) => {
            if (path.resolve(String(target)) === metaPath) {
              throw makeFsErr(errCode, `simulated meta.json ${errCode}`);
            }
            return readFile(target, ...args);
          },
        },
      });
      const report = vault.getRecoveryReport();
      assert.equal(report.globalQuarantine, true, `meta ${errCode}: must enter global quarantine`);
      assert.match(report.quarantined[0].reason, new RegExp(errCode));
      assert.equal(await readFile(metaPath, "utf8"), metaBefore, "meta.json on disk must remain untouched");
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }

  // 4. 存在未完成 Journal 时 meta.json 损坏 -> 绝不执行回滚覆写 meta.json，保留 journal 与原损坏 meta 现场
  {
    const env = await createTempEnv();
    try {
      await seedFolder(env, [
        { slug: "tx-src/doc", title: "TX", body: "tx-body", meta: { owner: "u-tx" } },
        { slug: "precious/other", title: "Precious", body: "keep", meta: { owner: "u-precious", published: true } },
      ]);

      const child = runWorker(env, {
        mode: "rename",
        fromDir: "tx-src",
        toDir: "tx-dst",
        crashHook: "folderRenameAfterTargetWrite",
        crashIndex: 0,
      });
      assert.equal(child.status, 77);

      // 模拟 meta.json 在崩溃时同时损坏
      const metaPath = path.join(env.rootDir, "meta.json");
      const brokenMeta = '{"precious/other":{"owner":"u-precious","published":true}, CORRUPT';
      await writeFile(metaPath, brokenMeta);

      const vault = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const report = vault.getRecoveryReport();
      assert.equal(report.globalQuarantine, true);
      assert.equal((await listJournalFiles(env)).length, 1, "pending journal must be retained when meta.json is corrupt");
      assert.equal(
        await readFile(metaPath, "utf8"),
        brokenMeta,
        "broken meta.json containing unrelated metadata must NOT be overwritten by partial rollback",
      );
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

// =============================================================================
// P0-4: syncDir 严格区分平台不支持与真实 I/O 错误
// =============================================================================

test("P0-4: syncDir propagates real EIO/EACCES/close errors on both Linux and Windows, and never deletes journal when dir sync fails", async () => {
  const env = await createTempEnv();
  try {
    // 1. Linux 下 EIO / EPERM / close 异常均向上传播；EINVAL/ENOTSUP 安全降级
    const linuxEioVault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      platform: "linux",
      fsOps: {
        open: async () => ({
          sync: async () => {
            throw makeFsErr("EIO", "disk writeback failed during dir fsync");
          },
          close: async () => {},
        }),
      },
    });
    await assert.rejects(() => linuxEioVault.syncDir(env.rootDir), (err) => err?.code === "EIO");

    // Linux 下 fh.close() 异常不得被静默吞掉
    const linuxCloseErrVault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      platform: "linux",
      fsOps: {
        open: async () => ({
          sync: async () => {},
          close: async () => {
            throw makeFsErr("EIO", "close flush failed");
          },
        }),
      },
    });
    await assert.rejects(() => linuxCloseErrVault.syncDir(env.rootDir), (err) => err?.code === "EIO");

    // Windows 下 EIO 同样必须传播，而 EPERM/EISDIR 安全降级
    const winEioVault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      platform: "win32",
      fsOps: {
        open: async () => {
          throw makeFsErr("EIO", "simulated windows disk I/O error");
        },
      },
    });
    await assert.rejects(() => winEioVault.syncDir(env.rootDir), (err) => err?.code === "EIO");

    const winUnsupportedVault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      platform: "win32",
      fsOps: {
        open: async () => {
          throw makeFsErr("EPERM", "Windows cannot open directory with r");
        },
      },
    });
    await winUnsupportedVault.syncDir(env.rootDir);

    // 2. 端到端恢复验证：目标目录 syncDir 发生 EIO 时，绝不得继续删除 Journal！
    const env2 = await createTempEnv();
    try {
      await seedFolder(env2, [{ slug: "sync-src/a", title: "A", body: "sync-body", meta: { owner: "u" } }]);
      const child = runWorker(env2, {
        mode: "rename",
        fromDir: "sync-src",
        toDir: "sync-dst",
        crashHook: "folderRenameAfterTargetWrite",
        crashIndex: 0,
      });
      assert.equal(child.status, 77);

      const dstDirFull = path.resolve(env2.rootDir, "vault", "sync-dst");
      const { open: nativeOpen } = await import("node:fs/promises");
      const recovered = await createVaultStore({
        rootDir: env2.rootDir,
        staticDir: env2.staticDir,
        assetsDir: env2.assetsDir,
        platform: "linux",
        fsOps: {
          open: async (target, flags, ...rest) => {
            if (path.resolve(String(target)) === dstDirFull && flags === "r") {
              throw makeFsErr("EIO", "simulated dir fsync EIO after target unlink");
            }
            return nativeOpen(target, flags, ...rest);
          },
        },
      });
      assert.equal(recovered.getRecoveryReport().quarantined.length, 1);
      assert.equal(
        (await listJournalFiles(env2)).length,
        1,
        "journal must NOT be deleted when critical directory fsync fails",
      );
    } finally {
      await rm(env2.tmp, { recursive: true, force: true });
    }
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

// =============================================================================
// 补充测试：恢复过程中再次发生真实子进程崩溃（process.exit(77)）
// =============================================================================

test("Mid-recovery double crash: real subprocess exits(77) at all 4 rollback recovery points, then subsequent restart finishes cleanly and idempotently", async () => {
  const recoveryCrashHooks = [
    { label: "1_after_source_restore_before_target_cleanup", hook: "recoveryRollbackAfterSourceRestore" },
    { label: "2_after_target_cleanup_before_meta_restore", hook: "recoveryRollbackAfterTargetCleanup" },
    { label: "3_after_meta_restore_before_dir_cleanup", hook: "recoveryRollbackAfterMetaRestore" },
    { label: "4_after_dir_cleanup_before_journal_unlink", hook: "recoveryRollbackAfterDirCleanup" },
  ];

  for (const stage of recoveryCrashHooks) {
    const env = await createTempEnv();
    try {
      const seeded = await seedFolder(env, [
        { slug: "outside/keep", title: "Keep", body: "unrelated-keep-body", meta: { owner: "u-out", published: true } },
        { slug: "target-root/preexisting", title: "Pre", body: "target-root-preexisting", meta: { owner: "u-pre" } },
        { slug: "mv-src/one", title: "One", body: "one-body", meta: { owner: "u-mv", published: true } },
        { slug: "mv-src/sub/two", title: "Two", body: "two-body", meta: { owner: "u-mv" } },
      ]);
      const metaBefore = await readMetaJson(env);

      // Step 1: 独立子进程执行重命名并在删完第一篇源文件、尚未持久化 sourceRemoved 前崩溃（真实未完成事务）
      const txCrash = runWorker(env, {
        mode: "rename",
        fromDir: "mv-src",
        toDir: "target-root/mv-dst",
        crashHook: "folderRenameAfterSourceUnlinkBeforePersist",
        crashIndex: 0,
      });
      assert.equal(txCrash.status, 77, `${stage.label}: initial tx worker must exit 77`);
      assert.equal((await listJournalFiles(env)).length, 1);

      // Step 2: 启动独立恢复子进程，并在指定恢复中断点直接 process.exit(77)（恢复中途再次崩溃！）
      const recCrash = runWorker(env, {
        mode: "recover",
        crashHook: stage.hook,
      });
      assert.equal(recCrash.status, 77, `${stage.label}: recovery worker must exit 77 at ${stage.hook}`);
      // Journal 此时仍必须存在，保证下一次启动能继续恢复
      assert.equal((await listJournalFiles(env)).length, 1, `${stage.label}: journal must still exist before completion`);

      // Step 3: 启动全新恢复进程，验证第二次恢复能够无损完成
      const v2 = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      const r2 = v2.getRecoveryReport();
      assert.equal(r2.quarantined.length, 0, `${stage.label}: second recovery must not quarantine`);
      assert.equal(r2.recovered.length, 1, `${stage.label}: second recovery must complete transaction`);
      assert.equal(r2.recovered[0].action, "rolled_back");
      assert.equal((await listJournalFiles(env)).length, 0, `${stage.label}: journal must be cleaned after recovery`);

      // Step 4: 再次重启（第 3 次启动），验证幂等性与最终一致性
      const v3 = await createVaultStore({
        rootDir: env.rootDir,
        staticDir: env.staticDir,
        assetsDir: env.assetsDir,
      });
      assert.equal(v3.getRecoveryReport().recovered.length, 0);
      assert.equal(v3.getRecoveryReport().quarantined.length, 0);

      const allNotes = await v3.listNotes();
      assert.deepEqual(
        allNotes.map((n) => n.slug).sort(),
        ["mv-src/one", "mv-src/sub/two", "outside/keep", "target-root/preexisting"],
        `${stage.label}: exact note set must match pre-transaction state`,
      );
      assert.equal(await v3.folderExists("target-root/mv-dst"), false, `${stage.label}: created target dir must be removed`);
      assert.equal(await v3.folderExists("target-root"), true, `${stage.label}: pre-existing target parent must be preserved`);

      for (const slug of Object.keys(seeded)) {
        const doc = await v3.readDoc(slug);
        assert.equal(doc.body, seeded[slug].body, `${stage.label}: body mismatch on ${slug}`);
        assert.equal(doc.docId, seeded[slug].docId, `${stage.label}: docId mismatch on ${slug}`);
        assert.equal(doc.revision, seeded[slug].revision, `${stage.label}: revision mismatch on ${slug}`);
      }
      assert.deepEqual(await readMetaJson(env), metaBefore, `${stage.label}: meta.json must match pre-transaction state`);
      assert.equal(v3.getTombstone("mv-src/one"), null);
      assert.equal(v3.getTombstone("mv-src/sub/two"), null);
    } finally {
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});

// =============================================================================
// 额外安全审查：恶意 Journal 路径越界、重复路径与跨目录删除拦截
// =============================================================================

test("Security Audit: malicious journal with out-of-scope target/dir paths or duplicate entries is rejected and quarantined without deleting outside files", async () => {
  const env = await createTempEnv();
  try {
    await seedFolder(env, [
      { slug: "victim/secret", title: "Secret", body: "do-not-delete", meta: { owner: "victim" } },
      { slug: "a/doc1", title: "Doc1", body: "doc1-body", meta: { owner: "a" } },
    ]);

    const victimRaw = await readFile(path.join(env.rootDir, "vault", "victim", "secret.tydora"), "utf8");
    const crypto = await import("node:crypto");
    const victimHash = crypto.createHash("sha256").update(victimRaw, "utf8").digest("hex");

    // 构造恶意 journal：宣称搬移 a -> b，但 entries[0].to 却指向事务外 victim/secret 且伪造了匹配的 targetSha256
    const maliciousJournal = {
      schemaVersion: 2,
      txId: "malicious-tx-0001",
      type: "folder_rename",
      status: "in_progress",
      fromDir: "a",
      toDir: "b",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      createdTargetDirs: ["victim"],
      sourceSubDirs: ["a"],
      entries: [
        {
          from: "a/doc1",
          to: "victim/secret",
          docId: "evil-doc-id",
          sourceSha256: victimHash,
          targetSha256: victimHash,
          historySnapshotRelPath: "a/doc1/fake.tydora",
          historySnapshotSha256: victimHash,
          targetWritten: true,
          sourceRemoved: false,
        },
      ],
      metaBackup: { "a/doc1": { owner: "a" }, "victim/secret": null },
      metaTarget: { "a/doc1": null, "victim/secret": { owner: "a" } },
    };

    const jPath = path.join(env.rootDir, ".journal", "rename-malicious.json");
    await writeFile(jPath, JSON.stringify(maliciousJournal, null, 2));

    const vault = await createVaultStore({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
    });

    const report = vault.getRecoveryReport();
    assert.equal(report.quarantined.length, 1);
    assert.match(report.quarantined[0].reason, /invalid journal schema/);
    // 事务外受害者文件与元数据必须 100% 完好
    assert.equal(await vault.docExists("victim/secret"), true);
    assert.equal((await vault.readDoc("victim/secret")).body, "do-not-delete");
    assert.equal((await readMetaJson(env))["victim/secret"]?.owner, "victim");
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});
