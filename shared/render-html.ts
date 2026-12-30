/**
 * 统一的 `.tydora` Markdown → 静态博客正文 HTML 渲染器（零 DOM / 零 Tauri / 零浏览器依赖）。
 *
 * 完整还原 Tydora 语法：
 * - `{{Hilite|id|文字}}`、`{{Color|id|文字}}`、`{{Font|family|文字}}`
 * - `{{Straight|c|w|文字}}`、`{{Wavy|c|w|文字}}`、`{{Double|...}}`、`{{Dashed|...}}`、`{{Dotted|...}}`
 * - `{{Ruby|漢字|かんじ}}`（含表格内管道保护与嵌套翻转）
 * - `==高亮==`、行内 `$...$` 与块级 `$$...$$`（KaTeX 服务端预渲染）
 * - 围栏代码块（lowlight 语法高亮 + 语言标签 + 一键复制按钮）
 * - GFM 表格（横向滚动容器）、任务列表、15 种 Callout（含 `-`/`+` 原生 `<details>` 折叠）
 * - `[[双链]]`、正文标题锚点与目录（TOC）同步输出；正文 `#tag` 保持普通文本
 */

import MarkdownIt from "markdown-it";
import katex from "katex";
import { common, createLowlight } from "lowlight";
import sanitizeHtml from "sanitize-html";
import { HIGHLIGHT_COLORS, TEXT_COLORS } from "./palette";
import {
  buildUnderlineCss,
  decodeColorParam,
  decodeFontParam,
  escAttr,
  matchTemplateAt,
  normalizePaletteColor,
  parseRubyInner,
  rewriteMarkShorthand,
  rewriteTemplates,
  splitFirstParam,
  splitParams,
  toTranslucentColor,
  UNDERLINE_WIDTH_RE,
  withProtectedCodeAndMath,
  type UnderlineStyle,
} from "./markdown-templates";
import {
  countMarkdownWords,
  estimateReadingMinutes,
  extractExcerpt,
  normalizeHeadingText,
  splitFrontmatter,
} from "./tydora-format";
import { extractFrontmatterTags, extractLatexPreamble } from "./frontmatter-format";
import { parseLatexPreamble, type LatexMacroMap } from "./latex-preamble";
import { decodePaperRef, PAPER_REF_SCHEME, type PaperRefAnchor } from "./paper-format";
import type { ArticleTitleSource } from "./article-title";

const lowlight = createLowlight(common);

export interface ArticleTocItem {
  id: string;
  level: number;
  text: string;
}

export interface RenderOptions {
  /** 统一解析后的文章展示标题 */
  title?: string;
  /** 仅 h1 来源会在 token 阶段隐藏对应正文标题 */
  titleSource?: ArticleTitleSource;
  /** 原始 Markdown 中被选中 H1 的 1-based 起始行 */
  headingLine?: number | null;
  /** 部署路径前缀（prod 为 ""，demo 为 "/demo"） */
  basePath?: string;
  /** 标题锚点 ID 前缀；Slides 逐页渲染时用于保证整个 Deck 内唯一 */
  headingIdPrefix?: string;
  /** `[[WikiLink]]` 目标解析函数，返回链接 URL 或 null */
  wikiLinkResolver?: (target: string) => string | null;
  /** 已按部署前缀解析且经过校验的论文 PDF URL */
  paper?: {
    pdfUrl: string;
  };
  /** 外部注入的 LaTeX 导言区（如 Slides 整份演示文稿级 `latex` 字段） */
  latexPreamble?: string;
}

export interface RenderedArticle {
  html: string;
  toc: ArticleTocItem[];
  words: number;
  readingMinutes: number;
  excerpt: string;
  tags: string[];
  hasMath: boolean;
  paperAnchors: PaperRefAnchor[];
  /** 同一 ID 对应不同 Anchor 内容时保留首次出现，并在此报告冲突 ID */
  paperAnchorConflicts: string[];
}

// ── 工具函数 ────────────────────────────────────────────────────────────────

function escHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface HastNode {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function hastToHtml(node: HastNode): string {
  if (node.type === "text") {
    return escHtml(node.value ?? "");
  }
  if (node.type === "root") {
    return (node.children ?? []).map(hastToHtml).join("");
  }
  if (node.type === "element" && node.tagName) {
    const classNames = node.properties?.className;
    const cls = Array.isArray(classNames)
      ? classNames.map(String).join(" ")
      : typeof classNames === "string"
        ? classNames
        : "";
    const attr = cls ? ` class="${escAttr(cls)}"` : "";
    const inner = (node.children ?? []).map(hastToHtml).join("");
    return `<${node.tagName}${attr}>${inner}</${node.tagName}>`;
  }
  return "";
}

function highlightCode(code: string, lang: string): { html: string; langClass: string } {
  const cleanLang = lang.trim().toLowerCase().split(/\s+/)[0] || "";
  if (cleanLang && lowlight.registered(cleanLang)) {
    try {
      const tree = lowlight.highlight(cleanLang, code) as unknown as HastNode;
      return { html: hastToHtml(tree), langClass: `language-${escAttr(cleanLang)}` };
    } catch {
      // fallback to plain escaped code
    }
  }
  return {
    html: escHtml(code),
    langClass: cleanLang ? `language-${escAttr(cleanLang)}` : "language-text",
  };
}

// ── 表格内模板管道保护（与 ruby.ts / markdown-templates.ts 保持一致） ──────

function protectTemplatePipesInSource(src: string): string {
  if (!src.includes("{{")) return src;
  const lines = src.split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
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
    if (!raw.includes("{{") || !raw.includes("|")) continue;

    lines[li] = withProtectedCodeAndMath(raw, (seg) => {
      let out = "";
      let i = 0;
      while (i < seg.length) {
        const m = matchTemplateAt(seg, i);
        if (m) {
          const slice = seg.slice(m.start, m.end).replace(/\|/g, "\u0001");
          out += slice;
          i = m.end;
        } else {
          out += seg[i++];
        }
      }
      return out;
    });
  }
  return lines.join("\n");
}

