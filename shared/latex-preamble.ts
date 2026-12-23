/**
 * 解析文档 YAML `latex` 导言区（\usepackage、\newcommand、\renewcommand、\providecommand、
 * \DeclareMathOperator、\def 等），生成 KaTeX `macros` 映射与兼容/不支持提示。
 *
 * 设计约束：
 * - 纯函数、无外部依赖，前后端（编辑器 / MathDialog / SSG 博客 / Slides）共用同一套解析口径；
 * - 每次返回独立 `macros` 对象；调用 KaTeX 时仍应浅拷贝（KaTeX 渲染期间可能原地修改 macros）；
 * - 仅处理数学宏与 KaTeX 可兼容宏包；不支持需要完整 TeXLive 编译器的宏包（如 tikz/algorithm2e），
 *   并在 `unsupportedPackages` 中温和提示。
 */

export type LatexMacroValue = string | ((context: any) => string);
export type LatexMacroMap = Record<string, LatexMacroValue>;

export interface LatexPreambleResult {
  /** 传给 KaTeX `options.macros` 的宏定义表 */
  macros: LatexMacroMap;
  /** 已识别的内置或宏模拟 \usepackage 名称 */
  enabledPackages: string[];
  /** KaTeX 无法支持的 \usepackage 名称 */
  unsupportedPackages: string[];
  /** 用户自定义的宏数量（不含 \usepackage 注入的内置宏） */
  macroCount: number;
  /** 语法或能力边界警告 */
  warnings: string[];
}

/** KaTeX 原生已内置大部分命令的常见数学宏包 */
const BUILTIN_PACKAGES = new Set([
  "amsmath",
  "amssymb",
  "amsfonts",
  "mathtools",
  "amsthm",
  "mathrsfs",
  "stmaryrd",
  "xcolor",
  "color",
  "cancel",
  "braket",
  "upgreek",
  "esint",
  "extpfeil",
  "latexsym",
]);

const DOUBLE_STRUCK_LOWER: Record<string, string> = {
  a: "𝕒",
  b: "𝕓",
  c: "𝕔",
  d: "𝕕",
  e: "𝕖",
  f: "𝕗",
  g: "𝕘",
  h: "𝕙",
  i: "𝕚",
  j: "𝕛",
  l: "𝕝",
  m: "𝕞",
  n: "𝕟",
  o: "𝕠",
  p: "𝕡",
  q: "𝕢",
  r: "𝕣",
  s: "𝕤",
  t: "𝕥",
  u: "𝕦",
  v: "𝕧",
  w: "𝕨",
  x: "𝕩",
  y: "𝕪",
  z: "𝕫",
};

const DOUBLE_STRUCK_DIGIT: Record<string, string> = {
  "0": "𝟘",
  "2": "𝟚",
  "3": "𝟛",
  "4": "𝟜",
  "5": "𝟝",
  "6": "𝟞",
  "7": "𝟟",
  "8": "𝟠",
  "9": "𝟡",
};

/**
 * 模拟 `bbm`（\mathbbm / \mathbbmss / \mathbbmtt）与 `dsfont`（\mathds）：
 * KaTeX 原生 `\mathbb` 仅内置 A-Z 与 k，对 `\mathbb{1}` 等数字和小写字母会静默退化为普通字符。
 * - `1` 使用纯 KaTeX 内置字形组合 `{\mathrm{1}\mkern-4.2mu\mathrm{l}}`，具备精确度量且不依赖系统字体；
 * - `A-Z` / `k` 直接走 KaTeX 原生 `\mathbb`；
 * - 其余数字与小写字母映射至 Unicode 双线字符并附 `\vphantom` 补齐高度度量。
 */
function expandBlackboardBold(context: { consumeArgs(n: number): Array<Array<{ text: string }>> }): string {
  const argTokens = context.consumeArgs(1)[0];
  if (!argTokens || argTokens.length === 0) return "";
  const raw = [...argTokens]
    .reverse()
    .map((t) => t.text)
    .join("");
  if (/^[A-Za-z0-9]+$/.test(raw)) {
    const parts = [...raw].map((ch) => {
      if (ch === "1") return "{\\mathrm{1}\\mkern-4.2mu\\mathrm{l}}";
      if ((ch >= "A" && ch <= "Z") || ch === "k") return `\\mathbb{${ch}}`;
      if (DOUBLE_STRUCK_DIGIT[ch]) return `{\\vphantom{0}\\text{${DOUBLE_STRUCK_DIGIT[ch]}}}`;
      if (DOUBLE_STRUCK_LOWER[ch]) return `{\\vphantom{x}\\text{${DOUBLE_STRUCK_LOWER[ch]}}}`;
      return `\\mathbb{${ch}}`;
    });
    return parts.length > 1 ? `{${parts.join("")}}` : parts[0];
  }
  return `\\mathbb{${raw}}`;
}

