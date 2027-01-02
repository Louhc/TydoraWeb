import {
  createPaperMeta,
  normalizePaperMeta,
  parsePaperMeta,
  setPaperMeta,
  updatePaperMeta,
  type PaperMeta,
  type PaperReadingProgress,
} from "./paper-format";
import { extractLegacyBodyTags } from "./tydora-format";

export type FrontmatterScalar = string | number | boolean | null;

export interface DocumentMetadata {
  title: string;
  tags: string[];
}

export interface FrontmatterBlockInfo {
  raw: string;
  openLine: string;
  closeLine: string;
  eol: string;
  innerLines: string[];
}

interface FrontmatterFieldBase {
  key: string;
  line: number;
  endLine: number;
  raw: string;
  /** 通用编辑器按文本展示标量，文档元数据需要区分未加引号的非字符串。 */
  hasNonString?: boolean;
}

export interface FrontmatterScalarField extends FrontmatterFieldBase {
  kind: "scalar";
  readonly: false;
  value: string;
}

export interface FrontmatterListField extends FrontmatterFieldBase {
  kind: "list";
  readonly: false;
  items: string[];
  style: "inline" | "block";
}

export interface FrontmatterReadonlyField extends FrontmatterFieldBase {
  kind: "readonly";
  readonly: true;
  value: string;
}

export type GenericFrontmatterField =
  | FrontmatterScalarField
  | FrontmatterListField
  | FrontmatterReadonlyField;

export interface ParsedNormalFrontmatter extends FrontmatterBlockInfo {
  kind: "normal";
  fields: GenericFrontmatterField[];
}

export interface ParsedPaperFrontmatter extends FrontmatterBlockInfo {
  kind: "paper";
  paper: PaperMeta;
  fields: GenericFrontmatterField[];
}

export interface ParsedSlidesFrontmatter extends FrontmatterBlockInfo {
  kind: "slides";
  fields: GenericFrontmatterField[];
}

export interface InvalidFrontmatter {
  kind: "invalid";
  reason: string;
  error: string;
  line?: number;
  raw: string;
}

export type FrontmatterParseResult =
  | ParsedNormalFrontmatter
  | ParsedPaperFrontmatter
  | ParsedSlidesFrontmatter
  | InvalidFrontmatter;

export type FrontmatterPaperPatch = Partial<Omit<PaperMeta, "schema" | "readingProgress">> & {
  readingProgress?: Partial<PaperReadingProgress>;
};

interface SourceLine {
  text: string;
  start: number;
  end: number;
  fullEnd: number;
}

interface FrontmatterBlock extends FrontmatterBlockInfo {
  lines: SourceLine[];
  closeIndex: number;
}

type ScalarParseResult =
  | { ok: true; value: string }
  | { ok: false; reason: string };

/** 元数据解析被编辑器和索引频繁调用，找到结束围栏后不再拆分正文。 */
function readFrontmatterBlock(raw: string): FrontmatterBlock | null {
  const lines: SourceLine[] = [];
  let start = 0;
  while (start < raw.length) {
    const newline = raw.indexOf("\n", start);
    const fullEnd = newline < 0 ? raw.length : newline + 1;
    const end = newline < 0 ? raw.length : raw[newline - 1] === "\r" ? newline - 1 : newline;
    const text = raw.slice(start, end);
    lines.push({ text, start, end, fullEnd });
    const trimmed = text.trim();
    if (lines.length === 1) {
      if (trimmed !== "---") return null;
    } else if (trimmed === "---" || trimmed === "...") {
      return {
        raw,
        openLine: lines[0].text,
        closeLine: text,
        eol: raw.slice(lines[0].end, lines[0].fullEnd),
        innerLines: lines.slice(1, -1).map((line) => line.text),
        lines,
        closeIndex: lines.length - 1,
      };
    }
    start = fullEnd;
  }
  return null;
}

function invalid(raw: string, reason: string, line?: number): InvalidFrontmatter {
  return { kind: "invalid", reason, error: reason, ...(line ? { line } : {}), raw };
}

