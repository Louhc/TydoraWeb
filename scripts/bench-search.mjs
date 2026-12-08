#!/usr/bin/env node
/**
 * 全库搜索性能基准脚本：
 * 分别在 100 / 500 / 1000 / 5000 篇文档规模下测量：
 * - 冷启动首次搜索延迟（coldMs）；
 * - 重复搜索（关键词 / 标签+关键词 / Ruby 注音三形 / 未命中）的 P50、P95 延迟；
 * - 进程内存占用（RSS / heapUsed MB）。
 *
 * 用法：
 *   node scripts/bench-search.mjs
 *   node scripts/bench-search.mjs --scales 100,500,1000,5000 --runs 20
 */
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createVaultStore } from "../server/vault.mjs";
import { createTydoraDocument, serializeTydoraDocument } from "../server/dist/shared.mjs";

function parseArgs(argv) {
  let scales = [100, 500, 1000, 5000];
  let runs = 20;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--scales" && argv[i + 1]) {
      scales = argv[++i]
        .split(",")
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
    } else if (argv[i] === "--runs" && argv[i + 1]) {
      runs = Math.max(5, Number(argv[++i]) || 20);
    }
  }
  return { scales, runs };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

async function seedVault(vaultDir, metaFile, count) {
  const dirs = ["tech", "journal", "notes/frontend", "notes/backend", "reading"];
  await Promise.all(dirs.map((d) => mkdir(path.join(vaultDir, d), { recursive: true })));

  const meta = {};
  const batchSize = 100;
  for (let start = 0; start < count; start += batchSize) {
    const end = Math.min(count, start + batchSize);
    const jobs = [];
    for (let i = start; i < end; i++) {
      const dir = dirs[i % dirs.length];
      const slug = `${dir}/doc-${String(i).padStart(5, "0")}`;
      const isSpecial = i % 250 === 0;
      const isRuby = i % 300 === 7;
      const bodyLines = [
        "---",
        `tags: [bench, ${dir.replace("/", "-")}${isSpecial ? ", architecture" : ""}]`,
        "---",
        `# 文档编号 ${i}：全库搜索基准样本`,
        "",
        "这是一段用于评测 Markdown 全库检索性能的中文与英文混合段落，包含架构设计、并发控制与数据一致性讨论。",
        "Performance benchmark paragraph with indexing, caching, latency distribution, and filesystem scanning.",
        isRuby ? "日语注音测试：{{Ruby|東京|とうきょう}} 的夜晚与 {{Ruby|漢字|かんじ}} 排版。" : "",
        isSpecial ? "命中目标关键字：quantum-ledger-sync-token 与 #architecture/core 专题记录。" : "",
        "补充上下文内容用于模拟真实博客文章正文长度（约 600-900 字节），涵盖代码说明与参考条目。",
        `段落尾注：revision baseline entry #${i} in ${dir}.`,
      ].filter(Boolean);

      const doc = createTydoraDocument({
        title: isSpecial ? `核心专题 ${i}` : `基准笔记 ${i}`,
        body: bodyLines.join("\n"),
        docId: crypto.randomUUID(),
        revision: 1,
      });
      meta[slug] = { published: i % 3 === 0 };
      jobs.push(writeFile(path.join(vaultDir, `${slug}.tydora`), serializeTydoraDocument(doc), "utf8"));
    }
    await Promise.all(jobs);
  }
  await writeFile(metaFile, JSON.stringify(meta, null, 2), "utf8");
}

async function runScale(count, runs) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), `tydora-bench-${count}-`));
  const rootDir = path.join(tmp, "root");
  const vaultDir = path.join(rootDir, "vault");
  const staticDir = path.join(tmp, "static");
  const assetsDir = path.join(staticDir, "assets");
  const metaFile = path.join(rootDir, "meta.json");

  try {
    await mkdir(vaultDir, { recursive: true });
    await seedVault(vaultDir, metaFile, count);

    const tInit0 = performance.now();
    const vault = await createVaultStore({ rootDir, staticDir, assetsDir });
    const initMs = performance.now() - tInit0;

    // 冷启动首次搜索
    const tCold0 = performance.now();
    const coldRes = await vault.searchNotes("quantum-ledger-sync-token");
    const coldMs = performance.now() - tCold0;

    // 重复搜索（覆盖普通关键词、标签+关键词、Ruby 读音展开、未命中全扫）
    const queries = [
      "quantum-ledger-sync-token",
      "#architecture quantum",
      "とうきょう",
      "non-existent-needle-xyz-999",
    ];
    const samples = [];
    let lastHits = 0;
    for (let r = 0; r < runs; r++) {
      const q = queries[r % queries.length];
      const t0 = performance.now();
      const res = await vault.searchNotes(q);
      samples.push(performance.now() - t0);
      lastHits = res.totalFiles;
    }

    samples.sort((a, b) => a - b);
    const mem = process.memoryUsage();
    return {
      docs: count,
      initMs: round2(initMs),
      coldMs: round2(coldMs),
      p50Ms: round2(percentile(samples, 50)),
      p95Ms: round2(percentile(samples, 95)),
      rssMb: round2(mem.rss / (1024 * 1024)),
      heapUsedMb: round2(mem.heapUsed / (1024 * 1024)),
      coldHits: coldRes.totalFiles,
      sampleCheck: lastHits,
    };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

const { scales, runs } = parseArgs(process.argv.slice(2));
const rows = [];
for (const n of scales) {
  const row = await runScale(n, runs);
  rows.push(row);
  console.log(JSON.stringify(row));
}
