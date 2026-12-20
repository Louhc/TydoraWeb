import { toBlob } from "html-to-image";
import {
  extractDocumentDate,
  renderTydoraMarkdown,
  resolveArticleTitle,
} from "@shared/index";
import { API_BASE, CLIENT_BUILD_ID, IS_DEMO } from "../../api/notesApi";
import proseCss from "../../../server/ssg/styles/prose.css?raw";
import exportCss from "./document-export.css?raw";

export type DocumentExportFormat = "pdf" | "image" | "html";
export type DocumentExportTheme = "light" | "dark";

export interface DocumentExportOptions {
  markdown: string;
  title: string;
  slug: string;
  date?: string;
  theme: DocumentExportTheme;
  showHeader: boolean;
  marginMm: number;
  imageWidth: number;
}

export interface DocumentPreviewData {
  displayTitle: string;
  date: string;
  tags: string[];
  bodyHtml: string;
  hasMath: boolean;
}

export const DOCUMENT_BASE_CSS = `${proseCss}\n${exportCss}`;

function escHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeExportFileName(title: string, ext: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${cleaned || "document"}.${ext}`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function renderDocumentPreview(options: Pick<DocumentExportOptions, "markdown" | "title" | "slug" | "date">): DocumentPreviewData {
  const basePath = IS_DEMO ? "/demo" : "";
  const resolved = resolveArticleTitle({
    slug: options.slug || "document",
    metadataTitle: options.title,
    body: options.markdown,
  });
  const rendered = renderTydoraMarkdown(options.markdown, {
    title: resolved.displayTitle,
    titleSource: resolved.source,
    headingLine: resolved.headingLine,
    basePath,
  });
  const yamlDate = extractDocumentDate(options.markdown);
  const date = yamlDate?.date || (options.date ? options.date.trim() : "");
  return {
    displayTitle: resolved.displayTitle,
    date,
    tags: rendered.tags,
    bodyHtml: rendered.html,
    hasMath: rendered.hasMath,
  };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取图片失败"));
    reader.readAsDataURL(blob);
  });
}

async function fetchAsDataUrl(url: string, sameOriginOnly: boolean): Promise<string | null> {
  try {
    const resolved = new URL(url, window.location.href);
    const isSameOrigin = resolved.origin === window.location.origin;
    if (sameOriginOnly && !isSameOrigin) return null;
    const response = await fetch(resolved.href, {
      credentials: isSameOrigin ? "same-origin" : "omit",
      mode: isSameOrigin ? "same-origin" : "cors",
    });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (blob.size > 16 * 1024 * 1024) return null;
    return await blobToDataUrl(blob);
  } catch {
    return null;
  }
}

async function inlineImagesInHtml(html: string, allowExternalFetch: boolean): Promise<string> {
  if (!html.includes("<img")) return html;
  const doc = new DOMParser().parseFromString(`<div id="root">${html}</div>`, "text/html");
  const root = doc.getElementById("root");
  if (!root) return html;
  const imgs = Array.from(root.querySelectorAll("img"));
  const cache = new Map<string, Promise<string | null>>();

  await Promise.all(
    imgs.map(async (img) => {
      const src = img.getAttribute("src") || "";
      if (!src || src.startsWith("data:")) return;
      let task = cache.get(src);
      if (!task) {
        task = fetchAsDataUrl(src, !allowExternalFetch);
        cache.set(src, task);
      }
      const dataUrl = await task;
      if (dataUrl) img.setAttribute("src", dataUrl);
    }),
  );
  return root.innerHTML;
}

let cachedKatexCssPromise: Promise<string> | null = null;

async function getInlinedKatexCss(): Promise<string> {
  if (cachedKatexCssPromise) return cachedKatexCssPromise;
  cachedKatexCssPromise = (async () => {
    const katexRules: string[] = [];
    const fontUrls = new Map<string, string>();
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of Array.from(rules)) {
        const text = rule.cssText;
        if (text.includes(".katex") || (rule instanceof CSSFontFaceRule && /KaTeX_/i.test(text))) {
          katexRules.push(text);
          for (const match of text.matchAll(/url\(["']?([^"')]+?\.woff2(?:\?[^"')]+)?)["']?\)/gi)) {
            const rawUrl = match[1];
            if (!rawUrl.startsWith("data:") && !fontUrls.has(rawUrl)) {
              fontUrls.set(rawUrl, sheet.href || window.location.href);
            }
          }
        }
      }
    }
    if (!katexRules.length) return "";
    const resolvedFonts = new Map<string, string>();
    await Promise.all(
      Array.from(fontUrls.entries()).map(async ([rawUrl, baseHref]) => {
        try {
          const abs = new URL(rawUrl, baseHref).href;
          const dataUrl = await fetchAsDataUrl(abs, true);
          if (dataUrl) resolvedFonts.set(rawUrl, dataUrl);
        } catch {
          // ignore
        }
      }),
    );
    return katexRules
      .join("\n")
      .replace(/url\(["']?([^"')]+?\.woff2(?:\?[^"')]+)?)["']?\)/gi, (full, rawUrl: string) => {
        const dataUrl = resolvedFonts.get(rawUrl);
        return dataUrl ? `url("${dataUrl}")` : full;
      });
  })();
  return cachedKatexCssPromise;
}

function buildArticleMarkup(
  preview: DocumentPreviewData,
  bodyHtml: string,
  showHeader: boolean,
): string {
  const tagsHtml = preview.tags.length
    ? `<div class="doc-export-tags">${preview.tags.map((t) => `<span class="doc-export-tag">#${escHtml(t)}</span>`).join("")}</div>`
    : "";
  const headerHtml = showHeader
    ? `<header class="doc-export-header">
        <h1 class="doc-export-title">${escHtml(preview.displayTitle)}</h1>
        ${(preview.date || tagsHtml) ? `<div class="doc-export-meta">${preview.date ? `<time datetime="${escHtml(preview.date)}">${escHtml(preview.date)}</time>` : ""}${tagsHtml}</div>` : ""}
      </header>`
    : "";
  return `<article class="doc-export-article">${headerHtml}<div class="prose">${bodyHtml}</div></article>`;
}

export async function exportDocumentAsHtml(options: DocumentExportOptions): Promise<string> {
  const preview = renderDocumentPreview(options);
  const bodyHtml = await inlineImagesInHtml(preview.bodyHtml, false);
  const katexCss = preview.hasMath ? await getInlinedKatexCss() : "";
  const dataTheme = options.theme === "dark" ? "black-yellow" : "white";
  const articleMarkup = buildArticleMarkup(preview, bodyHtml, options.showHeader);

  const html = `<!doctype html>
<html lang="zh-CN" data-theme="${dataTheme}" data-export-theme="${options.theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escHtml(preview.displayTitle)}</title>
<style>${katexCss}\n${DOCUMENT_BASE_CSS}</style>
</head>
<body class="doc-export-body">
<div class="doc-export-page" data-export-theme="${options.theme}">
${articleMarkup}
</div>
</body>
</html>`;

  const filename = sanitizeExportFileName(preview.displayTitle, "html");
  triggerBlobDownload(new Blob([html], { type: "text/html;charset=utf-8" }), filename);
  return filename;
}

export async function exportDocumentAsLongImage(options: DocumentExportOptions): Promise<string> {
  const preview = renderDocumentPreview(options);
  const bodyHtml = await inlineImagesInHtml(preview.bodyHtml, true);
  const width = Math.max(480, Math.min(1280, Math.round(options.imageWidth || 800)));
  const dataTheme = options.theme === "dark" ? "black-yellow" : "white";
  const bgColor = options.theme === "dark" ? "#1a1b1e" : "#ffffff";

  const host = document.createElement("div");
  host.setAttribute("data-theme", dataTheme);
  host.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;z-index:-1;pointer-events:none;background:${bgColor};`;

  const styleEl = document.createElement("style");
  styleEl.textContent = DOCUMENT_BASE_CSS;
  host.appendChild(styleEl);

  const pageEl = document.createElement("div");
  pageEl.className = "doc-export-page is-long-image";
  pageEl.setAttribute("data-export-theme", options.theme);
  pageEl.innerHTML = buildArticleMarkup(preview, bodyHtml, options.showHeader);
  host.appendChild(pageEl);
  document.body.appendChild(host);

  try {
    await document.fonts.ready;
    await Promise.all(
      Array.from(pageEl.querySelectorAll("img")).map((img) =>
        img.decode().catch(() => {}),
      ),
    );
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const height = Math.max(1, Math.ceil(pageEl.scrollHeight));
    const pixelRatio = Math.max(1, Math.min(2, Math.floor(15000 / height)));
    const blob = await toBlob(pageEl, {
      pixelRatio,
      backgroundColor: bgColor,
      width,
      height,
      style: {
        margin: "0",
        transform: "none",
      },
    });
    if (!blob) throw new Error("长图渲染失败，请重试");
    const filename = sanitizeExportFileName(preview.displayTitle, "png");
    triggerBlobDownload(blob, filename);
    return filename;
  } finally {
    host.remove();
  }
}

