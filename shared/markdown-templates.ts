/**
 * Tydora 行内模板语法 `{{模板|参数|内容}}` 的纯文本公共部件（前后端共用，零 DOM / 零 TipTap 依赖）。
 *
 * 约定（见 AGENTS.md 第 6 条）：
 * - 链序：Hilite 外 → Color → Ruby 最内
 * - 配平扫描（深度计数）处理嵌套模板，支持表格管道保护占位符 `\u0001`
 * - 解析不了的模板形态退回 `<span data-template-error>` 错误块，两 mode 判据一致
 */

import { HIGHLIGHT_COLORS, TEXT_COLORS } from "./palette";

/** 目前认识的模板名 */
export const TEMPLATE_NAMES = [
  "Ruby",
  "Color",
  "Hilite",
  "Font",
  "Straight",
  "Wavy",
  "Double",
  "Dashed",
  "Dotted",
] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

/** 参数分隔符：竖线，或表格管道保护产生的 `\u0001`（Ruby 也兼容 `:`）。 */
const SEPARATORS = ["|", "\u0001"];

export interface TemplateMatch {
  /** 模板名（大小写敏感） */
  name: TemplateName;
  /** 第一个分隔符之后的全部原文（含后续分隔符与嵌套模板） */
  inner: string;
  /** 在源文本里的区间 `[start, end)` */
  start: number;
  end: number;
}

/**
 * 在 `text[pos]` 处尝试匹配一个模板，返回最外层匹配。不匹配返回 null。
 */
export function matchTemplateAt(text: string, pos: number): TemplateMatch | null {
  if (text.charCodeAt(pos) !== 123 /* { */ || text.charCodeAt(pos + 1) !== 123) return null;

  let i = pos + 2;
  const nameStart = i;
  while (i < text.length && /[A-Za-z]/.test(text[i])) i++;
  if (i === nameStart) return null;
  const rawName = text.slice(nameStart, i);
  const name = TEMPLATE_NAMES.find((n) => n === rawName);
  if (!name) return null;

  // 名字后必须是分隔符（Ruby 额外接受 `:` 备用写法）
  const sepCh = text[i] ?? "";
  if (!SEPARATORS.includes(sepCh) && !(name === "Ruby" && sepCh === ":")) return null;
  i++;

  // Ruby 是严格单行语法；换行后不能继续寻找配对的 `}}`。
  const innerStart = i;
  let depth = 0;
  while (i < text.length) {
    if (name === "Ruby" && text[i] === "\n") return null;
    if (text.charCodeAt(i) === 123 && text.charCodeAt(i + 1) === 123) {
      depth++;
      i += 2;
      continue;
    }
    if (text.charCodeAt(i) === 125 /* } */ && text.charCodeAt(i + 1) === 125) {
      if (depth === 0) {
        return { name, inner: text.slice(innerStart, i), start: pos, end: i + 2 };
      }
      depth--;
      i += 2;
      continue;
    }
    i++;
  }
  return null;
}

/** 把 `inner` 按第一个分隔符切成 `[第一个参数, 其余内容]` */
export function splitFirstParam(inner: string): { param: string; content: string } {
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "|" || inner[i] === "\u0001") {
      return { param: inner.slice(0, i).trim(), content: inner.slice(i + 1) };
    }
  }
  return { param: inner.trim(), content: "" };
}

/**
 * 按深度 0 的分隔符把 `inner` 切成 `n + 1` 段：前 n 段是参数，最后一段是内容。
 * 分隔符数量不足 n 时返回 null。
 */
export function splitParams(inner: string, n: number): string[] | null {
  let depth = 0;
  let seps = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "{" && inner[i + 1] === "{") { depth++; i++; continue; }
    if (ch === "}" && inner[i + 1] === "}") { depth--; i++; continue; }
    if (depth === 0 && (ch === "|" || ch === "\u0001")) seps++;
  }
  if (seps < n) return null;

  const parts: string[] = [];
  depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length && parts.length < n; i++) {
    const ch = inner[i];
    if (ch === "{" && inner[i + 1] === "{") { depth++; i++; continue; }
    if (ch === "}" && inner[i + 1] === "}") { depth--; i++; continue; }
    if (depth === 0 && (ch === "|" || ch === "\u0001")) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts;
}

