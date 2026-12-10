import path from "node:path";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  TYDORA_EXT,
  extractArticleH1s,
  parseTydoraDocument,
  resolveArticleTitle,
} from "../server/dist/shared.mjs";

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function errorDetails(error) {
  return {
    code: typeof error?.code === "string" ? error.code : "AUDIT_ERROR",
    error: String(error?.message || error),
  };
}

export async function auditBlogTitles({
  vaultDir,
  readFileImpl = readFile,
  readdirImpl = readdir,
} = {}) {
  if (typeof vaultDir !== "string" || !vaultDir.trim()) {
    throw new Error("vaultDir is required");
  }

  const rootDir = path.resolve(vaultDir);
  const documents = [];
  const errors = [];

  async function walk(currentDir, relativeDir = "") {
    let entries;
    try {
      entries = await readdirImpl(currentDir, { withFileTypes: true });
    } catch (error) {
      errors.push({ slug: relativeDir || ".", ...errorDetails(error) });
      return;
    }

    entries.sort((a, b) => compareText(a.name, b.name));
    for (const entry of entries) {
      const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        if (entry.name.endsWith(TYDORA_EXT) || entry.isDirectory()) {
          errors.push({
            slug: relativePath,
            code: "SYMLINK_SKIPPED",
            error: "Symbolic links are not followed during the read-only audit",
          });
        }
        continue;
      }
      if (entry.isDirectory()) {
        await walk(fullPath, relativePath);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(TYDORA_EXT)) continue;

      const slug = relativePath.slice(0, -TYDORA_EXT.length);
      try {
        const raw = await readFileImpl(fullPath, "utf8");
        const doc = parseTydoraDocument(raw);
        const h1s = extractArticleH1s(doc.body);
        const resolution = resolveArticleTitle({
          slug,
          metadataTitle: doc.title,
          body: doc.body,
        });
        const metadataTitle = doc.title;
        const trimmedMetadata = metadataTitle.trim();
        const conflictReasons = [];
        if (resolution.source === "slug") conflictReasons.push("slug-fallback");
        if (resolution.source === "fallback") conflictReasons.push("fixed-fallback");
        if (h1s.length > 1) conflictReasons.push("multiple-h1");
        if (h1s[0] && trimmedMetadata && h1s[0].text !== trimmedMetadata) {
          conflictReasons.push("h1-metadata-mismatch");
        }
        documents.push({
          slug,
          metadataTitle,
          h1Title: h1s[0]?.text ?? null,
          displayTitle: resolution.displayTitle,
          titleSource: resolution.source,
          h1Count: h1s.length,
          duplicateDisplayTitle: false,
          potentialConflict: conflictReasons.length > 0,
          conflictReasons,
        });
      } catch (error) {
        errors.push({ slug, ...errorDetails(error) });
      }
    }
  }

  await walk(rootDir);

  const titleGroups = new Map();
  for (const doc of documents) {
    const group = titleGroups.get(doc.displayTitle) ?? [];
    group.push(doc.slug);
    titleGroups.set(doc.displayTitle, group);
  }
  let duplicateTitleGroups = 0;
  for (const group of titleGroups.values()) {
    if (group.length < 2) continue;
    duplicateTitleGroups += 1;
    for (const slug of group) {
      const doc = documents.find((item) => item.slug === slug);
      doc.duplicateDisplayTitle = true;
      doc.conflictReasons.push("duplicate-display-title");
      doc.potentialConflict = true;
    }
  }

  documents.sort((a, b) => compareText(a.slug, b.slug));
  errors.sort((a, b) => compareText(a.slug, b.slug));
  const summary = {
    auditedDocuments: documents.length,
    readErrors: errors.length,
    documentsWithH1: documents.filter((doc) => doc.h1Count > 0).length,
    documentsWithoutH1: documents.filter((doc) => doc.h1Count === 0).length,
    metadataFallbacks: documents.filter((doc) => doc.titleSource === "metadata").length,
    slugFallbacks: documents.filter((doc) => doc.titleSource === "slug").length,
    fixedFallbacks: documents.filter((doc) => doc.titleSource === "fallback").length,
    duplicateTitleGroups,
    duplicateDisplayTitleDocuments: documents.filter((doc) => doc.duplicateDisplayTitle).length,
    potentialConflicts: documents.filter((doc) => doc.potentialConflict).length,
  };

  return { documents, errors, summary };
}

export function formatTerminalReport(report) {
  const lines = [];
  for (const doc of report.documents) {
    lines.push(
      `slug=${JSON.stringify(doc.slug)} metadataTitle=${JSON.stringify(doc.metadataTitle)} ` +
      `h1Title=${JSON.stringify(doc.h1Title)} displayTitle=${JSON.stringify(doc.displayTitle)} ` +
      `titleSource=${doc.titleSource} h1Count=${doc.h1Count} ` +
      `duplicateDisplayTitle=${doc.duplicateDisplayTitle} potentialConflict=${doc.potentialConflict} ` +
      `reasons=${JSON.stringify(doc.conflictReasons)}`,
    );
  }
  lines.push(`summary=${JSON.stringify(report.summary)}`);
  for (const error of report.errors) {
    lines.push(`ERROR slug=${JSON.stringify(error.slug)} code=${error.code} error=${JSON.stringify(error.error)}`);
  }
  return `${lines.join("\n")}\n`;
}

function parseCliArgs(argv) {
  let vaultDir = "";
  let output = "";
  let json = false;
  let help = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--json") json = true;
    else if (arg === "--output") {
      output = argv[++index] || "";
      if (!output) throw new Error("--output requires a new file path");
    } else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    else if (vaultDir) throw new Error(`Unexpected argument: ${arg}`);
    else vaultDir = arg;
  }
  return { vaultDir, output, json, help };
}

export async function runCli(argv = process.argv.slice(2)) {
  const usage = "Usage: node scripts/audit-blog-titles.mjs <vault-dir> [--json] [--output <new-file>]\n";
  let options;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n${usage}`);
    return 1;
  }
  if (options.help) {
    process.stdout.write(usage);
    return 0;
  }
  if (!options.vaultDir) {
    process.stderr.write(usage);
    return 1;
  }

  const report = await auditBlogTitles({ vaultDir: options.vaultDir });
  const jsonReport = `${JSON.stringify(report, null, 2)}\n`;
  if (options.output) {
    await writeFile(options.output, jsonReport, { encoding: "utf8", flag: "wx" });
  }
  if (options.json) process.stdout.write(jsonReport);
  else process.stdout.write(formatTerminalReport(report));
  return report.errors.length > 0 ? 1 : 0;
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  try {
    process.exitCode = await runCli();
  } catch (error) {
    process.stderr.write(`Audit failed: ${error?.message || error}\n`);
    process.exitCode = 1;
  }
}
