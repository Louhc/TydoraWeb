import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";
import { ADMIN_OWNER, LEGACY_OWNER_PREFIX } from "../server/auth.mjs";
import {
  auditDemoOwnership,
  exportLegacyDemoDrafts,
  migrateDemoOwners,
  normalizeLegacyOwner,
  restoreDemoOwnerBackup,
} from "../server/demo-owner-migration.mjs";
import { createTydoraDocument, serializeTydoraDocument } from "../server/dist/shared.mjs";

async function seedDemoFixture() {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-demo-mig-"));
  const rootDir = path.join(tmp, "root");
  const staticDir = path.join(tmp, "static");
  const assetsDir = path.join(staticDir, "assets");
  const vaultDir = path.join(rootDir, "vault");
  await mkdir(vaultDir, { recursive: true });

  const signedUuid = crypto.randomUUID();
  const docs = [
    { slug: "builtin-welcome", title: "内置欢迎", body: "Built-in example" },
    { slug: "unowned-history", title: "历史无主文档", body: "Historical doc with no owner" },
    { slug: "legacy-draft-1", title: "旧访客草稿1", body: "Created with old localStorage ID" },
    { slug: "legacy-draft-2", title: "旧访客草稿2", body: "Shared legacy ID doc" },
    { slug: "signed-guest-doc", title: "新签名访客文档", body: "Created with signed cookie UUID" },
  ];

  for (const d of docs) {
    const doc = createTydoraDocument({
      title: d.title,
      body: d.body,
      docId: crypto.randomUUID(),
      revision: 1,
    });
    await writeFile(path.join(vaultDir, `${d.slug}.tydora`), serializeTydoraDocument(doc), "utf8");
  }

  const initialMeta = {
    "builtin-welcome": { published: true },
    "unowned-history": { published: false },
    "legacy-draft-1": { owner: "guest-legacy-abc123", published: false },
    "legacy-draft-2": { owner: "guest-legacy-abc123", published: false },
    "signed-guest-doc": { owner: signedUuid, published: false },
    "deleted-orphan": { owner: "old-orphan-owner" },
  };
  const initialProtected = ["builtin-welcome"];

  await writeFile(path.join(rootDir, "meta.json"), JSON.stringify(initialMeta, null, 2) + "\n", "utf8");
  await writeFile(
    path.join(rootDir, "protected.json"),
    JSON.stringify(initialProtected, null, 2) + "\n",
    "utf8",
  );

  return { tmp, rootDir, staticDir, assetsDir, signedUuid, docs };
}

test("P2-3: Audit, dry-run, idempotent migration, rollback on failure, backup restore, and admin export", async () => {
  const fx = await seedDemoFixture();
  try {
    // 1. 盘点真实分类分布
    const audit = await auditDemoOwnership({ rootDir: fx.rootDir });
    assert.equal(audit.totalDocs, 5);
    assert.deepEqual(audit.protectedDocs, ["builtin-welcome"]);
    assert.deepEqual(audit.unownedNonProtected, ["unowned-history"]);
    assert.deepEqual(audit.signedGuestOwned, ["signed-guest-doc"]);
    assert.deepEqual(audit.legacyFormatOwners, ["legacy-draft-1", "legacy-draft-2"]);
    assert.deepEqual(audit.orphanMetaSlugs, ["deleted-orphan"]);
    assert.deepEqual(audit.sharedOwners["guest-legacy-abc123"], ["legacy-draft-1", "legacy-draft-2"]);

    const metaBytesBefore = await readFile(path.join(fx.rootDir, "meta.json"), "utf8");
    const protBytesBefore = await readFile(path.join(fx.rootDir, "protected.json"), "utf8");

    // 2. Dry-run 不得修改磁盘文件
    const dry = await migrateDemoOwners({ rootDir: fx.rootDir, dryRun: true, protectUnowned: true });
    assert.equal(dry.applied, false);
    assert.equal(dry.backupPath, null);
    assert.equal(dry.totalDocs, 5);
    assert.equal(dry.changedCount, 4);
    assert.equal(await readFile(path.join(fx.rootDir, "meta.json"), "utf8"), metaBytesBefore);
    assert.equal(await readFile(path.join(fx.rootDir, "protected.json"), "utf8"), protBytesBefore);

    // 3. 模拟中途写入 protected.json 失败 -> 必须自动从备份回滚 meta.json 原状
    let renameCalls = 0;
    await assert.rejects(
      () =>
        migrateDemoOwners({
          rootDir: fx.rootDir,
          dryRun: false,
          protectUnowned: true,
          fsOps: {
            rename: async (src, dst) => {
              renameCalls++;
              // 第1次是 backup，第2次是 meta.json，第3次是 protected.json -> 注入失败
              if (renameCalls === 3 && dst.endsWith("protected.json")) {
                const err = new Error("ENOSPC simulated");
                err.code = "ENOSPC";
                throw err;
              }
              const { rename } = await import("node:fs/promises");
              return rename(src, dst);
            },
          },
        }),
      /ENOSPC/,
    );
    assert.equal(
      await readFile(path.join(fx.rootDir, "meta.json"), "utf8"),
      metaBytesBefore,
      "failed migration must automatically roll back meta.json to original bytes",
    );
    assert.equal(
      await readFile(path.join(fx.rootDir, "protected.json"), "utf8"),
      protBytesBefore,
      "failed migration must leave protected.json unchanged",
    );

    // 4. 正式执行迁移
    const applied = await migrateDemoOwners({
      rootDir: fx.rootDir,
      dryRun: false,
      protectUnowned: false,
    });
    assert.equal(applied.applied, true);
    assert.ok(applied.backupPath);
    assert.equal(applied.totalDocs, 5);
    assert.equal(applied.changedCount, 4);

    const metaAfter = JSON.parse(await readFile(path.join(fx.rootDir, "meta.json"), "utf8"));
    assert.equal(metaAfter["builtin-welcome"].owner, ADMIN_OWNER);
    assert.equal(metaAfter["unowned-history"].owner, ADMIN_OWNER);
    assert.equal(metaAfter["signed-guest-doc"].owner, fx.signedUuid, "signed UUID owner must remain untouched");
    const expectedLegacy = normalizeLegacyOwner("guest-legacy-abc123");
    assert.ok(expectedLegacy.startsWith(LEGACY_OWNER_PREFIX));
    assert.equal(metaAfter["legacy-draft-1"].owner, expectedLegacy);
    assert.equal(metaAfter["legacy-draft-2"].owner, expectedLegacy);

    // 5. 重复执行迁移必须完全幂等（无副作用、不再产生新变更）
    const secondRun = await migrateDemoOwners({ rootDir: fx.rootDir, dryRun: false });
    assert.equal(secondRun.applied, false);
    assert.equal(secondRun.changedCount, 0);
    assert.equal(secondRun.backupPath, null);
    assert.equal(secondRun.totalDocs, 5);

    // 6. 管理员导出无法自动恢复的历史草稿
    const exportDir = path.join(fx.tmp, "export");
    const exp = await exportLegacyDemoDrafts({ rootDir: fx.rootDir, outDir: exportDir });
    assert.equal(exp.count, 3, "must export unowned/admin + 2 legacy drafts (excluding built-in protected & current signed guest)");
    const manifest = JSON.parse(await readFile(exp.manifestPath, "utf8"));
    assert.deepEqual(
      manifest.items.map((i) => i.slug).sort(),
      ["legacy-draft-1", "legacy-draft-2", "unowned-history"],
    );

    // 7. 手工恢复备份可精确还原迁移前状态
    const restored = await restoreDemoOwnerBackup({
      rootDir: fx.rootDir,
      backupPath: applied.backupPath,
    });
    assert.equal(restored.restored, true);
    assert.equal(await readFile(path.join(fx.rootDir, "meta.json"), "utf8"), metaBytesBefore);
    assert.equal(await readFile(path.join(fx.rootDir, "protected.json"), "utf8"), protBytesBefore);
  } finally {
    await rm(fx.tmp, { recursive: true, force: true });
  }
});

