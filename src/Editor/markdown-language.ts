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
import { Tag } from "@lezer/highlight";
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

/** 表格折叠：`markdownLanguage` 里也带了这条，自己配置时要一并补上。 */
const tableFold = {
  props: [
    foldNodeProp.add({
      Table: (tree: any, state: any) => ({ from: state.doc.lineAt(tree.from).to, to: tree.to }),
    }),
  ],
};

/** Tydora 的 Markdown 语言：GFM + 上下标 + 全量 `{{...}}` 模板高亮，不含 Emoji 短代码。 */
export const tydoraMarkdownLanguage = new Language(
  commonmarkLanguage.data,
  markdownParser.configure([
    GFM,
    Subscript,
    Superscript,
    templateShorthand,
    tableFold,
  ]),
  [],
  "markdown",
);
