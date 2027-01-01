/**
 * Tydora 源码模式（CodeMirror）使用的 Markdown 语言。
 *
 * 在标准 GFM / 上下标之外，所有 `{{...}}` 模板都会被整体匹配：
 * - 已知模板且参数结构完整：模板色；
 * - 未知模板、参数不足、花括号不配平：警示色，仍覆盖完整源码范围。
 *
 * 这样源码模式不会只识别 Ruby，也不会让错误模板散落成普通文本。
 */
import { Language, foldNodeProp } from "@codemirror/language";
import { commonmarkLanguage } from "@codemirror/lang-markdown";
import { parseMixed } from "@lezer/common";
import { parser as markdownParser, GFM, Subscript, Superscript } from "@lezer/markdown";
import { Tag, tags } from "@lezer/highlight";
import { isValidTemplateSource } from "@shared/markdown-templates";
import { latexStreamLanguage } from "./latex-language";

/** 所有合法模板共用的源码高亮 tag。 */
export const templateShorthandTag = Tag.define();
/** 所有结构错误的 `{{...}}` 共用警示 tag。 */
export const templateErrorShorthandTag = Tag.define();

const KNOWN_TEMPLATE_HEAD_RE =
  /^\{\{\s*(Ruby|Color|Hilite|Font|Straight|Wavy|Double|Dashed|Dotted)\b/;

/** 从一处 `{{` 开始扫描同层配对的 `}}`；未闭合时返回当前行尾并标记错误。 */
function scanTemplate(text: string): { end: number; balanced: boolean } {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") return { end: i, balanced: false };
    if (text[i] === "{" && text[i + 1] === "{") {
      depth++;
      i++;
      continue;
    }
    if (text[i] === "}" && text[i + 1] === "}") {
      depth--;
      i++;
      if (depth === 0) return { end: i + 1, balanced: true };
      if (depth < 0) return { end: i + 1, balanced: false };
    }
  }
  return { end: text.length, balanced: false };
}

const templateShorthand = {
  defineNodes: [
    { name: "TydoraTemplate", style: templateShorthandTag },
    { name: "TydoraTemplateError", style: templateErrorShorthandTag },
  ],
  parseInline: [
    {
      name: "TydoraTemplate",
      parse(cx: any, next: number, pos: number) {
        if (next !== 123 /* '{' */ || cx.slice(pos, pos + 2) !== "{{") return -1;
        const text = cx.slice(pos, cx.end);
        // 仅对已知 Tydora 模板名做合法/错误判定，避免把 {{date}} 等普通双花括号误报为错误块
        if (!KNOWN_TEMPLATE_HEAD_RE.test(text)) return -1;
        const scanned = scanTemplate(text);
        const nodeName = scanned.balanced && isValidTemplateSource(text.slice(0, scanned.end))
          ? "TydoraTemplate"
          : "TydoraTemplateError";
        return cx.addElement(cx.elt(nodeName, pos, pos + scanned.end));
      },
    },
  ],
};

const YAML_KV_LINE_RE = /^\s*[a-zA-Z_][a-zA-Z0-9_.-]*\s*:(?:\s|$)/;
const YAML_CONT_LINE_RE = /^\s*(?:-\s+|\s+\S)/;

/**
 * 预检当前位置 `---` 是否构成合法 YAML 块：
 * - 文档顶部（start === 0）：只要后续存在闭合 `---` / `...` 即视为 Frontmatter；
 * - 文档中部（如 Slides 单页 YAML 块 `---\nbackground: ...\n---`）：
 *   要求紧接首行不为空、至少包含一行 `key:` 键值对、且块内所有非空行均为 YAML 语法，
 *   避免误吞普通水平线或幻灯片分隔线之间的正文与 `# 标题`。
 */
function hasClosingFrontmatterFence(cx: any, startPos: number): boolean {
  const input = cx?.input;
  if (!input || typeof input.read !== "function" || typeof input.length !== "number") return false;
  const maxSpan = startPos === 0 ? 65536 : 4096;
  const sample = String(input.read(startPos, Math.min(input.length, startPos + maxSpan)));
  const lines = sample.split(/\r?\n/);
  if (lines.length < 2 || lines[0].trim() !== "---") return false;

  if (startPos === 0) {
    for (let i = 1; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed === "---" || trimmed === "...") return true;
    }
    return false;
  }

  // 文档中部 YAML 块（Slides 每页配置）：开栅栏后紧跟内容（不以空行起头），且每行均为合法 YAML
  if (!lines[1].trim()) return false;
  let kvCount = 0;
  const limit = Math.min(lines.length, 42);
  for (let i = 1; i < limit; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (trimmed === "---" || trimmed === "...") {
      return kvCount > 0;
    }
    if (!trimmed) continue;
    if (YAML_KV_LINE_RE.test(raw)) {
      kvCount++;
      continue;
    }
    if (YAML_CONT_LINE_RE.test(raw)) continue;
    return false;
  }
  return false;
}

