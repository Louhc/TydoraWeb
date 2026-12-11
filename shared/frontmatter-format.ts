import {
  normalizePaperMeta,
  parsePaperMeta,
  updatePaperMeta,
  type PaperMeta,
  type PaperReadingProgress,
} from "./paper-format";

export type FrontmatterScalar = string | number | boolean | null;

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

function readFrontmatterBlock(raw: string): FrontmatterBlock | null {
  const lines = splitSourceLines(raw);
  if (lines[0]?.text.trim() !== "---") return null;
  let closeIndex = -1;
  for (let index = 1; index < lines.length; index++) {
    const trimmed = lines[index].text.trim();
    if (trimmed === "---" || trimmed === "...") {
      closeIndex = index;
      break;
    }
  }
  if (closeIndex < 0) return null;
  const firstEol = raw.slice(lines[0].end, lines[0].fullEnd);
  return {
    raw,
    openLine: lines[0].text,
    closeLine: lines[closeIndex].text,
    eol: firstEol || "\n",
    innerLines: lines.slice(1, closeIndex).map((line) => line.text),
    lines,
    closeIndex,
  };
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
    if (char === '"' || char === "'") quote = char;
    else if (char === "#" && (index === 0 || /\s/.test(value[index - 1]))) {
      return { content: value.slice(0, index), comment: value.slice(index) };
    }
  }
  return { content: value, comment: "" };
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

function parseInlineList(rawValue: string): { ok: true; items: string[] } | { ok: false; reason: string } {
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
    if (char === '"' || char === "'") quote = char;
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
    if (char === '"' || char === "'") quote = char;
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
  return { ok: true, items };
}

function consumeNestedLines(block: FrontmatterBlock, keyIndex: number): number {
  let end = keyIndex + 1;
  while (end < block.closeIndex) {
    const line = block.lines[end].text;
    if (!line.trim() || /^\s/.test(line)) end++;
    else break;
  }
  while (end > keyIndex + 1 && !block.lines[end - 1].text.trim()) end--;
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
      for (let nestedIndex = index + 1; nestedIndex < end; nestedIndex++) {
        const nested = block.lines[nestedIndex].text;
        if (!nested.trim()) continue;
        if (/^[ \t]*\t/.test(nested)) {
          return { ok: false, result: invalid(block.raw, "YAML 缩进不能使用制表符", nestedIndex + 1) };
        }
        const item = nested.match(/^ +-[ \t]*(.*)$/);
        if (!item || !item[1].trim() || /^(?:[^\s:'"][^:]*):(?:\s|$)/.test(item[1].trim())) {
          validList = false;
          break;
        }
        const parsed = parseScalar(stripInlineComment(item[1]).content);
        if (!parsed.ok) return { ok: false, result: invalid(block.raw, parsed.reason, nestedIndex + 1) };
        items.push(parsed.value);
      }
      if (validList && items.length > 0) {
        fields.push({
          key,
          kind: "list",
          readonly: false,
          items,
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
    /^(?:null|~|true|false|yes|no|on|off|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)$/i.test(value) ||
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
  return block.raw.slice(0, valueStart) + serialized + block.raw.slice(contentEnd);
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
    const firstItem = block.lines[field.line];
    const lastItem = block.lines[field.endLine - 1];
    const indent = firstItem.text.match(/^ */)?.[0] ?? "  ";
    const replacement = items.length > 0
      ? items.map((item) => `${indent}- ${item}${block.eol}`).join("")
      : "";
    return raw.slice(0, firstItem.start) + replacement + raw.slice(lastItem.fullEnd);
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
