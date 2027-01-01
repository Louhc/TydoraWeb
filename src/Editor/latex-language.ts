import { HighlightStyle, StreamLanguage } from "@codemirror/language";
import { tags } from "@lezer/highlight";

/**
 * 轻量 LaTeX 数学词法高亮（区分命令、环境名、括号、上下标、对齐符、数字、注释）。
 * 供公式编辑弹窗（LatexCodeEditor）与源码模式嵌套数学块（tydoraMarkdownLanguage）共用。
 */
export const latexStreamLanguage = StreamLanguage.define<{ expectEnv: boolean }>({
  startState: () => ({ expectEnv: false }),
  token(stream, state) {
    if (stream.eatSpace()) return null;

    // 注释 % ...
    if (stream.peek() === "%") {
      stream.skipToEnd();
      state.expectEnv = false;
      return "comment";
    }

    // 环境名 {aligned}
    if (state.expectEnv && stream.peek() === "{") {
      stream.next();
      return "bracket";
    }
    if (state.expectEnv) {
      if (stream.match(/^[a-zA-Z0-9*]+/)) {
        state.expectEnv = false;
        return "typeName";
      }
      state.expectEnv = false;
    }

    // 反斜杠命令与换行符 \\
    if (stream.peek() === "\\") {
      if (stream.match(/^\\\\\*?/)) {
        return "operator";
      }
      if (stream.match(/^\\(?:begin|end)\b/)) {
        state.expectEnv = true;
        return "keyword";
      }
      if (stream.match(/^\\[a-zA-Z]+\*?/)) {
        return "tagName";
      }
      stream.next();
      if (!stream.eol()) stream.next();
      return "escape";
    }

    // 括号
    if (stream.match(/^[{}[\]()]/)) {
      return "bracket";
    }

    // 上下标、对齐符与常见运算符
    if (stream.match(/^[\^_&=<>\-+*/|]/)) {
      return "operator";
    }

    // 数字
    if (stream.match(/^\d+(?:\.\d+)?/)) {
      return "number";
    }

    stream.next();
    return null;
  },
});

export const latexHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--hljs-keyword, var(--accent))", fontWeight: "600" },
  { tag: tags.typeName, color: "var(--hljs-string, #2da44e)", fontWeight: "600" },
  { tag: tags.tagName, color: "var(--accent)" },
  { tag: tags.escape, color: "var(--hljs-built_in, var(--accent))" },
  { tag: tags.bracket, color: "var(--hljs-built_in, #d97706)", fontWeight: "500" },
  { tag: tags.operator, color: "var(--hljs-keyword, #c678dd)" },
  { tag: tags.number, color: "var(--hljs-number, #d19a66)" },
  { tag: tags.comment, color: "var(--hljs-comment, var(--text-tertiary))", fontStyle: "italic" },
]);
