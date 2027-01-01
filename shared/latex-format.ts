/**
 * 纯函数 LaTeX 数学格式化与源码公式区间定位工具。
 *
 * 设计约束：
 * - 无外部依赖，可直接在前端（MathDialog / 源码模式）与 Node 测试中复用；
 * - 词法级安全格式化：跳过 `\text{...}` / `\mathrm{...}` / `\operatorname{...}` / `%` 注释内部，
 *   绝不破坏有效 LaTeX 语义；
 * - 块级模式下自动将 `\begin{...}...\end{...}` 展开为 2 空格缩进多行结构并在 `\\` 后断行；
 *   行内模式下保持单行紧凑格式。
 */

export interface FormatLatexOptions {
  /** 是否按块级公式排版（展开环境与 `\\` 换行）；默认 true */
  block?: boolean;
  /** 缩进空格数；默认 2 */
  indentSize?: number;
}

export interface SourceMathRange {
  /** 包含分隔符（`$` 或 `$$`）的起始字符偏移 */
  from: number;
  /** 包含分隔符（`$` 或 `$$`）的结束字符偏移 */
  to: number;
  /** 不含分隔符的纯 LaTeX 内容 */
  latex: string;
  /** true 表示 `$$...$$`，false 表示 `$...$` */
  block: boolean;
}

type TokenKind =
  | "begin"
  | "end"
  | "rowbreak"
  | "command"
  | "verbatim"
  | "comment"
  | "open"
  | "close"
  | "amp"
  | "script"
  | "op"
  | "plusminus"
  | "comma"
  | "punct"
  | "newline"
  | "space"
  | "word"
  | "number"
  | "other";

interface LatexToken {
  kind: TokenKind;
  value: string;
}

/** 内部文本应原样保留的命令（不重排内部空白与符号） */
const VERBATIM_TEXT_COMMANDS = new Set([
  "\\text",
  "\\textbf",
  "\\textit",
  "\\textrm",
  "\\textsf",
  "\\texttt",
  "\\textup",
  "\\textnormal",
  "\\mbox",
  "\\hbox",
  "\\operatorname",
  "\\operatorname*",
  "\\label",
  "\\tag",
  "\\tag*",
  "\\eqref",
  "\\ref",
  "\\href",
  "\\url",
]);

/** 需要在两侧规范空格的二元关系 / 箭头 / 运算命令 */
const SPACED_BINARY_COMMANDS = new Set([
  "\\le",
  "\\leq",
  "\\leqslant",
  "\\ge",
  "\\geq",
  "\\geqslant",
  "\\neq",
  "\\ne",
  "\\approx",
  "\\equiv",
  "\\sim",
  "\\simeq",
  "\\cong",
  "\\propto",
  "\\doteq",
  "\\triangleq",
  "\\in",
  "\\notin",
  "\\ni",
  "\\subset",
  "\\subseteq",
  "\\supset",
  "\\supseteq",
  "\\subsetneq",
  "\\supsetneq",
  "\\to",
  "\\rightarrow",
  "\\leftarrow",
  "\\leftrightarrow",
  "\\Rightarrow",
  "\\Leftarrow",
  "\\Leftrightarrow",
  "\\longrightarrow",
  "\\longleftarrow",
  "\\longleftrightarrow",
  "\\Longrightarrow",
  "\\Longleftarrow",
  "\\Longleftrightarrow",
  "\\iff",
  "\\implies",
  "\\impliedby",
  "\\mapsto",
  "\\longmapsto",
  "\\pm",
  "\\mp",
  "\\times",
  "\\cdot",
  "\\div",
  "\\cup",
  "\\cap",
  "\\setminus",
  "\\oplus",
  "\\otimes",
  "\\odot",
  "\\wedge",
  "\\vee",
  "\\land",
  "\\lor",
  "\\mid",
  "\\parallel",
  "\\perp",
  "\\prec",
  "\\preceq",
  "\\succ",
  "\\succeq",
]);

