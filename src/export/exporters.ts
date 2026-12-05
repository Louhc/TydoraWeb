// HTML 导出实现（纯 Web 精简版：仅保留 buildHtmlDoc，已剥离 PDF/PNG/微信公众号死代码）

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 构建自包含的 HTML 文档字符串 */
export function buildHtmlDoc(
  raw: HTMLElement,
  css: string,
  themeName: string,
  title: string,
  options?: { exportShadow?: boolean; pageBackground?: string },
): string {
  // 安全清理：移除所有 <script> 标签和内联事件处理器，避免在 iframe srcDoc /
  // 导出的 HTML 中触发 "Unexpected end of input" 及 "Blocked script execution" 等错误。
  raw.querySelectorAll("script").forEach((el) => el.remove());
  const allEls = raw.querySelectorAll("*");
  for (const el of Array.from(allEls)) {
    for (const attr of Array.from(el.attributes)) {
      // 内联事件处理器（onclick / onerror / onload 等）
      if (attr.name.startsWith("on")) {
        (el as HTMLElement).removeAttribute(attr.name);
      }
      // javascript: 协议 URL
      if (attr.name === "href" && attr.value.trim().toLowerCase().startsWith("javascript:")) {
        (el as HTMLElement).removeAttribute("href");
      }
    }
  }

  const shadowCss = options?.exportShadow
    ? `
<style>
/* 导出文件专属：内容区背景阴影（不影响预览窗口） */
html, body { background: var(--bg-secondary, #f5f5f5); }
.export-page {
  margin: 40px auto !important;
  box-shadow: 0 4px 24px rgba(0, 0, 0, 0.12);
  border-radius: 8px;
}
@media print {
  html, body { background: var(--bg-primary, #ffffff); }
  .export-page { margin: 0 auto !important; box-shadow: none; border-radius: 0; }
}
</style>`
    : "";

  // 页面底色：默认跟随主题；PDF 预览时会传入白色以与实际导出一致
  const pageBackground = options?.pageBackground ?? "var(--bg-primary, #ffffff)";

  return `<!DOCTYPE html>
<html data-theme="${escapeHtml(themeName)}" lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' fill='none'%3E%3Crect width='32' height='32' rx='7' fill='%238a5cf5'/%3E%3Cg stroke='%23fff' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M10 11 L16 21 M22 11 L16 21 M10 11 L22 11'/%3E%3C/g%3E%3Cg fill='%23fff'%3E%3Ccircle cx='10' cy='11' r='3'/%3E%3Ccircle cx='22' cy='11' r='3'/%3E%3Ccircle cx='16' cy='21' r='3'/%3E%3C/g%3E%3C/svg%3E" />
<style>
${css}
</style>
<style>
html, body { margin: 0; height: 100%; overflow-y: auto; }
/* 滚动条与主题底色融合：轨道透明，避免带底色的主题下右侧出现白色竖条。
   html 和 body 都可能成为滚动容器，必须两者都覆盖，否则另一方的默认白色轨道会露出来 */
html, body {
  scrollbar-width: thin;
  scrollbar-color: var(--border, rgba(0, 0, 0, 0.22)) transparent;
}
html::-webkit-scrollbar, body::-webkit-scrollbar { width: 10px; }
html::-webkit-scrollbar-track, body::-webkit-scrollbar-track { background: transparent; }
html::-webkit-scrollbar-thumb, body::-webkit-scrollbar-thumb {
  background: var(--border, rgba(0, 0, 0, 0.22));
  border-radius: 5px;
}
html::-webkit-scrollbar-thumb:hover, body::-webkit-scrollbar-thumb:hover {
  background: var(--text-secondary, rgba(0, 0, 0, 0.35));
}
.export-page {
  max-width: 1024px;
  margin: 0 auto;
  padding: 48px;
  box-sizing: border-box;
  background: ${pageBackground};
  color: var(--text-primary, #1f2330);
}
.export-page p {
  margin: 0.5em 0;
  line-height: 1.6;
}
.export-page hr {
  border: none;
  border-top: 1px solid var(--border, #d9ede5);
  margin: 2em 0;
}
.export-page ul,
.export-page ol {
  padding-left: 2em;
  margin: 0.5em 0;
  position: relative;
}
.export-page ul { list-style-type: disc; }
.export-page ol { list-style-type: decimal; }
.export-page ul ul { list-style-type: circle; }
.export-page ul ul ul { list-style-type: square; }
.export-page li { margin: 0.25em 0; }
.export-page li > p { margin: 0; }

/* 嵌套无序列表缩进引导竖线（画在嵌套 ul 上，比画在父 li 上更容易对齐） */
.export-page li > ul:not([data-type="taskList"])::before {
  content: '';
  position: absolute;
  left: -1em;
  top: 0;
  bottom: 0;
  width: 1px;
  background: #d9ede5;
  opacity: 0.6;
}
/* 嵌套有序列表缩进引导竖线 */
.export-page ol ol::before,
.export-page ul ol::before {
  content: '';
  position: absolute;
  left: -0.8em;
  top: 0;
  bottom: 0;
  width: 1px;
  background: #d9ede5;
  opacity: 0.6;
}

/* ── 任务列表 ── */
.export-page ul[data-type="taskList"] {
  list-style: none;
  padding-left: 0;
  position: relative;
}
.export-page ul[data-type="taskList"] li {
  display: flex;
  align-items: flex-start;
  gap: 0.5em;
}
.export-page ul[data-type="taskList"] li > label {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  padding-top: 1px;
}
.export-page ul[data-type="taskList"] li > label > span:not(.export-checkbox-svg) {
  display: none;
}
.export-page ul[data-type="taskList"] li > label input[type="checkbox"] {
  width: 18px;
  height: 18px;
  margin: 0;
  -webkit-appearance: none;
  -moz-appearance: none;
  appearance: none;
  border: 2px solid #c0c0c0;
  border-radius: 50%;
  background: transparent;
  position: relative;
  flex-shrink: 0;
  outline: none;
}
.export-page ul[data-type="taskList"] li > label input[type="checkbox"]:checked {
  background: #5b8c5a;
  border-color: #5b8c5a;
}
.export-page ul[data-type="taskList"] li > label input[type="checkbox"]:checked::after {
  content: "";
  position: absolute;
  left: 4px;
  top: 1px;
  width: 5px;
  height: 9px;
  border: solid #fff;
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.export-page ul[data-type="taskList"] li > div {
  flex: 1;
  min-width: 0;
}
.export-page ul[data-type="taskList"] li > div > p:first-child {
  margin-top: 0;
  margin-bottom: 0;
}
.export-page ul[data-type="taskList"] li > div > p + p {
  margin-top: 0.5em;
}
.export-page ul[data-type="taskList"] li[data-checked="true"] > div > p {
  text-decoration: line-through;
  color: #999;
}
.export-page ul[data-type="taskList"] ul[data-type="taskList"] {
  margin: 0.25em 0;
  margin-left: 10px;
  position: relative;
}
/* 任务列表缩进引导竖线 */
.export-page ul[data-type="taskList"] ul[data-type="taskList"]::before {
  content: '';
  position: absolute;
  left: -26px;
  top: 0;
  bottom: 0.5em;
  width: 1px;
  background: #d9ede5;
  opacity: 0.6;
}

.export-page blockquote {
  border-left: 3px solid var(--border, #d9ede5);
  padding-left: 1em;
  margin: 1em 0;
  color: var(--text-secondary, #666);
}

.export-page :not(pre) > code {
  background: rgba(0, 0, 0, 0.06);
  padding: var(--padding-code-inline-y, 0.2em) var(--padding-code-inline-x, 0.4em);
  border: 1px solid var(--border, #e0e0e0);
  border-radius: var(--radius-code-inline, 4px);
  font-family: "Fira Code", "Consolas", monospace;
  font-size: 0.9em;
  color: #e83e8c;
}

/* 代码块 */
.export-page pre {
  background: var(--bg-code, #f5f5f5);
  border-radius: 6px;
  padding: 1em;
  overflow-x: auto;
  font-family: "Fira Code", "Consolas", monospace;
  font-size: 0.9em;
  line-height: 1.5;
  color: var(--text-primary, #1f2330);
}
.export-page pre code {
  background: none;
  padding: 0;
  border-radius: 0;
  font-size: inherit;
  color: inherit;
}
/* 代码块语法高亮（lowlight / hljs 类名） */
.export-page .hljs-keyword,
.export-page .hljs-selector-tag,
.export-page .hljs-type,
.export-page .hljs-literal,
.export-page .hljs-section,
.export-page .hljs-link,
.export-page .hljs-meta {
  color: var(--hljs-keyword, #d73a49);
}
.export-page .hljs-string,
.export-page .hljs-title,
.export-page .hljs-name,
.export-page .hljs-attribute,
.export-page .hljs-symbol,
.export-page .hljs-bullet,
.export-page .hljs-addition,
.export-page .hljs-variable,
.export-page .hljs-template-tag,
.export-page .hljs-template-variable {
  color: var(--hljs-string, #032f62);
}
.export-page .hljs-comment,
.export-page .hljs-quote,
.export-page .hljs-deletion {
  color: var(--hljs-comment, #6a737d);
}
.export-page .hljs-number,
.export-page .hljs-regexp,
.export-page .hljs-params {
  color: var(--hljs-number, #005cc5);
}
.export-page .hljs-built_in,
.export-page .hljs-operator {
  color: var(--hljs-built_in, #e36209);
}

.export-page table {
  border-collapse: collapse;
  width: 100%;
  margin: 1em 0;
}
.export-page th,
.export-page td {
  border: 1px solid var(--border, #d9ede5);
  padding: 0.5em 0.75em;
  text-align: left;
}
.export-page th {
  background: var(--bg-secondary, #f5f5f5);
  font-weight: 600;
}

.export-page .callout {
  border-left: 4px solid;
  border-radius: 0 6px 6px 0;
  padding: 12px 16px;
  margin: 1em 0;
  position: relative;
  color: inherit;
}
.export-page .callout-title {
  display: block;
  font-weight: 600;
  margin-bottom: 6px;
  font-size: 0.9em;
}
.export-page .callout-note       { background: rgba(9, 105, 218, 0.08);   border-color: #0969da; }
.export-page .callout-tip        { background: rgba(26, 127, 55, 0.08);   border-color: #1a7f37; }
.export-page .callout-important  { background: rgba(130, 80, 223, 0.08);  border-color: #8250df; }
.export-page .callout-warning    { background: rgba(191, 135, 0, 0.08);   border-color: #bf8700; }
.export-page .callout-caution    { background: rgba(207, 34, 46, 0.08);   border-color: #cf222e; }
.export-page .callout-abstract   { background: rgba(9, 105, 218, 0.08);   border-color: #0969da; }
.export-page .callout-info       { background: rgba(9, 105, 218, 0.08);   border-color: #0969da; }
.export-page .callout-success    { background: rgba(26, 127, 55, 0.08);   border-color: #1a7f37; }
.export-page .callout-question   { background: rgba(130, 80, 223, 0.08);  border-color: #8250df; }
.export-page .callout-failure    { background: rgba(207, 34, 46, 0.08);   border-color: #cf222e; }
.export-page .callout-danger     { background: rgba(207, 34, 46, 0.08);   border-color: #cf222e; }
.export-page .callout-bug        { background: rgba(207, 34, 46, 0.08);   border-color: #cf222e; }
.export-page .callout-example    { background: rgba(130, 80, 223, 0.08);  border-color: #8250df; }
.export-page .callout-quote      { background: rgba(157, 157, 157, 0.12); border-color: #9d9d9d; }
.export-page .callout-faq        { background: rgba(9, 105, 218, 0.08);   border-color: #0969da; }

.export-page .callout-title-note,
.export-page .callout-title-abstract,
.export-page .callout-title-info      { color: #0969da; }
.export-page .callout-title-tip,
.export-page .callout-title-success   { color: #1a7f37; }
.export-page .callout-title-important,
.export-page .callout-title-question,
.export-page .callout-title-example   { color: #8250df; }
.export-page .callout-title-warning   { color: #bf8700; }
.export-page .callout-title-caution,
.export-page .callout-title-failure,
.export-page .callout-title-danger,
.export-page .callout-title-bug       { color: #cf222e; }
.export-page .callout-title-quote     { color: #9d9d9d; }
.export-page .callout-title-faq       { color: #0969da; }

/* ── Frontmatter / 元数据块 ── */
.export-page .frontmatter-node,
.export-page [data-type="frontmatter"] {
  background: var(--bg-secondary, #f5f5f5);
  border: 1px solid var(--border, #e0e0e0);
  border-radius: 8px;
  margin: 1em 0;
  font-size: 0.85em;
}
.export-page .frontmatter-label {
  padding: 4px 12px;
  font-size: 0.8em;
  font-weight: 500;
  color: var(--text-secondary, #999);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  border-bottom: 1px solid var(--border, #e0e0e0);
}
.export-page .frontmatter-node .frontmatter-content,
.export-page [data-type="frontmatter"] > code {
  display: block;
  margin: 0;
  padding: 12px 16px;
  background: transparent;
  border: none;
  border-radius: 0;
  font-family: "Fira Code", "Consolas", monospace;
  font-size: inherit;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-primary, #1f2330);
}
@media print {
  .export-page { padding: 0; }
}
</style>
${shadowCss}
</head>
<body>
<div class="export-page">${raw.outerHTML}</div>
</body>
</html>`;
}
