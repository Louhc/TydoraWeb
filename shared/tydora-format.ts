/**
 * Tydora 领域格式与元数据契约（前后端共享，零 DOM / 零 Tauri 依赖）。
 *
 * 统一以下单一真相源：
 * - `.tydora` v1 读写与校验契约
 * - Slug 安全校验
 * - 模板解包与摘要提取（修复 `{{Ruby|漢字|かんじ}}` 被抽成读音的 Bug）
 * - 统一字数统计与阅读时长估算
 * - 过滤代码块内 `#` 注释的大纲（TOC）提取
 * - 与 TagIndexService 一致的标签提取（frontmatter + 正文 `#tag`，跳过代码块与行内 HTML）
 */

import {
  parseRubyInner,
  rewriteTemplates,
  splitFirstParam,
  splitParams,
} from "./markdown-templates";

export const TYDORA_FORMAT = "tydora" as const;
export const TYDORA_VERSION = 1 as const;
export const TYDORA_EXT = ".tydora" as const;

export interface TydoraDocument {
  format: typeof TYDORA_FORMAT;
  version: typeof TYDORA_VERSION;
  title: string;
  created: number;
  updated: number;
  /** 单调递增修订号（强乐观锁基线；旧文档缺失时兼容解析为 1） */
  revision: number;
  /** 文档生命周期标识（用于防止已删文档被延迟 PUT 复活或跨代覆盖） */
  docId?: string;
  body: string;
}

export interface TocHeading {
  /** 渲染锚点 ID（如 `toc-0`） */
  id: string;
  level: number;
  text: string;
  /** 1-based 行号（供源码编辑器跳转） */
  line: number;
  /** 同名标题出现序号（0-based，供富文本编辑器精确滚动） */
  occurrence: number;
}

export interface TocOptions {
  minLevel?: number;
  maxLevel?: number;
}

/** 校验 slug 合法性：允许中文/空格/子目录，拒绝路径遍历与控制字符 */
export function isValidSlug(slug: unknown): slug is string {
  return (
    typeof slug === "string" &&
    slug.length > 0 &&
    slug.length <= 200 &&
    !slug.startsWith("/") &&
    !slug.endsWith("/") &&
    !slug.includes("//") &&
    !slug.includes("\\") &&
    !slug.includes("..") &&
    !/[\x00-\x1f]/.test(slug)
  );
}

/** 构造标准 `.tydora` v1 文档信封 */
export function createTydoraDocument(input: {
  title: string;
  body: string;
  created?: number;
  updated?: number;
  revision?: number;
  docId?: string;
}): TydoraDocument {
  const now = Date.now();
  const created =
    typeof input.created === "number" && Number.isFinite(input.created) && input.created > 0
      ? input.created
      : now;
  const updated =
    typeof input.updated === "number" && Number.isFinite(input.updated) && input.updated > 0
      ? input.updated
      : now;
  const revision =
    typeof input.revision === "number" && Number.isInteger(input.revision) && input.revision >= 1
      ? input.revision
      : 1;
  const docId =
    typeof input.docId === "string" && input.docId.trim() ? input.docId.trim() : undefined;
  return {
    format: TYDORA_FORMAT,
    version: TYDORA_VERSION,
    title: String(input.title || ""),
    created,
    updated,
    revision,
    ...(docId ? { docId } : {}),
    body: String(input.body ?? ""),
  };
}

/** 解析并校验 `.tydora` v1 JSON 字符串（兼容缺少 revision/docId 的历史文档） */
export function parseTydoraDocument(raw: string): TydoraDocument {
  const data = JSON.parse(raw) as Partial<TydoraDocument> | null;
  if (!data || typeof data !== "object") {
    throw new Error("bad tydora doc: not an object");
  }
  if (data.format !== TYDORA_FORMAT || data.version !== TYDORA_VERSION) {
    throw new Error("bad tydora doc: unsupported format or version");
  }
  const revision =
    typeof data.revision === "number" && Number.isInteger(data.revision) && data.revision >= 1
      ? data.revision
      : 1;
  const docId =
    typeof data.docId === "string" && data.docId.trim() ? data.docId.trim() : undefined;
  return {
    format: TYDORA_FORMAT,
    version: TYDORA_VERSION,
    title: typeof data.title === "string" ? data.title : "",
    created: typeof data.created === "number" && Number.isFinite(data.created) ? data.created : 0,
    updated: typeof data.updated === "number" && Number.isFinite(data.updated) ? data.updated : 0,
    revision,
    ...(docId ? { docId } : {}),
    body: typeof data.body === "string" ? data.body : "",
  };
}

