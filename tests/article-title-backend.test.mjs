import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createVaultStore } from "../server/vault.mjs";
import { startBlogServer } from "../server/index.mjs";
import { parseTydoraDocument } from "../server/dist/shared.mjs";

async function createTempEnv(prefix = "tydora-p02-title-") {
  const tmp = await mkdtemp(path.join(os.tmpdir(), prefix));
  return {
    tmp,
    rootDir: path.join(tmp, "root"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
  };
}

async function requestJson(base, method, apiPath, body) {
  const res = await fetch(`${base}${apiPath}`, {
    method,
    headers: { "content-type": "application/json", "x-client-version": "dev" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { res, data: await res.json() };
}

function assertSingleTitleResult(result, slug, displayTitle, metadataTitle) {
  assert.equal(result.totalFiles, 1);
  assert.equal(result.results[0].slug, slug);
  assert.equal(result.results[0].title, displayTitle);
  assert.equal(result.results[0].displayTitle, displayTitle);
  assert.equal(result.results[0].metadataTitle, metadataTitle);
}

test("P02: Notes API separates metadata/display titles without weakening saves, rename, or read-only protection", async () => {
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
    const initialMd = "引言保留。\n\n# 初始 H1\n\n正文-original";
    const created = await requestJson(base, "POST", "/api/notes", {
      slug: "guides/p02-title",
      title: "旧元数据标题",
      md: initialMd,
    });
    assert.equal(created.res.status, 201);
    assert.equal(created.data.revision, 1);
    assert.ok(created.data.docId);

    const list1 = await requestJson(base, "GET", "/api/notes");
    const summary1 = list1.data.find((note) => note.slug === "guides/p02-title");
    assert.equal(summary1.title, "旧元数据标题");
    assert.equal(summary1.displayTitle, "初始 H1");

    const detail1 = await requestJson(base, "GET", "/api/notes/guides/p02-title");
    assert.equal(detail1.res.status, 200);
    assert.equal(detail1.data.title, "旧元数据标题");
    assert.equal(detail1.data.displayTitle, "初始 H1");
    assert.equal(detail1.data.md, initialMd);
    assert.equal(detail1.res.headers.get("etag"), `"${created.data.docId}:1"`);

    const updatedMd = "引言保留。\n\n# 更新后 H1\n\n正文-updated";
    const updated = await requestJson(base, "PUT", "/api/notes/guides/p02-title", {
      title: "旧元数据标题",
      displayTitle: "请求中的展示标题不得持久化",
      md: updatedMd,
      expectedRevision: created.data.revision,
      expectedDocId: created.data.docId,
    });
    assert.equal(updated.res.status, 200);
    assert.equal(updated.data.revision, 2);
    assert.equal(updated.res.headers.get("etag"), `"${created.data.docId}:2"`);

    const persisted = parseTydoraDocument(
      await readFile(path.join(env.rootDir, "vault", "guides", "p02-title.tydora"), "utf8"),
    );
    assert.equal(persisted.title, "旧元数据标题");
    assert.equal(persisted.body, updatedMd);

    const detail2 = await requestJson(base, "GET", "/api/notes/guides/p02-title");
    assert.equal(detail2.data.title, "旧元数据标题");
    assert.equal(detail2.data.displayTitle, "更新后 H1");
    assertSingleTitleResult(
      (await requestJson(base, "GET", `/api/search?q=${encodeURIComponent("更新后 H1")}`)).data,
      "guides/p02-title",
      "更新后 H1",
      "旧元数据标题",
    );
    assertSingleTitleResult(
      (await requestJson(base, "GET", `/api/search?q=${encodeURIComponent("旧元数据标题")}`)).data,
      "guides/p02-title",
      "更新后 H1",
      "旧元数据标题",
    );
    assertSingleTitleResult(
      (await requestJson(base, "GET", `/api/search?q=${encodeURIComponent("guides/p02-title")}`)).data,
      "guides/p02-title",
      "更新后 H1",
      "旧元数据标题",
    );

    const stale = await requestJson(base, "PUT", "/api/notes/guides/p02-title", {
      title: "错误覆盖",
      md: "stale",
      expectedRevision: 1,
      expectedDocId: created.data.docId,
    });
    assert.equal(stale.res.status, 409);
    assert.equal(stale.data.serverRevision, 2);

    const renamed = await requestJson(base, "POST", "/api/notes/rename", {
      from: "guides/p02-title",
      to: "guides/p02-renamed",
      title: "旧元数据标题",
    });
    assert.equal(renamed.res.status, 200);
    assert.equal(renamed.data.revision, 3);
    const renamedDetail = await requestJson(base, "GET", "/api/notes/guides/p02-renamed");
    assert.equal(renamedDetail.data.title, "旧元数据标题");
    assert.equal(renamedDetail.data.displayTitle, "更新后 H1");
    assert.equal(renamedDetail.data.md, updatedMd);
    assert.equal((await requestJson(base, "GET", "/api/notes/guides/p02-title")).res.status, 404);
    assertSingleTitleResult(
      (await requestJson(base, "GET", `/api/search?q=${encodeURIComponent("guides/p02-renamed")}`)).data,
      "guides/p02-renamed",
      "更新后 H1",
      "旧元数据标题",
    );

    const protectedRes = await requestJson(base, "POST", "/api/notes/protect", {
      slug: "guides/p02-renamed",
      protected: true,
    });
    assert.equal(protectedRes.res.status, 200);
    const readOnlyDetail = await requestJson(base, "GET", "/api/notes/guides/p02-renamed");
    assert.equal(readOnlyDetail.data.displayTitle, "更新后 H1");
    assert.equal(readOnlyDetail.data.canEdit, false);
    const denied = await requestJson(base, "PUT", "/api/notes/guides/p02-renamed", {
      title: "只读覆盖",
      md: "denied",
      expectedRevision: 3,
      expectedDocId: created.data.docId,
    });
    assert.equal(denied.res.status, 403);
    const afterDenied = await requestJson(base, "GET", "/api/notes/guides/p02-renamed");
    assert.equal(afterDenied.data.title, "旧元数据标题");
    assert.equal(afterDenied.data.md, updatedMd);

    await requestJson(base, "POST", "/api/notes", {
      slug: "metadata-only",
      title: "仅元数据标题",
      md: "没有 H1 的正文",
    });
    const list2 = await requestJson(base, "GET", "/api/notes");
    const metadataOnly = list2.data.find((note) => note.slug === "metadata-only");
    assert.equal(metadataOnly.title, "仅元数据标题");
    assert.equal(metadataOnly.displayTitle, "仅元数据标题");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P02: Vault list and every search synchronization path preserve both title fields", async () => {
  const env = await createTempEnv();
  await mkdir(path.join(env.rootDir, "vault", "nested"), { recursive: true });
  await writeFile(
    path.join(env.rootDir, "vault", "nested", "legacy-slug.tydora"),
    JSON.stringify({ format: "tydora", version: 1, created: 1, updated: 1, body: "legacy body" }),
  );

  try {
    const vault = await createVaultStore(env);
    const created = await vault.createDoc("guides/title-sync", {
      title: "可检索旧标题",
      body: "# 第一版 H1\n\nbody-v1",
    });
    assert.equal(created.conflict, false);

    const list = await vault.listNotes();
    assert.equal(list.find((n) => n.slug === "guides/title-sync").displayTitle, "第一版 H1");
    const legacy = list.find((n) => n.slug === "nested/legacy-slug");
    assert.equal(legacy.title, "nested/legacy-slug");
    assert.equal(legacy.displayTitle, "legacy-slug");

    assertSingleTitleResult(
      await vault.searchNotes("第一版 H1"),
      "guides/title-sync",
      "第一版 H1",
      "可检索旧标题",
    );
    assertSingleTitleResult(
      await vault.searchNotes("可检索旧标题"),
      "guides/title-sync",
      "第一版 H1",
      "可检索旧标题",
    );
    assertSingleTitleResult(
      await vault.searchNotes("guides/title-sync"),
      "guides/title-sync",
      "第一版 H1",
      "可检索旧标题",
    );

    await vault.updateDoc("guides/title-sync", {
      title: "可检索旧标题",
      body: "# 第二版 H1\n\nbody-v2",
      expectedRevision: created.doc.revision,
      expectedDocId: created.doc.docId,
    });
    const rebuildsAfterUpdate = vault.getSearchIndexStats().rebuildCount;
    assertSingleTitleResult(
      await vault.searchNotes("第二版 H1"),
      "guides/title-sync",
      "第二版 H1",
      "可检索旧标题",
    );
    assert.equal(vault.getSearchIndexStats().rebuildCount, rebuildsAfterUpdate);
    assert.equal((await vault.searchNotes("第一版 H1")).totalFiles, 0);
    assertSingleTitleResult(
      await vault.searchNotes("可检索旧标题"),
      "guides/title-sync",
      "第二版 H1",
      "可检索旧标题",
    );

    const renamedDoc = await vault.readDoc("guides/title-sync");
    await vault.renameDoc("guides/title-sync", "guides/title-renamed", {
      title: renamedDoc.title,
    });
    assertSingleTitleResult(
      await vault.searchNotes("guides/title-renamed"),
      "guides/title-renamed",
      "第二版 H1",
      "可检索旧标题",
    );
    assert.equal((await vault.searchNotes("guides/title-sync")).totalFiles, 0);

    await vault.invalidateSearchIndex();
    assertSingleTitleResult(
      await vault.searchNotes("可检索旧标题"),
      "guides/title-renamed",
      "第二版 H1",
      "可检索旧标题",
    );
    assert.ok(vault.getSearchIndexStats().rebuildCount >= 2);

    vault._corruptSearchIndexForTest();
    assertSingleTitleResult(
      await vault.searchNotes("第二版 H1"),
      "guides/title-renamed",
      "第二版 H1",
      "可检索旧标题",
    );
    assert.equal(vault.getSearchIndexStats().fallbackScanCount, 1);

    const workerB = await createVaultStore(env);
    const current = await workerB.readDoc("guides/title-renamed");
    await workerB.updateDoc("guides/title-renamed", {
      title: current.title,
      body: "# 外部进程 H1\n\nexternal-body",
      expectedRevision: current.revision,
      expectedDocId: current.docId,
    });
    assertSingleTitleResult(
      await vault.searchNotes("外部进程 H1"),
      "guides/title-renamed",
      "外部进程 H1",
      "可检索旧标题",
    );
    assert.ok(vault.getSearchIndexStats().externalSyncCount >= 1);
    assertSingleTitleResult(
      await vault.searchNotes("可检索旧标题"),
      "guides/title-renamed",
      "外部进程 H1",
      "可检索旧标题",
    );
  } finally {
    await rm(env.tmp, { recursive: true, force: true });
  }
});

test("P04: YAML title and tags update Notes APIs and both search paths without changing identity", async () => {
  for (const basePath of ["", "/demo"]) {
    const env = await createTempEnv("tydora-p04-yaml-api-");
    const server = await startBlogServer({
      rootDir: env.rootDir,
      staticDir: env.staticDir,
      assetsDir: env.assetsDir,
      port: 0,
      noAuth: true,
      basePath,
      buildId: "dev",
    });

    try {
      const base = `http://127.0.0.1:${server.address().port}${basePath}`;
      const slug = "metadata/yaml-source";
      const initialMd = [
        "---",
        "title: 初始 YAML 标题",
        "tags: [initial-tag]",
        "---",
        "# 初始正文 H1",
        "",
        "#body-only",
        "",
        "initial body",
      ].join("\n");
      const created = await requestJson(base, "POST", "/api/notes", {
        slug,
        title: "旧信封标题",
        md: initialMd,
      });
      assert.equal(created.res.status, 201);

      const list1 = await requestJson(base, "GET", "/api/notes");
      const summary1 = list1.data.find((note) => note.slug === slug);
      assert.equal(summary1.title, "旧信封标题");
      assert.equal(summary1.displayTitle, "初始 YAML 标题");
      const detail1 = await requestJson(base, "GET", `/api/notes/${slug}`);
      assert.equal(detail1.data.title, "旧信封标题");
      assert.equal(detail1.data.displayTitle, "初始 YAML 标题");
      assert.equal(detail1.data.md, initialMd);
      assert.equal(detail1.res.headers.get("etag"), `"${created.data.docId}:1"`);
      assertSingleTitleResult(
        (await requestJson(base, "GET", `/api/search?q=${encodeURIComponent("初始 YAML 标题")}`)).data,
        slug,
        "初始 YAML 标题",
        "旧信封标题",
      );
      const rebuildsBeforeUpdate = server._services.vault.getSearchIndexStats().rebuildCount;

      const updatedMd = initialMd
        .replace("title: 初始 YAML 标题", "title: 更新后 YAML 标题")
        .replace("tags: [initial-tag]", "tags: [updated-tag]")
        .replace("# 初始正文 H1", "# 更新后正文 H1");
      const updated = await requestJson(base, "PUT", `/api/notes/${slug}`, {
        title: "旧信封标题",
        displayTitle: "不得持久化的伪造标题",
        md: updatedMd,
        expectedRevision: created.data.revision,
        expectedDocId: created.data.docId,
      });
      assert.equal(updated.res.status, 200);
      assert.equal(updated.data.revision, 2);
      assertSingleTitleResult(
        (await requestJson(base, "GET", `/api/search?q=${encodeURIComponent("更新后 YAML 标题")}`)).data,
        slug,
        "更新后 YAML 标题",
        "旧信封标题",
      );
      assert.equal(server._services.vault.getSearchIndexStats().rebuildCount, rebuildsBeforeUpdate);

      const list2 = await requestJson(base, "GET", "/api/notes");
      const summary2 = list2.data.find((note) => note.slug === slug);
      assert.equal(summary2.slug, slug);
      assert.equal(summary2.title, "旧信封标题");
      assert.equal(summary2.displayTitle, "更新后 YAML 标题");
      const detail2 = await requestJson(base, "GET", `/api/notes/${slug}`);
      assert.equal(detail2.data.title, "旧信封标题");
      assert.equal(detail2.data.displayTitle, "更新后 YAML 标题");
      assert.equal(detail2.data.md, updatedMd);
      const persisted = parseTydoraDocument(
        await readFile(path.join(env.rootDir, "vault", "metadata", "yaml-source.tydora"), "utf8"),
      );
      assert.equal(persisted.title, "旧信封标题");
      assert.equal(persisted.body, updatedMd);

      for (const query of ["更新后 YAML 标题", "旧信封标题", slug]) {
        assertSingleTitleResult(
          (await requestJson(base, "GET", `/api/search?q=${encodeURIComponent(query)}`)).data,
          slug,
          "更新后 YAML 标题",
          "旧信封标题",
        );
      }
      assert.equal((await requestJson(base, "GET", `/api/search?q=${encodeURIComponent("初始 YAML 标题")}`)).data.totalFiles, 0);
      assert.equal((await requestJson(base, "GET", "/api/search?q=%23updated-tag")).data.totalFiles, 1);
      assert.equal((await requestJson(base, "GET", "/api/search?q=%23initial-tag")).data.totalFiles, 0);
      assert.equal((await requestJson(base, "GET", "/api/search?q=%23body-only")).data.totalFiles, 0);

      server._services.vault._corruptSearchIndexForTest();
      assertSingleTitleResult(
        (await requestJson(base, "GET", `/api/search?q=${encodeURIComponent("旧信封标题")}`)).data,
        slug,
        "更新后 YAML 标题",
        "旧信封标题",
      );
      const fallbackTag = (await requestJson(base, "GET", "/api/search?q=%23updated-tag")).data;
      assert.equal(fallbackTag.totalFiles, 1);
      assert.equal(fallbackTag.results[0].displayTitle, "更新后 YAML 标题");
      assert.equal((await requestJson(base, "GET", "/api/search?q=%23body-only")).data.totalFiles, 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await rm(env.tmp, { recursive: true, force: true });
    }
  }
});
