/**
 * 清洗从外部网页（如 Gemini、ChatGPT、浏览器页面等）粘贴进来的 HTML：
 * - 浏览器复制网页选区时会把网站默认计算样式内联到 `style` 属性中
 *   （例如 `font-family: "Google Sans Text", sans-serif !important; color: rgb(31, 31, 31)`）。
 * - 若不剥离，这些网页 UI 字体与正文默认颜色会被 Tydora 的 FontFamily / TextColor
 *   扩展收为 `{{Font|...}}` / `{{Color|...}}` 模板，既污染 Markdown 源码，
 *   带有 `!important` / `var(--...)` 时还会在源码切回即时模式时触发模板报错。
 * - Tydora 自身（编辑器内部复制、静态博客前台复制）生成的字体与颜色节点
 *   始终带有 `data-font` / `data-color` / `class="md-underline"` 显式标记，
 *   清洗时予以完整保留，不影响内部复制粘贴与语义结构（标题/粗斜体/列表/表格/公式/链接等）。
 */

function splitCssDeclarations(styleAttr: string): string[] {
  const decls: string[] = [];
  let start = 0;
  let quote: string | null = null;
  let parenDepth = 0;

  for (let i = 0; i < styleAttr.length; i++) {
    const ch = styleAttr[i];
    if (quote) {
      if (ch === "\\" && i + 1 < styleAttr.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth--;
      continue;
    }
    if (ch === ";" && parenDepth === 0) {
      decls.push(styleAttr.slice(start, i));
      start = i + 1;
    }
  }
  decls.push(styleAttr.slice(start));
  return decls;
}

function stripStyleDeclarations(styleAttr: string, removeProps: ReadonlySet<string>): string {
  const kept: string[] = [];
  for (const rawDecl of splitCssDeclarations(styleAttr)) {
    const decl = rawDecl.trim();
    if (!decl) continue;
    const colonIdx = decl.indexOf(":");
    if (colonIdx === -1) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    if (removeProps.has(prop)) continue;
    kept.push(decl);
  }
  return kept.join("; ");
}

const STRIP_FONT = new Set(["font-family"]);
const STRIP_COLOR = new Set(["color"]);
const STRIP_FONT_AND_COLOR = new Set(["font-family", "color"]);

export function sanitizePastedHtml(html: string): string {
  if (!html || !/style\s*=/i.test(html)) return html;
  if (typeof DOMParser === "undefined") return html;

  const doc = new DOMParser().parseFromString(html, "text/html");
  const styledEls = doc.body.querySelectorAll("[style]");

  for (const el of Array.from(styledEls)) {
    const styleAttr = el.getAttribute("style");
    if (!styleAttr) continue;

    const hasDataFont = el.hasAttribute("data-font");
    const hasDataColor = el.hasAttribute("data-color") || el.classList.contains("md-underline");
    if (hasDataFont && hasDataColor) continue;

    const toStrip =
      !hasDataFont && !hasDataColor
        ? STRIP_FONT_AND_COLOR
        : !hasDataFont
          ? STRIP_FONT
          : STRIP_COLOR;

    const nextStyle = stripStyleDeclarations(styleAttr, toStrip);
    if (nextStyle) {
      el.setAttribute("style", nextStyle);
    } else {
      el.removeAttribute("style");
    }
  }

  return doc.body.innerHTML;
}