/**
 * 内容是否不能安全写成模板。返回原因字符串或 null（安全）。
 */
export function templateUnsafeReason(text: string): string | null {
  if (text.includes("\u0001")) return "含表格管道占位符";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{" && text[i + 1] === "{") {
      depth++;
      i++;
      continue;
    }
    if (text[i] === "}" && text[i + 1] === "}") {
      depth--;
      i++;
      if (depth < 0) return "花括号不配平";
      continue;
    }
    if (text[i] === "|" && depth === 0) return "含模板外的 |";
  }
  return depth === 0 ? null : "花括号不配平";
}

/** 找出深度 0 的第一个分隔符 */
export function findTopLevelSeparator(text: string): { index: number; char: string } | null {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{" && text[i + 1] === "{") {
      depth++;
      i++;
      continue;
    }
    if (text[i] === "}" && text[i + 1] === "}") {
      depth--;
      i++;
      continue;
    }
    if (depth === 0 && (text[i] === "|" || text[i] === "\u0001" || text[i] === ":")) {
      return { index: i, char: text[i] };
    }
  }
  return null;
}

/**
 * 解析 `{{Ruby|本体|读音}}`（或 `:` / `\u0001` 分隔）的内部文本。
 * 严格要求恰好两段（本体与读音均非空、不含额外顶层分隔符、不含未翻转的嵌套模板）。
 */
export function parseRubyInner(inner: string): { base: string; rt: string } | null {
  if (inner.includes("{{") || inner.includes("}}")) return null;
  const sep = findTopLevelSeparator(inner);
  if (!sep) return null;
  const base = inner.slice(0, sep.index).trim();
  const rest = inner.slice(sep.index + 1);
  if (findTopLevelSeparator(rest) !== null) return null;
  const rt = rest.trim();
  if (!base || !rt) return null;
  return { base, rt };
}

/**
 * 判断一段完整 `{{...}}` 模板源码是否合法（供源码模式、即时渲染、静态博客三端共用同一判据）。
 */
export function isValidTemplateSource(text: string): boolean {
  return (
    withProtectedCodeAndMath(text, (masked) => (isValidTemplateMasked(masked) ? "1" : "0")) === "1"
  );
}

function isValidTemplateMasked(text: string): boolean {
  const m = matchTemplateAt(text, 0);
  if (!m || m.end !== text.length) return false;

  if (m.name === "Ruby") {
    const flipped = flipRubyBaseTemplate(m);
    if (flipped) return isValidTemplateMasked(flipped);
    return parseRubyInner(m.inner) !== null;
  }

  let content = "";
  if (m.name === "Hilite") {
    const { param, content: c } = splitFirstParam(m.inner);
    if (!decodeColorParam(param, HIGHLIGHT_COLORS) || !c) return false;
    content = c;
  } else if (m.name === "Color") {
    const { param, content: c } = splitFirstParam(m.inner);
    if (!decodeColorParam(param, TEXT_COLORS) || !c) return false;
    content = c;
  } else if (m.name === "Font") {
    const { param, content: c } = splitFirstParam(m.inner);
    if (!decodeFontParam(param) || !c) return false;
    content = c;
  } else {
    // Straight / Wavy / Double / Dashed / Dotted
    const parts = splitParams(m.inner, 2);
    if (!parts) return false;
    const [colorParam, widthParam, c] = parts;
    const rawColor = colorParam.trim();
    if (rawColor && !decodeColorParam(rawColor, TEXT_COLORS)) return false;
    const width = widthParam.trim();
    if (width && !UNDERLINE_WIDTH_RE.test(width)) return false;
    if (!c) return false;
    content = c;
  }

  // 检查内容中嵌套的已知模板是否全部合法
  let i = 0;
  while (i < content.length) {
    if (content.charCodeAt(i) === 123 && content.charCodeAt(i + 1) === 123) {
      const nested = matchTemplateAt(content, i);
      if (nested) {
        if (!isValidTemplateMasked(content.slice(nested.start, nested.end))) return false;
        i = nested.end;
        continue;
      }
      const err = matchTemplateErrorAt(content, i);
      if (err) return false;
    }
    i++;
  }
  return true;
}

