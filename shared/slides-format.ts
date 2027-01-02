import {
  addFrontmatterField,
  applyInitialProperties,
  extractRawFrontmatterBlock,
  parseFrontmatter,
  patchDocumentMetadata,
  patchFrontmatterScalar,
  removeFrontmatterField,
  type FrontmatterParseResult,
  type GenericFrontmatterField,
  type InitialDocumentProperties,
} from "./frontmatter-format";
import { extractTocFromMarkdown, type TocHeading } from "./tydora-format";

export const SLIDE_THEMES = ["auto", "light", "dark"] as const;
export const SLIDE_ASPECT_RATIOS = ["16:9"] as const;
export const SLIDE_LAYOUTS = ["default", "center", "cover", "section"] as const;
export const SLIDE_CLASS_NAMES = ["lead", "compact"] as const;

export type SlideTheme = (typeof SLIDE_THEMES)[number];
export type SlideAspectRatio = (typeof SLIDE_ASPECT_RATIOS)[number];
export type SlideLayout = (typeof SLIDE_LAYOUTS)[number];
export type SlideClassName = (typeof SLIDE_CLASS_NAMES)[number];

export interface SlideDeckMeta {
  theme: SlideTheme;
  aspectRatio: SlideAspectRatio;
}

export interface ParsedSlide {
  index: number;
  id: string;
  headingIdPrefix: string;
  layout: SlideLayout;
  background?: string;
  className?: SlideClassName;
  markdown: string;
  startLine: number;
}

export interface SlideTocEntry {
  index: number;
  title: string;
  line: number;
  layout: SlideLayout;
  headings: TocHeading[];
}

export interface SlideDeckError {
  code?: "EMPTY_SLIDE";
  line?: number;
  message: string;
}

export interface ParsedSlideDeck {
  type: "slides";
  meta: SlideDeckMeta;
  slides: ParsedSlide[];
  errors: SlideDeckError[];
}

interface SourceLine {
  text: string;
  start: number;
  end: number;
  fullEnd: number;
}

interface SlideConfig {
  layout: SlideLayout;
  background?: string;
  className?: SlideClassName;
}

interface SlideFrontmatterBlock {
  closeIndex: number;
  fields: GenericFrontmatterField[];
  paperLine?: number;
}

const SEPARATOR_RE = /^ {0,3}---[ \t]*$/;
const SUPPORTED_PAGE_FIELD_RE = /^ {0,3}(?:layout|background|class)\s*:/;
const CSS_NAMED_COLORS = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(" "),
);

function splitSourceLines(raw: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let start = 0;
  while (start < raw.length) {
    const newline = raw.indexOf("\n", start);
    if (newline < 0) {
      lines.push({ text: raw.slice(start), start, end: raw.length, fullEnd: raw.length });
      break;
    }
    const end = newline > start && raw[newline - 1] === "\r" ? newline - 1 : newline;
    lines.push({ text: raw.slice(start, end), start, end, fullEnd: newline + 1 });
    start = newline + 1;
  }
  return lines;
}

function isSeparator(line: SourceLine | undefined): boolean {
  return Boolean(line && SEPARATOR_RE.test(line.text));
}

function markdownSlice(raw: string, lines: SourceLine[], start: number, end: number): string {
  if (start >= end || !lines[start] || !lines[end - 1]) return "";
  return raw.slice(lines[start].start, lines[end - 1].fullEnd);
}

function validAlpha(value: string): boolean {
  if (/^(?:0|1|0?\.\d+)$/.test(value)) return Number(value) >= 0 && Number(value) <= 1;
  if (/^\d+(?:\.\d+)?%$/.test(value)) return Number(value.slice(0, -1)) <= 100;
  return false;
}

function validRgbChannel(value: string): boolean {
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value) <= 255;
  if (/^\d+(?:\.\d+)?%$/.test(value)) return Number(value.slice(0, -1)) <= 100;
  return false;
}

