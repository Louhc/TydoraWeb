/**
 * 普通文档服务端 PDF 导出 HTML 组装器：
 * 复用 shared/render-html.ts 与 SSG prose.css，内联本地图片与 KaTeX 字体，
 * 供 headless Chromium 在完全断网沙箱内执行智能分页并输出 A4 PDF。
 */
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  extractDocumentDate,
  renderTydoraMarkdown,
  resolveArticleTitle,
} from "./dist/shared.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROSE_CSS_PATH = path.resolve(__dirname, "ssg/styles/prose.css");
const EXPORT_CSS_PATH = path.resolve(__dirname, "../web/features/export/document-export.css");
const KATEX_DIST_DIR = path.resolve(__dirname, "../node_modules/katex/dist");

const IMAGE_MIME = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
  [".avif", "image/avif"],
]);

let cachedBaseCss = null;
let cachedKatexCss = null;

function escHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function getBaseCss() {
  if (!cachedBaseCss) {
    const [proseCss, exportCss] = await Promise.all([
      readFile(PROSE_CSS_PATH, "utf8"),
      readFile(EXPORT_CSS_PATH, "utf8"),
    ]);
    cachedBaseCss = `${proseCss}\n${exportCss}`;
  }
  return cachedBaseCss;
}

async function getInlinedKatexCss() {
  if (cachedKatexCss) return cachedKatexCss;
  const raw = await readFile(path.join(KATEX_DIST_DIR, "katex.min.css"), "utf8");
  const fontUrls = new Set();
  for (const match of raw.matchAll(/url\((fonts\/[^)]+?\.woff2)\)/g)) {
    fontUrls.add(match[1]);
  }
  const fontMap = new Map();
  await Promise.all(
    [...fontUrls].map(async (rel) => {
      try {
        const buf = await readFile(path.join(KATEX_DIST_DIR, rel));
        fontMap.set(rel, `data:font/woff2;base64,${buf.toString("base64")}`);
      } catch {
        // ignore missing optional font variant
      }
    }),
  );
  // Strip legacy woff/ttf fallbacks and keep inlined woff2
  const inlined = raw.replace(
    /url\((fonts\/[^)]+?)\)/g,
    (_, rel) => (fontMap.has(rel) ? `url(${fontMap.get(rel)})` : `url(${rel})`),
  );
  cachedKatexCss = inlined;
  return cachedKatexCss;
}

async function inlineLocalImages(html, assetsDir, basePath) {
  if (!assetsDir || !html.includes("<img")) return html;
  const root = path.resolve(assetsDir);
  const prefix = basePath ? `${basePath.replace(/\/+$/, "")}/assets/` : "/assets/";
  const matches = [...html.matchAll(/(<img\b[^>]*?\ssrc=")([^"]+)(")/gi)];
  if (!matches.length) return html;

  const replacements = new Map();
  await Promise.all(
    matches.map(async (m) => {
      const src = m[2];
      if (replacements.has(src) || src.startsWith("data:")) return;
      let rel = null;
      if (src.startsWith(prefix)) rel = src.slice(prefix.length);
      else if (src.startsWith("/assets/")) rel = src.slice("/assets/".length);
      if (!rel) return;
      let decoded;
      try {
        decoded = decodeURIComponent(rel.split(/[?#]/, 1)[0]);
      } catch {
        return;
      }
      const ext = path.extname(decoded).toLowerCase();
      const mime = IMAGE_MIME.get(ext);
      if (!mime) return;
      const fullPath = path.resolve(root, decoded);
      if (!fullPath.startsWith(root + path.sep)) return;
      try {
        const buf = await readFile(fullPath);
        if (buf.length <= 12 * 1024 * 1024) {
          replacements.set(src, `data:${mime};base64,${buf.toString("base64")}`);
        }
      } catch {
        // missing local asset -> leave untouched
      }
    }),
  );

  if (!replacements.size) return html;
  return html.replace(/(<img\b[^>]*?\ssrc=")([^"]+)(")/gi, (full, before, src, after) => {
    const dataUrl = replacements.get(src);
    return dataUrl ? `${before}${dataUrl}${after}` : full;
  });
}

export async function buildDocumentPdfHtml({
  markdown,
  title = "",
  date = "",
  theme = "light",
  showHeader = true,
  marginMm = 18,
  basePath = "",
  assetsDir = "",
  wikiLinkResolver,
}) {
  const safeTheme = theme === "dark" ? "dark" : "light";
  const safeMargin = Number.isFinite(marginMm) ? Math.min(36, Math.max(8, Number(marginMm))) : 18;
  const resolved = resolveArticleTitle({
    slug: "document",
    metadataTitle: typeof title === "string" ? title : "",
    body: markdown,
  });
  const displayTitle = resolved.displayTitle;
  const rendered = renderTydoraMarkdown(markdown, {
    title: displayTitle,
    titleSource: resolved.source,
    headingLine: resolved.headingLine,
    basePath,
    wikiLinkResolver,
  });

  const yamlDate = extractDocumentDate(markdown);
  const effectiveDate = yamlDate?.date || (typeof date === "string" ? date.trim() : "");
  const bodyHtml = await inlineLocalImages(rendered.html, assetsDir, basePath);
  const baseCss = await getBaseCss();
  const katexCss = rendered.hasMath ? await getInlinedKatexCss() : "";

  const tagsHtml = rendered.tags.length
    ? `<div class="doc-export-tags">${rendered.tags.map((t) => `<span class="doc-export-tag">#${escHtml(t)}</span>`).join("")}</div>`
    : "";
  const headerHtml = showHeader
    ? `<header class="doc-export-header">
        <h1 class="doc-export-title">${escHtml(displayTitle)}</h1>
        ${(effectiveDate || tagsHtml) ? `<div class="doc-export-meta">${effectiveDate ? `<time datetime="${escHtml(effectiveDate)}">${escHtml(effectiveDate)}</time>` : ""}${tagsHtml}</div>` : ""}
      </header>`
    : "";

  const pageCss = `@page { size: A4 portrait; margin: ${safeMargin}mm 16mm; }`;
  const dataTheme = safeTheme === "dark" ? "black-yellow" : "white";

  return {
    html: `<!doctype html>
<html lang="zh-CN" data-theme="${dataTheme}" data-export-theme="${safeTheme}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'">
<title>${escHtml(displayTitle)}</title>
<style>${katexCss}\n${baseCss}\n${pageCss}</style>
</head>
<body class="doc-export-body">
<div class="doc-export-page is-pdf-export" data-export-theme="${safeTheme}">
  <article class="doc-export-article">
    ${headerHtml}
    <div class="prose">${bodyHtml}</div>
  </article>
</div>
</body>
</html>`,
    marginMm: safeMargin,
    displayTitle,
  };
}