const HTML_TAG_AT_RE = /^<\/?[A-Za-z][^>\n]*>/;

/**
 * 渲染 `==高亮==` 简写（编辑器加载与静态博客渲染共用）：
 * - 允许内部包含单个 `=`（如模板先渲染出的 `<ruby class="md-ruby">...</ruby>`、`<span data-color="...">` 或 `a = b`）；
 * - 跳过 HTML 标签内部属性，且严格排除 `===` 边界与首尾空白。
 */
export function rewriteMarkShorthand(
  text: string,
  openTag = '<mark class="md-hilite">',
  closeTag = "</mark>",
): string {
  if (!text.includes("==")) return text;
  let out = "";
  let i = 0;

  while (i < text.length) {
    if (text[i] === "<") {
      const tagMatch = HTML_TAG_AT_RE.exec(text.slice(i));
      if (tagMatch) {
        out += tagMatch[0];
        i += tagMatch[0].length;
        continue;
      }
    }

    if (
      text[i] === "=" &&
      text[i + 1] === "=" &&
      text[i - 1] !== "=" &&
      text[i + 2] !== "=" &&
      i + 2 < text.length &&
      !/\s/.test(text[i + 2])
    ) {
      let j = i + 2;
      let closeIdx = -1;
      while (j < text.length && text[j] !== "\n") {
        if (text[j] === "<") {
          const tagMatch = HTML_TAG_AT_RE.exec(text.slice(j));
          if (tagMatch) {
            j += tagMatch[0].length;
            continue;
          }
        }
        if (text[j] === "=" && text[j + 1] === "=") {
          if (text[j - 1] === "=" || text[j + 2] === "=") {
            while (j < text.length && text[j] === "=") j++;
            continue;
          }
          if (j > i + 2 && !/\s/.test(text[j - 1])) {
            closeIdx = j;
          }
          break;
        }
        j++;
      }
      if (closeIdx > i + 2) {
        out += `${openTag}${text.slice(i + 2, closeIdx)}${closeTag}`;
        i = closeIdx + 2;
        continue;
      }
    }

    out += text[i++];
  }

  return out;
}

/**
 * Ruby 的本体恰好是一个完整模板时，翻转嵌套方向：
 * `{{Ruby|{{Hilite|yellow|漢字}}|かんじ}}` → `{{Hilite|yellow|{{Ruby|漢字|かんじ}}}}`
 */
function flipRubyBaseTemplate(m: TemplateMatch): string | null {
  if (m.name !== "Ruby") return null;
  const sep = findTopLevelSeparator(m.inner);
  if (!sep) return null;
  const baseRaw = m.inner.slice(0, sep.index).trim();
  const rest = m.inner.slice(sep.index + 1);
  const innerTmpl = matchTemplateAt(baseRaw, 0);
  if (!innerTmpl || innerTmpl.end !== baseRaw.length || innerTmpl.name === "Ruby") return null;
  const rt = rest.trim();
  if (!rt || findTopLevelSeparator(rt)) return null;
  const { param, content } = splitFirstParam(innerTmpl.inner);
  if (!content) return null;
  return `{{${innerTmpl.name}${sep.char}${param}${sep.char}{{Ruby${sep.char}${content}${sep.char}${rt}}}}}`;
}