/** 序列化 `.tydora` v1 文档 */
export function serializeTydoraDocument(doc: TydoraDocument): string {
  const revision =
    typeof doc.revision === "number" && Number.isInteger(doc.revision) && doc.revision >= 1
      ? doc.revision
      : 1;
  const docId =
    typeof doc.docId === "string" && doc.docId.trim() ? doc.docId.trim() : undefined;
  return JSON.stringify(
    {
      format: TYDORA_FORMAT,
      version: TYDORA_VERSION,
      title: String(doc.title || ""),
      created: doc.created,
      updated: doc.updated,
      revision,
      ...(docId ? { docId } : {}),
      body: String(doc.body ?? ""),
    },
    null,
    2,
  );
}

/** 剥离文章开头 YAML Frontmatter */
export function splitFrontmatter(md: string): {
  frontmatter: string | null;
  body: string;
  bodyStartLine: number;
} {
  const lines = md.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return { frontmatter: null, body: md, bodyStartLine: 0 };
  }
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "---" || trimmed === "...") {
      return {
        frontmatter: lines.slice(1, i).join("\n"),
        body: lines.slice(i + 1).join("\n"),
        bodyStartLine: i + 1,
      };
    }
  }
  return { frontmatter: null, body: md, bodyStartLine: 0 };
}

/** 去掉围栏代码块（``` / ~~~），避免代码块内的 `#` 注释被误识别为标题或标签 */
export function stripFencedCodeBlocks(md: string): string {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (const raw of lines) {
    const trimmed = raw.trimStart();
    if (fenceChar) {
      const closeRe = fenceChar === "`" ? /^(`{3,})\s*$/ : /^(~{3,})\s*$/;
      const m = trimmed.match(closeRe);
      if (m && m[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (openMatch) {
      fenceChar = openMatch[1][0] as "`" | "~";
      fenceLen = openMatch[1].length;
      continue;
    }
    out.push(raw);
  }
  return out.join("\n");
}

/** 去掉行内反引号代码段（支持多反引号定界） */
export function stripInlineCodeSpans(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "`") {
      let tickLen = 0;
      while (i + tickLen < text.length && text[i + tickLen] === "`") tickLen++;
      const delim = "`".repeat(tickLen);
      const closeIdx = text.indexOf(delim, i + tickLen);
      if (closeIdx >= 0) {
        // 确认闭合反引号长度恰好匹配
        let end = closeIdx + tickLen;
        while (end < text.length && text[end] === "`") end++;
        if (end - closeIdx === tickLen) {
          out += " ";
          i = end;
          continue;
        }
      }
      out += text.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }
    out += text[i];
    i++;
  }
  return out;
}

/** 去掉行内 HTML 标签与注释，仅保留文本 */
export function stripInlineHtml(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(\s[^>]*)?>/g, "");
}

/**
 * 将 Tydora 模板语法解包为纯文本：
 * - `{{Ruby|漢字|かんじ}}` / `{{Ruby:漢字:かんじ}}` → `漢字`（取本体，不取读音！）
 * - `{{Color|id|文字}}` / `{{Hilite|id|文字}}` / `{{Font|name|文字}}` → `文字`
 * - `{{Straight|c|w|文字}}` / `{{Wavy|c|w|文字}}` / `{{Double|...}}` / `{{Dashed|...}}` / `{{Dotted|...}}` → `文字`
 * 支持任意层递归嵌套（如 `{{Hilite|yellow|{{Color|red|{{Ruby|漢字|かんじ}}}}}}` → `漢字`）。
 */
