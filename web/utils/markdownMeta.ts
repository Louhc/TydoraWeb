/**
 * Markdown 元数据与展示工具（大纲提取过滤代码块、字数统计、相对时间）。
 */

export interface TocHeading {
  level: number;
  text: string;
  line: number;
  /** 同名标题出现序号（从 0 开始），供精确滚动定位 */
  occurrence: number;
}

/**
 * 提取 Markdown 标题大纲（H1–H4），严格跳过 YAML Frontmatter 与围栏代码块（``` / ~~~）内的 `#` 注释。
 */
export function extractTocFromMarkdown(md: string): TocHeading[] {
  const lines = md.split(/\r?\n/);
  const out: TocHeading[] = [];
  const seenTextCount = new Map<string, number>();

  let i = 0;
  // 跳过开头 YAML frontmatter
  if (lines[0]?.trim() === "---") {
    for (let j = 1; j < lines.length; j++) {
      if (lines[j].trim() === "---" || lines[j].trim() === "...") {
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

    const headingMatch = raw.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2]
        .replace(/\{\{Ruby\|([^|{}]+)\|[^|{}]*\}\}/g, "$1")
        .replace(/\{\{(?:Color|Hilite|Straight|Wavy|Double|Dashed|Dotted)\|[^|{}]*\|([^}]+)\}\}/g, "$1")
        .replace(/[*_`~]/g, "")
        .trim();
      if (!text) continue;
      const occurrence = seenTextCount.get(text) ?? 0;
      seenTextCount.set(text, occurrence + 1);
      out.push({ level, text, line: i + 1, occurrence });
    }
  }

  return out;
}

export function countMarkdownWords(md: string): number {
  const plain = md
    .replace(/^---[\s\S]*?---\n?/, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\{\{Ruby\|([^|{}]+)\|[^|{}]*\}\}/g, "$1")
    .replace(/\{\{[A-Za-z]+\|[^}]*\|([^|{}]+)\}\}/g, "$1")
    .replace(/[#>*`~\[\]()!_-]/g, " ");
  const cjk = (plain.match(/[\u4e00-\u9fff\u3040-\u30ff]/g) || []).length;
  const latin = (plain.replace(/[\u4e00-\u9fff\u3040-\u30ff]/g, " ").match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
}

export function formatRelativeTime(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} 天前`;
  return new Date(ts).toISOString().slice(5, 10);
}
