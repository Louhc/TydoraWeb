import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import {
  createTydoraDocument,
  serializeTydoraDocument,
} from "../server/dist/shared.mjs";
import {
  auditBlogTitles,
  formatTerminalReport,
} from "../scripts/audit-blog-titles.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "audit-blog-titles.mjs");

async function createFixture(t) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-title-audit-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const rootDir = path.join(tmp, "blog");
  const vaultDir = path.join(rootDir, "vault");
  await mkdir(path.join(vaultDir, "a"), { recursive: true });
  await mkdir(path.join(vaultDir, "b"), { recursive: true });
  await mkdir(path.join(vaultDir, "c"), { recursive: true });
  await mkdir(path.join(vaultDir, "d"), { recursive: true });
  await writeFile(path.join(rootDir, "meta.json"), '{"keep":true}\n');
  const docs = [
    ["a/h1", "旧标题", "引言\n\n# 重复标题\n\n# 第二标题"],
    ["b/duplicate", "重复标题", "无 H1 正文"],
    ["c/slug", "  ", "```md\n# 代码标题\n```"],
    ["d/metadata", "备用标题", "无 H1 正文"],
    ["", "", ""],
  ];
  for (const [slug, title, body] of docs) {
    await writeFile(
      path.join(vaultDir, `${slug}.tydora`),
      serializeTydoraDocument(createTydoraDocument({ title, body })),
    );
  }
  return { tmp, rootDir, vaultDir };
}

async function snapshotTree(rootDir) {
  const snapshot = {};
  async function walk(dir, prefix = "") {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, rel);
      else snapshot[rel] = await readFile(full, "utf8");
    }
  }
  await walk(rootDir);
  return snapshot;
}

function runCli(vaultDir, ...args) {
  return spawnSync(process.execPath, [SCRIPT, vaultDir, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
}

test("P04 audit reuses title semantics, detects duplicates and is stable and read-only", async (t) => {
  const { rootDir, vaultDir } = await createFixture(t);
  const before = await snapshotTree(rootDir);
  const first = await auditBlogTitles({ vaultDir });
  const second = await auditBlogTitles({ vaultDir });
  assert.deepEqual(second, first);
  assert.deepEqual(await snapshotTree(rootDir), before);
  assert.equal(first.summary.auditedDocuments, 5);
  assert.equal(first.summary.documentsWithoutH1, 4);
  assert.equal(first.summary.duplicateTitleGroups, 1);
  assert.equal(first.summary.duplicateDisplayTitleDocuments, 2);
  assert.equal(first.summary.slugFallbacks, 1);
  assert.equal(first.summary.fixedFallbacks, 1);
  assert.deepEqual(first.errors, []);

  const h1 = first.documents.find((doc) => doc.slug === "a/h1");
  assert.deepEqual({
    slug: h1.slug,
    metadataTitle: h1.metadataTitle,
    h1Title: h1.h1Title,
    displayTitle: h1.displayTitle,
    titleSource: h1.titleSource,
    h1Count: h1.h1Count,
    duplicateDisplayTitle: h1.duplicateDisplayTitle,
    potentialConflict: h1.potentialConflict,
  }, {
    slug: "a/h1",
    metadataTitle: "旧标题",
    h1Title: "重复标题",
    displayTitle: "重复标题",
    titleSource: "h1",
    h1Count: 2,
    duplicateDisplayTitle: true,
    potentialConflict: true,
  });
  assert.ok(h1.conflictReasons.includes("multiple-h1"));
  assert.ok(h1.conflictReasons.includes("h1-metadata-mismatch"));
  const duplicate = first.documents.find((doc) => doc.slug === "b/duplicate");
  assert.equal(duplicate.duplicateDisplayTitle, true);
  assert.equal(duplicate.titleSource, "metadata");
  const metadata = first.documents.find((doc) => doc.slug === "d/metadata");
  assert.equal(metadata.potentialConflict, false);
  for (const doc of first.documents) {
    for (const field of [
      "slug", "metadataTitle", "h1Title", "displayTitle", "titleSource",
      "h1Count", "duplicateDisplayTitle", "potentialConflict",
    ]) assert.ok(Object.hasOwn(doc, field), `${doc.slug} missing ${field}`);
  }

  const cli = runCli(vaultDir, "--json");
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), first);
  assert.equal(cli.stderr, "");
});

test("P04 audit reports read and parse failures without treating them as empty documents", async (t) => {
  const { vaultDir } = await createFixture(t);
  await writeFile(path.join(vaultDir, "broken.tydora"), "{not-json");
  const unreadable = path.join(vaultDir, "unreadable.tydora");
  await writeFile(unreadable, serializeTydoraDocument(createTydoraDocument({ title: "不可读", body: "# 不可读" })));
  const report = await auditBlogTitles({
    vaultDir,
    readFileImpl: async (target, ...args) => {
      if (path.resolve(target) === path.resolve(unreadable)) {
        const error = new Error("simulated read denial");
        error.code = "EACCES";
        throw error;
      }
      return readFile(target, ...args);
    },
  });
  assert.equal(report.summary.readErrors, 2);
  assert.equal(report.summary.auditedDocuments, 5);
  assert.deepEqual(report.errors.map((item) => [item.slug, item.code]), [
    ["broken", "AUDIT_ERROR"],
    ["unreadable", "EACCES"],
  ]);
  assert.ok(!report.documents.some((doc) => ["broken", "unreadable"].includes(doc.slug)));
  const terminal = formatTerminalReport(report);
  assert.match(terminal, /ERROR slug="broken"/);
  assert.match(terminal, /ERROR slug="unreadable" code=EACCES/);
  const cli = runCli(vaultDir);
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /ERROR slug="broken"/);
  assert.match(cli.stdout, /readErrors":1/);
});

test("P04 audit export requires an explicit new file and never overwrites it", async (t) => {
  const { tmp, rootDir, vaultDir } = await createFixture(t);
  const output = path.join(tmp, "title-audit.json");
  const before = await snapshotTree(rootDir);
  const exported = runCli(vaultDir, "--output", output);
  assert.equal(exported.status, 0, exported.stderr);
  const raw = await readFile(output, "utf8");
  assert.equal(JSON.parse(raw).summary.auditedDocuments, 5);
  const repeated = runCli(vaultDir, "--output", output);
  assert.equal(repeated.status, 1);
  assert.match(repeated.stderr, /EEXIST|already exists/);
  assert.equal(await readFile(output, "utf8"), raw);
  assert.deepEqual(await snapshotTree(rootDir), before);
});