test("P2-3: Demo runtime rejects arbitrary visitors from editing unowned or legacy-owner docs even before/after migration", async () => {
  const fx = await seedDemoFixture();
  const server = await startBlogServer({
    rootDir: fx.rootDir,
    staticDir: fx.staticDir,
    assetsDir: fx.assetsDir,
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}/demo`;
    const adminToken = (await readFile(path.join(fx.rootDir, "token"), "utf8")).trim();

    // 1. 匿名访客拉取列表：unowned-history 与 legacy-draft-1 均必须显示 canEdit=false
    const listRes = await fetch(`${base}/api/notes`);
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    const unownedItem = list.find((n) => n.slug === "unowned-history");
    const legacyItem = list.find((n) => n.slug === "legacy-draft-1");
    assert.equal(unownedItem.canEdit, false, "unowned historical doc must NOT be editable by anonymous visitors");
    assert.equal(legacyItem.canEdit, false, "legacy owner doc must NOT be editable by anonymous visitors");

    // 2. 访客试图修改未迁移的 unowned-history -> 403 unowned_demo_note
    const detailUnowned = await (await fetch(`${base}/api/notes/unowned-history`)).json();
    const editUnowned = await fetch(`${base}/api/notes/unowned-history`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "抢占历史文档",
        md: "hijacked",
        expectedRevision: detailUnowned.revision,
        expectedDocId: detailUnowned.docId,
      }),
    });
    assert.equal(editUnowned.status, 403);
    assert.equal((await editUnowned.json()).error, "unowned_demo_note");

    // 3. 访客试图伪造旧 localStorage x-guest-id 认领旧草稿 -> 403 拒绝
    const detailLegacy = await (await fetch(`${base}/api/notes/legacy-draft-1`)).json();
    const spoofLegacy = await fetch(`${base}/api/notes/legacy-draft-1`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "x-guest-id": "guest-legacy-abc123",
      },
      body: JSON.stringify({
        title: "伪造旧ID",
        md: "spoofed",
        expectedRevision: detailLegacy.revision,
        expectedDocId: detailLegacy.docId,
      }),
    });
    assert.equal(spoofLegacy.status, 403);

    // 4. 管理员携带 Bearer Token 可合法管理 unowned / legacy 文档
    const adminEdit = await fetch(`${base}/api/notes/unowned-history`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        title: "管理员修复历史文档",
        md: "admin recovered",
        expectedRevision: detailUnowned.revision,
        expectedDocId: detailUnowned.docId,
      }),
    });
    assert.equal(adminEdit.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(fx.tmp, { recursive: true, force: true });
  }
});