function stripInlineComment(value: string): { content: string; comment: string } {
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (quote === '"') {
      if (char === "\\") index++;
      else if (char === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (char === "'" && value[index + 1] === "'") index++;
      else if (char === "'") quote = null;
      continue;
    }
    if ((char === '"' || char === "'") && startsQuotedValue(value, index)) quote = char;
    else if (char === "#" && (index === 0 || /\s/.test(value[index - 1]))) {
      return { content: value.slice(0, index), comment: value.slice(index) };
    }
  }
  return { content: value, comment: "" };
}

// 单词中间的撇号（如 Alice's）不应吞掉后面的逗号或注释。
function startsQuotedValue(text: string, index: number): boolean {
  return index === 0 || /[\s,\[]/.test(text[index - 1]);
}

function parseScalar(rawValue: string): ScalarParseResult {
  const value = rawValue.trim();
  if (!value) return { ok: true, value: "" };
  if (value.startsWith("'")) {
    let index = 1;
    let output = "";
    while (index < value.length) {
      const char = value[index];
      if (char === "'") {
        if (value[index + 1] === "'") {
          output += "'";
          index += 2;
          continue;
        }
        if (value.slice(index + 1).trim()) {
          return { ok: false, reason: "单引号字符串后存在无效内容" };
        }
        return { ok: true, value: output };
      }
      output += char;
      index++;
    }
    return { ok: false, reason: "单引号字符串未闭合" };
  }
  if (value.startsWith('"')) {
    let escaped = false;
    let closeIndex = -1;
    for (let index = 1; index < value.length; index++) {
      const char = value[index];
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') {
        closeIndex = index;
        break;
      }
    }
    if (closeIndex < 0) return { ok: false, reason: "双引号字符串未闭合" };
    if (value.slice(closeIndex + 1).trim()) {
      return { ok: false, reason: "双引号字符串后存在无效内容" };
    }
    try {
      const parsed: unknown = JSON.parse(value.slice(0, closeIndex + 1));
      return typeof parsed === "string"
        ? { ok: true, value: parsed }
        : { ok: false, reason: "双引号字符串格式损坏" };
    } catch {
      return { ok: false, reason: "双引号字符串转义无效" };
    }
  }
  return { ok: true, value };
}

const NON_STRING_SCALAR = /^(?:null|~|true|false|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)$/i;