function templateErrorReason(raw: string, name: string): string {
  return name === "Ruby" && raw.includes("{{", 4)
    ? "⚠ 错误：本体里不能再放模板"
    : "⚠ 错误：模板写法无法解析";
}

function matchTemplateErrorAt(text: string, pos: number): { html: string; end: number } | null {
  if (text.charCodeAt(pos) !== 123 || text.charCodeAt(pos + 1) !== 123) return null;
  const head = /^\{\{\s*(Ruby|Color|Hilite|Font|Straight|Wavy|Double|Dashed|Dotted)\b/.exec(text.slice(pos));
  if (!head) return null;
  const closeIdx = text.indexOf("}}", pos);
  const newlineIdx = text.indexOf("\n", pos);
  const endsAtNewline = newlineIdx >= 0 && (closeIdx < 0 || newlineIdx < closeIdx);
  const end = endsAtNewline ? newlineIdx : closeIdx >= 0 ? closeIdx + 2 : text.length;
  const raw = text.slice(pos, end);
  const reason = templateErrorReason(raw, head[1]);
  const safe = raw.replace(/\u0001/g, "|").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return { html: `<span data-template-error data-reason="${reason}">${safe}</span>`, end };
}

/**
 * 占位符保护：将文本中的行内代码段（`` `...` ``）与行内数学公式（`$...$`）临时替换为
 * 私用区占位符后再执行 `fn`，执行完毕后原样还原。
 *
 * 相比旧版按代码/公式切段分别处理：
 * - 代码段里的 `` `{{Ruby|a|b}}` `` 仍完全不被识别为模板；
 * - 模板内部嵌套 `$w$` / `$|x| > 0$` / `` `code` ``（如 `{{Wavy|||witness $w$ satisfying}}`）
 *   不会把外层 `{{...}}` 截断成两半，且公式里的 `|` / `{{` 也不会干扰模板参数切分。
 */
export function withProtectedCodeAndMath(text: string, fn: (masked: string) => string): string {
  if (!text.includes("`") && !text.includes("$")) return fn(text);

  const slots: string[] = [];
  let masked = "";
  let i = 0;

  while (i < text.length) {
    // 1. 反引号代码段
    if (text[i] === "`") {
      let tickLen = 0;
      while (i + tickLen < text.length && text[i + tickLen] === "`") tickLen++;
      const delim = "`".repeat(tickLen);
      let searchFrom = i + tickLen;
      let closeIdx = -1;
      while ((searchFrom = text.indexOf(delim, searchFrom)) !== -1) {
        let end = searchFrom + tickLen;
        while (end < text.length && text[end] === "`") end++;
        if (end - searchFrom === tickLen) {
          closeIdx = searchFrom;
          break;
        }
        searchFrom = end;
      }
      if (closeIdx >= 0) {
        const idx = slots.push(text.slice(i, closeIdx + tickLen)) - 1;
        masked += `\uE100${idx}\uE101`;
        i = closeIdx + tickLen;
        continue;
      }
      masked += text.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }

    // 2. 转义字符
    if (text[i] === "\\" && i + 1 < text.length) {
      masked += text[i] + text[i + 1];
      i += 2;
      continue;
    }

    // 3. 行内 $...$ 公式（跳过 $$ 与价格 $5）
    if (
      text[i] === "$" &&
      text[i + 1] !== "$" &&
      (i === 0 || text[i - 1] !== "$") &&
      text[i + 1] !== " " &&
      text[i + 1] !== "\t"
    ) {
      let m = i + 1;
      while ((m = text.indexOf("$", m)) !== -1) {
        let p = m - 1;
        while (p >= 0 && text[p] === "\\") p--;
        if ((m - p) % 2 === 1) break;
        m++;
      }
      if (
        m > i + 1 &&
        text[m - 1] !== " " &&
        text[m - 1] !== "\t" &&
        !(text[m + 1] >= "0" && text[m + 1] <= "9")
      ) {
        const idx = slots.push(text.slice(i, m + 1)) - 1;
        masked += `\uE100${idx}\uE101`;
        i = m + 1;
        continue;
      }
    }

    masked += text[i++];
  }

  const transformed = fn(masked);
  if (slots.length === 0) return transformed;
  return transformed.replace(/\uE100(\d+)\uE101/g, (_full, idxStr: string) => {
    const idx = Number(idxStr);
    return slots[idx] ?? "";
  });
}

/**
 * 递归重写文本里的模板。
 * `options.emitErrors` 默认 true（编辑器与 HTML 渲染一致）；摘要/纯文本提取可设为 false 以保留原文。
 */
export function rewriteTemplates(
  text: string,
  render: (match: TemplateMatch, rewrittenInner: string) => string | null,
  options?: { emitErrors?: boolean },
): string {
  const emitErrors = options?.emitErrors ?? true;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const m = matchTemplateAt(text, i);
    if (!m) {
      if (emitErrors) {
        const err = matchTemplateErrorAt(text, i);
        if (err) {
          out += err.html;
          i = err.end;
          continue;
        }
      }
      out += text[i];
      i++;
      continue;
    }
    const flipped = flipRubyBaseTemplate(m);
    if (flipped) {
      out += rewriteTemplates(flipped, render, options);
      i = m.end;
      continue;
    }
    const innerForRender =
      m.name === "Ruby" ? m.inner : rewriteTemplates(m.inner, render, options);
    const rendered = render(m, innerForRender);
    if (rendered === null) {
      const raw = text.slice(m.start, m.end);
      if (emitErrors && !isValidTemplateMasked(raw)) {
        const reason = templateErrorReason(raw, m.name);
        const safe = raw.replace(/\u0001/g, "|").replace(/&/g, "&amp;").replace(/</g, "&lt;");
        out += `<span data-template-error data-reason="${reason}">${safe}</span>`;
      } else {
        out += raw;
      }
      i = m.end;
      continue;
    }
    out += rendered;
    i = m.end;
  }
  return out;
}

/** 错误块 HTML */
export function templateErrorHtml(raw: string, name: TemplateName): string {
  const reason = templateErrorReason(raw, name);
  const safe = raw.replace(/\u0001/g, "|").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return `<span data-template-error data-reason="${reason}">${safe}</span>`;
}

/** 坏模板终点位置 */
export function templateErrorEndAt(text: string, pos: number): number | null {
  return matchTemplateErrorAt(text, pos)?.end ?? null;
}

// ── 颜色与样式编解码 ───────────────────────────────────────────────────────

export interface PaletteEntry {
  id: string;
  color: string;
}

export function escAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function encodeColorParam(color: string, palette: PaletteEntry[]): string {
  const c = String(color ?? "").trim();
  const hit = palette.find((p) => p.color.toLowerCase() === c.toLowerCase());
  return hit ? hit.id : c;
}

const COLOR_PARAM_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]+|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/;
const NON_COLOR_KEYWORDS = new Set([
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
  "currentcolor",
  "transparent",
]);