// ── Tydora 模板渲染（Hilite / Color / Font / Underlines / Ruby / ==mark==） ──

const UNDERLINE_STYLE_BY_NAME: Record<string, UnderlineStyle> = {
  Straight: "straight",
  Wavy: "wavy",
  Double: "double",
  Dashed: "dashed",
  Dotted: "dotted",
};

function renderTydoraTemplatesInText(text: string): string {
  return withProtectedCodeAndMath(text, (segment) => {
    let rewritten = segment;
    if (rewritten.includes("{{")) {
      rewritten = rewriteTemplates(rewritten, (match, inner) => {
        switch (match.name) {
          case "Hilite": {
            const { param, content } = splitFirstParam(inner);
            const color = decodeColorParam(param, HIGHLIGHT_COLORS);
            if (!color) return null;
            const bg = toTranslucentColor(color);
            return `<mark class="md-hilite" data-color="${escAttr(color)}" style="background-color: ${escAttr(bg)}; --hilite-bg: ${escAttr(bg)}">${content}</mark>`;
          }
          case "Color": {
            const { param, content } = splitFirstParam(inner);
            const color = decodeColorParam(param, TEXT_COLORS);
            if (!color) return null;
            return `<span class="md-color" data-color="${escAttr(color)}" style="color: ${escAttr(color)}">${content}</span>`;
          }
          case "Font": {
            const { param, content } = splitFirstParam(inner);
            const family = decodeFontParam(param);
            if (!family) return null;
            return `<span class="md-font" data-font="${escAttr(family)}" style="font-family: ${escAttr(family)}">${content}</span>`;
          }
          case "Straight":
          case "Wavy":
          case "Double":
          case "Dashed":
          case "Dotted": {
            const style = UNDERLINE_STYLE_BY_NAME[match.name];
            const parts = splitParams(inner, 2);
            if (!parts) return null;
            const [colorParam, widthParam, content] = parts;
            const rawColor = colorParam.trim();
            const color = rawColor ? decodeColorParam(rawColor, TEXT_COLORS) : null;
            if (rawColor && !color) return null;
            const width = widthParam.trim();
            if (width && !UNDERLINE_WIDTH_RE.test(width)) return null;
            const css = buildUnderlineCss(style, color || "var(--accent)", width || null);
            const attrs = [
              'class="md-underline"',
              `data-style="${style}"`,
              color ? `data-color="${escAttr(color)}"` : "",
              width ? `data-width="${escAttr(width)}"` : "",
              `style="${escAttr(css)}"`,
            ]
              .filter(Boolean)
              .join(" ");
            return `<span ${attrs}>${content}</span>`;
          }
          case "Ruby": {
            // 严格要求两段（本体|读音）且不含额外分隔符或未翻转的嵌套模板，否则返回 null 退回错误块
            const parsed = parseRubyInner(match.inner);
            if (!parsed) return null;
            return `<ruby class="md-ruby">${escHtml(parsed.base)}<rp>(</rp><rt>${escHtml(parsed.rt)}</rt><rp>)</rp></ruby>`;
          }
          default:
            return null;
        }
      });
    }

    // 支持 ==高亮== 简写（兼容内部已渲染的 <ruby class="md-ruby"> / <span ...> 等含单 `=` 的 HTML）
    if (rewritten.includes("==")) {
      rewritten = rewriteMarkShorthand(rewritten);
    }

    // 补全退回 HTML 形式保存的 mark/span 的行内 style；源码继续只保留数据属性。
    if (rewritten.includes("data-color=") || rewritten.includes("md-underline") || rewritten.includes("data-font=")) {
      rewritten = hydrateFallbackHtmlTags(rewritten);
    }

    return rewritten;
  });
}