export function unwrapTemplatesToPlainText(text: string): string {
  if (!text.includes("{{")) return text;
  return rewriteTemplates(
    text,
    (match, rewrittenInner) => {
      if (match.name === "Ruby") {
        const parsed = parseRubyInner(rewrittenInner);
        if (!parsed) return null;
        return parsed.base;
      }
      if (
        match.name === "Straight" ||
        match.name === "Wavy" ||
        match.name === "Double" ||
        match.name === "Dashed" ||
        match.name === "Dotted"
      ) {
        const parts = splitParams(rewrittenInner, 2);
        return parts ? parts[2] : rewrittenInner;
      }
      // Color / Hilite / Font
      const { content } = splitFirstParam(rewrittenInner);
      return content;
    },
    { emitErrors: false },
  );
}

/**
 * 提取 Markdown 中的所有标签（frontmatter `tags` + 正文 `#tag`）。
 * 与 `src/tags/TagIndexService.ts` 同源，同时跳过围栏代码块、行内代码与行内 HTML。
 */
const TAG_REGEX =
  /(?<=^|\s|[\(\[\{，,。！？；;：:"'`「『《【〔〖〈])#([^\s#\]\)\}，,。！？；;：:"'`、/\\」』》】〕〗〉]+(?:\/[^\s#\]\)\}，,。！？；;：:"'`、/\\」』》】〕〗〉]+)*)/g;

export function extractTagsFromMarkdown(content: string): string[] {
  const tags = new Set<string>();
  const { frontmatter, body } = splitFrontmatter(content);

  if (frontmatter) {
    const tagsLineMatch =
      frontmatter.match(/^tags:\s*\[([^\]]*)\]/m) || frontmatter.match(/^tags:\s*([^\n]*)/m);
    if (tagsLineMatch) {
      const raw = tagsLineMatch[1] || "";
      raw.split(/[,，\s]+/).forEach((t) => {
        const clean = t.trim().replace(/^['"](.*)['"]$/, "$1").replace(/^#/, "");
        if (clean) tags.add(clean);
      });
    }
    for (const m of frontmatter.matchAll(/^\s*-\s*#?([^\n#]+)/gm)) {
      const clean = m[1].trim().replace(/^['"](.*)['"]$/, "$1");
      if (clean) tags.add(clean);
    }
  }

  // 正文先去掉围栏代码块、行内代码、行内 HTML 以及模板参数（避免 #hex 误识别为标签）
  const prose = stripInlineHtml(
    unwrapTemplatesToPlainText(stripInlineCodeSpans(stripFencedCodeBlocks(body))),
  );
  TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_REGEX.exec(prose)) !== null) {
    const tag = match[1].trim();
    if (tag && !/^\d+$/.test(tag)) {
      tags.add(tag);
    }
  }

  return Array.from(tags);
}

/** 归一化标题文本（供对比/大纲） */
export function normalizeHeadingText(raw: string): string {
  return stripInlineHtml(
    unwrapTemplatesToPlainText(raw)
      .replace(/<rt[^>]*>[\s\S]*?<\/rt>/gi, "")
      .replace(/<rp[^>]*>[\s\S]*?<\/rp>/gi, ""),
  )
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 提取 Markdown 标题大纲，严格跳过 YAML Frontmatter 与围栏代码块（``` / ~~~）内的 `#` 注释。
 * 同一份算法同时服务 Dashboard 大纲抽屉与博客文章页右侧目录。
 */
export function extractTocFromMarkdown(md: string, options?: TocOptions): TocHeading[] {
  const minLevel = options?.minLevel ?? 1;
  const maxLevel = options?.maxLevel ?? 4;
  const lines = md.split(/\r?\n/);
  const out: TocHeading[] = [];
  const seenTextCount = new Map<string, number>();

  let i = 0;
  if (lines[0]?.trim() === "---") {
    for (let j = 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (t === "---" || t === "...") {
        i = j + 1;
        break;
      }
    }
  }

  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trimStart();

    if (fenceChar) {
      const closeRe = fenceChar === "`" ? /^(`{3,})\s*$/ : /^(~{3,})\s*$/;
      const m = trimmed.match(closeRe);
      if (m && m[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (openMatch) {
      fenceChar = openMatch[1][0] as "`" | "~";
      fenceLen = openMatch[1].length;
      continue;
    }

    const headingMatch = raw.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      if (level < minLevel || level > maxLevel) continue;
      const text = normalizeHeadingText(headingMatch[2]);
      if (!text) continue;
      const occurrence = seenTextCount.get(text) ?? 0;
      seenTextCount.set(text, occurrence + 1);
      out.push({
        id: `toc-${out.length}`,
        level,
        text,
        line: i + 1,
        occurrence,
      });
    }
  }

  return out;
}

/**
 * 将 Markdown 转为纯文本（用于摘要与字数统计）。
 * 正确处理 `{{Ruby|漢字|かんじ}}` → `漢字` 与 `<ruby>漢字<rt>かんじ</rt></ruby>` → `漢字`。
 */
export function extractPlainText(md: string, options?: { skipLeadingTitle?: string }): string {
  const { body } = splitFrontmatter(md);
  let text = stripFencedCodeBlocks(body);

  // 若首行 H1 与文档标题一致，摘要跳过该重复标题行
  if (options?.skipLeadingTitle) {
    const targetTitle = normalizeHeadingText(options.skipLeadingTitle);
    const lines = text.split(/\r?\n/);
    let firstNonEmpty = 0;
    while (firstNonEmpty < lines.length && !lines[firstNonEmpty].trim()) firstNonEmpty++;
    const h1 = lines[firstNonEmpty]?.match(/^#\s+(.+?)\s*#*\s*$/);
    if (h1 && normalizeHeadingText(h1[1]) === targetTitle) {
      lines.splice(firstNonEmpty, 1);
      text = lines.join("\n");
    }
  }

  // 去掉 setext 标题下划线行（如 `===` / `---`）与独立分隔线，避免泄漏进 meta description / 摘要
  const cleanedLines = text.split(/\r?\n/);
  for (let i = 0; i < cleanedLines.length; i++) {
    const line = cleanedLines[i];
    if (/^[ \t]{0,3}(?:[-*_][ \t]*){3,}[ \t]*$/.test(line)) {
      cleanedLines[i] = "";
    } else if (/^[ \t]{0,3}(?:=+|-+)[ \t]*$/.test(line) && i > 0 && cleanedLines[i - 1].trim() !== "") {
      cleanedLines[i] = "";
    }
  }
  text = cleanedLines.join("\n");

  // 先解包 Tydora 行内模板（Ruby 保留本体汉字，非读音）
  text = unwrapTemplatesToPlainText(text);
  // 去掉原生 <ruby> 内的 <rt>/<rp> 读音，仅留本体
  text = text
    .replace(/<rt[^>]*>[\s\S]*?<\/rt>/gi, "")
    .replace(/<rp[^>]*>[\s\S]*?<\/rp>/gi, "");
  text = stripInlineHtml(text);

  return text
    .replace(/\$\$[\s\S]*?\$\$/g, " ")
    .replace(/\$([^$\n]+)\$/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/^>\s*\[![A-Za-z]+\][-+]?\s*/gm, " ")
    .replace(/(?<!=)==(?!=)(?!\s)((?:(?!==)[^\n])+?)(?<!\s)(?<!=)==(?!=)/g, "$1")
    .replace(/^[>#\-\s*|]+/gm, " ")
    .replace(/[*_`~#>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 提取文章纯文本摘要 */
export function extractExcerpt(md: string, maxLen = 150, title?: string): string {
  const plain = extractPlainText(md, { skipLeadingTitle: title });
  if (plain.length <= maxLen) return plain;
  return plain.slice(0, maxLen).trimEnd() + "…";
}

/** 统一字数统计（中日韩字符 + 拉丁词组），前后台单一算法 */
export function countMarkdownWords(md: string): number {
  const plain = extractPlainText(md);
  const cjk = (plain.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const latin = (
    plain
      .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ")
      .match(/[A-Za-z0-9]+/g) || []
  ).length;
  return cjk + latin;
}

/** 估算阅读分钟数 */
export function estimateReadingMinutes(words: number): number {
  return Math.max(1, Math.round(words / 400));
}
