#!/usr/bin/env node
/**
 * Demo 访客历史 owner 元数据盘点与迁移 CLI（默认 --dry-run，绝不静默修改数据）。
 *
 * 用法：
 *   node scripts/migrate-demo-owners.mjs --root /root/blog-demo --audit
 *   node scripts/migrate-demo-owners.mjs --root /root/blog-demo --dry-run
 *   node scripts/migrate-demo-owners.mjs --root /root/blog-demo --apply [--protect-unowned]
 *   node scripts/migrate-demo-owners.mjs --root /root/blog-demo --export-dir /tmp/demo-legacy-export
 *   node scripts/migrate-demo-owners.mjs --root /root/blog-demo --restore /root/blog-demo/.migrations/demo-owner-backup-....json
 */
import path from "node:path";
import {
  auditDemoOwnership,
  exportLegacyDemoDrafts,
  migrateDemoOwners,
  restoreDemoOwnerBackup,
} from "../server/demo-owner-migration.mjs";

function parseArgs(argv) {
  const args = {
    root: process.env.BLOG_ROOT || "",
    audit: false,
    apply: false,
    protectUnowned: false,
    exportDir: "",
    restore: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root" && argv[i + 1]) args.root = argv[++i];
    else if (a === "--audit") args.audit = true;
    else if (a === "--apply") args.apply = true;
    else if (a === "--dry-run") args.apply = false;
    else if (a === "--protect-unowned") args.protectUnowned = true;
    else if (a === "--export-dir" && argv[i + 1]) args.exportDir = argv[++i];
    else if (a === "--restore" && argv[i + 1]) args.restore = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.root) {
  console.error("Error: 请指定 --root <blog-demo-root-dir>");
  process.exit(1);
}

const rootDir = path.resolve(args.root);

if (args.restore) {
  const res = await restoreDemoOwnerBackup({ rootDir, backupPath: path.resolve(args.restore) });
  console.log(JSON.stringify(res, null, 2));
} else if (args.exportDir) {
  const res = await exportLegacyDemoDrafts({ rootDir, outDir: path.resolve(args.exportDir) });
  console.log(JSON.stringify(res, null, 2));
} else if (args.audit) {
  const report = await auditDemoOwnership({ rootDir });
  console.log(JSON.stringify(report, null, 2));
} else {
  const result = await migrateDemoOwners({
    rootDir,
    dryRun: !args.apply,
    protectUnowned: args.protectUnowned,
  });
  console.log(JSON.stringify(result, null, 2));
}