function applyClientSmartPagination(doc: Document, marginMm: number): void {
  const pxPerMm = 96 / 25.4;
  const pageHeight = Math.max(200, (297 - 2 * marginMm) * pxPerMm);
  const tallThreshold = pageHeight * 0.72;

  for (const el of Array.from(
    doc.querySelectorAll(".prose .code-block, .prose .table-scroll, .prose blockquote, .prose .callout, .prose .tydora-math-block"),
  )) {
    if (el.getBoundingClientRect().height > tallThreshold) {
      el.classList.add("allow-break");
    }
  }
  for (const heading of Array.from(doc.querySelectorAll(".prose h1, .prose h2, .prose h3, .prose h4, .prose h5, .prose h6"))) {
    const next = heading.nextElementSibling;
    if (!next) continue;
    const hRect = heading.getBoundingClientRect();
    const nRect = next.getBoundingClientRect();
    const offsetInPage = hRect.top % pageHeight;
    const followHeight = Math.min(nRect.height, 120);
    if (offsetInPage > pageHeight * 0.25 && offsetInPage + hRect.height + followHeight > pageHeight - 8) {
      heading.classList.add("force-page-break-before");
    }
  }
}

async function fallbackBrowserPrintPdf(options: DocumentExportOptions): Promise<string> {
  const preview = renderDocumentPreview(options);
  const bodyHtml = await inlineImagesInHtml(preview.bodyHtml, false);
  const katexCss = preview.hasMath ? await getInlinedKatexCss() : "";
  const marginMm = Math.min(36, Math.max(8, Math.round(options.marginMm || 18)));
  const dataTheme = options.theme === "dark" ? "black-yellow" : "white";
  const pageCss = `@page { size: A4 portrait; margin: ${marginMm}mm 16mm; }`;
  const articleMarkup = buildArticleMarkup(preview, bodyHtml, options.showHeader);

  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;left:-100000px;top:0;width:794px;height:1123px;border:0;opacity:0;pointer-events:none;";
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  if (!win || !doc) {
    iframe.remove();
    throw new Error("无法创建打印窗口");
  }

  doc.open();
  doc.write(`<!doctype html>
<html lang="zh-CN" data-theme="${dataTheme}" data-export-theme="${options.theme}">
<head>
<meta charset="utf-8">
<title>${escHtml(preview.displayTitle)}</title>
<style>${katexCss}\n${DOCUMENT_BASE_CSS}\n${pageCss}</style>
</head>
<body class="doc-export-body">
<div class="doc-export-page is-pdf-export" data-export-theme="${options.theme}">
${articleMarkup}
</div>
</body>
</html>`);
  doc.close();

  await doc.fonts.ready;
  await Promise.all(
    Array.from(doc.querySelectorAll("img")).map((img) => img.decode().catch(() => {})),
  );
  applyClientSmartPagination(doc, marginMm);

  const cleanup = () => {
    window.setTimeout(() => iframe.remove(), 1000);
  };
  win.addEventListener("afterprint", cleanup, { once: true });
  win.focus();
  win.print();
  window.setTimeout(() => {
    if (iframe.isConnected) iframe.remove();
  }, 60_000);

  return sanitizeExportFileName(preview.displayTitle, "pdf");
}

export async function exportDocumentAsPdf(options: DocumentExportOptions): Promise<{ filename: string; usedPrintDialog: boolean }> {
  const preview = renderDocumentPreview(options);
  const filename = sanitizeExportFileName(preview.displayTitle, "pdf");
  const response = await fetch(`${API_BASE}/export/pdf`, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      "x-client-version": CLIENT_BUILD_ID,
    },
    body: JSON.stringify({
      markdown: options.markdown,
      title: options.title,
      date: preview.date,
      theme: options.theme,
      showHeader: options.showHeader,
      marginMm: options.marginMm,
    }),
  });

  if (response.ok && (response.headers.get("content-type") || "").includes("application/pdf")) {
    const blob = await response.blob();
    triggerBlobDownload(blob, filename);
    return { filename, usedPrintDialog: false };
  }

  if (response.status === 503) {
    await fallbackBrowserPrintPdf(options);
    return { filename, usedPrintDialog: true };
  }

  let message = "PDF 导出失败，请稍后重试";
  try {
    const data = await response.json();
    if (data?.error === "request_too_large") message = "文档体积超出导出上限";
    else if (data?.error === "print_timeout") message = "PDF 生成超时，请稍后重试";
  } catch {
    // ignore
  }
  throw new Error(message);
}
