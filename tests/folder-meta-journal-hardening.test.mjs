import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createVaultStore } from "../server/vault.mjs";

async function fixture() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-meta-journal-"));
  const rootDir = path.join(tmp, "root");
  const vault = await createVaultStore({ rootDir, staticDir: path.join(tmp, "static"), assetsDir: path.join(tmp, "assets") });
  await vault.createDoc("a/doc", { title: "A", body: "keep" });
  await vault.setMetaEntry("a/doc", { owner: "source", published: true });
  await vault.createDoc("victim/secret", { title: "V", body: "untouched" });
  await vault.setMetaEntry("victim/secret", { owner: "victim", pinned: true });
  const metaBefore = await readFile(path.join(rootDir, "meta.json"), "utf8");
  const sha = "0".repeat(64);
  const journal = {
    schemaVersion: 2, txId: "meta-test-1", type: "folder_rename", status: "in_progress",
    fromDir: "a", toDir: "b", startedAt: Date.now(), updatedAt: Date.now(),
    createdTargetDirs: ["b"], sourceSubDirs: ["a"],
    entries: [{ from: "a/doc", to: "b/doc", docId: "doc-1", sourceSha256: sha, targetSha256: sha,
      historySnapshotRelPath: "a/doc/snapshot.tydora", historySnapshotSha256: sha,
      targetWritten: false, sourceRemoved: false }],
    metaBackup: { "a/doc": { owner: "source", published: true }, "b/doc": null },
    metaTarget: { "a/doc": null, "b/doc": { owner: "source", published: true } },
  };
  return { tmp, rootDir, metaBefore, journal };
}

async function quarantineWith(mutator) {
  const env = await fixture();
  try {
    mutator(env.journal);
    await mkdir(path.join(env.rootDir, ".journal"), { recursive: true });
    await writeFile(path.join(env.rootDir, ".journal", "rename.json"), JSON.stringify(env.journal));
    const vault = await createVaultStore({ rootDir: env.rootDir, staticDir: path.join(env.tmp, "static"), assetsDir: path.join(env.tmp, "assets") });
    assert.equal(vault.getRecoveryReport().quarantined.length, 1);
    assert.match(vault.getRecoveryReport().quarantined[0].reason, /invalid journal schema/);
    assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), env.metaBefore);
    assert.equal((await vault.readDoc("victim/secret")).body, "untouched");
  } finally { await rm(env.tmp, { recursive: true, force: true }); }
}

test("P1-A quarantines every pending journal when meta.json is missing, but permits a clean first startup", async () => {
  const clean = await mkdtemp(path.join(os.tmpdir(), "tydora-meta-missing-clean-"));
  try {
    const cleanVault = await createVaultStore({ rootDir: path.join(clean, "root"), staticDir: path.join(clean, "static"), assetsDir: path.join(clean, "assets") });
    assert.equal(cleanVault.getRecoveryReport().globalQuarantine, false);
  } finally { await rm(clean, { recursive: true, force: true }); }

  const env = await fixture();
  try {
    await unlink(path.join(env.rootDir, "meta.json"));
    await mkdir(path.join(env.rootDir, ".journal"), { recursive: true });
    await writeFile(path.join(env.rootDir, ".journal", "rename.json"), JSON.stringify(env.journal));
    const vault = await createVaultStore({ rootDir: env.rootDir, staticDir: path.join(env.tmp, "static"), assetsDir: path.join(env.tmp, "assets") });
    assert.equal(vault.getRecoveryReport().globalQuarantine, true);
    assert.equal(await readFile(path.join(env.rootDir, ".journal", "rename.json"), "utf8"), JSON.stringify(env.journal));
    await assert.rejects(() => vault.setMetaEntry("victim/secret", { owner: "blocked" }), { code: "RECOVERY_QUARANTINED" });
  } finally { await rm(env.tmp, { recursive: true, force: true }); }
});

test("P1-B rejects meta tables with extra, missing, or out-of-scope keys", async () => {
  for (const mutator of [
    (j) => { j.metaBackup["victim/secret"] = { owner: "attacker" }; },
    (j) => { delete j.metaBackup["a/doc"]; },
    (j) => { delete j.metaTarget["b/doc"]; },
    (j) => { j.metaTarget["victim/secret"] = null; },
  ]) await quarantineWith(mutator);
});

test("P1-B rejects illegal metadata values, dangerous keys, and inconsistent mapping", async () => {
  for (const mutator of [
    (j) => { j.metaBackup["a/doc"] = { published: "yes" }; },
    (j) => { Object.defineProperty(j.metaBackup["a/doc"], "__proto__", { value: { polluted: true }, enumerable: true }); },
    (j) => { j.metaTarget["b/doc"] = { owner: "forged" }; },
    (j) => { j.metaTarget["a/doc"] = {}; },
  ]) await quarantineWith(mutator);
});

test("P1-B rejects duplicate JSON object keys", async () => {
  const env = await fixture();
  try {
    await mkdir(path.join(env.rootDir, ".journal"), { recursive: true });
    const raw = JSON.stringify(env.journal).replace('"metaBackup":{"a/doc"', '"metaBackup":{"a/doc"');
    const duplicate = raw.replace(/("metaBackup":\{)(.*?)(\},"metaTarget")/, '$1"a/doc":null,$2$3');
    await writeFile(path.join(env.rootDir, ".journal", "duplicate.json"), duplicate);
    const vault = await createVaultStore({ rootDir: env.rootDir, staticDir: path.join(env.tmp, "static"), assetsDir: path.join(env.tmp, "assets") });
    assert.equal(vault.getRecoveryReport().quarantined.length, 1);
    assert.equal(await readFile(path.join(env.rootDir, "meta.json"), "utf8"), env.metaBefore);
  } finally { await rm(env.tmp, { recursive: true, force: true }); }
});


test("P1-C rejects duplicate, non-canonical, dangerous, and structurally unrelated journal directory paths", async () => {
  for (const mutator of [
    (j) => { j.createdTargetDirs = ["b", "b"]; },
    (j) => { j.sourceSubDirs = ["a", "a"]; },
    (j) => { j.createdTargetDirs = ["./b"]; },
    (j) => { j.createdTargetDirs = ["b/"]; },
    (j) => { j.createdTargetDirs = ["b\\..\\victim"]; },
    (j) => { j.createdTargetDirs = [""]; },
    (j) => { j.createdTargetDirs = ["b\u0001"]; },
    (j) => { j.createdTargetDirs = ["/tmp/victim"]; },
    (j) => { j.createdTargetDirs = ["C:/victim"]; },
    (j) => { j.createdTargetDirs = ["b/unrelated"]; },
    (j) => { j.sourceSubDirs = ["a", "../victim"]; },
    (j) => { j.sourceSubDirs = []; },
  ]) await quarantineWith(mutator);
});