/** 剥离 CSS 声明值末尾的 `!important` 并去首尾空白 */
export function stripCssImportant(value: string): string {
  return String(value ?? "").replace(/\s*!important\s*$/i, "").trim();
}

export function decodeColorParam(param: string, palette: PaletteEntry[]): string | null {
  const p = String(param ?? "").trim();
  if (!p) return null;
  const hit = palette.find((c) => c.id === p);
  if (hit) return hit.color;
  if (NON_COLOR_KEYWORDS.has(p.toLowerCase())) return null;
  return COLOR_PARAM_RE.test(p) ? p : null;
}

export function normalizePaletteColor(color: string, palette: PaletteEntry[]): string {
  const c = String(color ?? "").trim();
  const hit = palette.find((p) => p.id === c);
  return hit ? hit.color : c;
}

export function toTranslucentColor(color: string, alpha = 0.38): string {
  const c = color.trim();
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (m) {
    const hex = m[1].length === 3 ? m[1].split("").map((ch) => ch + ch).join("") : m[1];
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return `color-mix(in srgb, ${c} ${Math.round(alpha * 100)}%, transparent)`;
}

export function colorTemplateHtml(color: string, inner: string): string {
  return `<span data-color="${escAttr(color)}">${inner}</span>`;
}

export function colorHtmlTags(color: string | null | undefined, palette: PaletteEntry[]): [string, string] {
  return [color ? `<span data-color="${escAttr(normalizePaletteColor(color, palette))}">` : "<span>", "</span>"];
}

export function hiliteHtmlTags(color: string | null | undefined, palette: PaletteEntry[]): [string, string] {
  return [color ? `<mark data-color="${escAttr(normalizePaletteColor(color, palette))}">` : "<mark>", "</mark>"];
}

export function hiliteTemplateHtml(color: string, inner: string): string {
  return `<mark data-color="${escAttr(color)}">${inner}</mark>`;
}

const FONT_FAMILY_PARAM_RE = /^[\p{L}\p{N} _\-'",]+$/u;

export function decodeFontParam(param: string): string | null {
  const p = String(param ?? "").trim();
  if (!p || !FONT_FAMILY_PARAM_RE.test(p)) return null;
  return p;
}

export function fontTemplateHtml(family: string, inner: string): string {
  return `<span data-font="${escAttr(family)}">${inner}</span>`;
}

export function fontHtmlTags(family: string | null | undefined): [string, string] {
  return [family ? `<span data-font="${escAttr(family)}">` : "<span>", "</span>"];
}

export type UnderlineStyle = "straight" | "wavy" | "double" | "dashed" | "dotted";

export const UNDERLINE_WIDTH_RE = /^\d+(?:\.\d+)?(?:px|em|rem)?$/;

export function underlineWidthToCss(width: string | null | undefined): string {
  const w = String(width ?? "").trim();
  if (!w) return "2px";
  if (/^\d+(?:\.\d+)?$/.test(w)) return `${w}px`;
  return UNDERLINE_WIDTH_RE.test(w) ? w : "2px";
}

/** 下划线样式的行内 CSS（编辑器与静态博客共用） */
export function buildUnderlineCss(
  style: UnderlineStyle,
  color: string,
  width: string | null | undefined,
): string {
  const t = underlineWidthToCss(width);
  if (style === "wavy") {
    return [
      "text-decoration-line: underline",
      "text-decoration-style: wavy",
      `text-decoration-color: ${color}`,
      `text-decoration-thickness: ${t}`,
      "text-underline-offset: .18em",
      "text-decoration-skip-ink: none",
    ].join("; ");
  }
  const borderWidth = style === "double" ? `max(3px, ${t})` : t;
  const borderStyle = style === "straight" ? "solid" : style;
  return [`border-bottom: ${borderWidth} ${borderStyle} ${color}`, "padding-bottom: .12em"].join("; ");
}

export function underlineTemplateHtml(
  style: UnderlineStyle,
  color: string | null,
  width: string | null,
  inner: string,
): string {
  const attrs = [
    `class="md-underline"`,
    `data-style="${style}"`,
    color ? `data-color="${escAttr(color)}"` : "",
    width ? `data-width="${escAttr(width)}"` : "",
  ].filter(Boolean).join(" ");
  return `<span ${attrs}>${inner}</span>`;
}

export function underlineHtmlTags(
  style: UnderlineStyle,
  color: string | null | undefined,
  width: string | null | undefined,
): [string, string] {
  const attrs = [
    'class="md-underline"',
    `data-style="${style}"`,
    color ? `data-color="${escAttr(color)}"` : "",
    width ? `data-width="${escAttr(width)}"` : "",
  ].filter(Boolean).join(" ");
  return [`<span ${attrs}>`, "</span>"];
}
