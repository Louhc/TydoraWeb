/**
 * Markdown 元数据与展示工具（大纲提取与字数统计直接复用 `@shared/tydora-format` 单一真相源）。
 */
export {
  countMarkdownWords,
  extractTocFromMarkdown,
  type TocHeading,
} from "@shared/tydora-format";

export function formatRelativeTime(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} 天前`;
  return new Date(ts).toISOString().slice(5, 10);
}
