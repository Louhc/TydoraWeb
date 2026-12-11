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

/** Linux/POSIX 文件系统单路径组件字节上限（NAME_MAX = 255 UTF-8 字节） */
export const FS_NAME_MAX_BYTES = 255;
/** `.tydora` 扩展名占用的 UTF-8 字节数（7 字节） */
export const TYDORA_EXT_BYTES = 7;
/** 单个文档文件名（不含 `.tydora` 扩展名）允许的最大 UTF-8 字节数（248 字节） */
export const MAX_DOC_SEGMENT_BYTES = FS_NAME_MAX_BYTES - TYDORA_EXT_BYTES;
/** 单个目录名组件允许的最大 UTF-8 字节数（255 字节） */
export const MAX_DIR_SEGMENT_BYTES = FS_NAME_MAX_BYTES;
/** 相对路径（slug，文档含 `.tydora` 扩展名）允许的最大 UTF-8 总字节数 */
export const MAX_SLUG_TOTAL_BYTES = 1024;
/** 服务端完整磁盘路径允许的最大 UTF-8 总字节数（POSIX PATH_MAX = 4096） */
export const FS_PATH_MAX_BYTES = 4096;

export const FILENAME_TOO_LONG_MESSAGE = "文件名过长，请缩短名称后重试。";

const RESERVED_FS_SEGMENT_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const utf8Encoder = new TextEncoder();

/** 跨环境（浏览器与 Node.js）计算字符串的 UTF-8 字节长度 */
export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

export type SlugValidationCode =
  | "empty"
  | "invalid_chars"
  | "path_traversal"
  | "reserved_name"
  | "component_too_long"
  | "filename_too_long"
  | "path_too_long";

export interface SlugValidationResult {
  valid: boolean;
  code?: SlugValidationCode;
  message?: string;
}

/**
 * 统一校验文档 slug 或目录路径的合法性与 UTF-8 文件系统字节边界：
 * - 校验控制字符、路径遍历（`..` / `.`）、反斜杠、首尾斜杠、连续斜杠与系统保留名；
 * - 按 UTF-8 字节长度逐段校验每个路径组件，文档末段预留 `.tydora`（7 字节）空间，严格不超过 255 字节；
 * - 校验完整相对路径 UTF-8 总字节数不超过上限。
 */
export function validateSlug(
  slug: unknown,
  options?: { kind?: "doc" | "folder" },
): SlugValidationResult {
  const kind = options?.kind ?? "doc";
  if (typeof slug !== "string" || slug.length === 0) {
    return { valid: false, code: "empty", message: "路径不能为空" };
  }
  if (/[\x00-\x1f\x7f]/.test(slug)) {
    return { valid: false, code: "invalid_chars", message: "路径包含非法控制字符" };
  }
  if (
    slug.startsWith("/") ||
    slug.endsWith("/") ||
    slug.includes("//") ||
    slug.includes("\\")
  ) {
    return {
      valid: false,
      code: "invalid_chars",
      message: "路径不能包含反斜杠、连续斜杠或首尾斜杠",
    };
  }
  if (slug.includes("..")) {
    return { valid: false, code: "path_traversal", message: "路径不能包含 .. 目录跳转" };
  }

  const segments = slug.split("/");
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg || seg === "." || seg === "..") {
      return { valid: false, code: "path_traversal", message: "路径包含非法目录片段" };
    }
    if (RESERVED_FS_SEGMENT_RE.test(seg)) {
      return {
        valid: false,
        code: "reserved_name",
        message: "名称使用了系统保留字，请更换其他名称",
      };
    }

    const segBytes = utf8ByteLength(seg);
    const isDocLeaf = kind === "doc" && i === segments.length - 1;
    if (isDocLeaf) {
      if (segBytes + TYDORA_EXT_BYTES > FS_NAME_MAX_BYTES) {
        return {
          valid: false,
          code: "filename_too_long",
          message: FILENAME_TOO_LONG_MESSAGE,
        };
      }
    } else if (segBytes > MAX_DIR_SEGMENT_BYTES) {
      return {
        valid: false,
        code: "component_too_long",
        message: FILENAME_TOO_LONG_MESSAGE,
      };
    }
  }

  const totalBytes = utf8ByteLength(slug) + (kind === "doc" ? TYDORA_EXT_BYTES : 0);
  if (totalBytes > MAX_SLUG_TOTAL_BYTES) {
    return {
      valid: false,
      code: "path_too_long",
      message: FILENAME_TOO_LONG_MESSAGE,
    };
  }

  return { valid: true };
}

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

/** 校验文档 slug 合法性：允许中文/空格/Emoji/子目录，严格按 UTF-8 字节上限与安全规则校验 */
export function isValidSlug(slug: unknown): slug is string {
  return validateSlug(slug, { kind: "doc" }).valid;
}

/** 校验目录路径合法性：逐段按 255 字节 UTF-8 上限与安全规则校验 */
export function isValidFolderPath(dir: unknown): dir is string {
  return validateSlug(dir, { kind: "folder" }).valid;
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

  // 标题作为摘要中的独立小节标记，避免与前后正文拼接成难以扫描的长句。
  text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, "\n$1：\n");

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
