import { extractTagsFromMarkdown, splitFrontmatter } from "@shared/tydora-format";

const TAG_TOKEN_PATTERN =
  "#[^\\s#\\]\\)\\}，,。！？；;：:\"'`、/\\\\」』》】〕〗〉]+(?:\\/[^\\s#\\]\\)\\}，,。！？；;：:\"'`、/\\\\」』》】〕〗〉]+)*";
const PURE_TAG_LINE_RE = new RegExp(`^${TAG_TOKEN_PATTERN}(?:\\s+${TAG_TOKEN_PATTERN})*$`);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isFenceLine(line: string, activeFence: { ch: string; len: number } | null): {
  nextFence: { ch: string; len: number } | null;
  isFence: boolean;
} {
  const m = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
  if (!m) return { nextFence: activeFence, isFence: false };
  const ch = m[1][0];
  const len = m[1].length;
  if (!activeFence) {
    return { nextFence: { ch, len }, isFence: true };
  }
  if (activeFence.ch === ch && len >= activeFence.len && m[2].trim() === "") {
    return { nextFence: null, isFence: true };
  }
  return { nextFence: activeFence, isFence: false };
}

/**
 * 保护行内代码、行内 HTML 标签与 `{{...}}` 模板片段，仅在裸正文片段上执行变换。
 */
