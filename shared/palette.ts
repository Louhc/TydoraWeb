/**
 * 全仓唯一语义调色板（前后台 / 顶部工具栏 / 右键菜单 / 编辑器扩展共用）。
 *
 * 约定（见 AGENTS.md 第 6 条）：
 * - 序列化写入语义 id：`{{Color|red|文字}}`、`{{Hilite|yellow|文字}}`
 * - 嵌套顺序：Hilite 外 → Color → Ruby 最内
 */

export interface PaletteColor {
  /** 写入 Markdown 模板的语义 ID */
  id: string;
  /** 渲染用 CSS 颜色值 */
  color: string;
  /** 中文展示名 */
  label: string;
  /** i18n key（兼容桌面扩展） */
  labelKey: string;
}

/**
 * 文字颜色调色板（6 色中饱和中间调，兼顾深/浅主题可读性）。
 */
export const TEXT_COLORS: PaletteColor[] = [
  { id: "red", color: "#e03131", label: "红", labelKey: "editor.textColor.red" },
  { id: "orange", color: "#e8590c", label: "橙", labelKey: "editor.textColor.orange" },
  { id: "green", color: "#2f9e44", label: "绿", labelKey: "editor.textColor.green" },
  { id: "blue", color: "#1c7ed6", label: "蓝", labelKey: "editor.textColor.blue" },
  { id: "violet", color: "#7048e8", label: "紫", labelKey: "editor.textColor.violet" },
  { id: "pink", color: "#d6336c", label: "粉", labelKey: "editor.textColor.pink" },
];

/**
 * 荧光笔高亮调色板（6 色浅底，渲染层经 alpha 半透明叠在背景上）。
 */
export const HIGHLIGHT_COLORS: PaletteColor[] = [
  { id: "yellow", color: "#ffe58f", label: "黄", labelKey: "editor.highlightColor.yellow" },
  { id: "green", color: "#b7ebc6", label: "绿", labelKey: "editor.highlightColor.green" },
  { id: "blue", color: "#b3ddff", label: "蓝", labelKey: "editor.highlightColor.blue" },
  { id: "pink", color: "#ffc9de", label: "粉", labelKey: "editor.highlightColor.pink" },
  { id: "purple", color: "#dcc9ff", label: "紫", labelKey: "editor.highlightColor.purple" },
  { id: "orange", color: "#ffd6a5", label: "橙", labelKey: "editor.highlightColor.orange" },
];

export type UnderlineStyleId = "straight" | "wavy" | "double" | "dashed" | "dotted";

export interface UnderlineStyleOption {
  id: UnderlineStyleId;
  templateName: "Straight" | "Wavy" | "Double" | "Dashed" | "Dotted";
  label: string;
}

export const UNDERLINE_STYLES: readonly UnderlineStyleOption[] = [
  { id: "straight", templateName: "Straight", label: "直线下划线" },
  { id: "wavy", templateName: "Wavy", label: "波浪下划线" },
  { id: "double", templateName: "Double", label: "双下划线" },
  { id: "dashed", templateName: "Dashed", label: "虚线下划线" },
  { id: "dotted", templateName: "Dotted", label: "圆点下划线" },
] as const;

export function findTextColor(idOrColor: string): PaletteColor | undefined {
  const key = idOrColor.trim().toLowerCase();
  return TEXT_COLORS.find((c) => c.id === key || c.color.toLowerCase() === key);
}

export function findHighlightColor(idOrColor: string): PaletteColor | undefined {
  const key = idOrColor.trim().toLowerCase();
  return HIGHLIGHT_COLORS.find((c) => c.id === key || c.color.toLowerCase() === key);
}
