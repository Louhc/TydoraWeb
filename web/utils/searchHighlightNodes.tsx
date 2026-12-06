import type { ReactNode } from "react";
import { stripInlineHtml } from "@shared/tydora-format";
import { foldQuery, foldText, needsFold } from "@shared/vault-search";

/**
 * 全局搜索结果高亮渲染（迁移自桌面端 Tydora `utils/searchHighlightNodes.tsx`）：
 * - 先剥掉行内 HTML（避免 `<span data-color="...">` 裸露）；
 * - 依赖 T1 1:1 字形等价折叠，折叠串命中下标与原文逐字符对齐，标记全部命中。
 */
export function highlightSearchNodes(rawText: string, query: string): ReactNode {
  const clean = stripInlineHtml(rawText);
  if (!query) return clean;
  const useFold = needsFold(query);
  const hay = useFold ? foldText(clean.toLowerCase()) : clean.toLowerCase();
  const needle = useFold ? foldQuery(query.toLowerCase()) : query.toLowerCase();
  if (!needle) return clean;

  const nodes: ReactNode[] = [];
  let pos = 0;
  let idx = hay.indexOf(needle);
  if (idx < 0) return clean;
  let key = 0;
  while (idx >= 0) {
    if (idx > pos) nodes.push(clean.slice(pos, idx));
    nodes.push(
      <mark key={key++} className="search-result-mark">
        {clean.slice(idx, idx + needle.length)}
      </mark>,
    );
    pos = idx + needle.length;
    idx = hay.indexOf(needle, pos);
  }
  if (pos < clean.length) nodes.push(clean.slice(pos));
  return <>{nodes}</>;
}
