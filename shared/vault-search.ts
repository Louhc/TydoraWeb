/**
 * 全局搜索纯函数核心（迁移自桌面端 Tydora `services/vaultSearch.ts` + 标签查询解析）：
 * - 支持 T1 字形等价折叠（繁简/异体字/全半角，1:1 码点长度不变，命中下标可精确回切高亮）
 * - 支持 `{{Ruby|本体|读音}}` 三形匹配（原文 / 本体展开 / 读音展开）
 * - 支持 `#标签` 与 `#标签 关键字` 组合筛选（仅匹配 YAML tags，含层级前缀）
 * 前后端单一真相源：服务端 `GET /api/search` 与前端高亮共用。
 */

import { foldQuery, foldText, needsFold } from "../src/services/variantFold";

export { foldQuery, foldText, needsFold };

const SEARCH_RUBY_RE = /\{\{Ruby\s*[|:]\s*([^|{}:\n]*?)\s*[|:]\s*([^|{}:\n]*?)\s*\}\}/g;

export interface VaultSearchMatch {
  line: number;
  content: string;
}

export interface ParsedTagSearchQuery {
  tag: string;
  keyword: string;
}

/** 将一行内的 `{{Ruby|本体|读音}}` 模板展开为本体或读音 */
export function rubyExpandedLine(line: string, mode: "base" | "rt"): string {
  if (!line.includes("{{Ruby")) return line;
  SEARCH_RUBY_RE.lastIndex = 0;
  return line.replace(SEARCH_RUBY_RE, (_m, base: string, rt: string) =>
    mode === "base" ? base : rt,
  );
}

/**
 * 解析 `#标签 [关键字]` 查询：
 * - `#技术` → `{ tag: "技术", keyword: "" }`
 * - `#技术/前端 React` → `{ tag: "技术/前端", keyword: "React" }`
 * - 普通关键词 → `null`
 */
export function parseTagSearchQuery(rawQuery: string): ParsedTagSearchQuery | null {
  const trimmed = rawQuery.trim();
  if (!trimmed.startsWith("#")) return null;
  const match = trimmed.match(/^#([^\s#]+)(?:\s+([\s\S]+))?$/);
  if (!match) return null;
  const tag = match[1].trim();
  if (!tag) return null;
  return {
    tag,
    keyword: (match[2] || "").trim(),
  };
}

/** 判断文章标签是否命中查询标签（支持层级前缀，如 `#技术` 命中 `技术/前端`） */
export function matchesTagQuery(fileTag: string, queryTag: string): boolean {
  const ft = foldText(fileTag.toLowerCase());
  const qt = foldQuery(queryTag.toLowerCase());
  if (!qt) return false;
  return ft === qt || ft.startsWith(`${qt}/`);
}

/**
 * 在单篇文档正文里查找命中行（每篇上限 `maxMatches` 行）。
 * `foldedQuery` 须先经 `foldQuery(keyword.toLowerCase())` 折叠。
 */
export function matchContent(
  content: string,
  foldedQuery: string,
  maxMatches = 5,
): VaultSearchMatch[] | null {
  if (!foldedQuery) return null;
  const lines = content.split(/\r?\n/);
  const matches: VaultSearchMatch[] = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const folded = foldText(rawLine.toLowerCase());
    let hit = folded.includes(foldedQuery);
    if (!hit && folded.includes("{{ruby")) {
      hit =
        foldText(rubyExpandedLine(rawLine, "base").toLowerCase()).includes(foldedQuery) ||
        foldText(rubyExpandedLine(rawLine, "rt").toLowerCase()).includes(foldedQuery);
    }
    if (hit) {
      matches.push({ line: i + 1, content: rawLine.trim() });
      if (matches.length >= maxMatches) break;
    }
  }
  return matches.length > 0 ? matches : null;
}