function pushYamlLineElements(cx: any, lineStart: number, text: string, out: any[]) {
  if (!text.trim()) return;
  if (/^\s*#/.test(text)) {
    out.push(cx.elt("FrontmatterComment", lineStart, lineStart + text.length));
    return;
  }
  const listMatch = /^(\s*)(-)(\s+)(.*)$/.exec(text);
  if (listMatch) {
    const dashStart = lineStart + listMatch[1].length;
    out.push(cx.elt("FrontmatterMark", dashStart, dashStart + 1));
    const valStart = dashStart + 1 + listMatch[3].length;
    if (listMatch[4]) {
      out.push(cx.elt("FrontmatterValue", valStart, lineStart + text.length));
    }
    return;
  }
  const kvMatch = /^(\s*)([^#:\s][^:]*?)(:)(\s*)(.*)$/.exec(text);
  if (kvMatch) {
    const keyStart = lineStart + kvMatch[1].length;
    const keyEnd = keyStart + kvMatch[2].length;
    out.push(cx.elt("FrontmatterKey", keyStart, keyEnd));
    out.push(cx.elt("FrontmatterMark", keyEnd, keyEnd + 1));
    const valText = kvMatch[5];
    if (valText) {
      const valStart = keyEnd + 1 + kvMatch[4].length;
      const valEnd = lineStart + text.length;
      const trimmedVal = valText.trim();
      const valNode =
        /^(?:true|false|null|~)$/i.test(trimmedVal)
          ? "FrontmatterAtom"
          : /^-?\d+(?:\.\d+)?$/.test(trimmedVal)
            ? "FrontmatterNumber"
            : "FrontmatterValue";
      out.push(cx.elt(valNode, valStart, valEnd));
    }
    return;
  }
  out.push(cx.elt("FrontmatterValue", lineStart, lineStart + text.length));
}

/** 文档顶部 YAML Frontmatter（`---\n...\n---`）块解析，避免闭合 `---` 把 YAML 误判为 Setext 二级标题。 */
const yamlFrontmatter = {
  defineNodes: [
    { name: "Frontmatter", block: true },
    { name: "FrontmatterMark", style: tags.meta },
    { name: "FrontmatterKey", style: tags.keyword },
    { name: "FrontmatterValue", style: tags.string },
    { name: "FrontmatterNumber", style: tags.number },
    { name: "FrontmatterAtom", style: tags.atom },
    { name: "FrontmatterComment", style: tags.comment },
  ],
  parseBlock: [
    {
      name: "Frontmatter",
      before: "HorizontalRule",
      parse(cx: any, line: any) {
        if (line.text.trim() !== "---") return false;
        const blockStart: number = cx.lineStart;
        if (!hasClosingFrontmatterFence(cx, blockStart)) return false;

        const children: any[] = [
          cx.elt("FrontmatterMark", blockStart, blockStart + line.text.length),
        ];
        while (cx.nextLine()) {
          const start = cx.lineStart;
          const text: string = line.text;
          const end = start + text.length;
          const trimmed = text.trim();
          if (trimmed === "---" || trimmed === "...") {
            children.push(cx.elt("FrontmatterMark", start, end));
            cx.addElement(cx.elt("Frontmatter", blockStart, end, children));
            cx.nextLine();
            return true;
          }
          pushYamlLineElements(cx, start, text, children);
        }
        return false;
      },
    },
  ],
};

/** 预检多行 `$$` 块是否存在闭合 `$$`，避免未闭合时把后续正文全部吞入公式块。 */
function hasClosingMathFence(cx: any, startPos: number): boolean {
  const input = cx?.input;
  if (!input || typeof input.read !== "function" || typeof input.length !== "number") return false;
  const maxSpan = 65536;
  const sample = String(input.read(startPos, Math.min(input.length, startPos + maxSpan)));
  const lines = sample.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const stripped = lines[i].replace(/^\s*(?:>\s*)*/, "").trimEnd();
    if (stripped.endsWith("$$")) return true;
  }
  return false;
}

/** 校验行内 `$` 分隔符边界（与 `src/Editor/extensions/math.ts` 的 `isValidDelim` 保持同口径）。 */
function isValidInlineMathDelim(cx: any, pos: number): { canOpen: boolean; canClose: boolean } {
  const prevChar = pos > cx.offset ? cx.char(pos - 1) : -1;
  const nextChar = pos + 1 < cx.end ? cx.char(pos + 1) : -1;
  let canOpen = true;
  let canClose = true;
  if (prevChar === 32 || prevChar === 9 || (nextChar >= 48 && nextChar <= 57)) {
    canClose = false;
  }
  if (nextChar === 32 || nextChar === 9 || nextChar === 10 || nextChar === 13 || nextChar === -1) {
    canOpen = false;
  }
  return { canOpen, canClose };
}

/** 将多行公式的内容区间合并为尽量少的 `MathContent` 节点，跨引用前缀时保留行尾换行以正确终止 `%` 注释。 */
function appendMathContentElements(
  cx: any,
  ranges: Array<{ from: number; to: number }>,
  out: any[],
) {
  if (ranges.length === 0) return;
  let curFrom = ranges[0].from;
  let curTo = ranges[0].to;
  for (let i = 1; i < ranges.length; i++) {
    const next = ranges[i];
    if (next.from === curTo + 1) {
      curTo = next.to;
    } else {
      if (curTo > curFrom) out.push(cx.elt("MathContent", curFrom, curTo + 1));
      curFrom = next.from;
      curTo = next.to;
    }
  }
  if (curTo > curFrom) out.push(cx.elt("MathContent", curFrom, curTo));
}

/** LaTeX 数学公式（块级 `$$...$$` 与行内 `$...$`）解析，并嵌套复用 `latexStreamLanguage` 词法高亮。 */
const latexMath = {
  defineNodes: [
    { name: "BlockMath", block: true },
    { name: "InlineMath" },
    { name: "MathMark", style: tags.meta },
    { name: "MathContent" },
  ],
  parseBlock: [
    {
      name: "BlockMath",
      before: "FencedCode",
      parse(cx: any, line: any) {
        if (line.indent >= 4) return false;
        const rest: string = line.text.slice(line.pos);
        const openMatch = /^(\s*)\$\$/.exec(rest);
        if (!openMatch) return false;

        const openOffset = line.pos + openMatch[1].length;
        const openStart: number = cx.lineStart + openOffset;
        const openEnd = openStart + 2;
        const afterOpen = line.text.slice(openOffset + 2);

        // 单行块级公式：$$...$$
        if (afterOpen.trimEnd().endsWith("$$")) {
          const closeRel = afterOpen.lastIndexOf("$$");
          const closeStart = openEnd + closeRel;
          const closeEnd = closeStart + 2;
          const children: any[] = [cx.elt("MathMark", openStart, openEnd)];
          if (closeStart > openEnd) {
            children.push(cx.elt("MathContent", openEnd, closeStart));
          }
          children.push(cx.elt("MathMark", closeStart, closeEnd));
          cx.addElement(cx.elt("BlockMath", openStart, closeEnd, children));
          cx.nextLine();
          return true;
        }

        // 多行块级公式：预检后续是否存在闭合 $$
        if (!hasClosingMathFence(cx, cx.lineStart)) return false;

        const children: any[] = [cx.elt("MathMark", openStart, openEnd)];
        const contentRanges: Array<{ from: number; to: number }> = [];
        const firstLineEnd: number = cx.lineStart + line.text.length;
        if (firstLineEnd > openEnd) {
          contentRanges.push({ from: openEnd, to: firstLineEnd });
        }

        let lastEnd = firstLineEnd;
        while (cx.nextLine()) {
          const contentStart: number = cx.lineStart + line.pos;
          const lineRest: string = line.text.slice(line.pos);
          const lineEnd: number = cx.lineStart + line.text.length;
          lastEnd = lineEnd;

          if (lineRest.trimEnd().endsWith("$$")) {
            const closeRel = lineRest.lastIndexOf("$$");
            const closeStart = contentStart + closeRel;
            const closeEnd = closeStart + 2;
            if (closeStart > contentStart) {
              contentRanges.push({ from: contentStart, to: closeStart });
            }
            appendMathContentElements(cx, contentRanges, children);
            children.push(cx.elt("MathMark", closeStart, closeEnd));
            cx.addElement(cx.elt("BlockMath", openStart, closeEnd, children));
            cx.nextLine();
            return true;
          }

          contentRanges.push({ from: contentStart, to: lineEnd });
        }

        // 若因外层容器（如引用块）提前终止，兜底收尾已消费行
        appendMathContentElements(cx, contentRanges, children);
        cx.addElement(cx.elt("BlockMath", openStart, lastEnd, children));
        return true;
      },
    },
  ],
  parseInline: [
    {
      name: "InlineMath",
      before: "Emphasis",
      parse(cx: any, next: number, pos: number) {
        if (next !== 36 /* '$' */) return -1;
        // $$ 归块级规则，行内不得接手
        if (cx.char(pos + 1) === 36 || (pos > cx.offset && cx.char(pos - 1) === 36)) return -1;
        if (!isValidInlineMathDelim(cx, pos).canOpen) return -1;

        let scan = pos + 1;
        let closePos = -1;
        while (scan < cx.end) {
          const ch = cx.char(scan);
          if (ch === 36 /* '$' */) {
            let bs = 0;
            for (let p = scan - 1; p >= pos + 1 && cx.char(p) === 92 /* '\\' */; p--) bs++;
            if (bs % 2 === 0) {
              closePos = scan;
              break;
            }
          }
          scan++;
        }

        if (closePos === -1 || closePos === pos + 1) return -1;
        if (cx.char(closePos + 1) === 36) return -1;
        if (!isValidInlineMathDelim(cx, closePos).canClose) return -1;

        const children = [
          cx.elt("MathMark", pos, pos + 1),
          cx.elt("MathContent", pos + 1, closePos),
          cx.elt("MathMark", closePos, closePos + 1),
        ];
        return cx.addElement(cx.elt("InlineMath", pos, closePos + 1, children));
      },
    },
  ],
  wrap: parseMixed((node) => {
    if (node.name === "InlineMath") {
      const content = node.node.getChild("MathContent");
      if (!content || content.from >= content.to) return null;
      return {
        parser: latexStreamLanguage.parser,
        overlay: [{ from: content.from, to: content.to }],
      };
    }
    if (node.name === "BlockMath") {
      const overlay: Array<{ from: number; to: number }> = [];
      for (let child = node.node.firstChild; child; child = child.nextSibling) {
        if (child.name === "MathContent" && child.from < child.to) {
          overlay.push({ from: child.from, to: child.to });
        }
      }
      if (overlay.length === 0) return null;
      return {
        parser: latexStreamLanguage.parser,
        overlay,
      };
    }
    return null;
  }),
};

/** 表格、Frontmatter 与块级公式折叠：`markdownLanguage` 里也带了表格这条，自己配置时要一并补上。 */
const tableFold = {
  props: [
    foldNodeProp.add({
      Table: (tree: any, state: any) => ({ from: state.doc.lineAt(tree.from).to, to: tree.to }),
      Frontmatter: (tree: any, state: any) => ({ from: state.doc.lineAt(tree.from).to, to: tree.to }),
      BlockMath: (tree: any, state: any) => ({ from: state.doc.lineAt(tree.from).to, to: tree.to }),
    }),
  ],
};

/** Tydora 的 Markdown 语言：YAML Frontmatter + LaTeX 公式 + GFM + 上下标 + 全量 `{{...}}` 模板高亮，不含 Emoji 短代码。 */
export const tydoraMarkdownLanguage = new Language(
  commonmarkLanguage.data,
  markdownParser.configure([
    yamlFrontmatter,
    latexMath,
    GFM,
    Subscript,
    Superscript,
    templateShorthand,
    tableFold,
  ]),
  [],
  "markdown",
);