function hydrateFallbackHtmlTags(text: string): string {
  // <mark data-color="...">
  let out = text.replace(/<mark\b([^>]*)>/gi, (full, attrs: string) => {
    if (/\bstyle\s*=/i.test(attrs)) return full;
    const cm = attrs.match(/\bdata-color\s*=\s*"([^"]+)"/i);
    if (!cm) return full;
    const color = normalizePaletteColor(cm[1], HIGHLIGHT_COLORS);
    const bg = toTranslucentColor(color);
    const cls = /\bclass\s*=/i.test(attrs) ? "" : ' class="md-hilite"';
    return `<mark${cls}${attrs} style="background-color: ${escAttr(bg)}; --hilite-bg: ${escAttr(bg)}">`;
  });

  // <span class="md-underline" data-style="...">
  out = out.replace(/<span\b([^>]*)>/gi, (full, attrs: string) => {
    if (/\bstyle\s*=/i.test(attrs)) return full;
    if (/\bmd-underline\b/.test(attrs)) {
      const sm = attrs.match(/\bdata-style\s*=\s*"([^"]+)"/i);
      const style = (sm?.[1] || "straight") as UnderlineStyle;
      const cm = attrs.match(/\bdata-color\s*=\s*"([^"]+)"/i);
      const wm = attrs.match(/\bdata-width\s*=\s*"([^"]+)"/i);
      const color = cm ? normalizePaletteColor(cm[1], TEXT_COLORS) : "var(--accent)";
      const css = buildUnderlineCss(style, color, wm?.[1] ?? null);
      return `<span${attrs} style="${escAttr(css)}">`;
    }
    const cm = attrs.match(/\bdata-color\s*=\s*"([^"]+)"/i);
    if (cm) {
      const color = normalizePaletteColor(cm[1], TEXT_COLORS);
      const cls = /\bclass\s*=/i.test(attrs) ? "" : ' class="md-color"';
      return `<span${cls}${attrs} style="color: ${escAttr(color)}">`;
    }
    const fm = attrs.match(/\bdata-font\s*=\s*"([^"]+)"/i);
    if (fm) {
      const rawFont = fm[1]
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&");
      const family = decodeFontParam(rawFont);
      if (family) {
        return `<span${attrs} style="font-family: ${escAttr(family)}">`;
      }
    }
    return full;
  });

  return out;
}

// ── PaperRef 行内语法（保留可见 label，完整 Anchor 仅进入 Manifest） ────────

function unescapePaperRefLabel(raw: string): string {
  return raw.replace(/\\([\\[\]])/g, "$1");
}

function paperRefInlineRule(state: any, silent: boolean) {
  if (state.linkLevel > 0 || state.src[state.pos] !== "[") return false;
  const schemeMarker = `](${PAPER_REF_SCHEME}`;
  let labelClose = -1;
  for (let pos = state.pos + 1; pos < state.src.length; pos++) {
    if (state.src[pos] === "\\") {
      pos++;
      continue;
    }
    if (state.src.startsWith(schemeMarker, pos)) {
      labelClose = pos;
      break;
    }
  }
  if (labelClose < 0) return false;

  const payloadStart = labelClose + schemeMarker.length;
  const payloadEnd = state.src.indexOf(")", payloadStart);
  if (payloadEnd < 0) return false;
  const rawLabel = unescapePaperRefLabel(state.src.slice(state.pos + 1, labelClose)).trim();
  const anchor = decodePaperRef(state.src.slice(payloadStart, payloadEnd));
  if (!silent) {
    const token = state.push("paper_ref", "", 0);
    token.meta = { anchor, label: rawLabel };
  }
  state.pos = payloadEnd + 1;
  return true;
}

// ── KaTeX 数学插件（与 src/Editor/extensions/math.ts 同规则） ──────────────

function isValidMathDelim(state: any, pos: number) {
  const max = state.posMax;
  let canOpen = true;
  let canClose = true;
  const prevChar = pos > 0 ? state.src.charCodeAt(pos - 1) : -1;
  const nextChar = pos + 1 <= max ? state.src.charCodeAt(pos + 1) : -1;
  if (prevChar === 32 || prevChar === 9 || (nextChar >= 48 && nextChar <= 57)) {
    canClose = false;
  }
  if (nextChar === 32 || nextChar === 9) {
    canOpen = false;
  }
  return { canOpen, canClose };
}

function mathInlineRule(state: any, silent: boolean) {
  if (state.src[state.pos] !== "$") return false;
  if (state.src[state.pos + 1] === "$") return false;
  if (state.pos > 0 && state.src[state.pos - 1] === "$") return false;

  const res = isValidMathDelim(state, state.pos);
  if (!res.canOpen) {
    if (!silent) state.pending += "$";
    state.pos += 1;
    return true;
  }

  const start = state.pos + 1;
  let match = start;
  while ((match = state.src.indexOf("$", match)) !== -1) {
    let pos = match - 1;
    while (state.src[pos] === "\\") pos -= 1;
    if ((match - pos) % 2 === 1) break;
    match += 1;
  }

  if (match === -1) {
    if (!silent) state.pending += "$";
    state.pos = start;
    return true;
  }
  if (match - start === 0) {
    if (!silent) state.pending += "$$";
    state.pos = start + 1;
    return true;
  }

  const resClose = isValidMathDelim(state, match);
  if (!resClose.canClose) {
    if (!silent) state.pending += "$";
    state.pos = start;
    return true;
  }

  if (!silent) {
    const token = state.push("math_inline", "math", 0);
    token.markup = "$";
    token.content = state.src.slice(start, match);
  }
  state.pos = match + 1;
  return true;
}

function mathBlockRule(state: any, start: number, end: number, silent: boolean) {
  let next = start;
  let lastPos = 0;
  let found = false;
  let pos = state.bMarks[start] + state.tShift[start];
  let max = state.eMarks[start];
  let lastLine = "";

  if (pos + 2 > max) return false;
  if (state.src.slice(pos, pos + 2) !== "$$") return false;

  pos += 2;
  let firstLine = state.src.slice(pos, max);

  let singleLine = false;
  if (firstLine.trim().slice(-2) === "$$") {
    firstLine = firstLine.trim().slice(0, -2);
    found = true;
    singleLine = true;
  }

  while (!found) {
    next++;
    if (next >= end) break;
    pos = state.bMarks[next] + state.tShift[next];
    max = state.eMarks[next];
    if (pos < max && state.tShift[next] < state.blkIndent) break;
    if (state.src.slice(pos, max).trim().slice(-2) === "$$") {
      lastPos = state.src.slice(0, max).lastIndexOf("$$");
      lastLine = state.src.slice(pos, lastPos);
      found = true;
    }
  }

  if (!found) return false;
  if (silent) return true;

  state.line = next + 1;
  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.content =
    (firstLine && firstLine.trim() ? firstLine + (singleLine ? "" : "\n") : "") +
    state.getLines(start + 1, next, state.tShift[start], true) +
    (lastLine && lastLine.trim() ? lastLine : "");
  token.map = [start, state.line];
  token.markup = "$$";
  return true;
}