/** 通过标准 KaTeX 宏模拟的常用数学宏包 */
const EMULATED_PACKAGES: Record<string, LatexMacroMap> = {
  bm: {
    "\\bm": "\\boldsymbol{#1}",
  },
  bbm: {
    "\\mathbbm": expandBlackboardBold,
    "\\mathbbmss": expandBlackboardBold,
    "\\mathbbmtt": expandBlackboardBold,
  },
  dsfont: {
    "\\mathds": expandBlackboardBold,
  },
  xspace: {
    "\\xspace": "",
  },
  physics: {
    "\\abs": "\\left|#1\\right|",
    "\\norm": "\\left\\|#1\\right\\|",
    "\\qty": "\\left(#1\\right)",
    "\\bra": "\\left\\langle#1\\right|",
    "\\ket": "\\left|#1\\right\\rangle",
    "\\braket": "\\left\\langle#1\\middle|#2\\right\\rangle",
    "\\ip": "\\left\\langle#1,#2\\right\\rangle",
    "\\mel": "\\left\\langle#1\\middle|#2\\middle|#3\\right\\rangle",
    "\\eva": "\\left\\langle#1\\right\\rangle",
    "\\dd": "\\mathrm{d}#1",
    "\\dv": "\\frac{\\mathrm{d}#1}{\\mathrm{d}#2}",
    "\\pdv": "\\frac{\\partial#1}{\\partial#2}",
    "\\tr": "\\operatorname{tr}",
    "\\Tr": "\\operatorname{Tr}",
    "\\rank": "\\operatorname{rank}",
    "\\erf": "\\operatorname{erf}",
    "\\order": "\\mathcal{O}\\left(#1\\right)",
    "\\qq": "\\quad\\text{#1}\\quad",
  },
};

function stripLatexComments(src: string): string {
  return src
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === "%") {
          let bs = 0;
          for (let p = i - 1; p >= 0 && line[p] === "\\"; p--) bs++;
          if (bs % 2 === 0) return line.slice(0, i);
        }
      }
      return line;
    })
    .join("\n");
}

function skipWs(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

/** 读取平衡的 `{...}` 块；失败返回 null */
function readBalancedGroup(
  s: string,
  start: number,
  openChar: "{" | "[",
  closeChar: "}" | "]",
): { content: string; end: number } | null {
  if (s[start] !== openChar) return null;
  let depth = 0;
  let i = start;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return { content: s.slice(start + 1, i), end: i + 1 };
      }
    }
    i++;
  }
  return null;
}

/** 读取命令名（支持 `{\foo}` 或裸 `\foo`） */
function readMacroName(s: string, i: number): { name: string; end: number } | null {
  const pos = skipWs(s, i);
  if (s[pos] === "{") {
    const grp = readBalancedGroup(s, pos, "{", "}");
    if (!grp) return null;
    const inner = grp.content.trim();
    if (!/^\\(?:[a-zA-Z]+|[^a-zA-Z\s])$/.test(inner)) return null;
    return { name: inner, end: grp.end };
  }
  if (s[pos] === "\\") {
    const m = /^\\(?:[a-zA-Z]+|[^a-zA-Z\s])/.exec(s.slice(pos));
    if (!m) return null;
    return { name: m[0], end: pos + m[0].length };
  }
  return null;
}

