import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createVaultStore } from "../server/vault.mjs";

/**
 * 回归：目标目录原本就存在且为空目录时，重命名失败（运行时回滚）后不得删除该目录。
 * 回滚只允许删除本事务 createdTargetDir 记录（vault.mjs 回滚目录清理段），
 * 原有目录绝不进入创建集合；本测试以 hook 在 mkdir 后注入失败触发回滚路径。
 */
test("runtime rollback keeps pre-existing empty target directory", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-preempty-"));
  const env = {
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
  try {
    const seed = await createVaultStore(env);
    for (const slug of ["src/doc", "src/sub/doc"]) {
      const res = await seed.createDoc(slug, { title: slug, body: `body of ${slug}` });
      assert.equal(res.conflict, false, `seed ${slug} must succeed`);
    }
    await seed.setMetaEntry("src/doc", { published: true, owner: "source" });

    // 目标目录预先存在且为空（含一个将被事务创建的子目录位置 dst/sub）
    const dstFull = path.join(env.rootDir, "vault", "dst");
    await mkdir(dstFull, { recursive: true });
    assert.deepEqual(await readdir(dstFull), [], "dst must start empty");

    const failing = await createVaultStore({
      ...env,
      hooks: {
        folderRenameAfterMkdir: async () => {
          throw new Error("injected: fail after mkdir");
        },
      },
    });
    await assert.rejects(
      failing.renameFolderBatch("src", "dst"),
      /injected: fail after mkdir/,
      "rename must fail via injected hook",
    );

    // 原有空目标目录必须存活且仍为空（事务创建的 dst/sub 应被回滚删除）
    const st = await lstat(dstFull);
    assert.equal(st.isDirectory(), true, "pre-existing dst must survive rollback");
    assert.deepEqual(await readdir(dstFull), [], "dst must remain empty after rollback");

    // 源文档与 meta 所有权状态完好
    for (const slug of ["src/doc", "src/sub/doc"]) {
      const raw = await readFile(path.join(env.rootDir, "vault", `${slug}.tydora`), "utf8");
      assert.ok(raw.includes(`body of ${slug}`), `${slug} content intact`);
    }
    const meta = JSON.parse(await readFile(path.join(env.rootDir, "meta.json"), "utf8"));
    assert.equal(meta["src/doc"]?.published, true, "source meta restored");
    assert.equal(meta["dst/doc"], undefined, "no target meta leaked");

    // 回滚成功后 journal 应清理
    const journals = await readdir(path.join(env.rootDir, ".journal")).catch(() => []);
    assert.deepEqual(journals.filter((f) => f.endsWith(".json")), [], "journal cleaned after rollback");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