function renderKatex(latex: string, displayMode: boolean, macros?: LatexMacroMap): string {
  try {
    return katex.renderToString(latex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      maxExpand: 1000,
      ...(macros ? { macros: { ...macros } } : {}),
    });
  } catch {
    return `<code class="math-error">${escHtml(latex)}</code>`;
  }
}

// ── AST 级 HTML 白名单消毒（替代脆弱正则，彻底防御实体/属性/标签 XSS） ──────

const SAFE_CSS_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|color-mix\(in srgb,\s*(?:#[0-9a-fA-F]{3,8}|var\(--[a-z0-9-]+\))\s+\d{1,3}%,\s*transparent\)|var\(--[a-z0-9-]+\))$/i;

const SAFE_CSS_LENGTH_RE = /^(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem)$/i;

const SAFE_BORDER_BOTTOM_RE =
  /^(?:max\(\d+(?:\.\d+)?(?:px|em|rem),\s*\d+(?:\.\d+)?(?:px|em|rem)\)|(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem))\s+(?:solid|double|dashed|dotted)\s+(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|var\(--[a-z0-9-]+\))$/i;

const SAFE_FONT_FAMILY_RE = /^[\p{L}\p{N} _\-'",]+$/u;

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "br",
    "hr",
    "blockquote",
    "pre",
    "code",
    "ul",
    "ol",
    "li",
    "dl",
    "dt",
    "dd",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "th",
    "td",
    "colgroup",
    "col",
    "caption",
    "div",
    "span",
    "a",
    "img",
    "strong",
    "b",
    "em",
    "i",
    "s",
    "del",
    "ins",
    "u",
    "sub",
    "sup",
    "kbd",
    "abbr",
    "cite",
    "small",
    "figure",
    "figcaption",
    "mark",
    "ruby",
    "rt",
    "rp",
    "details",
    "summary",
    "button",
    "input",
  ],
  allowedAttributes: {
    "*": ["class", "id", "title", "aria-label", "aria-hidden"],
    a: ["href", "target", "rel", "class", "title", "aria-label", "data-paper-anchor"],
    img: ["src", "alt", "title", "width", "height", "loading", "decoding", "class"],
    div: ["class", "data-lang", "tabindex", "role"],
    mark: ["class", "data-color", "style"],
    span: [
      "class",
      "data-color",
      "data-font",
      "data-style",
      "data-width",
      "data-template-error",
      "data-reason",
      "data-paper-anchor",
      "style",
    ],
    p: ["class", "style"],
    th: ["colspan", "rowspan", "align", "style"],
    td: ["colspan", "rowspan", "align", "style"],
    ol: ["start", "class"],
    details: ["class", "open"],
    summary: ["class"],
    button: ["type", "class", "data-copy-code"],
    input: ["type", "class", "disabled", "checked", "aria-label"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: {
    a: ["http", "https", "mailto"],
    img: ["http", "https"],
  },
  allowedSchemesAppliedToAttributes: ["href", "src"],
  allowProtocolRelative: false,
  allowedStyles: {
    mark: {
      "background-color": [SAFE_CSS_COLOR_RE],
      "--hilite-bg": [SAFE_CSS_COLOR_RE],
    },
    span: {
      color: [SAFE_CSS_COLOR_RE],
      "font-family": [SAFE_FONT_FAMILY_RE],
      "text-decoration-line": [/^underline$/i],
      "text-decoration-style": [/^(?:wavy|solid|double|dashed|dotted)$/i],
      "text-decoration-color": [SAFE_CSS_COLOR_RE],
      "text-decoration-thickness": [SAFE_CSS_LENGTH_RE],
      "text-underline-offset": [SAFE_CSS_LENGTH_RE],
      "text-decoration-skip-ink": [/^(?:none|auto|all)$/i],
      "border-bottom": [SAFE_BORDER_BOTTOM_RE],
      "padding-bottom": [SAFE_CSS_LENGTH_RE],
    },
    p: {
      "text-align": [/^(?:left|right|center|justify)$/i],
    },
    th: {
      "text-align": [/^(?:left|right|center|justify)$/i],
    },
    td: {
      "text-align": [/^(?:left|right|center|justify)$/i],
    },
  },
  transformTags: {
    a: (tagName, attribs) => {
      const next: Record<string, string> = { ...attribs };
      if (next.target === "_blank") {
        next.rel = "noopener noreferrer";
      }
      return { tagName, attribs: next };
    },
    button: (tagName, attribs): sanitizeHtml.Tag => {
      // 仅允许代码块复制按钮，防止用户注入任意可交互按钮
      if (!Object.prototype.hasOwnProperty.call(attribs, "data-copy-code")) {
        return { tagName: "span", attribs: {} };
      }
      return {
        tagName,
        attribs: {
          type: "button",
          class: "code-block-copy",
          "data-copy-code": "",
        },
      };
    },
    input: (tagName, attribs): sanitizeHtml.Tag => {
      // 仅放行只读任务列表复选框
      if (attribs.type !== "checkbox" || !attribs.class?.includes("task-checkbox")) {
        return { tagName: "span", attribs: {} };
      }
      const next: sanitizeHtml.Attributes = {
        type: "checkbox",
        class: "task-checkbox",
        disabled: "",
        "aria-label": attribs["aria-label"] || "任务项",
      };
      if (Object.prototype.hasOwnProperty.call(attribs, "checked")) {
        next.checked = "";
      }
      return { tagName, attribs: next };
    },
  },
  disallowedTagsMode: "discard",
};

export function sanitizeRenderedHtml(rawHtml: string, stashInlineMath?: (latex: string) => string): string {
  if (!stashInlineMath) return sanitizeHtml(rawHtml, SANITIZE_OPTIONS);
  return sanitizeHtml(rawHtml, {
    ...SANITIZE_OPTIONS,
    transformTags: {
      ...SANITIZE_OPTIONS.transformTags,
      span(tagName, attribs) {
        // Tiptap 的 HTML 表格不会经过 Markdown 行内规则。仅保留受控的 KaTeX 占位符。
        const latex = attribs["data-latex"];
        if (attribs["data-type"] === "inline-math" && latex?.trim()) {
          return { tagName, attribs: { class: "tydora-math-inline" }, text: stashInlineMath(latex) };
        }
        return { tagName, attribs };
      },
    },
  });
}

const TABLE_SCROLL_OPEN = '<div class="table-scroll" tabindex="0" role="region" aria-label="表格，可横向滚动">';
const TABLE_SCROLL_CLOSE = "</div>";
const TABLE_OR_DIV_TAG_RE = /<(\/?)(table|div)\b[^>]*>/gi;
const TABLE_SCROLL_CLASS_RE = /\bclass\s*=\s*(?:"[^"]*\btable-scroll\b[^"]*"|'[^']*\btable-scroll\b[^']*')/i;

/**
 * 统一为所有顶层 `<table>`（含 GFM 表格与 Tiptap/手写原生 HTML 表格）包裹 `.table-scroll` 容器，
 * 避免裸表格撑破正文容器或溢出屏幕；已处于 `.table-scroll` 内或嵌套表格不重复包裹。
 */
function wrapTablesWithScrollContainer(html: string): string {
  if (!/<table\b/i.test(html)) return html;

  TABLE_OR_DIV_TAG_RE.lastIndex = 0;
  let out = "";
  let lastIndex = 0;
  let tableDepth = 0;
  let wrappedCurrentTable = false;
  let scrollDivDepth = 0;
  const divStack: boolean[] = [];

  let match: RegExpExecArray | null;
  while ((match = TABLE_OR_DIV_TAG_RE.exec(html)) !== null) {
    const full = match[0];
    const isClose = match[1] === "/";
    const tag = match[2].toLowerCase();

    if (tag === "div") {
      if (isClose) {
        if (divStack.pop()) scrollDivDepth--;
      } else {
        const isScrollDiv = TABLE_SCROLL_CLASS_RE.test(full);
        divStack.push(isScrollDiv);
        if (isScrollDiv) scrollDivDepth++;
      }
      continue;
    }

    // tag === "table"
    if (!isClose) {
      if (tableDepth === 0 && scrollDivDepth === 0) {
        out += html.slice(lastIndex, match.index) + TABLE_SCROLL_OPEN;
        lastIndex = match.index;
        wrappedCurrentTable = true;
      }
      tableDepth++;
    } else if (tableDepth > 0) {
      tableDepth--;
      if (tableDepth === 0 && wrappedCurrentTable) {
        const end = match.index + full.length;
        out += html.slice(lastIndex, end) + TABLE_SCROLL_CLOSE;
        lastIndex = end;
        wrappedCurrentTable = false;
      }
    }
  }

  out += html.slice(lastIndex);
  if (wrappedCurrentTable) {
    out += TABLE_SCROLL_CLOSE;
  }
  return out;
}

// ── Callout（15 种类型，与 src/Editor/extensions/callout.ts 同步） ─────────

const CALLOUT_TYPES: Record<string, { icon: string; label: string }> = {
  note: { icon: "ℹ️", label: "Note" },
  tip: { icon: "💡", label: "Tip" },
  important: { icon: "❗", label: "Important" },
  warning: { icon: "⚠️", label: "Warning" },
  caution: { icon: "🚫", label: "Caution" },
  abstract: { icon: "📝", label: "Abstract" },
  info: { icon: "ℹ️", label: "Info" },
  success: { icon: "✅", label: "Success" },
  question: { icon: "❓", label: "Question" },
  failure: { icon: "❌", label: "Failure" },
  danger: { icon: "⛔", label: "Danger" },
  bug: { icon: "🕷", label: "Bug" },
  example: { icon: "📋", label: "Example" },
  quote: { icon: "💬", label: "Quote" },
  faq: { icon: "❔", label: "FAQ" },
};

const CALLOUT_RE = new RegExp(
  `^\\[!(${Object.keys(CALLOUT_TYPES).join("|")})\\]([-+])?(?:[ \\t]+([^\\n]*))?(?:\\n|$)`,
  "i",
);

// ── 行内 [[WikiLink]] 转换（作用于 inline 子 text token） ─────────────────

const INLINE_WIKI_RE = /\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/g;

function transformTextTokens(
  children: any[],
  TokenCtor: any,
  wikiLinkResolver?: (target: string) => string | null,
): any[] {
  const result: any[] = [];
  let inLink = 0;

  for (const child of children) {
    if (child.type === "link_open") {
      inLink++;
      result.push(child);
      continue;
    }
    if (child.type === "link_close") {
      inLink = Math.max(0, inLink - 1);
      result.push(child);
      continue;
    }
    if (inLink > 0 || child.type !== "text" || !child.content.includes("[[")) {
      result.push(child);
      continue;
    }

    const src: string = child.content;
    INLINE_WIKI_RE.lastIndex = 0;
    let last = 0;
    let match: RegExpExecArray | null;
    let matched = false;

    while ((match = INLINE_WIKI_RE.exec(src)) !== null) {
      const idx = match.index;
      matched = true;
      if (idx > last) {
        const t = new TokenCtor("text", "", 0);
        t.content = src.slice(last, idx);
        result.push(t);
      }

      const htmlTok = new TokenCtor("html_inline", "", 0);
      const target = match[1].trim();
      const label = (match[2] || target).trim();
      const href = wikiLinkResolver ? wikiLinkResolver(target) : null;
      htmlTok.content = href
        ? `<a class="wiki-link" href="${escAttr(href)}">${escHtml(label)}</a>`
        : `<span class="wiki-link wiki-link-unresolved">${escHtml(label)}</span>`;
      result.push(htmlTok);
      last = idx + match[0].length;
    }

    if (!matched) {
      result.push(child);
    } else if (last < src.length) {
      const t = new TokenCtor("text", "", 0);
      t.content = src.slice(last);
      result.push(t);
    }
  }

  return result;
}

// ── 主渲染入口 ──────────────────────────────────────────────────────────────

export function renderTydoraMarkdown(rawMd: string, options: RenderOptions = {}): RenderedArticle {
  const basePath = (options.basePath || "").replace(/\/+$/, "");
  const { body: bodyWithoutFm, bodyStartLine } = splitFrontmatter(rawMd);
  const preambleText = options.latexPreamble ?? extractLatexPreamble(rawMd);
  const mathMacros = preambleText ? parseLatexPreamble(preambleText).macros : undefined;
  const protectedSrc = protectTemplatePipesInSource(bodyWithoutFm);
  let selectedHeadingMap: [number, number] | null = null;

  const toc: ArticleTocItem[] = [];
  let hasMath = false;
  const paperAnchors: PaperRefAnchor[] = [];
  const paperAnchorById = new Map<string, PaperRefAnchor>();
  const paperAnchorConflicts = new Set<string>();
  // 服务端受控 KaTeX 片段占位表（规避 sanitize-html 误删 MathML/SVG 根号，同时阻断用户伪造占位符）
  const katexNonce = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const katexPlaceholders = new Map<string, string>();
  const stashKatex = (renderedHtml: string): string => {
    const token = `\uE000TYDORA_KATEX_${katexPlaceholders.size}_${katexNonce}\uE001`;
    katexPlaceholders.set(token, renderedHtml);
    return token;
  };

  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: false,
    breaks: false,
  });

  // 1. 数学与 PaperRef 行内规则
  md.inline.ruler.before("link", "paper_ref", paperRefInlineRule as any);
  md.inline.ruler.after("escape", "math_inline", mathInlineRule as any);
  md.block.ruler.after("blockquote", "math_block", mathBlockRule as any, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.renderer.rules.math_inline = (tokens: any, idx: number) => {
    hasMath = true;
    return stashKatex(`<span class="tydora-math-inline">${renderKatex(tokens[idx].content, false, mathMacros)}</span>`);
  };
  md.renderer.rules.math_block = (tokens: any, idx: number) => {
    hasMath = true;
    return stashKatex(`<div class="tydora-math-block"><div class="tydora-math-scroll">${renderKatex(tokens[idx].content, true, mathMacros)}</div></div>`) + "\n";
  };
  md.renderer.rules.paper_ref = (tokens: any, idx: number) => {
    const anchor = tokens[idx].meta?.anchor as PaperRefAnchor | null;
    if (!anchor) return '<span class="paper-ref paper-ref-invalid">无效论文引用</span>';

    const previous = paperAnchorById.get(anchor.anchorId);
    if (!previous) {
      paperAnchorById.set(anchor.anchorId, anchor);
      paperAnchors.push(anchor);
    } else if (JSON.stringify(previous) !== JSON.stringify(anchor)) {
      paperAnchorConflicts.add(anchor.anchorId);
    }

    const displayLabel = (tokens[idx].meta?.label as string | undefined) || anchor.label;
    const title = escAttr(anchor.quote || displayLabel);
    const id = escAttr(anchor.anchorId);
    const label = escHtml(displayLabel);
    const pdfUrl = options.paper?.pdfUrl || "";
    if (!pdfUrl) {
      return `<span class="paper-ref paper-ref-unavailable" data-paper-anchor="${id}" title="尚未关联 PDF">${label}</span>`;
    }
    const href = escAttr(`${pdfUrl}#page=${anchor.pageIndex + 1}`);
    return `<a href="${href}" class="paper-ref" data-paper-anchor="${id}" title="${title}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  };

  // 2. Core 规则（inline 之前）：Callout 识别、选中 H1 裁剪、任务列表检测、Tydora 行内模板重写
  md.core.ruler.before("inline", "tydora_pre_inline", (state: any) => {
    const tokens: any[] = state.tokens;

    // 2a. 标题来自 H1 时，只裁剪解析器选中的第一个有效顶级 H1
    if (options.titleSource === "h1") {
      for (let i = 0; i < tokens.length - 2; i++) {
        const heading = tokens[i];
        if (heading.type !== "heading_open" || heading.tag !== "h1" || heading.level !== 0) continue;
        const sourceLine = heading.map ? bodyStartLine + heading.map[0] + 1 : null;
        if (options.headingLine != null && sourceLine !== options.headingLine) continue;
        if (tokens[i + 1]?.type !== "inline" || tokens[i + 2]?.type !== "heading_close") continue;
        if (!normalizeHeadingText(tokens[i + 1].content)) continue;
        selectedHeadingMap = heading.map ? [heading.map[0], heading.map[1]] : null;
        tokens.splice(i, 3);
        break;
      }
    }

    // 2b. 识别 Callout blockquote
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== "blockquote_open") continue;
      const pOpen = tokens[i + 1];
      const inlineTok = tokens[i + 2];
      if (!pOpen || pOpen.type !== "paragraph_open" || !inlineTok || inlineTok.type !== "inline") {
        continue;
      }
      const m = inlineTok.content.match(CALLOUT_RE);
      if (!m) continue;

      const type = m[1].toLowerCase();
      const modifier = m[2] || "";
      const customTitle = (m[3] || "").trim();
      const info = CALLOUT_TYPES[type];

      // 找到配对的 blockquote_close
      let depth = 0;
      let closeIdx = -1;
      for (let j = i; j < tokens.length; j++) {
        if (tokens[j].type === "blockquote_open") depth++;
        else if (tokens[j].type === "blockquote_close") {
          depth--;
          if (depth === 0) {
            closeIdx = j;
            break;
          }
        }
      }
      if (closeIdx < 0) continue;

      tokens[i].meta = {
        ...(tokens[i].meta || {}),
        callout: { type, modifier, title: customTitle || info.label, icon: info.icon },
      };
      tokens[closeIdx].meta = {
        ...(tokens[closeIdx].meta || {}),
        calloutFoldable: modifier === "-" || modifier === "+",
      };

      const rest = inlineTok.content.slice(m[0].length);
      if (rest.trim() === "" && tokens[i + 3]?.type === "paragraph_close") {
        // 首段仅有 [!TYPE] 标记 → 移除空首段
        tokens.splice(i + 1, 3);
        closeIdx -= 3;
      } else {
        inlineTok.content = rest;
      }

      // Callout 内换行保留为硬换行（与 src/Editor/extensions/callout.ts 一致）
      for (let k = i + 1; k < closeIdx; k++) {
        if (tokens[k].type === "inline" && typeof tokens[k].content === "string") {
          tokens[k].content = tokens[k].content.replace(/\n/g, "  \n");
        }
      }
    }

    // 2c. 识别任务列表项 (- [ ] / - [x])
    for (let i = 0; i < tokens.length - 2; i++) {
      if (tokens[i].type !== "list_item_open") continue;
      if (tokens[i + 1].type !== "paragraph_open" || tokens[i + 2].type !== "inline") continue;
      const tm = tokens[i + 2].content.match(/^\[([ xX])\]\s+/);
      if (!tm) continue;
      const checked = tm[1].toLowerCase() === "x";
      tokens[i].attrJoin("class", "task-list-item");
      tokens[i + 2].content = tokens[i + 2].content.slice(tm[0].length);
      tokens[i + 2].meta = { ...(tokens[i + 2].meta || {}), taskCheckbox: checked };
      // 给外层 bullet_list_open 补上 task-list 类
      for (let b = i - 1; b >= 0; b--) {
        if (tokens[b].type === "bullet_list_open") {
          tokens[b].attrJoin("class", "task-list");
          break;
        }
        if (tokens[b].type === "ordered_list_open") break;
      }
    }

    // 2d. 标题分配 TOC 锚点 ID + Tydora 行内模板重写
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.type === "heading_open") {
        const level = Number(tok.tag.slice(1));
        const inlineTok = tokens[i + 1];
        if (level >= 2 && level <= 3 && inlineTok?.type === "inline") {
          const id = `${options.headingIdPrefix || ""}toc-${toc.length}`;
          const text = normalizeHeadingText(inlineTok.content);
          if (text) {
            tok.attrSet("id", id);
            tok.meta = { ...(tok.meta || {}), tocId: id };
            toc.push({ id, level, text });
          }
        }
      }
      if (tok.type === "inline" && typeof tok.content === "string") {
        tok.content = renderTydoraTemplatesInText(tok.content);
      }
    }
  });

  // 3. Core 规则（inline 之后）：[[WikiLink]] + 任务列表 checkbox + /assets/ 前缀
  md.core.ruler.after("inline", "tydora_post_inline", (state: any) => {
    for (const tok of state.tokens) {
      if (tok.type !== "inline" || !Array.isArray(tok.children)) continue;

      tok.children = transformTextTokens(
        tok.children,
        state.Token,
        options.wikiLinkResolver,
      );

      // 任务列表复选框插入段首
      if (tok.meta && typeof tok.meta.taskCheckbox === "boolean") {
        const cb = new state.Token("html_inline", "", 0);
        cb.content = `<input type="checkbox" class="task-checkbox" disabled${tok.meta.taskCheckbox ? " checked" : ""} aria-label="任务项">`;
        tok.children.unshift(cb);
      }

      // 图片路径前缀重写 + 懒加载
      for (const child of tok.children) {
        if (child.type === "image") {
          const src = child.attrGet("src") || "";
          if (basePath && src.startsWith("/assets/")) {
            child.attrSet("src", `${basePath}${src}`);
          }
          child.attrSet("loading", "lazy");
          child.attrSet("decoding", "async");
        }
        // 外链安全属性
        if (child.type === "link_open") {
          const href = child.attrGet("href") || "";
          if (/^https?:\/\//i.test(href)) {
            child.attrSet("target", "_blank");
            child.attrSet("rel", "noopener noreferrer");
          }
        }
      }
    }
  });

  // 4. Renderer 规则定制
  const defaultBlockquoteOpen =
    md.renderer.rules.blockquote_open ||
    ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
  const defaultBlockquoteClose =
    md.renderer.rules.blockquote_close ||
    ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));

  md.renderer.rules.blockquote_open = (tokens: any, idx: number, opts: any, env: any, self: any) => {
    const callout = tokens[idx].meta?.callout;
    if (!callout) return defaultBlockquoteOpen(tokens, idx, opts, env, self);
    const titleHtml = `<span class="callout-icon" aria-hidden="true">${callout.icon}</span><span>${escHtml(callout.title)}</span>`;
    if (callout.modifier === "-" || callout.modifier === "+") {
      const openAttr = callout.modifier === "+" ? " open" : "";
      return `<details class="callout callout-${escAttr(callout.type)} callout-foldable"${openAttr}><summary class="callout-title callout-title-${escAttr(callout.type)}">${titleHtml}</summary><div class="callout-body">\n`;
    }
    return `<div class="callout callout-${escAttr(callout.type)}"><div class="callout-title callout-title-${escAttr(callout.type)}">${titleHtml}</div><div class="callout-body">\n`;
  };

  md.renderer.rules.blockquote_close = (tokens: any, idx: number, opts: any, env: any, self: any) => {
    const foldable = tokens[idx].meta?.calloutFoldable;
    if (typeof foldable === "boolean") {
      return foldable ? `</div></details>\n` : `</div></div>\n`;
    }
    return defaultBlockquoteClose(tokens, idx, opts, env, self);
  };

  // 代码块：lowlight 高亮 + 语言标签 + 一键复制按钮
  const renderCodeCard = (code: string, langRaw: string) => {
    const lang = langRaw.trim().split(/\s+/)[0] || "text";
    const { html, langClass } = highlightCode(code, lang);
    return (
      `<div class="code-block" data-lang="${escAttr(lang)}">` +
      `<div class="code-block-head">` +
      `<span class="code-block-lang">${escHtml(lang)}</span>` +
      `<button type="button" class="code-block-copy" data-copy-code>复制</button>` +
      `</div>` +
      `<pre><code class="hljs ${langClass}">${html}</code></pre>` +
      `</div>\n`
    );
  };

  md.renderer.rules.fence = (tokens: any, idx: number) =>
    renderCodeCard(tokens[idx].content, tokens[idx].info || "");
  md.renderer.rules.code_block = (tokens: any, idx: number) =>
    renderCodeCard(tokens[idx].content, "text");

  // 标题尾部悬浮锚点
  const defaultHeadingClose =
    md.renderer.rules.heading_close ||
    ((tokens, idx, opts, _env, self) => self.renderToken(tokens, idx, opts));
  md.renderer.rules.heading_close = (tokens: any, idx: number, opts: any, env: any, self: any) => {
    // 找对应的 heading_open
    const open = tokens[idx - 2];
    const tocId = open?.meta?.tocId;
    const anchor = tocId
      ? `<a class="heading-anchor" href="#${escAttr(tocId)}" aria-label="章节链接">#</a>`
      : "";
    return anchor + defaultHeadingClose(tokens, idx, opts, env, self);
  };

  // 统一 AST 级白名单消毒整篇 HTML（阻断实体混淆、斜杠属性、跨 token 拆分、恶意标签/样式）
  const rawHtml = md.render(protectedSrc);
  let html = sanitizeRenderedHtml(rawHtml, (latex) => {
    hasMath = true;
    return stashKatex(renderKatex(latex, false, mathMacros));
  });
  html = wrapTablesWithScrollContainer(html);
  for (const [placeholder, katexHtml] of katexPlaceholders) {
    html = html.split(placeholder).join(katexHtml);
  }
  const words = countMarkdownWords(rawMd);
  const readingMinutes = estimateReadingMinutes(words);
  let excerptSource = rawMd;
  if (selectedHeadingMap) {
    const excerptLines = bodyWithoutFm.split(/\r?\n/);
    excerptLines.splice(selectedHeadingMap[0], selectedHeadingMap[1] - selectedHeadingMap[0]);
    excerptSource = excerptLines.join("\n");
  }
  const excerpt = extractExcerpt(excerptSource, 150);
  const tags = extractFrontmatterTags(rawMd);

  return {
    html,
    toc,
    words,
    readingMinutes,
    excerpt,
    tags,
    hasMath,
    paperAnchors,
    paperAnchorConflicts: Array.from(paperAnchorConflicts),
  };
}