function transformProseSegments(line: string, fn: (segment: string) => string): string {
  const protectedRe = /(`+[^`]*`+|<\/?[A-Za-z][^>]*>|\{\{[^{}]*\}\})/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = protectedRe.exec(line)) !== null) {
    if (m.index > last) {
      out += fn(line.slice(last, m.index));
    }
    out += m[0];
    last = m.index + m[0].length;
  }
  if (last < line.length) {
    out += fn(line.slice(last));
  }
  return out;
}

function removeTagFromFrontmatter(rawFrontmatterBlock: string, tag: string): string {
  const lines = rawFrontmatterBlock.split(/\r?\n/);
  const eol = rawFrontmatterBlock.includes("\r\n") ? "\r\n" : "\n";
  let inTagsBlock = false;
  const out: string[] = [];

  for (const line of lines) {
    const inlineArr = line.match(/^(\s*tags:\s*)\[([^\]]*)\](\s*)$/);
    if (inlineArr) {
      inTagsBlock = false;
      const items = inlineArr[2]
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const kept = items.filter((item) => {
        const clean = item.replace(/^['"](.*)['"]$/, "$1").replace(/^#/, "");
        return clean !== tag;
      });
      out.push(`${inlineArr[1]}[${kept.join(", ")}]${inlineArr[3]}`);
      continue;
    }

    const inlineScalar = line.match(/^(\s*tags:\s*)(.+)$/);
    if (inlineScalar && !inlineScalar[2].trim().startsWith("[")) {
      inTagsBlock = false;
      const items = inlineScalar[2]
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const kept = items.filter((item) => {
        const clean = item.replace(/^['"](.*)['"]$/, "$1").replace(/^#/, "");
        return clean !== tag;
      });
      out.push(kept.length > 0 ? `${inlineScalar[1]}${kept.join(" ")}` : `${inlineScalar[1]}[]`);
      continue;
    }

    if (/^\s*tags:\s*$/.test(line)) {
      inTagsBlock = true;
      out.push(line);
      continue;
    }

    if (inTagsBlock) {
      const listItem = line.match(/^\s*-\s*#?([^\n#]+)$/);
      if (listItem) {
        const clean = listItem[1].trim().replace(/^['"](.*)['"]$/, "$1");
        if (clean === tag) continue;
        out.push(line);
        continue;
      }
      if (line.trim() !== "") {
        inTagsBlock = false;
      }
    }

    out.push(line);
  }

  return out.join(eol);
}

/**
 * 在 Markdown 正文中切换指定标签：
 * - 若文档已含该标签：安全移除正文（避开代码块/行内代码/HTML/模板）及 frontmatter 中的对应标签，
 *   若因此产生空标签行则自动清理；
 * - 若文档不含该标签：若文末最后一行已是纯标签行则同行追加 ` #tag`，否则另起段落写入 `#tag`。
 */
export function toggleMarkdownTag(
  md: string,
  rawTag: string,
): { md: string; added: boolean; changed: boolean } {
  const tag = rawTag.trim().replace(/^#/, "");
  if (!tag || /^\d+$/.test(tag)) {
    return { md, added: false, changed: false };
  }

  const existing = extractTagsFromMarkdown(md);
  const hasTag = existing.includes(tag);
  const eol = md.includes("\r\n") ? "\r\n" : "\n";
  const hadTrailingNewline = md.endsWith("\n");

  if (!hasTag) {
    const trimmedEnd = md.replace(/(?:\r?\n)+$/, "");
    if (!trimmedEnd.trim()) {
      const next = `#${tag}${hadTrailingNewline ? eol : ""}`;
      return { md: next, added: true, changed: next !== md };
    }

    // 检查最后一个非空行是否处于围栏代码块之外且本身就是纯标签行
    const lines = trimmedEnd.split(/\r?\n/);
    let fence: { ch: string; len: number } | null = null;
    let lastLineInFence = false;
    for (let i = 0; i < lines.length; i++) {
      const res = isFenceLine(lines[i], fence);
      if (i === lines.length - 1) {
        lastLineInFence = Boolean(fence) || res.isFence;
      }
      fence = res.nextFence;
    }

    const lastLine = lines[lines.length - 1] ?? "";
    const isLastPureTagLine = !lastLineInFence && PURE_TAG_LINE_RE.test(lastLine.trim());
    let nextBody: string;
    if (isLastPureTagLine) {
      lines[lines.length - 1] = `${lastLine.trimEnd()} #${tag}`;
      nextBody = lines.join(eol);
    } else {
      nextBody = `${trimmedEnd}${eol}${eol}#${tag}`;
    }

    const next = hadTrailingNewline ? `${nextBody}${eol}` : nextBody;
    return { md: next, added: true, changed: next !== md };
  }

  // 移除已有标签
  const { frontmatter, body } = splitFrontmatter(md);
  let fmPrefix = "";
  if (frontmatter) {
    const fmEndIdx = md.length - body.length;
    const rawFmBlock = md.slice(0, fmEndIdx);
    fmPrefix = removeTagFromFrontmatter(rawFmBlock, tag);
  }

  const tagRemoveRe = new RegExp(
    `(^|\\s|[\\(\\[\\{，,。！？；;：:"'\`「『《【〔〖〈])#${escapeRegExp(tag)}(?=$|\\s|[\\]\\)\\}，,。！？；;：:"'\`、\\\\」』》】〕〗〉])`,
    "g",
  );

  const lines = body.split(/\r?\n/);
  let fence: { ch: string; len: number } | null = null;
  const keptLines: string[] = [];
  let removedPureTagLine = false;

  for (const line of lines) {
    const res = isFenceLine(line, fence);
    const inFence = Boolean(fence) || res.isFence;
    fence = res.nextFence;
    if (inFence) {
      keptLines.push(line);
      continue;
    }

    const wasPureTagLine = PURE_TAG_LINE_RE.test(line.trim());
    const replaced = transformProseSegments(line, (seg) =>
      seg.replace(tagRemoveRe, (_full, prefix: string) => prefix),
    );
    const cleaned =
      replaced !== line
        ? replaced.replace(/[ \t]{2,}/g, " ").replace(/^[ \t]+(?=\S)/, (m) => (wasPureTagLine ? "" : m)).trimEnd()
        : line;

    if (wasPureTagLine && replaced !== line && cleaned.trim() === "") {
      removedPureTagLine = true;
      continue;
    }
    keptLines.push(cleaned);
  }

  let nextBody = keptLines.join(eol);
  if (removedPureTagLine) {
    nextBody = nextBody.replace(/(?:\r?\n){3,}/g, `${eol}${eol}`).replace(/(?:\r?\n)+$/, "");
    if (hadTrailingNewline && nextBody.length > 0) {
      nextBody += eol;
    }
  }

  const next = `${fmPrefix}${nextBody}`;
  return { md: next, added: false, changed: next !== md };
}