function validColor(value: string): boolean {
  if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return true;
  if (value.toLowerCase() === "transparent" || CSS_NAMED_COLORS.has(value.toLowerCase())) return true;
  const match = value.match(/^(rgba?|hsla?)\(\s*([^)]*)\)$/i);
  if (!match) return false;
  const parts = match[2].split(",").map((part) => part.trim());
  if (parts.length !== 3 && parts.length !== 4) return false;
  if (parts.length === 4 && !validAlpha(parts[3])) return false;
  if (/^rgba?$/i.test(match[1])) {
    return parts.slice(0, 3).every(validRgbChannel);
  }
  return (
    /^[+-]?\d+(?:\.\d+)?(?:deg)?$/i.test(parts[0]) &&
    /^\d+(?:\.\d+)?%$/.test(parts[1]) &&
    Number(parts[1].slice(0, -1)) <= 100 &&
    /^\d+(?:\.\d+)?%$/.test(parts[2]) &&
    Number(parts[2].slice(0, -1)) <= 100
  );
}

function validImageUrl(value: string): boolean {
  if (/[\s"'()\\]/.test(value)) return false;
  try {
    const url = new URL(value, "https://tydora.invalid");
    if (value.startsWith("/assets/")) {
      return url.origin === "https://tydora.invalid" && url.pathname.startsWith("/assets/");
    }
    return (
      /^https?:\/\//i.test(value) &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      Boolean(url.hostname)
    );
  } catch {
    return false;
  }
}

function splitTopLevelCommas(input: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth < 0) return null;
    } else if (ch === "," && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) return null;
  parts.push(input.slice(start).trim());
  return parts;
}

function validGradientStop(stop: string): boolean {
  if (!stop) return false;
  const match = stop.match(/^(.+?)(?:\s+(\d+(?:\.\d+)?%))?$/);
  if (!match) return false;
  if (match[2] && Number(match[2].slice(0, -1)) > 100) return false;
  return validColor(match[1].trim());
}