export function parseLatexPreamble(preamble: string): LatexPreambleResult {
  const macros: LatexMacroMap = {};
  const enabledPackages: string[] = [];
  const unsupportedPackages: string[] = [];
  const warnings: string[] = [];
  const enabledSet = new Set<string>();
  const unsupportedSet = new Set<string>();
  let macroCount = 0;

  if (!preamble || !preamble.trim()) {
    return { macros, enabledPackages, unsupportedPackages, macroCount, warnings };
  }

  const clean = stripLatexComments(preamble);
  let i = 0;
  const n = clean.length;

  while (i < n) {
    i = skipWs(clean, i);
    if (i >= n) break;
    if (clean[i] !== "\\") {
      i++;
      continue;
    }

    const cmdMatch = /^\\([a-zA-Z]+)\*?/.exec(clean.slice(i));
    if (!cmdMatch) {
      i++;
      continue;
    }
    const fullCmd = cmdMatch[0];
    const cmdName = cmdMatch[1];
    const isStarred = fullCmd.endsWith("*");
    let cur = i + fullCmd.length;

    // 1. \usepackage[opts]{pkg1, pkg2}
    if (cmdName === "usepackage" || cmdName === "RequirePackage") {
      cur = skipWs(clean, cur);
      if (clean[cur] === "[") {
        const opt = readBalancedGroup(clean, cur, "[", "]");
        if (!opt) {
          warnings.push(`${fullCmd} 选项括号未闭合`);
          break;
        }
        cur = opt.end;
      }
      cur = skipWs(clean, cur);
      const pkgGrp = readBalancedGroup(clean, cur, "{", "}");
      if (!pkgGrp) {
        warnings.push(`${fullCmd} 缺少宏包名 {...}`);
        i = cur;
        continue;
      }
      for (const rawPkg of pkgGrp.content.split(",")) {
        const pkg = rawPkg.trim();
        if (!pkg) continue;
        if (BUILTIN_PACKAGES.has(pkg)) {
          if (!enabledSet.has(pkg)) {
            enabledSet.add(pkg);
            enabledPackages.push(pkg);
          }
        } else if (Object.prototype.hasOwnProperty.call(EMULATED_PACKAGES, pkg)) {
          if (!enabledSet.has(pkg)) {
            enabledSet.add(pkg);
            enabledPackages.push(pkg);
          }
          Object.assign(macros, EMULATED_PACKAGES[pkg]);
        } else if (!unsupportedSet.has(pkg)) {
          unsupportedSet.add(pkg);
          unsupportedPackages.push(pkg);
        }
      }
      i = pkgGrp.end;
      continue;
    }

    // 2. \newcommand / \renewcommand / \providecommand
    if (cmdName === "newcommand" || cmdName === "renewcommand" || cmdName === "providecommand") {
      const nameRes = readMacroName(clean, cur);
      if (!nameRes) {
        warnings.push(`${fullCmd} 缺少合法命令名`);
        i = cur;
        continue;
      }
      cur = skipWs(clean, nameRes.end);
      // 可选参数个数 [n]
      if (clean[cur] === "[") {
        const argcGrp = readBalancedGroup(clean, cur, "[", "]");
        if (!argcGrp) {
          warnings.push(`${fullCmd} ${nameRes.name} 参数个数 [...] 未闭合`);
          break;
        }
        cur = skipWs(clean, argcGrp.end);
        // 可选默认值 [default]：KaTeX macros 不支持可选默认参数语法
        if (clean[cur] === "[") {
          const defGrp = readBalancedGroup(clean, cur, "[", "]");
          if (!defGrp) {
            warnings.push(`${fullCmd} ${nameRes.name} 默认参数 [...] 未闭合`);
            break;
          }
          warnings.push(`${nameRes.name} 包含可选默认参数 [${defGrp.content}]，KaTeX 暂不支持默认参数，将按必选参数展开`);
          cur = skipWs(clean, defGrp.end);
        }
      }
      const bodyGrp = readBalancedGroup(clean, cur, "{", "}");
      if (!bodyGrp) {
        warnings.push(`${fullCmd} ${nameRes.name} 定义体 {...} 未闭合`);
        break;
      }
      if (cmdName !== "providecommand" || !Object.prototype.hasOwnProperty.call(macros, nameRes.name)) {
        macros[nameRes.name] = bodyGrp.content;
        macroCount++;
      }
      i = bodyGrp.end;
      continue;
    }

    // 3. \DeclareMathOperator[*] {\name}{text}
    if (cmdName === "DeclareMathOperator") {
      const nameRes = readMacroName(clean, cur);
      if (!nameRes) {
        warnings.push(`${fullCmd} 缺少合法命令名`);
        i = cur;
        continue;
      }
      cur = skipWs(clean, nameRes.end);
      const bodyGrp = readBalancedGroup(clean, cur, "{", "}");
      if (!bodyGrp) {
        warnings.push(`${fullCmd} ${nameRes.name} 算子名 {...} 未闭合`);
        break;
      }
      macros[nameRes.name] = `${isStarred ? "\\operatorname*" : "\\operatorname"}{${bodyGrp.content}}`;
      macroCount++;
      i = bodyGrp.end;
      continue;
    }

    // 4. \def / \gdef / \edef \name#1#2{body}
    if (cmdName === "def" || cmdName === "gdef" || cmdName === "edef") {
      const nameRes = readMacroName(clean, cur);
      if (!nameRes) {
        warnings.push(`${fullCmd} 缺少合法命令名`);
        i = cur;
        continue;
      }
      cur = skipWs(clean, nameRes.end);
      // 跳过参数占位 #1#2... 直到 `{`
      while (cur < n && clean[cur] !== "{") {
        if (clean[cur] === "\n") break;
        cur++;
      }
      const bodyGrp = readBalancedGroup(clean, cur, "{", "}");
      if (!bodyGrp) {
        warnings.push(`${fullCmd} ${nameRes.name} 定义体 {...} 未闭合`);
        break;
      }
      macros[nameRes.name] = bodyGrp.content;
      macroCount++;
      i = bodyGrp.end;
      continue;
    }

    i = cur;
  }

  return { macros, enabledPackages, unsupportedPackages, macroCount, warnings };
}