function isNonString(raw: string): boolean {
  return NON_STRING_SCALAR.test(raw) || /^(?:[{\[&*!]|[^'"][^:]*:(?:\s|$))/.test(raw);
}

function parseInlineList(rawValue: string): { ok: true; items: string[]; hasNonString?: boolean } | { ok: false; reason: string } {
  const value = rawValue.trim();
  if (!value.startsWith("[")) return { ok: false, reason: "行内列表格式损坏" };
  let quote: "'" | '"' | null = null;
  let closeIndex = -1;
  for (let index = 1; index < value.length; index++) {
    const char = value[index];
    if (quote === '"') {
      if (char === "\\") index++;
      else if (char === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (char === "'" && value[index + 1] === "'") index++;
      else if (char === "'") quote = null;
      continue;
    }
    if ((char === '"' || char === "'") && startsQuotedValue(value, index)) quote = char;
    else if (char === "[") return { ok: false, reason: "不支持嵌套行内列表" };
    else if (char === "]") {
      closeIndex = index;
      break;
    }
  }
  if (closeIndex < 0) {
    return { ok: false, reason: quote ? "行内列表中的引号未闭合" : "行内列表未闭合" };
  }
  if (value.slice(closeIndex + 1).trim()) {
    return { ok: false, reason: "行内列表后存在无效内容" };
  }
  const inner = value.slice(1, closeIndex);
  if (!inner.trim()) return { ok: true, items: [] };
  const parts: string[] = [];
  let start = 0;
  quote = null;
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index];
    if (quote === '"') {
      if (char === "\\") index++;
      else if (char === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (char === "'" && inner[index + 1] === "'") index++;
      else if (char === "'") quote = null;
      continue;
    }
    if ((char === '"' || char === "'") && startsQuotedValue(inner, index)) quote = char;
    else if (char === ",") {
      parts.push(inner.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(inner.slice(start));
  const items: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    if (!parts[index].trim() && index === parts.length - 1) continue;
    const parsed = parseScalar(parts[index]);
    if (!parsed.ok) return parsed;
    items.push(parsed.value);
  }
  return { ok: true, items, hasNonString: parts.some((part) => isNonString(part.trim())) };
}

function consumeNestedLines(block: FrontmatterBlock, keyIndex: number): number {
  let end = keyIndex + 1;
  while (end < block.closeIndex) {
    const line = block.lines[end].text;
    if (!line.trim() || /^[\s#]/.test(line) || /^-(?:\s|$)/.test(line)) end++;
    else break;
  }
  while (end > keyIndex + 1 && /^\s*(?:#|$)/.test(block.lines[end - 1].text)) end--;
  return end;
}

function fieldRaw(block: FrontmatterBlock, start: number, end: number): string {
  return block.raw.slice(block.lines[start].start, block.lines[end - 1].end);
}

function readonlyField(
  block: FrontmatterBlock,
  key: string,
  start: number,
  end: number,
): FrontmatterReadonlyField {
  const raw = fieldRaw(block, start, end);
  return { key, kind: "readonly", readonly: true, value: raw, raw, line: start + 1, endLine: end };
}

function parseFields(
  block: FrontmatterBlock,
): { ok: true; fields: GenericFrontmatterField[]; paper: PaperMeta | null } | { ok: false; result: InvalidFrontmatter } {
  const fields: GenericFrontmatterField[] = [];
  let paper: PaperMeta | null = null;
  let index = 1;
  while (index < block.closeIndex) {
    const line = block.lines[index];
    const text = line.text;
    if (!text.trim() || text.trimStart().startsWith("#")) {
      index++;
      continue;
    }
    if (/^[ \t]*\t/.test(text)) {
      return { ok: false, result: invalid(block.raw, "YAML 缩进不能使用制表符", index + 1) };
    }
    if (/^\s/.test(text)) {
      return { ok: false, result: invalid(block.raw, "存在无法归属字段的缩进行", index + 1) };
    }
    const match = text.match(/^([^\s:#][^:]*?)\s*:(.*)$/);
    if (!match) {
      return { ok: false, result: invalid(block.raw, "顶层字段缺少冒号分隔符", index + 1) };
    }
    const key = match[1].trim();
    const rawValue = match[2];
    if (key === "paper") {
      if (paper) return { ok: false, result: invalid(block.raw, "paper 元数据格式损坏", index + 1) };
      try {
        const parsed: unknown = JSON.parse(rawValue.trim());
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        paper = normalizePaperMeta(parsed);
      } catch {
        paper = null;
      }
      if (!paper) return { ok: false, result: invalid(block.raw, "paper 元数据格式损坏", index + 1) };
      index++;
      continue;
    }

    const end = consumeNestedLines(block, index);
    const hasNested = end > index + 1;
    const trimmedValue = stripInlineComment(rawValue).content.trim();
    if (hasNested && trimmedValue) {
      fields.push(readonlyField(block, key, index, end));
      index = end;
      continue;
    }
    if (/^[|>][+-]?(?:\s|$)/.test(trimmedValue) || trimmedValue.startsWith("{")) {
      fields.push(readonlyField(block, key, index, end));
      index = end;
      continue;
    }
    if (hasNested) {
      const items: string[] = [];
      let validList = true;
      let hasNonString = false;
      let indent: string | undefined;
      for (let nestedIndex = index + 1; nestedIndex < end; nestedIndex++) {
        const nested = block.lines[nestedIndex].text;
        if (/^\s*(?:#|$)/.test(nested)) continue;
        if (/^[ \t]*\t/.test(nested)) {
          return { ok: false, result: invalid(block.raw, "YAML 缩进不能使用制表符", nestedIndex + 1) };
        }
        const item = nested.match(/^( *)-(?:[ \t]+(.*))?$/);
        const content = stripInlineComment(item?.[2] ?? "").content.trim();
        if (!item || (indent !== undefined && indent !== item[1]) || /^(?:[^\s:'"][^:]*):(?:\s|$)/.test(content)) {
          validList = false;
          break;
        }
        indent = item[1];
        hasNonString ||= isNonString(content);
        const parsed = parseScalar(content);
        if (!parsed.ok) return { ok: false, result: invalid(block.raw, parsed.reason, nestedIndex + 1) };
        items.push(parsed.value);
      }
      if (validList && items.length > 0) {
        fields.push({
          key,
          kind: "list",
          readonly: false,
          items,
          ...(hasNonString ? { hasNonString } : {}),
          style: "block",
          raw: fieldRaw(block, index, end),
          line: index + 1,
          endLine: end,
        });
      } else {
        fields.push(readonlyField(block, key, index, end));
      }
      index = end;
      continue;
    }

    const withoutComment = stripInlineComment(rawValue);
    if (withoutComment.content.trim().startsWith("[")) {
      const parsed = parseInlineList(withoutComment.content);
      if (!parsed.ok) return { ok: false, result: invalid(block.raw, parsed.reason, index + 1) };
      fields.push({
        key,
        kind: "list",
        readonly: false,
        items: parsed.items,
        ...(parsed.hasNonString ? { hasNonString: true } : {}),
        style: "inline",
        raw: text,
        line: index + 1,
        endLine: index + 1,
      });
    } else {
      const parsed = parseScalar(withoutComment.content);
      if (!parsed.ok) return { ok: false, result: invalid(block.raw, parsed.reason, index + 1) };
      fields.push({
        key,
        kind: "scalar",
        readonly: false,
        value: parsed.value,
        ...(isNonString(trimmedValue) ? { hasNonString: true } : {}),
        raw: text,
        line: index + 1,
        endLine: index + 1,
      });
    }
    index++;
  }
  return { ok: true, fields, paper };
}

export function parseFrontmatter(raw: string): FrontmatterParseResult {
  const block = readFrontmatterBlock(raw);
  if (!block) return invalid(raw, "Frontmatter 围栏格式损坏");
  const parsed = parseFields(block);
  if (!parsed.ok) return parsed.result;
  const base: FrontmatterBlockInfo = {
    raw,
    openLine: block.openLine,
    closeLine: block.closeLine,
    eol: block.eol,
    innerLines: block.innerLines,
  };
  const slidesType = parsed.fields.find(
    (field) => field.key === "type" && field.kind === "scalar" && field.value === "slides",
  );
  if (parsed.paper && slidesType) {
    return invalid(raw, "paper 与 type: slides 不能同时存在", slidesType.line);
  }
  if (parsed.paper) return { kind: "paper", paper: parsed.paper, fields: parsed.fields, ...base };
  if (slidesType) return { kind: "slides", fields: parsed.fields, ...base };
  return { kind: "normal", fields: parsed.fields, ...base };
}

function serializeScalar(value: FrontmatterScalar): string {
  if (value === null) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return String(value);
  if (
    value.length === 0 ||
    value !== value.trim() ||
    NON_STRING_SCALAR.test(value) || /^(?:yes|no|on|off)$/i.test(value) ||
    /^[-?:!&*#{}\[\],|>@`"'%]/.test(value) ||
    /[:#{}\[\],&*!|>'"%@`]/.test(value) ||
    /[\r\n\t]/.test(value)
  ) {
    return JSON.stringify(value);
  }
  return value;
}

function findField(raw: string, key: string): { block: FrontmatterBlock; field: GenericFrontmatterField } | null {
  const block = readFrontmatterBlock(raw);
  if (!block) return null;
  const parsed = parseFields(block);
  if (!parsed.ok) return null;
  const field = parsed.fields.find((item) => item.key === key);
  return field ? { block, field } : null;
}

function inlineReplacement(
  block: FrontmatterBlock,
  field: GenericFrontmatterField,
  serialized: string,
): string {
  const line = block.lines[field.line - 1];
  const colon = line.text.indexOf(":");
  const afterColon = colon + 1;
  const prefixMatch = line.text.slice(afterColon).match(/^[ \t]*/);
  const valueStart = line.start + afterColon + (prefixMatch?.[0].length ?? 0);
  const originalValue = block.raw.slice(valueStart, line.end);
  const { content } = stripInlineComment(originalValue);
  const contentEnd = valueStart + content.trimEnd().length;
  const space = valueStart === line.start + afterColon ? " " : "";
  const beforeComment = originalValue.startsWith("#") ? " " : "";
  return block.raw.slice(0, valueStart) + space + serialized + beforeComment + block.raw.slice(contentEnd);
}

export function patchFrontmatterPaper(raw: string, patch: FrontmatterPaperPatch): string {
  const parsed = parseFrontmatter(raw);
  if (parsed.kind !== "paper") return raw;
  const isolated = `---\npaper: ${JSON.stringify(parsed.paper)}\n---`;
  const nextPaper = parsePaperMeta(updatePaperMeta(isolated, patch));
  if (!nextPaper) return raw;
  const block = readFrontmatterBlock(raw);
  if (!block) return raw;
  const paperLine = block.lines.slice(1, block.closeIndex).find((line) => /^paper\s*:/.test(line.text));
  if (!paperLine) return raw;
  return raw.slice(0, paperLine.start) + `paper: ${JSON.stringify(nextPaper)}` + raw.slice(paperLine.end);
}

export function patchFrontmatterScalar(raw: string, key: string, nextValue: FrontmatterScalar): string {
  const found = findField(raw, key);
  if (!found || found.field.kind !== "scalar") return raw;
  return inlineReplacement(found.block, found.field, serializeScalar(nextValue));
}

export function patchFrontmatterList(raw: string, key: string, nextItems: readonly string[]): string {
  const found = findField(raw, key);
  if (!found || found.field.kind === "readonly") return raw;
  const { block, field } = found;
  const items = nextItems.map((item) => serializeScalar(String(item)));
  if (field.kind === "list" && field.style === "block") {
    // 逐行替换，缩短列表时将被移除项的行尾注释保留为独立注释。
    const lines = block.lines.slice(field.line, field.endLine);
    let index = 0;
    let indent = "  ";
    const replacement = lines.map((line) => {
      const match = line.text.match(/^( *)-([ \t]*)(.*)$/);
      if (!match) return raw.slice(line.start, line.fullEnd);
      indent = match[1];
      const { content, comment } = stripInlineComment(match[3]);
      const eol = raw.slice(line.end, line.fullEnd);
      if (index >= items.length) return comment ? indent + comment + eol : "";
      const suffix = content.slice(content.trimEnd().length) || (comment ? " " : "");
      return indent + "-" + (match[2] || " ") + items[index++] + suffix + comment + eol;
    });
    for (; index < items.length; index++) replacement.push(`${indent}- ${items[index]}${block.eol}`);
    const prefix = raw.slice(0, lines[0].start);
    const suffix = replacement.join("") + raw.slice(lines[lines.length - 1].fullEnd);
    // tags: 单独一行表示 null。清空后仍然必须是列表。
    if (!items.length && key === "tags") {
      return inlineReplacement({ ...block, raw: prefix }, field, "[]") + suffix;
    }
    return prefix + suffix;
  }
  return inlineReplacement(block, field, `[${items.join(", ")}]`);
}

function validFieldKey(key: string): boolean {
  return Boolean(
    key &&
    key === key.trim() &&
    !/^[#\-?:]/.test(key) &&
    !/[:\r\n]/.test(key) &&
    key !== "paper"
  );
}

export function addFrontmatterField(
  raw: string,
  key: string,
  value: FrontmatterScalar | readonly string[],
): string {
  if (!validFieldKey(key)) return raw;
  const block = readFrontmatterBlock(raw);
  if (!block) return raw;
  const parsed = parseFields(block);
  if (!parsed.ok || parsed.fields.some((field) => field.key === key)) return raw;
  const serialized = Array.isArray(value)
    ? `[${value.map((item) => serializeScalar(String(item))).join(", ")}]`
    : serializeScalar(value as FrontmatterScalar);
  const close = block.lines[block.closeIndex];
  return raw.slice(0, close.start) + `${key}: ${serialized}${block.eol}` + raw.slice(close.start);
}

export function removeFrontmatterField(raw: string, key: string): string {
  const found = findField(raw, key);
  if (!found) return raw;
  const { block, field } = found;
  const start = block.lines[field.line - 1].start;
  const end = block.lines[field.endLine - 1].fullEnd;
  return raw.slice(0, start) + raw.slice(end);
}

export function extractRawFrontmatterBlock(md: string): { raw: string; rest: string } | null {
  const block = readFrontmatterBlock(md);
  if (!block) return null;
  const end = block.lines[block.closeIndex].end;
  return { raw: md.slice(0, end), rest: md.slice(end) };
}

function normalizeTags(items: readonly string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

/** 只读取首个文档围栏。缺失、类型不符或重复的字段不参与标题和标签索引。 */
export function readDocumentMetadata(md?: string | null): DocumentMetadata {
  const empty = { title: "", tags: [] };
  if (typeof md !== "string") return empty;
  const parsed = parseFrontmatter(md);
  if (parsed.kind === "invalid") return empty;
  const titles = parsed.fields.filter((field) => field.key === "title");
  const tags = parsed.fields.filter((field) => field.key === "tags");
  return {
    title: titles.length === 1 && titles[0].kind === "scalar" && !titles[0].hasNonString
      ? titles[0].value.trim() : "",
    tags: tags.length === 1 && tags[0].kind === "list" && !tags[0].hasNonString
      ? normalizeTags(tags[0].items) : [],
  };
}

export function extractFrontmatterTags(md: string): string[] {
  return readDocumentMetadata(md).tags;
}

export interface ParsedDocumentDate {
  /** 归一化后的 YYYY-MM-DD 日期字符串 */
  date: string;
  /** 用于排序的毫秒时间戳 */
  timestamp: number;
}

const DATE_PATTERN =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** 解析 YAML `date` 字段值，支持 YYYY-MM-DD、YYYY/MM/DD 与 ISO 日期时间；非法日历日期返回 null */
export function parseFrontmatterDate(rawValue?: string | null): ParsedDocumentDate | null {
  if (typeof rawValue !== "string") return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  const match = DATE_PATTERN.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return null;
  }
  const date = `${match[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (match[4] === undefined) {
    return { date, timestamp: utcDate.getTime() };
  }
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const tz = match[7];
  if (tz) {
    const normalizedTz = tz === "Z" || tz.includes(":") ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`;
    const iso = `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}${normalizedTz}`;
    const parsedTs = Date.parse(iso);
    if (!Number.isNaN(parsedTs)) return { date, timestamp: parsedTs };
  }
  return { date, timestamp: Date.UTC(year, month - 1, day, hour, minute, second) };
}

/** 读取文档 YAML Frontmatter 中的有效 `date` 字段；缺失、重复或格式无效时返回 null */
export function extractDocumentDate(md?: string | null): ParsedDocumentDate | null {
  if (typeof md !== "string") return null;
  const parsed = parseFrontmatter(md);
  if (parsed.kind === "invalid") return null;
  const dates = parsed.fields.filter((field) => field.key === "date");
  if (dates.length !== 1 || dates[0].kind !== "scalar" || dates[0].hasNonString) return null;
  return parseFrontmatterDate(dates[0].value);
}

/** 更新或写入 YAML Frontmatter 的 `date` 字段；传入空字符串时删除该字段 */
export function patchFrontmatterDate(raw: string, nextDate: string): string {
  const block = readFrontmatterBlock(raw);
  if (!block) return raw;
  const parsed = parseFields(block);
  if (!parsed.ok) return raw;
  const dates = parsed.fields.filter((field) => field.key === "date");
  if (dates.length > 1 || (dates[0] && dates[0].kind !== "scalar")) return raw;
  const trimmed = nextDate.trim();
  if (!trimmed) {
    return dates[0] ? removeFrontmatterField(raw, "date") : raw;
  }
  if (dates[0]) {
    if (!dates[0].hasNonString && dates[0].value.trim() === trimmed) return raw;
    return patchFrontmatterScalar(raw, "date", trimmed);
  }
  return addFrontmatterField(raw, "date", trimmed);
}

/** 从 YAML 字面块标量（`latex: |`）的原始字段文本中提取去缩进后的 LaTeX 导言区源码 */
function extractBlockScalarBody(rawField: string): string | null {
  const lines = rawField.replace(/\r\n?/g, "\n").split("\n");
  const header = lines[0] || "";
  const colonIdx = header.indexOf(":");
  if (colonIdx < 0) return null;
  const indicator = stripInlineComment(header.slice(colonIdx + 1)).content.trim();
  if (!/^[|>][+-]?\d*$/.test(indicator)) return null;
  const bodyLines = lines.slice(1);
  let minIndent = Infinity;
  for (const line of bodyLines) {
    if (!line.trim()) continue;
    const m = /^( *)/.exec(line);
    const indent = m ? m[1].length : 0;
    if (indent < minIndent) minIndent = indent;
  }
  if (!Number.isFinite(minIndent)) return "";
  const dedented = bodyLines.map((line) => (line.trim() ? line.slice(minIndent) : ""));
  while (dedented.length > 0 && dedented[dedented.length - 1] === "") dedented.pop();
  return dedented.join("\n");
}

/** 读取文档 YAML Frontmatter 中的 `latex` 导言区（支持 `latex: |` 多行块与单行字符串） */
export function extractLatexPreamble(md?: string | null): string {
  if (typeof md !== "string") return "";
  const block = readFrontmatterBlock(md);
  if (!block) return "";
  const parsed = parseFields(block);
  if (!parsed.ok) return "";
  const fields = parsed.fields.filter((f) => f.key === "latex");
  if (fields.length !== 1) return "";
  const field = fields[0];
  if (field.kind === "scalar") return field.value;
  if (field.kind === "readonly") {
    return extractBlockScalarBody(field.raw) ?? "";
  }
  return "";
}

/** 更新或写入 YAML Frontmatter 的 `latex: |` 字段；传入空文本时删除该字段 */
export function patchFrontmatterLatex(raw: string, nextLatex: string): string {
  const block = readFrontmatterBlock(raw);
  if (!block) return raw;
  const parsed = parseFields(block);
  if (!parsed.ok) return raw;
  const normalized = nextLatex.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n+$/, "");
  if (!normalized.trim()) {
    return removeFrontmatterField(raw, "latex");
  }
  const eol = block.eol || "\n";
  const indented = normalized
    .split("\n")
    .map((line) => (line ? `  ${line}` : ""))
    .join(eol);
  const serialized = `latex: |${eol}${indented}${eol}`;
  const existing = parsed.fields.find((f) => f.key === "latex");
  if (existing) {
    const start = block.lines[existing.line - 1].start;
    const end = block.lines[existing.endLine - 1].fullEnd;
    return raw.slice(0, start) + serialized + raw.slice(end);
  }
  const close = block.lines[block.closeIndex];
  return raw.slice(0, close.start) + serialized + raw.slice(close.start);
}

/**
 * 旧正文 `#tag` 与已有 YAML `tags` 合并去重，只在显式迁移时调用，不参与索引。
 * 正文中的原始 `#tag` 文本不会被删除或改写。
 */
export function mergeLegacyTags(md: string): string[] {
  return normalizeTags([...readDocumentMetadata(md).tags, ...extractLegacyBodyTags(md)]);
}

export const PUBLIC_FRONTMATTER_KEYS = new Set(["title", "date", "tags", "latex"]);

export function isValidCustomFrontmatterKey(
  key: string,
  options?: { isSlides?: boolean },
): boolean {
  const k = key.trim();
  if (!k || k !== key || !validFieldKey(k)) return false;
  if (PUBLIC_FRONTMATTER_KEYS.has(k)) return false;
  if (options?.isSlides && (k === "type" || k === "theme" || k === "aspectRatio")) return false;
  return true;
}

export interface InitialCustomField {
  key: string;
  value: string;
}

export interface InitialDocumentProperties {
  date?: string;
  tags?: readonly string[];
  latex?: string;
  customFields?: readonly InitialCustomField[];
}

/** 将新建文档时用户填写的公共与自定义属性合并写入已有合法 Frontmatter 中 */
export function applyInitialProperties(
  md: string,
  props?: InitialDocumentProperties,
  options?: { isSlides?: boolean },
): string {
  if (!props) return md;
  const extracted = extractRawFrontmatterBlock(md);
  if (!extracted) return md;
  let raw = extracted.raw;
  if (parseFrontmatter(raw).kind === "invalid") return md;

  if (props.tags && props.tags.length > 0) {
    const existingTags = readDocumentMetadata(raw).tags;
    raw = patchDocumentMetadata(raw, { tags: normalizeTags([...existingTags, ...props.tags]) });
  }
  if (props.date !== undefined) {
    raw = patchFrontmatterDate(raw, props.date);
  }
  if (props.latex !== undefined && props.latex.trim()) {
    raw = patchFrontmatterLatex(raw, props.latex);
  }
  if (props.customFields && props.customFields.length > 0) {
    for (const item of props.customFields) {
      const k = item.key.trim();
      if (!isValidCustomFrontmatterKey(k, options)) continue;
      const found = findField(raw, k);
      if (found) {
        if (found.field.kind === "scalar") {
          raw = patchFrontmatterScalar(raw, k, item.value.trim());
        }
      } else {
        raw = addFrontmatterField(raw, k, item.value.trim());
      }
    }
  }
  return raw + extracted.rest;
}

/**
 * 新建文档的初始正文：Normal 与 Paper 都带顶层 `title` 与 `tags`。
 * - 模板自带围栏时合并公共字段，不产生嵌套或重复 YAML 块；模板已填的 `tags` 原样保留并与新建标签合并去重。
 * - Paper 保留完整 `paper` JSON schema，`paper.title` 留空（或使用传入值），与笔记标题互不覆盖。
 * - 模板围栏损坏时整份保持原样，绝不另起一个 YAML 块包裹原文。
 */
export function createInitialDocumentBody(input: {
  docType: "normal" | "paper";
  title: string;
  templateMd?: string;
  paperMeta?: Partial<Omit<PaperMeta, "schema" | "readingProgress">>;
  properties?: InitialDocumentProperties;
}): string {
  const body = input.templateMd || "";
  if (/^[^\S\n]*---[ \t]*\r?(?:\n|$)/.test(body) && !extractRawFrontmatterBlock(body)) return body;
  let withMetadata = patchDocumentMetadata(body, { title: input.title.trim() });
  if (input.properties) {
    withMetadata = applyInitialProperties(withMetadata, input.properties);
  }
  if (input.docType !== "paper") return withMetadata;
  const basePaper = createPaperMeta("");
  return setPaperMeta(withMetadata, {
    ...basePaper,
    ...(input.paperMeta || {}),
  });
}

/** 显式更新指定字段。无围栏时新建公共字段，损坏或无法安全修改时整次保持原文。 */
export function patchDocumentMetadata(md: string, patch: { title?: string; tags?: readonly string[] }): string {
  if (patch.title === undefined && patch.tags === undefined) return md;
  const extracted = extractRawFrontmatterBlock(md);
  if (!extracted && /^[^\S\n]*---[ \t]*\r?(?:\n|$)/.test(md)) return md;
  const eol = md.match(/\r?\n/)?.[0] ?? "\n";
  let raw = extracted?.raw ?? `---${eol}---`;
  const parsed = parseFrontmatter(raw);
  if (parsed.kind === "invalid") return md;
  const titles = parsed.fields.filter((field) => field.key === "title");
  const tags = parsed.fields.filter((field) => field.key === "tags");
  if (patch.title !== undefined || !extracted) {
    const field = titles[0];
    if (titles.length > 1 || (field && field.kind !== "scalar")) return md;
    const title = patch.title?.trim() ?? "";
    if (!field) raw = addFrontmatterField(raw, "title", title);
    else if (field.hasNonString || field.value.trim() !== title) {
      raw = patchFrontmatterScalar(raw, "title", title);
    }
  }
  if (patch.tags !== undefined || !extracted) {
    const field = tags[0];
    if (tags.length > 1 || field?.readonly || (field?.kind === "scalar" && field.value)) return md;
    const items = normalizeTags(patch.tags ?? []);
    if (!field) raw = addFrontmatterField(raw, "tags", items);
    else if (field.kind !== "list" || field.hasNonString || field.items.length !== items.length ||
      items.some((item, index) => item !== field.items[index])) {
      raw = patchFrontmatterList(raw, "tags", items);
    }
  }
  return raw + (extracted?.rest ?? (md ? eol + md : ""));
}