export function isSlideGradientBackground(value: string): boolean {
  const normalized = value.trim();
  if (normalized !== value || /[;"'\\]/.test(normalized)) return false;
  const match = normalized.match(/^linear-gradient\(\s*([\s\S]+?)\s*\)$/i);
  if (!match) return false;
  const parts = splitTopLevelCommas(match[1]);
  if (!parts || parts.length < 2 || parts.length > 7) return false;
  let stopStart = 0;
  if (/^(?:[+-]?\d+(?:\.\d+)?deg|to\s+(?:top|bottom|left|right)(?:\s+(?:top|bottom|left|right))?)$/i.test(parts[0])) {
    stopStart = 1;
  }
  const stops = parts.slice(stopStart);
  return stops.length >= 2 && stops.length <= 6 && stops.every(validGradientStop);
}

export function isValidSlideBackground(value: string): boolean {
  const normalized = value.trim();
  return (
    normalized === value &&
    Boolean(normalized) &&
    (validColor(normalized) || isSlideGradientBackground(normalized) || validImageUrl(normalized))
  );
}

function defaultMeta(): SlideDeckMeta {
  return { theme: "auto", aspectRatio: "16:9" };
}

function defaultConfig(layout: SlideLayout = "default"): SlideConfig {
  return { layout };
}

function fieldError(
  errors: SlideDeckError[],
  field: GenericFrontmatterField,
  message: string,
  lineOffset = 0,
): void {
  errors.push({ line: field.line + lineOffset, message });
}

function readDocumentMeta(
  fields: GenericFrontmatterField[],
  errors: SlideDeckError[],
): SlideDeckMeta {
  const meta = defaultMeta();
  const seen = new Set<string>();
  for (const field of fields) {
    if (field.key !== "type" && field.key !== "theme" && field.key !== "aspectRatio") continue;
    if (seen.has(field.key)) {
      fieldError(errors, field, `文档级字段 ${field.key} 不能重复`);
      continue;
    }
    seen.add(field.key);
    if (field.kind !== "scalar") {
      fieldError(errors, field, `文档级字段 ${field.key} 必须是标量`);
      continue;
    }
    if (field.key === "type") {
      if (field.value !== "slides") fieldError(errors, field, "文档类型字段 type 必须是 slides");
    } else if (field.key === "theme") {
      if ((SLIDE_THEMES as readonly string[]).includes(field.value)) {
        meta.theme = field.value as SlideTheme;
      } else {
        fieldError(errors, field, "theme 仅支持 auto、light 或 dark");
      }
    } else if (field.value === "16:9") {
      meta.aspectRatio = "16:9";
    } else {
      fieldError(errors, field, 'aspectRatio 当前仅支持 "16:9"');
    }
  }
  return meta;
}

function readSlideFrontmatter(
  raw: string,
  lines: SourceLine[],
  separatorIndex: number,
  bodyStartLine: number,
  errors: SlideDeckError[],
): SlideFrontmatterBlock | null {
  const firstField = lines[separatorIndex + 1];
  if (!firstField || isSeparator(firstField) || !SUPPORTED_PAGE_FIELD_RE.test(firstField.text)) return null;

  let closeIndex = separatorIndex + 2;
  while (closeIndex < lines.length && !isSeparator(lines[closeIndex])) closeIndex++;
  if (closeIndex >= lines.length) {
    errors.push({
      line: bodyStartLine + separatorIndex + 1,
      message: "单页 Frontmatter 缺少独立的 --- 闭合行；元数据已保留为正文",
    });
    return null;
  }

  const blockRaw = raw.slice(lines[separatorIndex].start, lines[closeIndex].end);
  const parsed = parseFrontmatter(blockRaw);
  const lineOffset = bodyStartLine + separatorIndex - 1;
  if (parsed.kind === "invalid") {
    errors.push({
      ...(parsed.line ? { line: parsed.line + lineOffset } : {}),
      message: `单页 Frontmatter 无效：${parsed.reason}`,
    });
    return { closeIndex, fields: [] };
  }

  let paperLine: number | undefined;
  if (parsed.kind === "paper") {
    for (let index = separatorIndex + 1; index < closeIndex; index++) {
      if (/^paper\s*:/.test(lines[index].text)) {
        paperLine = bodyStartLine + index;
        break;
      }
    }
  }
  return { closeIndex, fields: parsed.fields, ...(paperLine ? { paperLine } : {}) };
}

function readSlideConfig(
  block: SlideFrontmatterBlock,
  separatorLine: number,
  errors: SlideDeckError[],
  defaultLayout: SlideLayout,
): SlideConfig {
  const config = defaultConfig(defaultLayout);
  const seen = new Set<string>();
  if (block.paperLine) {
    errors.push({ line: block.paperLine, message: "单页 Frontmatter 不支持 paper 字段" });
  }
  for (const field of block.fields) {
    const lineOffset = separatorLine - 1;
    if (field.key !== "layout" && field.key !== "background" && field.key !== "class") {
      fieldError(errors, field, `不支持的单页字段 ${field.key}`, lineOffset);
      continue;
    }
    if (seen.has(field.key)) {
      fieldError(errors, field, `单页字段 ${field.key} 不能重复`, lineOffset);
      continue;
    }
    seen.add(field.key);
    if (field.kind !== "scalar") {
      fieldError(errors, field, `单页字段 ${field.key} 必须是标量`, lineOffset);
      continue;
    }
    if (field.key === "layout") {
      if ((SLIDE_LAYOUTS as readonly string[]).includes(field.value)) {
        config.layout = field.value as SlideLayout;
      } else {
        fieldError(errors, field, "layout 仅支持 default、center、cover 或 section", lineOffset);
      }
    } else if (field.key === "background") {
      if (isValidSlideBackground(field.value)) config.background = field.value;
      else fieldError(errors, field, "background 必须是受支持的颜色值或图片 URL", lineOffset);
    } else if ((SLIDE_CLASS_NAMES as readonly string[]).includes(field.value)) {
      config.className = field.value as SlideClassName;
    } else {
      fieldError(errors, field, "class 仅支持项目预设 lead 或 compact", lineOffset);
    }
  }
  return config;
}

export interface CreateInitialSlideDeckOptions extends InitialDocumentProperties {
  theme?: SlideTheme;
  aspectRatio?: SlideAspectRatio;
}

/**
 * 新建演示文稿：文档级公共字段 `title` / `tags` 与 Slides 专属配置共存。
 * 首张 Slide 的 H1 与文档 `title` 是独立字段，后续互不联动。
 */
export function createInitialSlideDeck(
  title: string,
  options?: CreateInitialSlideDeckOptions,
): string {
  const heading = title.replace(/[\r\n]+/g, " ").trim() || "未命名演示";
  const theme: SlideTheme =
    options?.theme && (SLIDE_THEMES as readonly string[]).includes(options.theme)
      ? options.theme
      : "auto";
  const aspectRatio: SlideAspectRatio =
    options?.aspectRatio && (SLIDE_ASPECT_RATIOS as readonly string[]).includes(options.aspectRatio)
      ? options.aspectRatio
      : "16:9";
  let raw = patchDocumentMetadata("---\n---", { title: heading, tags: [] });
  raw = addFrontmatterField(raw, "type", "slides");
  raw = addFrontmatterField(raw, "theme", theme);
  raw = addFrontmatterField(raw, "aspectRatio", aspectRatio);
  if (options) {
    raw = applyInitialProperties(raw, options, { isSlides: true });
  }
  return `${raw}\n\n# ${heading}\n\n\n\n`;
}

export function patchSlideDeckMeta(raw: string, patch: Partial<SlideDeckMeta>): string {
  if (parseFrontmatter(raw).kind !== "slides") return raw;
  let next = raw;
  for (const key of ["theme", "aspectRatio"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    const allowed = key === "theme" ? SLIDE_THEMES : SLIDE_ASPECT_RATIOS;
    if (!(allowed as readonly string[]).includes(value)) return raw;
    const parsed = parseFrontmatter(next);
    if (parsed.kind !== "slides") return raw;
    const field = parsed.fields.find((candidate) => candidate.key === key);
    if (field && field.kind !== "scalar") return raw;
    next = field
      ? patchFrontmatterScalar(next, key, value)
      : addFrontmatterField(next, key, value);
  }
  return next;
}

export interface SlidePageMetaPatch {
  layout?: SlideLayout;
  background?: string | null;
  className?: SlideClassName | null;
}

function wrapSlidePageFrontmatter(raw: string): { block: string; prefixLength: number } {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const prefix = `---${eol}`;
  return { block: `${prefix}${raw}`, prefixLength: prefix.length };
}

export function parseSlidePageFrontmatter(raw: string): FrontmatterParseResult {
  return parseFrontmatter(wrapSlidePageFrontmatter(raw).block);
}

export function patchSlidePageMeta(raw: string, patch: SlidePageMetaPatch): string {
  const wrapped = wrapSlidePageFrontmatter(raw);
  let next = wrapped.block;
  for (const key of ["layout", "background", "className"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    const fieldKey = key === "className" ? "class" : key;
    if (value === null) {
      next = removeFrontmatterField(next, fieldKey);
      continue;
    }
    const allowed = key === "layout" ? SLIDE_LAYOUTS : key === "className" ? SLIDE_CLASS_NAMES : null;
    if ((allowed && !(allowed as readonly string[]).includes(value)) || (key === "background" && !isValidSlideBackground(value))) {
      return raw;
    }
    const parsed = parseFrontmatter(next);
    if (parsed.kind === "invalid") return raw;
    const field = parsed.fields.find((candidate) => candidate.key === fieldKey);
    if (field && field.kind !== "scalar") return raw;
    next = field
      ? patchFrontmatterScalar(next, fieldKey, value)
      : addFrontmatterField(next, fieldKey, value);
  }
  return next.slice(wrapped.prefixLength);
}

export function parseSlideDeck(md: string): ParsedSlideDeck {
  const errors: SlideDeckError[] = [];
  const deck: ParsedSlideDeck = { type: "slides", meta: defaultMeta(), slides: [], errors };
  const extracted = extractRawFrontmatterBlock(md);
  if (!extracted) {
    errors.push({
      line: 1,
      message: md.trimStart().startsWith("---")
        ? "文档级 Frontmatter 围栏格式损坏"
        : 'Slides 文档必须以包含 type: slides 的 Frontmatter 开始',
    });
    return deck;
  }

  const parsed = parseFrontmatter(extracted.raw);
  if (parsed.kind === "invalid") {
    errors.push({
      ...(parsed.line ? { line: parsed.line } : {}),
      message: `文档级 Frontmatter 无效：${parsed.reason}`,
    });
    return deck;
  }
  if (parsed.kind !== "slides") {
    errors.push({ line: 1, message: "Slides 文档必须包含标量字段 type: slides" });
    return deck;
  }
  deck.meta = readDocumentMeta(parsed.fields, errors);

  const body = extracted.rest.startsWith("\r\n")
    ? extracted.rest.slice(2)
    : extracted.rest.startsWith("\n")
      ? extracted.rest.slice(1)
      : extracted.rest;
  const bodyStartLine = extracted.raw.split(/\r?\n/).length + 1;
  const lines = splitSourceLines(body);
  let fenceChar: "`" | "~" | null = null;
  let fenceLength = 0;
  let slideStart = 0;
  let slideBoundaryLine = bodyStartLine;
  let slideConfig = defaultConfig("cover");
  let separatorCount = 0;

  const finishSlide = (end: number, emptyLine = slideBoundaryLine): void => {
    const markdown = markdownSlice(body, lines, slideStart, end);
    if (!markdown.trim()) {
      errors.push({ code: "EMPTY_SLIDE", line: emptyLine, message: "空白 Slide 已忽略；请移除多余分隔符或补充页面内容" });
      return;
    }
    const id = `slide-${deck.slides.length + 1}`;
    deck.slides.push({
      index: deck.slides.length,
      id,
      headingIdPrefix: `${id}-`,
      ...slideConfig,
      markdown,
      startLine: bodyStartLine + slideStart,
    });
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (fenceChar) {
      const close = line.text.match(fenceChar === "`" ? /^ {0,3}(`{3,})[ \t]*$/ : /^ {0,3}(~{3,})[ \t]*$/);
      if (close && close[1].length >= fenceLength) {
        fenceChar = null;
        fenceLength = 0;
      }
      index++;
      continue;
    }

    if (isSeparator(line)) {
      const separatorLine = bodyStartLine + index;
      const block = readSlideFrontmatter(body, lines, index, bodyStartLine, errors);
      const firstPageConfig = Boolean(block) && separatorCount === 0 && deck.slides.length === 0 && !markdownSlice(body, lines, slideStart, index).trim();
      separatorCount++;
      if (!firstPageConfig) finishSlide(index, separatorLine);
      if (block) {
        slideConfig = readSlideConfig(block, separatorLine, errors, deck.slides.length === 0 ? "cover" : "default");
        slideStart = block.closeIndex + 1;
        slideBoundaryLine = separatorLine;
        index = block.closeIndex + 1;
      } else {
        slideConfig = defaultConfig();
        slideStart = index + 1;
        slideBoundaryLine = separatorLine;
        index++;
      }
      continue;
    }

    const open = line.text.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (open) {
      fenceChar = open[1][0] as "`" | "~";
      fenceLength = open[1].length;
    }
    index++;
  }
  finishSlide(lines.length);
  return deck;
}

export function extractSlideTocFromMarkdown(md: string): SlideTocEntry[] {
  const deck = parseSlideDeck(md);
  const occurrences = new Map<string, number>();
  let headingCount = 0;

  return deck.slides.map((slide) => {
    const headings = extractTocFromMarkdown(slide.markdown).map((heading) => {
      const occurrence = occurrences.get(heading.text) ?? 0;
      occurrences.set(heading.text, occurrence + 1);
      return {
        ...heading,
        id: `toc-${headingCount++}`,
        line: slide.startLine + heading.line - 1,
        occurrence,
      };
    });
    const lines = slide.markdown.split(/\r?\n/);
    const firstContent = lines.findIndex((line) => line.trim().length > 0);
    return {
      index: slide.index,
      title: headings[0]?.text || "无标题页",
      line: slide.startLine + Math.max(0, firstContent),
      layout: slide.layout,
      headings,
    };
  });
}