function readBalanced(s: string, start: number, open: string, close: string): number {
  if (s[start] !== open) return -1;
  let depth = 0;
  let i = start;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

function tokenizeLatex(src: string): LatexToken[] {
  const tokens: LatexToken[] = [];
  const n = src.length;
  let i = 0;

  while (i < n) {
    const ch = src[i];

    // 换行
    if (ch === "\n") {
      tokens.push({ kind: "newline", value: "\n" });
      i++;
      continue;
    }

    // 水平空白
    if (ch === " " || ch === "\t") {
      let j = i + 1;
      while (j < n && (src[j] === " " || src[j] === "\t")) j++;
      tokens.push({ kind: "space", value: src.slice(i, j) });
      i = j;
      continue;
    }

    // 注释 % ...
    if (ch === "%") {
      let j = i + 1;
      while (j < n && src[j] !== "\n") j++;
      tokens.push({ kind: "comment", value: src.slice(i, j) });
      i = j;
      continue;
    }

    // 反斜杠命令 / 换行符 \\
    if (ch === "\\") {
      // 行尾换行 \\ 或 \\* 或 \\[4pt]
      if (src[i + 1] === "\\") {
        let j = i + 2;
        if (src[j] === "*") j++;
        let k = j;
        while (k < n && (src[k] === " " || src[k] === "\t")) k++;
        if (src[k] === "[") {
          const endBracket = readBalanced(src, k, "[", "]");
          if (endBracket !== -1) {
            j = endBracket;
          }
        }
        tokens.push({ kind: "rowbreak", value: src.slice(i, j).replace(/^\\\\(\*?)\s+\[/, "\\\\$1[") });
        i = j;
        continue;
      }

      // 字母命令 \foo 或 \foo*
      const cmdMatch = /^\\[a-zA-Z]+\*?/.exec(src.slice(i));
      if (cmdMatch) {
        const cmd = cmdMatch[0];
        let j = i + cmd.length;

        // \begin{env}[opt]{cols}...
        if (cmd === "\\begin" || cmd === "\\end") {
          let k = j;
          while (k < n && (src[k] === " " || src[k] === "\t")) k++;
          const envEnd = readBalanced(src, k, "{", "}");
          if (envEnd !== -1) {
            let endPos = envEnd;
            if (cmd === "\\begin") {
              // 紧跟的可选 [...] 或列对齐 {...}（如 \begin{array}{cc} / \begin{aligned}[t]）
              let scan = endPos;
              while (scan < n) {
                let ws = scan;
                while (ws < n && (src[ws] === " " || src[ws] === "\t")) ws++;
                if (src[ws] === "[") {
                  const optEnd = readBalanced(src, ws, "[", "]");
                  if (optEnd !== -1) {
                    endPos = optEnd;
                    scan = optEnd;
                    continue;
                  }
                }
                if (src[ws] === "{") {
                  const envName = src.slice(k + 1, envEnd - 1).trim();
                  if (envName === "array" || envName === "alignedat" || envName === "alignat" || envName === "alignat*") {
                    const argEnd = readBalanced(src, ws, "{", "}");
                    if (argEnd !== -1) {
                      endPos = argEnd;
                      scan = argEnd;
                      continue;
                    }
                  }
                }
                break;
              }
            }
            const raw = src.slice(i, endPos).replace(/^\\(begin|end)\s+\{/, "\\$1{");
            tokens.push({ kind: cmd === "\\begin" ? "begin" : "end", value: raw });
            i = endPos;
            continue;
          }
        }

        // 文本/标签类命令：整体原样保留
        if (VERBATIM_TEXT_COMMANDS.has(cmd)) {
          let k = j;
          while (k < n && (src[k] === " " || src[k] === "\t")) k++;
          if (src[k] === "{") {
            let endPos = readBalanced(src, k, "{", "}");
            if (endPos !== -1) {
              // \href{url}{text} 有两个花括号参数
              if (cmd === "\\href") {
                let k2 = endPos;
                while (k2 < n && (src[k2] === " " || src[k2] === "\t")) k2++;
                const second = readBalanced(src, k2, "{", "}");
                if (second !== -1) endPos = second;
              }
              tokens.push({ kind: "verbatim", value: src.slice(i, endPos) });
              i = endPos;
              continue;
            }
          }
        }

        tokens.push({
          kind: SPACED_BINARY_COMMANDS.has(cmd) ? "op" : "command",
          value: cmd,
        });
        i = j;
        continue;
      }

      // 单字符转义（\{ \} \, \; \! \  \% \$ \& 等）
      if (i + 1 < n) {
        const pair = src.slice(i, i + 2);
        tokens.push({ kind: "command", value: pair });
        i += 2;
        continue;
      }
      tokens.push({ kind: "other", value: "\\" });
      i++;
      continue;
    }

    // 括号
    if (ch === "{" || ch === "(" || ch === "[") {
      tokens.push({ kind: "open", value: ch });
      i++;
      continue;
    }
    if (ch === "}" || ch === ")" || ch === "]") {
      tokens.push({ kind: "close", value: ch });
      i++;
      continue;
    }

    // 对齐符 & 与 &=
    if (ch === "&") {
      tokens.push({ kind: "amp", value: "&" });
      i++;
      continue;
    }

    // 上下标
    if (ch === "^" || ch === "_") {
      tokens.push({ kind: "script", value: ch });
      i++;
      continue;
    }

    // 二元关系单字符
    if (ch === "=" || ch === "<" || ch === ">") {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }

    // 加减号（后续按上下文区分二元/一元）
    if (ch === "+" || ch === "-") {
      tokens.push({ kind: "plusminus", value: ch });
      i++;
      continue;
    }

    if (ch === ",") {
      tokens.push({ kind: "comma", value: "," });
      i++;
      continue;
    }

    if (ch === ";" || ch === ":") {
      tokens.push({ kind: "punct", value: ch });
      i++;
      continue;
    }

    // 数字
    if (ch >= "0" && ch <= "9") {
      let j = i + 1;
      while (j < n && ((src[j] >= "0" && src[j] <= "9") || src[j] === ".")) j++;
      tokens.push({ kind: "number", value: src.slice(i, j) });
      i = j;
      continue;
    }

    // 字母
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z")) {
      let j = i + 1;
      while (j < n && ((src[j] >= "a" && src[j] <= "z") || (src[j] >= "A" && src[j] <= "Z"))) j++;
      tokens.push({ kind: "word", value: src.slice(i, j) });
      i = j;
      continue;
    }

    tokens.push({ kind: "other", value: ch });
    i++;
  }

  return tokens;
}

function isOperandEnd(tok: LatexToken | null): boolean {
  if (!tok) return false;
  return (
    tok.kind === "word" ||
    tok.kind === "number" ||
    tok.kind === "close" ||
    tok.kind === "verbatim" ||
    (tok.kind === "command" && tok.value !== "\\left" && tok.value !== "\\middle" && !/^\\(?:big|Big|bigg|Bigg)[lm]?$/.test(tok.value)) ||
    (tok.kind === "other" && (tok.value === "'" || tok.value === "!" || tok.value === "|"))
  );
}

/** 格式化单行 token 序列（不含 newline/begin/end/rowbreak） */
function formatLineTokens(rawTokens: LatexToken[]): string {
  // 过滤首尾空白并记录原始相邻关系
  let start = 0;
  let end = rawTokens.length;
  while (start < end && rawTokens[start].kind === "space") start++;
  while (end > start && rawTokens[end - 1].kind === "space") end--;
  if (start >= end) return "";

  // 合并 &= 或 &\le 等对齐关系符，避免拆成 "& ="
  const items: Array<{ tok: LatexToken; hadSpaceBefore: boolean }> = [];
  let pendingSpace = false;
  for (let i = start; i < end; i++) {
    const t = rawTokens[i];
    if (t.kind === "space") {
      pendingSpace = true;
      continue;
    }
    items.push({ tok: t, hadSpaceBefore: pendingSpace });
    pendingSpace = false;
  }

  // 跟踪花括号深度及“是否处于紧凑上下标花括号内”（如 ^{n-1} / _{i+1} 保持紧凑）
  const braceStack: boolean[] = [];
  let inCompactScript = false;
  let out = "";

  for (let i = 0; i < items.length; i++) {
    const { tok, hadSpaceBefore } = items[i];
    const prev = i > 0 ? items[i - 1].tok : null;

    if (tok.kind === "open" && tok.value === "{") {
      const compact = prev?.kind === "script";
      braceStack.push(compact);
      if (compact) inCompactScript = true;
    }

    let needSpace = false;

    if (prev) {
      // 1. 注释前至少保留一个空格
      if (tok.kind === "comment") {
        needSpace = true;
      }
      // 2. 对齐符 &：前后空格；若紧跟 = / \le 等关系符组成 &=，则 & 与关系符之间不加空格
      else if (tok.kind === "amp") {
        needSpace = prev.kind !== "open";
      } else if (prev.kind === "amp") {
        needSpace = tok.kind !== "op" && tok.kind !== "close" && tok.kind !== "comma" && tok.kind !== "punct";
      }
      // 3. 上下标 ^ / _ 紧贴左右操作数
      else if (tok.kind === "script" || prev.kind === "script") {
        needSpace = false;
      }
      // 4. 左括号后、右括号前、逗号/分号/冒号前不加空格
      else if (prev.kind === "open" || tok.kind === "close" || tok.kind === "comma" || tok.kind === "punct") {
        needSpace = false;
      }
      // 5. 逗号后加空格（数字千分位 1,000 除外）
      else if (prev.kind === "comma") {
        const prevBeforeComma = i >= 2 ? items[i - 2].tok : null;
        const isThousandSep = prevBeforeComma?.kind === "number" && tok.kind === "number" && !hadSpaceBefore;
        needSpace = !isThousandSep;
      }
      // 6. 二元关系/箭头符号前后加空格
      else if (tok.kind === "op" || prev.kind === "op") {
        needSpace = true;
      }
      // 7. 加减号：仅在非紧凑上下标内且前驱为操作数时视为二元运算符加空格
      else if (tok.kind === "plusminus") {
        const isBinary = !inCompactScript && isOperandEnd(prev);
        needSpace = isBinary;
      } else if (prev.kind === "plusminus") {
        const prevBeforePm = i >= 2 ? items[i - 2].tok : null;
        const wasBinary = !inCompactScript && isOperandEnd(prevBeforePm);
        needSpace = wasBinary;
      }
      // 8. 防止 \cmd 与后续字母粘连（如 \alpha x 不能拼成 \alphax）
      else if (
        prev.kind === "command" &&
        /^\\[a-zA-Z]+$/.test(prev.value) &&
        (tok.kind === "word" || (hadSpaceBefore && tok.kind === "number"))
      ) {
        needSpace = true;
      }
      // 9. 其余情况保留原本存在的单个空格
      else if (hadSpaceBefore) {
        needSpace = true;
      }
    }

    if (needSpace && out.length > 0 && !out.endsWith(" ")) {
      out += " ";
    }
    out += tok.value;

    if (tok.kind === "close" && tok.value === "}") {
      braceStack.pop();
      inCompactScript = braceStack.some(Boolean);
    }
  }

  return out.trimEnd();
}

/**
 * 格式化 LaTeX 数学公式。
 * - `block: true`：展开 `\begin{...}...\end{...}` 并按层级缩进，环境内 `\\` 后自动断行；
 * - `block: false`：行内公式保持单行紧凑（含 `%` 注释时保留换行以免注释吞掉后续公式）。
 */
export function formatLatexMath(input: string, options: FormatLatexOptions = {}): string {
  const normalized = input.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return "";

  const block = options.block ?? true;
  const indentUnit = " ".repeat(Math.max(1, options.indentSize ?? 2));
  const tokens = tokenizeLatex(normalized);
  const hasComment = tokens.some((t) => t.kind === "comment");

  // 行内模式（无注释）：折叠为单行再规范空白
  if (!block && !hasComment) {
    const flat: LatexToken[] = [];
    for (const t of tokens) {
      if (t.kind === "newline") {
        flat.push({ kind: "space", value: " " });
      } else {
        flat.push(t);
      }
    }
    return formatLineTokens(flat);
  }

  // 块级模式（或含注释的行内模式）：按环境与换行结构化排版
  const lines: string[] = [];
  let current: LatexToken[] = [];
  let depth = 0;

  const flushCurrent = (indentDepth: number, suffix = "") => {
    const formatted = formatLineTokens(current);
    current = [];
    if (!formatted && !suffix) return;
    const prefix = indentUnit.repeat(Math.max(0, indentDepth));
    if (formatted && suffix) {
      lines.push(`${prefix}${formatted} ${suffix}`);
    } else if (formatted) {
      lines.push(`${prefix}${formatted}`);
    } else if (suffix) {
      lines.push(`${prefix}${suffix}`);
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    if (tok.kind === "begin") {
      if (current.some((t) => t.kind !== "space")) {
        flushCurrent(depth);
      } else {
        current = [];
      }
      lines.push(`${indentUnit.repeat(depth)}${tok.value}`);
      depth++;
      continue;
    }

    if (tok.kind === "end") {
      if (current.some((t) => t.kind !== "space")) {
        flushCurrent(depth);
      } else {
        current = [];
      }
      depth = Math.max(0, depth - 1);
      // 检查 \end{...} 后是否紧跟标点（如 `,` / `.`）
      let endLine = `${indentUnit.repeat(depth)}${tok.value}`;
      let j = i + 1;
      while (j < tokens.length && tokens[j].kind === "space") j++;
      if (j < tokens.length && (tokens[j].kind === "comma" || tokens[j].kind === "punct" || (tokens[j].kind === "other" && tokens[j].value === "."))) {
        endLine += tokens[j].value;
        i = j;
      }
      lines.push(endLine);
      continue;
    }

    if (tok.kind === "rowbreak") {
      // 在环境内或块级多行中，将 `\\` 放在当前行末并换行
      flushCurrent(depth, tok.value);
      continue;
    }

    if (tok.kind === "newline") {
      if (current.some((t) => t.kind !== "space")) {
        flushCurrent(depth);
      } else {
        current = [];
        // 顶层（非环境内部）保留至多一个空行，方便分段公式可读性
        if (depth === 0 && lines.length > 0 && lines[lines.length - 1] !== "") {
          lines.push("");
        }
      }
      continue;
    }

    current.push(tok);
  }

  if (current.some((t) => t.kind !== "space")) {
    flushCurrent(depth);
  }

  // 去除首尾空行
  while (lines.length > 0 && lines[0] === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  return lines.join("\n");
}

function hasEvenBackslashes(s: string, idx: number): boolean {
  let bs = 0;
  for (let p = idx - 1; p >= 0 && s[p] === "\\"; p--) bs++;
  return bs % 2 === 0;
}

/**
 * 在 Markdown 源码中查找覆盖 `offset` 的公式区间（`$...$` 或 `$$...$$`）。
 * 自动跳过 YAML frontmatter、代码围栏（``` / ~~~）及行内反引号代码段。
 */
export function findMathRangeAtOffset(markdown: string, offset: number): SourceMathRange | null {
  if (!markdown || offset < 0 || offset > markdown.length) return null;
  const n = markdown.length;
  let i = 0;

  // 跳过开头的 YAML frontmatter
  if (markdown.startsWith("---\n") || markdown.startsWith("---\r\n")) {
    const closeMatch = /\r?\n---(?:\r?\n|$)/.exec(markdown.slice(3));
    if (closeMatch) {
      i = 3 + closeMatch.index + closeMatch[0].length;
      if (offset < i) return null;
    }
  }

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  while (i < n) {
    // 行首检查代码围栏
    const atLineStart = i === 0 || markdown[i - 1] === "\n";
    if (atLineStart) {
      let lineEnd = markdown.indexOf("\n", i);
      if (lineEnd === -1) lineEnd = n;
      const lineTrim = markdown.slice(i, lineEnd).trim();
      const fence = /^(```+|~~~+)/.exec(lineTrim);
      if (fence) {
        if (!inFence) {
          inFence = true;
          fenceChar = fence[1][0];
          fenceLen = fence[1].length;
        } else if (
          fence[1][0] === fenceChar &&
          fence[1].length >= fenceLen &&
          lineTrim.slice(fence[1].length).trim() === ""
        ) {
          inFence = false;
        }
        i = lineEnd + 1;
        continue;
      }
      if (inFence) {
        i = lineEnd + 1;
        continue;
      }
    }

    if (inFence) {
      i++;
      continue;
    }

    // 跳过行内反引号代码段
    if (markdown[i] === "`" && hasEvenBackslashes(markdown, i)) {
      let tickLen = 0;
      while (i + tickLen < n && markdown[i + tickLen] === "`") tickLen++;
      const delim = "`".repeat(tickLen);
      let search = i + tickLen;
      let closeIdx = -1;
      while (search < n) {
        const idx = markdown.indexOf(delim, search);
        if (idx === -1) break;
        const beforeOk = idx === 0 || markdown[idx - 1] !== "`";
        const afterOk = idx + tickLen >= n || markdown[idx + tickLen] !== "`";
        if (beforeOk && afterOk) {
          closeIdx = idx;
          break;
        }
        search = idx + 1;
      }
      if (closeIdx !== -1) {
        i = closeIdx + tickLen;
        continue;
      }
      i += tickLen;
      continue;
    }

    // 块级公式 $$...$$
    if (markdown[i] === "$" && markdown[i + 1] === "$" && hasEvenBackslashes(markdown, i)) {
      const bodyStart = i + 2;
      let j = bodyStart;
      let closeIdx = -1;
      while (j < n - 1) {
        if (markdown[j] === "$" && markdown[j + 1] === "$" && hasEvenBackslashes(markdown, j)) {
          closeIdx = j;
          break;
        }
        j++;
      }
      if (closeIdx !== -1) {
        const to = closeIdx + 2;
        if (offset >= i && offset <= to) {
          return {
            from: i,
            to,
            latex: markdown.slice(bodyStart, closeIdx).trim(),
            block: true,
          };
        }
        i = to;
        continue;
      }
    }

    // 行内公式 $...$
    if (markdown[i] === "$" && markdown[i + 1] !== "$" && hasEvenBackslashes(markdown, i)) {
      const nextCode = markdown.charCodeAt(i + 1);
      if (!Number.isNaN(nextCode) && nextCode !== 32 && nextCode !== 9 && nextCode !== 10) {
        let j = i + 1;
        let closeIdx = -1;
        while (j < n) {
          const ch = markdown[j];
          if (ch === "\n") break;
          if (ch === "$" && hasEvenBackslashes(markdown, j)) {
            closeIdx = j;
            break;
          }
          j++;
        }
        if (closeIdx > i + 1 && markdown[closeIdx + 1] !== "$") {
          const prevCode = markdown.charCodeAt(closeIdx - 1);
          const afterCode = markdown.charCodeAt(closeIdx + 1);
          const validClose = prevCode !== 32 && prevCode !== 9 && !(afterCode >= 48 && afterCode <= 57);
          if (validClose) {
            const to = closeIdx + 1;
            if (offset >= i && offset <= to) {
              return {
                from: i,
                to,
                latex: markdown.slice(i + 1, closeIdx),
                block: false,
              };
            }
            i = to;
            continue;
          }
        }
      }
    }

    i++;
  }

  return null;
}
