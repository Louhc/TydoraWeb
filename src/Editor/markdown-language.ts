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
import { parser as markdownParser, GFM, Subscript, Superscript } from "@lezer/markdown";
import { Tag, tags } from "@lezer/highlight";
import { isValidTemplateSource } from "@shared/markdown-templates";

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

/** 表格与 Frontmatter 折叠：`markdownLanguage` 里也带了表格这条，自己配置时要一并补上。 */
const tableFold = {
  props: [
    foldNodeProp.add({
      Table: (tree: any, state: any) => ({ from: state.doc.lineAt(tree.from).to, to: tree.to }),
      Frontmatter: (tree: any, state: any) => ({ from: state.doc.lineAt(tree.from).to, to: tree.to }),
    }),
  ],
};

/** Tydora 的 Markdown 语言：YAML Frontmatter + GFM + 上下标 + 全量 `{{...}}` 模板高亮，不含 Emoji 短代码。 */
export const tydoraMarkdownLanguage = new Language(
  commonmarkLanguage.data,
  markdownParser.configure([
    yamlFrontmatter,
    GFM,
    Subscript,
    Superscript,
    templateShorthand,
    tableFold,
  ]),
  [],
  "markdown",
);
