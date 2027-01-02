import { Extension, type CommandProps } from "@tiptap/core";
import { BlockMath, InlineMath } from "@tiptap/extension-mathematics";
import { Fragment } from "@tiptap/pm/model";
import { NodeSelection, Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import katex from "katex";
import type MarkdownIt from "markdown-it";
import { extractLatexPreamble } from "../../../shared/frontmatter-format";
import { parseLatexPreamble, type LatexMacroMap } from "../../../shared/latex-preamble";
import { findClosingBackticks } from "../../wikilink/codeSpanGuard";
import { createCtrlTapController, type CtrlTapKeyEvent } from "./ctrl-tap";
import { isSelectionClickSuppressed } from "./selection/pointer";

// ============================================================================
// \[ ... \] 显式转换（右键「插入 → 公式块」触发，不做自动解析）
// 序列化会把字面方括号转义成 \[ \]，自动认 \[ 为公式必误伤旧笔记；
// 故仅在用户主动唤出公式块时，识别选区/光标所及的 \[...\] 并忽略分隔符。
// ============================================================================

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    math: {
      /** 把 \[...\] / 回车分隔符区间替换为 blockMath（保留前后文字与 marks） */
      replaceRangeWithBlockMath: (opts: { from: number; to: number; latex: string }) => ReturnType;
    };
  }
}

type InlineMathToken =
  | { kind: "text"; value: string }
  | { kind: "inline"; latex: string }
  | { kind: "block"; latex: string };

function hasEvenPrecedingBackslashes(s: string, idx: number): boolean {
  let bs = 0;
  for (let p = idx - 1; p >= 0 && s[p] === "\\"; p--) bs++;
  return bs % 2 === 0;
}

/**
 * 扫描文本中的同行 `\[...\]`（块级）与 `\(...\)`（行内），跳过成对反引号代码段：
 * - 允许公式内部包含普通 `]`、`)`、`[...]`、`(...)`（如 `\[ x \in [0, 1] \]`、`\( f(x) = (a+b)^2 \)`）；
 * - 仅识别前导反斜杠为偶数的 `\[` / `\(` 与 `\]` / `\)`，不误伤 `\\[`、`\\(`；
 * - 未命中任何公式返回 null。
 */
function scanInlineMathTokens(text: string): InlineMathToken[] | null {
  if (!text.includes("\\[") && !text.includes("\\(")) return null;
  const tokens: InlineMathToken[] = [];
  let changed = false;
  let plainStart = 0;
  let i = 0;
  const n = text.length;

  const pushPlain = (end: number) => {
    if (end > plainStart) {
      const slice = text.slice(plainStart, end);
      const last = tokens[tokens.length - 1];
      if (last && last.kind === "text") last.value += slice;
      else tokens.push({ kind: "text", value: slice });
    }
  };

  while (i < n) {
    if (text[i] === "`" && hasEvenPrecedingBackslashes(text, i)) {
      let tickLen = 0;
      while (i + tickLen < n && text[i + tickLen] === "`") tickLen++;
      const closeIdx = findClosingBackticks(text, i, tickLen);
      if (closeIdx !== -1) {
        i = closeIdx + tickLen;
        continue;
      }
      i += tickLen;
      continue;
    }

    if (text[i] === "\\" && i + 1 < n && hasEvenPrecedingBackslashes(text, i)) {
      const next = text[i + 1];
      if (next === "[" || next === "(") {
        const closeChar = next === "[" ? "]" : ")";
        let j = i + 2;
        let closeIdx = -1;
        while (j < n - 1) {
          if (text[j] === "\\" && text[j + 1] === closeChar && hasEvenPrecedingBackslashes(text, j)) {
            closeIdx = j;
            break;
          }
          if (text[j] === "\\" && text[j + 1] === next && hasEvenPrecedingBackslashes(text, j)) {
            break;
          }
          j++;
        }
        if (closeIdx >= 0) {
          const inner = text.slice(i + 2, closeIdx).trim();
          if (inner) {
            pushPlain(i);
            tokens.push({ kind: next === "[" ? "block" : "inline", latex: inner });
            changed = true;
            i = closeIdx + 2;
            plainStart = i;
            continue;
          }
        }
      }
    }
    i++;
  }

  if (!changed) return null;
  pushPlain(n);
  return tokens;
}

function rewriteInlineMathDelimiters(line: string): string {
  const tokens = scanInlineMathTokens(line);
  if (!tokens) return line;
  let out = "";
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (tok.kind === "text") {
      out += tok.value;
    } else if (tok.kind === "block") {
      out += `$$${tok.latex}$$`;
    } else {
      // 避免与左侧紧贴的 `$` 粘连成 `$$`
      if (out.endsWith("$") && !out.endsWith("\\$")) out += " ";
      out += `$${tok.latex}$`;
      const nextTok = tokens[idx + 1];
      if (nextTok && nextTok.kind === "text" && nextTok.value.length > 0) {
        const nextCode = nextTok.value.charCodeAt(0);
        // 闭合 `$` 后若紧跟 ASCII 数字或 `$`，补空格防止 `isValidDelim` 拒收或粘连成 `$$`
        if ((nextCode >= 48 && nextCode <= 57) || nextCode === 36) {
          out += " ";
        }
      }
    }
  }
  return out;
}

/**
 * 粘贴文本预处理：把 ChatGPT 等来源的 `\[...\]` 改写为 `$$...$$`、`\(...\)` 改写为 `$...$`。
 * - 支持跨行块级 `\[...\]`（含列表缩进、`>` 引用块前缀、首/尾行带公式内容，以及独占行裸 `[...]`）；
 * - 支持同行 `\[...\]` 与 `\(...\)`（允许公式内含普通 `[...]` / `(...)`，自动去除分隔符内侧空白）；
 * - 跳过代码围栏（``` / ~~~）与行内反引号代码段；同行裸 `[x]` / `(x)` 不动。
 */
export function rewriteBracketMathInText(text: string): string {
  if (!text || (!text.includes("[") && !text.includes("\\("))) return text;
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prefixMatch = /^(\s*(?:>\s*)*)/.exec(line);
    const prefix = prefixMatch ? prefixMatch[1] : "";
    const rest = line.slice(prefix.length);
    const trim = rest.trim();

    const fence = /^(```+|~~~+)/.exec(trim);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceChar = fence[1][0];
        fenceLen = fence[1].length;
      } else if (
        fence[1][0] === fenceChar &&
        fence[1].length >= fenceLen &&
        trim.slice(fence[1].length).trim() === ""
      ) {
        inFence = false;
      }
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    // 跨行块级形态 A：独占行的 `\[` 或裸 `[`
    if (trim === "\\[" || trim === "[") {
      const isEscapedOpen = trim === "\\[";
      let j = i + 1;
      let close = -1;
      const inner: string[] = [];
      let closePrefix = prefix;
      let closeTrailing = "";
      for (; j < lines.length; j++) {
        const pm2 = /^(\s*(?:>\s*)*)/.exec(lines[j]);
        const p2 = pm2 ? pm2[1] : "";
        const t2 = lines[j].slice(p2.length).trim();
        if (t2 === "\\]" || t2 === "]") {
          close = j;
          closePrefix = p2;
          break;
        }
        if (isEscapedOpen && t2.endsWith("\\]") && hasEvenPrecedingBackslashes(t2, t2.length - 2)) {
          const beforeClose = t2.slice(0, -2).trimEnd();
          if (beforeClose) closeTrailing = beforeClose;
          close = j;
          closePrefix = p2;
          break;
        }
        if (t2 === "\\[" || t2 === "[" || /^(```|~~~)/.test(t2)) break;
        inner.push(lines[j]);
      }
      const hasBody =
        inner.some((s) => s.replace(/^\s*(?:>\s*)*/, "").trim() !== "") || closeTrailing !== "";
      if (close >= 0 && hasBody) {
        out.push(prefix + "$$");
        out.push(...inner);
        if (closeTrailing) out.push(closePrefix + closeTrailing);
        out.push(closePrefix + "$$");
        i = close;
        continue;
      }
    }

    // 跨行块级形态 B：行首以 `\[` 开头、本行未闭合，后续行以 `\]` 闭合
    if (trim.startsWith("\\[") && !trim.slice(2).includes("\\]")) {
      const firstBody = trim.slice(2).trim();
      let j = i + 1;
      let close = -1;
      const inner: string[] = [];
      let closePrefix = prefix;
      let closeTrailing = "";
      for (; j < lines.length; j++) {
        const pm2 = /^(\s*(?:>\s*)*)/.exec(lines[j]);
        const p2 = pm2 ? pm2[1] : "";
        const t2 = lines[j].slice(p2.length).trim();
        if (t2 === "\\]") {
          close = j;
          closePrefix = p2;
          break;
        }
        if (t2.endsWith("\\]") && hasEvenPrecedingBackslashes(t2, t2.length - 2)) {
          const beforeClose = t2.slice(0, -2).trimEnd();
          if (beforeClose) closeTrailing = beforeClose;
          close = j;
          closePrefix = p2;
          break;
        }
        if (t2.startsWith("\\[") || /^(```|~~~)/.test(t2)) break;
        inner.push(lines[j]);
      }
      const hasBody =
        firstBody !== "" ||
        closeTrailing !== "" ||
        inner.some((s) => s.replace(/^\s*(?:>\s*)*/, "").trim() !== "");
      if (close >= 0 && hasBody) {
        out.push(prefix + "$$");
        if (firstBody) out.push(prefix + firstBody);
        out.push(...inner);
        if (closeTrailing) out.push(closePrefix + closeTrailing);
        out.push(closePrefix + "$$");
        i = close;
        continue;
      }
    }

    out.push(rewriteInlineMathDelimiters(line));
  }
  return out.join("\n");
}

/**
 * 粘贴 HTML 预处理：把 ChatGPT / Gemini / KaTeX / MathML 及 `\[...\]` / `\(...\)` / `$$...$$` 公式
 * 转为 Tydora 数学节点 HTML（`div[data-type="block-math"]` / `span[data-type="inline-math"]`），
 * 交 ProseMirror DOMParser 一步解析为公式节点（跳过 pre/code 内部）。
 */
export function rewriteBracketMathInHtml(html: string): string {
  if (
    !html ||
    (!html.includes("[") &&
      !html.includes("\\(") &&
      !html.includes("$$") &&
      !html.includes("data-math") &&
      !html.includes("katex") &&
      !html.includes("annotation"))
  ) {
    return html;
  }
  if (typeof DOMParser === "undefined") return html;

  const parsed = new DOMParser().parseFromString(html, "text/html");
  const inCode = (el: Element | null): boolean => {
    let p = el;
    while (p) {
      if (p.tagName === "PRE" || p.tagName === "CODE") return true;
      p = p.parentElement;
    }
    return false;
  };
  const makeBlockMathEl = (latex: string, forceMultiline = false): HTMLDivElement => {
    const div = parsed.createElement("div");
    div.setAttribute("data-type", "block-math");
    div.setAttribute("data-latex", latex);
    if (forceMultiline || latex.includes("\n")) {
      div.setAttribute("data-multiline", "1");
    }
    return div;
  };
  const makeInlineMathEl = (latex: string): HTMLSpanElement => {
    const span = parsed.createElement("span");
    span.setAttribute("data-type", "inline-math");
    span.setAttribute("data-latex", latex.replace(/\s*\n\s*/g, " "));
    return span;
  };
  const extractTexAnnotation = (root: Element): string => {
    const ann =
      root.querySelector('annotation[encoding="application/x-tex"]') ||
      root.querySelector("math semantics annotation");
    return (ann?.textContent || "").replace(/\r\n?/g, "\n").trim();
  };
  const extractTextWithBreaks = (node: Node): string => {
    if (node.nodeType === 3) return node.nodeValue || "";
    if (node.nodeType !== 1) return "";
    const el = node as Element;
    if (el.tagName === "BR") return "\n";
    let acc = "";
    for (const child of Array.from(el.childNodes)) {
      acc += extractTextWithBreaks(child);
    }
    return acc;
  };
  const hasOnlyEmptySiblings = (parent: Element, keep: Node): boolean => {
    for (const child of Array.from(parent.childNodes)) {
      if (child === keep) continue;
      if (child.nodeType === 3 && !(child.nodeValue || "").trim()) continue;
      return false;
    }
    return true;
  };
  const replaceWithBlockMath = (target: Element, latex: string, forceMultiline = false) => {
    let anchor: Element = target;
    // 若外层仅为无其他内容的纯包裹 span/p/div，提升替换目标避免残留空 <p></p>
    while (anchor.parentElement && anchor.parentElement !== parsed.body) {
      const parent = anchor.parentElement;
      if (
        (parent.tagName === "SPAN" || parent.tagName === "P" || parent.tagName === "DIV") &&
        hasOnlyEmptySiblings(parent, anchor)
      ) {
        anchor = parent;
      } else {
        break;
      }
    }
    anchor.replaceWith(makeBlockMathEl(latex, forceMultiline));
  };

  // 1. 带 data-math-source（权威纯 LaTeX）→ 直接转为数学节点
  for (const el of Array.from(parsed.body.querySelectorAll("[data-math-source]"))) {
    if (!el.isConnected || inCode(el)) continue;
    const latex = (el.getAttribute("data-math-source") || "").replace(/\r\n?/g, "\n").trim();
    if (!latex) continue;
    const display = el.getAttribute("data-math-display") !== "false";
    if (display) {
      replaceWithBlockMath(el, latex, latex.includes("\n"));
    } else {
      el.replaceWith(makeInlineMathEl(latex));
    }
  }

  // 1b. 带 data-math（Gemini 等网页拖选复制：<span class="math-inline" data-math="..."> / <div class="math-block" data-math="...">）
  for (const el of Array.from(parsed.body.querySelectorAll("[data-math]"))) {
    if (!el.isConnected || inCode(el)) continue;
    const latex = (el.getAttribute("data-math") || "").replace(/\r\n?/g, "\n").trim();
    if (!latex) continue;
    const isBlock =
      el.classList.contains("math-block") ||
      el.getAttribute("data-math-display") === "true" ||
      el.getAttribute("data-display") === "true" ||
      (!el.classList.contains("math-inline") &&
        el.getAttribute("data-math-display") !== "false" &&
        el.getAttribute("data-display") !== "false" &&
        (el.tagName === "DIV" || el.tagName === "P"));
    if (isBlock) {
      replaceWithBlockMath(el, latex, latex.includes("\n"));
    } else {
      el.replaceWith(makeInlineMathEl(latex));
    }
  }

  // 2. KaTeX / MathML 渲染 DOM（ChatGPT、DeepSeek、Claude 等网页拖选复制）
  for (const el of Array.from(parsed.body.querySelectorAll(".katex-display"))) {
    if (!el.isConnected || inCode(el)) continue;
    const latex = extractTexAnnotation(el);
    if (!latex) continue;
    replaceWithBlockMath(el, latex, latex.includes("\n"));
  }
  for (const el of Array.from(parsed.body.querySelectorAll(".katex"))) {
    if (!el.isConnected || inCode(el)) continue;
    const latex = extractTexAnnotation(el);
    if (!latex) continue;
    const mathEl = el.querySelector("math");
    const isBlock = mathEl?.getAttribute("display") === "block";
    if (isBlock) {
      replaceWithBlockMath(el, latex, latex.includes("\n"));
    } else {
      el.replaceWith(makeInlineMathEl(latex));
    }
  }
  for (const ann of Array.from(parsed.body.querySelectorAll('math annotation[encoding="application/x-tex"]'))) {
    if (!ann.isConnected || inCode(ann)) continue;
    const latex = (ann.textContent || "").replace(/\r\n?/g, "\n").trim();
    if (!latex) continue;
    const mathEl = ann.closest("math");
    const container = ann.closest("mjx-container") || mathEl;
    if (!container || !container.isConnected) continue;
    const isBlock =
      mathEl?.getAttribute("display") === "block" ||
      container.getAttribute("display") === "true";
    if (isBlock) {
      replaceWithBlockMath(container, latex, latex.includes("\n"));
    } else {
      container.replaceWith(makeInlineMathEl(latex));
    }
  }

  // 3. 块级字面量 `\[...\]`（单块跨行/单块独占/跨块配对）
  const BLOCK = "p,div,li,h1,h2,h3,h4,h5,h6,blockquote";
  const leaves = Array.from(parsed.body.querySelectorAll(BLOCK)).filter(
    (el) => !el.querySelector(BLOCK) && el.getAttribute("data-type") !== "block-math",
  );
  let open = -1;
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    if (!leaf.isConnected || inCode(leaf)) continue;
    const rawText = extractTextWithBreaks(leaf).replace(/\r\n?/g, "\n");
    const t = rawText.trim();

    // 3a. 单个叶块本身被 `\[...\]` 或 `$$...$$` 完整包裹（支持单行或 `<br>`/`\n` 跨行，不含提前闭合）
    if (t.startsWith("\\[") && t.endsWith("\\]") && t.length > 4) {
      const middle = t.slice(2, -2);
      const hasEarlyClose = (() => {
        for (let k = 0; k < middle.length - 1; k++) {
          if (middle[k] === "\\" && middle[k + 1] === "]" && hasEvenPrecedingBackslashes(middle, k)) {
            return true;
          }
        }
        return false;
      })();
      if (!hasEarlyClose) {
        const inner = middle.trim();
        if (inner) {
          replaceWithBlockMath(leaf, inner, t.includes("\n"));
          open = -1;
          continue;
        }
      }
    }

    if (t.startsWith("$$") && t.endsWith("$$") && t.length > 4) {
      const middle = t.slice(2, -2);
      const hasEarlyClose = (() => {
        for (let k = 0; k < middle.length - 1; k++) {
          if (middle[k] === "$" && middle[k + 1] === "$" && hasEvenPrecedingBackslashes(middle, k)) {
            return true;
          }
        }
        return false;
      })();
      if (!hasEarlyClose) {
        const inner = middle.trim();
        if (inner) {
          replaceWithBlockMath(leaf, inner, t.includes("\n"));
          open = -1;
          continue;
        }
      }
    }

    // 3b. 单个叶块跨行裸 `[...]`（旧版/特殊网页兼容）
    if (t.includes("\n") && t.startsWith("[") && t.endsWith("]") && t.length > 2) {
      const inner = t.slice(1, -1).trim();
      if (inner) {
        replaceWithBlockMath(leaf, inner, true);
        open = -1;
        continue;
      }
    }

    // 3c. 跨叶块配对（独占块之 `\[` ... `\]`，含裸形 `[` ... `]`）
    if (t === "\\[" || t === "[") {
      open = i;
    } else if ((t === "\\]" || t === "]") && open >= 0) {
      const innerLeaves = leaves.slice(open + 1, i);
      const bodyLines = innerLeaves.map((el) => extractTextWithBreaks(el).replace(/\r\n?/g, "\n"));
      const latex = bodyLines.join("\n").trim();
      if (innerLeaves.length > 0 && latex) {
        leaves[open].replaceWith(makeBlockMathEl(latex, true));
        for (let k = open + 1; k <= i; k++) leaves[k].remove();
      }
      open = -1;
    }
  }

  // 4. 文本节点内的同行 `\[...\]` 与 `\(...\)`
  // 4 = NodeFilter.SHOW_TEXT（jsdom 全局无 NodeFilter，用字面量免 ReferenceError）
  const walker = parsed.createTreeWalker(parsed.body, 4);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const tn of texts) {
    if (!tn.isConnected || inCode(tn.parentElement)) continue;
    const v = tn.nodeValue || "";
    const tokens = scanInlineMathTokens(v);
    if (!tokens) continue;
    const frag = parsed.createDocumentFragment();
    for (const tok of tokens) {
      if (tok.kind === "text") {
        frag.appendChild(parsed.createTextNode(tok.value));
      } else if (tok.kind === "block") {
        frag.appendChild(makeBlockMathEl(tok.latex, tok.latex.includes("\n")));
      } else {
        frag.appendChild(makeInlineMathEl(tok.latex));
      }
    }
    tn.replaceWith(frag);
  }

  // 5. 规范化落在 <p> 内部的 div[data-type="block-math"]：
  // HTML5 解析器遇到 <p><div>...</div></p> 会自动吐出空 <p></p>，此处直接按块拆分并过滤空白段
  for (const bm of Array.from(parsed.body.querySelectorAll('p div[data-type="block-math"]'))) {
    const p = bm.closest("p");
    if (!p || !p.isConnected) continue;
    // 若 block-math 被内联 span 包裹，先将其平铺拆至 <p> 直接子级
    let cur: Element = bm;
    while (cur.parentElement && cur.parentElement !== p) {
      const parent = cur.parentElement;
      const beforeFrag = parsed.createDocumentFragment();
      const afterFrag = parsed.createDocumentFragment();
      let seen = false;
      for (const ch of Array.from(parent.childNodes)) {
        if (ch === cur) {
          seen = true;
          continue;
        }
        (seen ? afterFrag : beforeFrag).appendChild(ch);
      }
      if (beforeFrag.childNodes.length > 0) {
        const beforeEl = parent.cloneNode(false) as Element;
        beforeEl.appendChild(beforeFrag);
        parent.before(beforeEl);
      }
      parent.before(cur);
      if (afterFrag.childNodes.length > 0) {
        const afterEl = parent.cloneNode(false) as Element;
        afterEl.appendChild(afterFrag);
        parent.after(afterEl);
      }
      parent.remove();
    }
  }
  for (const p of Array.from(parsed.body.querySelectorAll("p"))) {
    if (!p.querySelector(':scope > div[data-type="block-math"]')) continue;
    const outNodes: Node[] = [];
    let buf: Node[] = [];
    const flushBuf = () => {
      if (buf.length === 0) return;
      const hasContent = buf.some(
        (n) => (n.nodeType === 3 ? (n.nodeValue || "").trim() !== "" : (n.textContent || "").trim() !== "" || (n.nodeType === 1 && (n as Element).querySelector("img,span[data-type],br"))),
      );
      if (hasContent) {
        const clone = p.cloneNode(false) as Element;
        for (const n of buf) clone.appendChild(n);
        outNodes.push(clone);
      }
      buf = [];
    };
    for (const ch of Array.from(p.childNodes)) {
      if (ch.nodeType === 1 && (ch as Element).matches('div[data-type="block-math"]')) {
        flushBuf();
        outNodes.push(ch);
      } else {
        buf.push(ch);
      }
    }
    flushBuf();
    p.replaceWith(...outNodes);
  }

  return parsed.body.innerHTML;
}

/** 削掉latex外层包裹的分隔符（\[ \] / \( \) / [ ] / $$ / $）：旧版误插的节点自带分隔符，编辑时须还原纯本体 */
export function stripMathDelimiters(latex: string): string {
  let s = latex.trim();
  if (s.startsWith("\\[") && s.endsWith("\\]") && s.length > 4) s = s.slice(2, -2);
  else if (s.startsWith("\\(") && s.endsWith("\\)") && s.length > 4) s = s.slice(2, -2);
  else if (s.startsWith("[") && s.endsWith("]") && s.length > 2) s = s.slice(1, -1);
  else if (s.startsWith("$$") && s.endsWith("$$") && s.length > 4) s = s.slice(2, -2);
  else if (s.startsWith("$") && s.endsWith("$") && s.length > 2) s = s.slice(1, -1);
  return s.trim();
}

/** 行内 $...$ 字面量（$$ 归块级，不在此处理）；分隔符校验与 markdown-it 同口径，跳过公式内转义 \$ */
export function matchInlineMathAt(s: string, i: number): { end: number; latex: string } | null {
  if (s[i] !== "$" || s[i + 1] === "$") return null;
  if (i > 0 && s[i - 1] === "$") return null;
  if (!hasEvenPrecedingBackslashes(s, i)) return null;
  const next = s.charCodeAt(i + 1);
  if (Number.isNaN(next) || next === 32 || next === 9 || next === 10) return null; // 开头后随空格/换行 → 非数学
  let match = i + 1;
  while (match < s.length) {
    const ch = s[match];
    if (ch === "\n") return null;
    if (ch === "$") {
      let bs = 0;
      for (let p = match - 1; p >= i + 1 && s[p] === "\\"; p--) bs++;
      if (bs % 2 === 0) break;
    }
    match++;
  }
  if (match >= s.length || match === i + 1) return null;
  const end = match + 1;
  if (s[end] === "$") return null; // 紧跟 $ → 属 $$ 块级
  const prev = s.charCodeAt(match - 1);
  if (prev === 32 || prev === 9) return null; // 闭合前是空格 → 非数学
  const after = s.charCodeAt(end);
  if (after >= 48 && after <= 57) return null; // 闭合后紧跟数字 → 非数学（与 isValidDelim 同口径）
  return { end, latex: s.slice(i + 1, match) };
}

/** 扫描单块文本中的 $$...$$ 块级字面量，跳过公式内转义 \$（如 \xleftarrow{\$}） */
export function scanBlockMathLiterals(text: string): Array<{ from: number; to: number; latex: string }> {
  const lits: Array<{ from: number; to: number; latex: string }> = [];
  let i = 0;
  while (i < text.length - 1) {
    if (text[i] === "$" && text[i + 1] === "$" && hasEvenPrecedingBackslashes(text, i)) {
      const bodyStart = i + 2;
      let j = bodyStart;
      let closeIdx = -1;
      while (j < text.length - 1) {
        if (text[j] === "$" && text[j + 1] === "$") {
          let closeBs = 0;
          for (let p = j - 1; p >= bodyStart && text[p] === "\\"; p--) closeBs++;
          if (closeBs % 2 === 0) {
            closeIdx = j;
            break;
          }
        }
        j++;
      }
      if (closeIdx > bodyStart) {
        lits.push({ from: i, to: closeIdx + 2, latex: text.slice(bodyStart, closeIdx) });
        i = closeIdx + 2;
        continue;
      }
    }
    i++;
  }
  return lits;
}

export interface BracketMathRange {
  from: number;
  to: number;
  latex: string;
  multiline: boolean;
}

const BRACKET_SKIP_BLOCKS = new Set(["codeBlock", "code_block", "frontmatter"]);

/** 找选区/光标所及的 \[...\]（选区自带、选区为本体两侧贴分隔符、同段、跨段四形） */
export function findBracketMathRange(state: any, from: number, to: number): BracketMathRange | null {
  const doc = state.doc;
  // 光标贴着/落在「latex 自带分隔符」的旧误插节点上 → 整节点替换为干净公式
  if (from === to) {
    const $f = doc.resolve(from);
    const nb = $f.nodeBefore;
    const na = $f.nodeAfter;
    const node = nb && (nb.type.name === "blockMath" || nb.type.name === "inlineMath") ? nb : na && (na.type.name === "blockMath" || na.type.name === "inlineMath") ? na : null;
    if (node) {
      const raw = (node.attrs.latex as string) || "";
      const clean = stripMathDelimiters(raw);
      if (clean !== raw.trim()) {
        const nodePos = node === nb ? from - node.nodeSize : from;
        return { from: nodePos, to: nodePos + node.nodeSize, latex: clean, multiline: /\n/.test(clean) };
      }
    }
  }
  const selText = from < to ? doc.textBetween(from, to, "\n", "￼") : "";
  // 选区自带分隔符：\[...\] 或裸 [...]（存盘再读时反斜杠被 CommonMark 转义吃掉，
  // 显式选区即意图，裸形也收）
  const openLen = selText.startsWith("\\[") ? 2 : selText.startsWith("[") ? 1 : 0;
  const closeLen = selText.endsWith("\\]") ? 2 : selText.endsWith("]") ? 1 : 0;
  if (openLen > 0 && closeLen > 0 && selText.length > openLen + closeLen) {
    const latex = selText.slice(openLen, selText.length - closeLen);
    return { from, to, latex, multiline: /\n/.test(latex) };
  }
  if (from < to) {
    // 注意：本模块导出名为 Math 的扩展，模块内 Math 已被遮蔽 → 用 globalThis.Math
    const b2 = doc.textBetween(globalThis.Math.max(0, from - 2), from);
    const a2 = doc.textBetween(to, globalThis.Math.min(doc.content.size, to + 2));
    const ob = b2 === "\\[" ? 2 : b2.endsWith("[") ? 1 : 0;
    const cb = a2 === "\\]" ? 2 : a2.startsWith("]") ? 1 : 0;
    if (ob > 0 && cb > 0) {
      return { from: from - ob, to: to + cb, latex: selText, multiline: /\n/.test(selText) };
    }
  }
  const textish = (n: any): boolean => {
    let ok = true;
    n.content.forEach((c: any) => {
      if (!c.isText && c.type.name !== "hardBreak") ok = false;
    });
    return ok;
  };
  const blocks: Array<[number, any]> = [];
  doc.descendants((n: any, pos: number) => {
    if (n.isTextblock && !BRACKET_SKIP_BLOCKS.has(n.type.name)) blocks.push([pos, n]);
  });
  const cands: BracketMathRange[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const [pos, n] = blocks[i];
    const t = n.textContent as string;
    const isOpen = t.trim() === "\\[" || t.trim() === "[";
    if (n.type.name === "paragraph" && isOpen && textish(n)) {
      const inner: string[] = [];
      let close = -1;
      let closeSize = 0;
      let j = i + 1;
      for (; j < blocks.length; j++) {
        const [p, m] = blocks[j];
        if (m.type.name !== "paragraph" || !textish(m)) break;
        const mt = m.textContent as string;
        if (mt.trim() === "\\]" || mt.trim() === "]") {
          close = p;
          closeSize = m.nodeSize;
          break;
        }
        if (mt.includes("\\[") || mt.trim() === "[") break;
        inner.push(mt);
      }
      if (close >= 0 && inner.length > 0) {
        cands.push({ from: pos, to: close + closeSize, latex: "\n" + inner.join("\n\n") + "\n\n", multiline: true });
        i = j;
        continue;
      }
    }
    const re = /\\\[([^\]\n]+?)\\\]/g;
    let m2: RegExpExecArray | null;
    while ((m2 = re.exec(t)) !== null) {
      const f = pos + 1 + m2.index;
      const $f = doc.resolve(f);
      if ($f.marks().some((mk: any) => mk.type.name === "code")) continue;
      cands.push({ from: f, to: f + m2[0].length, latex: m2[1], multiline: false });
    }
  }
  for (const c of cands) {
    const touched = from < to ? c.from <= to && c.to >= from : c.from <= from && c.to >= from;
    if (touched) return c;
  }
  return null;
}

// ============================================================================
// markdown-it 数学插件
// 解析行内 $...$ 与块级 $$...$$（支持跨行），渲染为 Tydora 数学节点 DOM
// （span[data-type="inline-math"] / div[data-type="block-math"]），
// 再由 ProseMirror DOMParser 还原为 inlineMath / blockMath 节点。
// 分隔符校验规则借鉴 markdown-it-mathjax3，可避免误判货币、价格等场景。
// ============================================================================

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    // 换行转字符引用：HTML 解析器会把属性值中的字面换行规范化为空格，导致多行公式丢失换行
    .replace(/\n/g, "&#10;");
}

/** 判断 $ 是否为合法分隔符（前后空格 / 后跟数字均不合法） */
function isValidDelim(state: any, pos: number) {
  const max = state.posMax;
  let canOpen = true;
  let canClose = true;
  const prevChar = pos > 0 ? state.src.charCodeAt(pos - 1) : -1;
  const nextChar = pos + 1 <= max ? state.src.charCodeAt(pos + 1) : -1;
  // 前一位是空格/制表符，或后一位是数字时，不能作为闭合符（避免把「价格 $5」误判为数学）
  if (prevChar === 32 || prevChar === 9 || (nextChar >= 48 && nextChar <= 57)) {
    canClose = false;
  }
  // 后一位是空格/制表符时，不能作为开始符
  if (nextChar === 32 || nextChar === 9) {
    canOpen = false;
  }
  return { canOpen, canClose };
}

/** 行内 $...$ */
function mathInline(state: any, silent: boolean) {
  if (state.src[state.pos] !== "$") return false;
  // `$$` 一律块级（哪怕写在同一行），行内规则不得接手（用户要求）：
  // 既跳过「左 $ 的右邻是 $」，也跳过「右 $ 的左邻是 $」（否则 $$x$$ 会被拆出 $x$）
  if (state.src[state.pos + 1] === "$") return false;
  if (state.pos > 0 && state.src[state.pos - 1] === "$") return false;

  const res = isValidDelim(state, state.pos);
  if (!res.canOpen) {
    if (!silent) state.pending += "$";
    state.pos += 1;
    return true;
  }

  const start = state.pos + 1;
  let match = start;
  while ((match = state.src.indexOf("$", match)) !== -1) {
    // 找到闭合 $（前面不能是奇数个反斜杠，即转义过的 $）
    let pos = match - 1;
    while (state.src[pos] === "\\") pos -= 1;
    if ((match - pos) % 2 === 1) break;
    match += 1;
  }

  if (match === -1) {
    if (!silent) state.pending += "$";
    state.pos = start;
    return true;
  }
  if (match - start === 0) {
    if (!silent) state.pending += "$$";
    state.pos = start + 1;
    return true;
  }

  const resClose = isValidDelim(state, match);
  if (!resClose.canClose) {
    if (!silent) state.pending += "$";
    state.pos = start;
    return true;
  }

  if (!silent) {
    const token = state.push("math_inline", "math", 0);
    token.markup = "$";
    token.content = state.src.slice(start, match);
  }
  state.pos = match + 1;
  return true;
}

/** 块级 $$...$$（支持跨行） */
function mathBlock(state: any, start: number, end: number, silent: boolean) {
  let next = start;
  let lastPos = 0;
  let found = false;
  let pos = state.bMarks[start] + state.tShift[start];
  let max = state.eMarks[start];
  let lastLine = "";

  if (pos + 2 > max) return false;
  if (state.src.slice(pos, pos + 2) !== "$$") return false;

  pos += 2;
  let firstLine = state.src.slice(pos, max);

  // 起始行直接闭合：$$...$$（单行形态，content 不补换行，序列化逐字节还原）
  let singleLine = false;
  if (firstLine.trim().slice(-2) === "$$") {
    firstLine = firstLine.trim().slice(0, -2);
    found = true;
    singleLine = true;
  }

  while (!found) {
    next++;
    if (next >= end) break;
    pos = state.bMarks[next] + state.tShift[next];
    max = state.eMarks[next];
    if (pos < max && state.tShift[next] < state.blkIndent) break;
    // 以 $$ 结尾的行作为闭合行
    if (state.src.slice(pos, max).trim().slice(-2) === "$$") {
      lastPos = state.src.slice(0, max).lastIndexOf("$$");
      lastLine = state.src.slice(pos, lastPos);
      found = true;
    }
  }

  // 未找到闭合 $$ → 不是块级公式（孤立的左 $$ 留给即时转换/回车弹窗处理）
  if (!found) return false;
  if (silent) return true;

  state.line = next + 1;
  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.content =
    (firstLine && firstLine.trim() ? firstLine + (singleLine ? "" : "\n") : "") +
    state.getLines(start + 1, next, state.tShift[start], true) +
    (lastLine && lastLine.trim() ? lastLine : "");
  token.map = [start, state.line];
  token.markup = "$$";
  return true;
}

export interface MathMarkdownItRenderer {
  inline?: (latex: string) => string;
  block?: (latex: string) => string;
}

/**
 * markdown-it 数学插件
 * 默认输出 Tydora 数学节点 DOM；传入 renderer 可自定义输出（如 KaTeX HTML）
 */
export function mathMarkdownItPlugin(md: MarkdownIt, renderer?: MathMarkdownItRenderer) {
  md.inline.ruler.after("escape", "math_inline", mathInline as any);
  md.block.ruler.after("blockquote", "math_block", mathBlock as any, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.renderer.rules.math_inline = (tokens: any, idx: number) =>
    renderer?.inline?.(tokens[idx].content) ??
    `<span data-type="inline-math" data-latex="${escapeHtml(tokens[idx].content)}"></span>`;
  md.renderer.rules.math_block = (tokens: any, idx: number) => {
    if (renderer?.block) return renderer.block(tokens[idx].content);
    // 跨行源码记 multiline，序列化时还原多行形态（单行 $$x$$ 保持单行，逐字节一致）
    const map = tokens[idx].map;
    const multiline = Array.isArray(map) && map[1] - map[0] > 1;
    return `<div data-type="block-math" data-latex="${escapeHtml(tokens[idx].content)}"${multiline ? ' data-multiline="1"' : ""}></div>`;
  };
}

// ============================================================================
// Math 扩展：行内数学 + 块级数学（KaTeX 渲染）
// ============================================================================

export interface MathOptions {
  /** 点击公式时回调（node, pos） */
  onClick?: (node: any, pos: number) => void;
  /** KaTeX 渲染选项 */
  katexOptions?: Record<string, unknown>;
}

function readDocLatexPreamble(doc: any): string {
  const first = doc?.firstChild;
  if (first && (first.type?.name === "frontmatter" || first.type?.name === "slideFrontmatter")) {
    return extractLatexPreamble(String(first.attrs?.raw || ""));
  }
  return "";
}

export type MathCtrlKeyEvent = CtrlTapKeyEvent;

function isMathNodeName(name: string | undefined): boolean {
  return name === "blockMath" || name === "inlineMath";
}

export function getSelectedMathNode(
  state: { doc?: any; selection: unknown } | null | undefined,
): { node: any; pos: number } | null {
  const sel = state?.selection as any;
  if (!sel) return null;
  if (sel instanceof NodeSelection && isMathNodeName(sel.node?.type?.name)) {
    return { node: sel.node, pos: sel.from };
  }
  if (!sel.empty && typeof sel.from === "number" && typeof sel.to === "number" && state?.doc?.nodeAt) {
    const node = state.doc.nodeAt(sel.from);
    if (node && isMathNodeName(node.type?.name) && sel.from + node.nodeSize === sel.to) {
      return { node, pos: sel.from };
    }
  }
  return null;
}

export function createMathCtrlEditController(onTrigger: (node: any, pos: number) => void) {
  return createCtrlTapController({
    resolve: getSelectedMathNode,
    getKey: (target) => target.pos,
    onTrigger: (target) => onTrigger(target.node, target.pos),
  });
}

/**
 * 计算在 blockMath 节点上或紧邻 blockMath 时按方向键应落到的目标选区：
 * - 当前为 blockMath 的 NodeSelection：
 *   - ArrowUp / ArrowLeft：优先选中前一个原子块节点（如相邻 blockMath），否则落到上方块末尾；
 *     若前面是 frontmatter 或已到文档顶部，保持原选中态并阻止浏览器乱跳；
 *   - ArrowDown / ArrowRight：优先选中后一个原子块节点，否则落到下方块开头；
 *     若已到文档末尾，保持原选中态并阻止浏览器乱跳；
 * - 当前为 GapCursor / 非文本块空选区：紧邻 blockMath 时直接选中该 blockMath；
 * - 当前为文本块边缘（首行/开头或末行/末尾）且相邻兄弟块为 blockMath：直接选中该 blockMath。
 */
export function resolveBlockMathArrowNavigation(
  state: { doc: any; selection: any },
  dir: "up" | "down" | "left" | "right",
  atTextblockEdge: boolean,
): { handled: boolean; selection: Selection | null } {
  const { doc, selection } = state;
  const isBackward = dir === "up" || dir === "left";

  const pickFromBoundary = ($pos: any, pos: number): { handled: boolean; selection: Selection | null } | null => {
    const sibling = isBackward ? $pos.nodeBefore : $pos.nodeAfter;
    if (!sibling) return null;
    if (sibling.type?.name === "frontmatter") {
      return { handled: true, selection: null };
    }
    if (sibling.isBlock && !sibling.isTextblock && sibling.isAtom && NodeSelection.isSelectable(sibling)) {
      return {
        handled: true,
        selection: NodeSelection.create(doc, isBackward ? pos - sibling.nodeSize : pos),
      };
    }
    const near = Selection.near($pos, isBackward ? -1 : 1);
    if (!near.eq(selection)) {
      return { handled: true, selection: near };
    }
    return { handled: true, selection: null };
  };

  if (selection instanceof NodeSelection && selection.node.type.name === "blockMath") {
    const edgePos = isBackward ? selection.from : selection.to;
    const $edge = doc.resolve(edgePos);
    const direct = pickFromBoundary($edge, edgePos);
    if (direct) return direct;

    if ($edge.depth > 0) {
      const outerPos = isBackward ? $edge.before() : $edge.after();
      const $outer = doc.resolve(outerPos);
      const outer = pickFromBoundary($outer, outerPos);
      if (outer) return outer;
    }
    // 已到文档首/尾边界：拦截方向键，避免浏览器把焦点/光标甩到异常位置
    return { handled: true, selection: null };
  }

  if (!selection.empty) return { handled: false, selection: null };
  const $from = selection.$from;
  if (!$from.parent.isTextblock) {
    const sibling = isBackward ? $from.nodeBefore : $from.nodeAfter;
    if (sibling && sibling.type.name === "blockMath") {
      return {
        handled: true,
        selection: NodeSelection.create(doc, isBackward ? selection.from - sibling.nodeSize : selection.from),
      };
    }
    return { handled: false, selection: null };
  }

  if (!atTextblockEdge || $from.depth < 1) return { handled: false, selection: null };
  const blockBoundary = isBackward ? $from.before() : $from.after();
  const $boundary = doc.resolve(blockBoundary);
  const adjacent = isBackward ? $boundary.nodeBefore : $boundary.nodeAfter;
  if (adjacent && adjacent.type.name === "blockMath") {
    return {
      handled: true,
      selection: NodeSelection.create(doc, isBackward ? blockBoundary - adjacent.nodeSize : blockBoundary),
    };
  }
  return { handled: false, selection: null };
}

export function resolveVerticalBlockMathSelection(
  state: { doc: any; selection: any },
  dir: "up" | "down",
  atTextblockEdge: boolean,
): Selection | null {
  return resolveBlockMathArrowNavigation(state, dir, atTextblockEdge).selection;
}

/**
 * 在列表项（listItem / taskItem）内选中 blockMath（NodeSelection）时按 Enter：
 * 在该 blockMath 之后开启列表下一项，并将该列表项中位于 blockMath 之后的剩余子块移入新项；
 * 若当前 blockMath 不在列表项内则返回 false。
 */
export function splitListItemAfterSelectedBlockMath(
  state: { doc: any; schema: any; selection: any },
  tr: any,
): boolean {
  const { doc, schema, selection } = state;
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== "blockMath") {
    return false;
  }
  const paragraphType = schema.nodes.paragraph;
  if (!paragraphType) return false;

  const $from = doc.resolve(selection.from);
  let itemDepth = -1;
  for (let d = $from.depth; d >= 1; d--) {
    const name = $from.node(d).type.name;
    if (name === "listItem" || name === "taskItem") {
      itemDepth = d;
      break;
    }
  }
  if (itemDepth < 1) return false;

  // 仅当 blockMath 是该列表项的直接子块时拆分
  if ($from.depth !== itemDepth) return false;

  const itemNode = $from.node(itemDepth);
  const itemEnd = $from.after(itemDepth);
  const itemContentEnd = itemEnd - 1;
  const newItemAttrs = itemNode.type.name === "taskItem" ? { checked: false } : null;

  if (selection.to < itemContentEnd) {
    // 把 blockMath 之后的兄弟子块移入新列表项
    const trailingSlice = doc.slice(selection.to, itemContentEnd);
    const trailingNodes: any[] = [];
    trailingSlice.content.forEach((child: any) => trailingNodes.push(child));
    const needsLeadingPara = trailingNodes.length === 0 || trailingNodes[0].type.name !== "paragraph";
    const newItemContent = needsLeadingPara
      ? Fragment.fromArray([paragraphType.create(), ...trailingNodes])
      : Fragment.fromArray(trailingNodes);
    const newItem = itemNode.type.create(newItemAttrs, newItemContent);
    tr.delete(selection.to, itemContentEnd);
    const mappedInsertPos = tr.mapping.map(itemEnd);
    tr.insert(mappedInsertPos, newItem);
    tr.setSelection(Selection.near(tr.doc.resolve(mappedInsertPos + 1), 1));
  } else {
    // blockMath 是当前列表项最后一个子块 → 直接在后面开启新的空列表项
    const newItem = itemNode.type.create(newItemAttrs, paragraphType.create());
    tr.insert(itemEnd, newItem);
    tr.setSelection(TextSelection.create(tr.doc, itemEnd + 2));
  }
  return true;
}

export const Math = Extension.create<MathOptions>({
  name: "math",
  addOptions() {
    return { onClick: undefined, katexOptions: undefined };
  },
  addStorage() {
    return {
      preamble: "",
      macros: {} as LatexMacroMap,
      listeners: new Set<() => void>(),
    };
  },
  addProseMirrorPlugins() {
    const storage = this.storage as {
      preamble: string;
      macros: LatexMacroMap;
      listeners: Set<() => void>;
    };
    const clickCb = this.options.onClick;
    const ctrlEdit = clickCb ? createMathCtrlEditController(clickCb) : null;
    const syncFromDoc = (doc: any) => {
      const nextPreamble = readDocLatexPreamble(doc);
      if (nextPreamble === storage.preamble) return;
      storage.preamble = nextPreamble;
      storage.macros = nextPreamble ? parseLatexPreamble(nextPreamble).macros : {};
      for (const fn of storage.listeners) fn();
    };
    return [
      new Plugin({
        props: ctrlEdit
          ? {
              handleDOMEvents: {
                keydown(view, event) {
                  return ctrlEdit.handleKeyDown(view.state, event);
                },
                keyup(view, event) {
                  return ctrlEdit.handleKeyUp(view.state, event);
                },
                mousedown() {
                  ctrlEdit.cancel();
                  return false;
                },
                wheel() {
                  ctrlEdit.cancel();
                  return false;
                },
                blur() {
                  ctrlEdit.cancel();
                  return false;
                },
              },
            }
          : undefined,
        view(editorView) {
          syncFromDoc(editorView.state.doc);
          return {
            update(view) {
              syncFromDoc(view.state.doc);
              ctrlEdit?.syncState(view.state);
            },
            destroy() {
              ctrlEdit?.cancel();
            },
          };
        },
      }),
    ];
  },
  addCommands() {
    return {
      /**
       * 把区间（\[...\] 字面量或回车留下的 $ / $$）替换为 blockMath：
       * 跨块区间直接整段替换；同段中段者重建为 [段, blockMath, 段]，
       * 保留前后 marks 与行内节点；光标落到公式之后续输。
       */
      replaceRangeWithBlockMath:
        ({ from, to, latex }: { from: number; to: number; latex: string }) =>
        ({ tr, dispatch }: CommandProps) => {
          const schema = this.editor.schema;
          const node = schema.nodes.blockMath.create({ latex, multiline: /\n/.test(latex) });
          tr.delete(from, to);
          let nodePos = from;
          const $p = tr.doc.resolve(from);
          const parent = $p.parent;
          if (!parent.isTextblock) {
            tr.insert(from, node);
          } else {
            const off = $p.parentOffset;
            const before = parent.content.cut(0, off);
            const after = parent.content.cut(off, parent.content.size);
            const pPos = $p.before();
            if (before.size === 0 && after.size === 0) {
              tr.replaceWith(pPos, pPos + parent.nodeSize, node);
              nodePos = pPos;
            } else {
              const nodes: any[] = [];
              if (before.size > 0) {
                const para = parent.type.create(parent.attrs, before);
                nodes.push(para);
                nodePos = pPos + para.nodeSize;
              } else {
                nodePos = pPos;
              }
              nodes.push(node);
              if (after.size > 0) nodes.push(parent.type.create(parent.attrs, after));
              tr.replaceWith(pPos, pPos + parent.nodeSize, Fragment.fromArray(nodes));
            }
          }
          // 公式后可能是块末 gap（无文本块）：gap 光标合法，续输由 PM 自动成段
          tr.setSelection(TextSelection.create(tr.doc, nodePos + node.nodeSize));
          if (dispatch) dispatch(tr);
          return true;
        },
    };
  },
  addKeyboardShortcuts() {
    return {
      /**
       * 打出左 `$$`（或先打的右 `$$`，字符相同）按回车 → 直接弹块级公式编辑框；
       * 左 `$` 按回车 → 弹行内公式编辑框。回车被吞掉，不成换行；
       * 分隔符留在原处，弹窗确认时由 TipTapEditor 删除并替换为公式节点（取消则还原）。
       */
      Enter: () => {
        const editor = this.editor;
        const { state } = editor;
        const sel = state.selection;
        if (sel instanceof NodeSelection && sel.node.type.name === "blockMath") {
          const tr = state.tr;
          if (splitListItemAfterSelectedBlockMath(state, tr)) {
            editor.view.dispatch(tr.scrollIntoView());
            return true;
          }
          return false;
        }
        if (!sel.empty) return false;
        const $from = sel.$from;
        const parent = $from.parent;
        if (!parent.isTextblock || parent.type.spec.code) return false;
        const before = parent.textBetween(0, $from.parentOffset, undefined, "￼");
        let delimLen = 0;
        let block = false;
        if (before.endsWith("$$") && before[before.length - 3] !== "$" && before[before.length - 3] !== "\\") {
          delimLen = 2;
          block = true;
        } else if (before.endsWith("$") && before[before.length - 2] !== "$" && before[before.length - 2] !== "\\") {
          delimLen = 1;
          block = false;
        }
        if (delimLen === 0) return false;
        window.dispatchEvent(
          new CustomEvent("math-dialog-open", {
            detail: {
              latex: "",
              block,
              replaceFrom: sel.from - delimLen,
              replaceTo: sel.from,
            },
          }),
        );
        return true;
      },
      ArrowUp: () => {
        const view = this.editor.view;
        const res = resolveBlockMathArrowNavigation(view.state, "up", view.endOfTextblock("up"));
        if (!res.handled) return false;
        if (res.selection) view.dispatch(view.state.tr.setSelection(res.selection).scrollIntoView());
        return true;
      },
      ArrowDown: () => {
        const view = this.editor.view;
        const res = resolveBlockMathArrowNavigation(view.state, "down", view.endOfTextblock("down"));
        if (!res.handled) return false;
        if (res.selection) view.dispatch(view.state.tr.setSelection(res.selection).scrollIntoView());
        return true;
      },
      ArrowLeft: () => {
        const view = this.editor.view;
        const res = resolveBlockMathArrowNavigation(view.state, "left", view.endOfTextblock("backward"));
        if (!res.handled) return false;
        if (res.selection) view.dispatch(view.state.tr.setSelection(res.selection).scrollIntoView());
        return true;
      },
      ArrowRight: () => {
        const view = this.editor.view;
        const res = resolveBlockMathArrowNavigation(view.state, "right", view.endOfTextblock("forward"));
        if (!res.handled) return false;
        if (res.selection) view.dispatch(view.state.tr.setSelection(res.selection).scrollIntoView());
        return true;
      },
    };
  },
  addExtensions() {
    const { onClick, katexOptions } = this.options;
    return [
      InlineMath.extend({
        addOptions() {
          return {
            onClick,
            katexOptions: {
              displayMode: false,
              strict: false,
              ...katexOptions,
            },
          };
        },
        addNodeView() {
          const baseOpts = this.options.katexOptions || {};
          const clickCb = this.options.onClick;
          return ({ node, getPos }) => {
            const wrapper = document.createElement("span");
            wrapper.className = "tiptap-mathematics-render";
            if (this.editor.isEditable) {
              wrapper.classList.add("tiptap-mathematics-render--editable");
            }
            wrapper.dataset.type = "inline-math";
            wrapper.setAttribute("data-latex", node.attrs.latex);
            const mathStorage = (this.editor.storage as any)?.math as
              | { macros?: LatexMacroMap; listeners?: Set<() => void> }
              | undefined;
            const renderMath = () => {
              try {
                const docMacros = mathStorage?.macros;
                const mergedMacros: LatexMacroMap = {
                  ...(baseOpts.macros as LatexMacroMap | undefined),
                  ...(docMacros || {}),
                };
                katex.render(node.attrs.latex, wrapper, {
                  ...baseOpts,
                  displayMode: false,
                  trust: false,
                  maxExpand: 1000,
                  macros: mergedMacros,
                });
                wrapper.classList.remove("inline-math-error");
              } catch {
                wrapper.textContent = node.attrs.latex;
                wrapper.classList.add("inline-math-error");
              }
            };
            let downX = 0;
            let downY = 0;
            let hasMouseDown = false;
            let downSel: Selection | null = null;
            let touchStart: { x: number; y: number; at: number; hadRange: boolean } | null = null;
            const handleTouchStart = (event: TouchEvent) => {
              if (event.touches.length !== 1) {
                touchStart = null;
                return;
              }
              const t = event.touches[0];
              const domSel = typeof window !== "undefined" ? window.getSelection() : null;
              const hadDomRange = Boolean(domSel && domSel.rangeCount > 0 && !domSel.isCollapsed);
              const sel = this.editor.state.selection;
              const hadPmRange = !sel.empty && !(sel instanceof NodeSelection);
              touchStart = {
                x: t.clientX,
                y: t.clientY,
                at: Date.now(),
                hadRange: hadDomRange || hadPmRange,
              };
            };
            const handleTouchEnd = (event: TouchEvent) => {
              const start = touchStart;
              touchStart = null;
              if (!start || start.hadRange || event.changedTouches.length !== 1) return;
              if (isSelectionClickSuppressed(this.editor.view)) return;
              if (Date.now() - start.at > 350) return;
              const t = event.changedTouches[0];
              const dx = t.clientX - start.x;
              const dy = t.clientY - start.y;
              if (dx * dx + dy * dy > 100) return;
              event.preventDefault();
              event.stopPropagation();
              const pos = getPos();
              if (pos == null) return;
              clickCb?.(node, pos);
            };
            const handleTouchCancel = () => {
              touchStart = null;
            };
            const handleMouseDown = (event: MouseEvent) => {
              if (event.button !== 0) return;
              downX = event.clientX;
              downY = event.clientY;
              downSel = this.editor.state.selection;
              hasMouseDown = true;
            };
            const handleClick = (event: MouseEvent) => {
              if (
                event.button !== 0 ||
                event.shiftKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                isSelectionClickSuppressed(this.editor.view)
              ) {
                hasMouseDown = false;
                downSel = null;
                return;
              }
              const moved =
                hasMouseDown &&
                (event.clientX - downX) * (event.clientX - downX) +
                  (event.clientY - downY) * (event.clientY - downY) >
                  16;
              const prevSel = downSel;
              hasMouseDown = false;
              downSel = null;
              if (moved) return;
              const domSel = window.getSelection();
              if (domSel && domSel.rangeCount > 0 && !domSel.isCollapsed) return;
              const sel = this.editor.state.selection;
              if (!sel.empty && !(sel instanceof NodeSelection) && (!prevSel || !sel.eq(prevSel))) return;
              event.preventDefault();
              event.stopPropagation();
              const pos = getPos();
              if (pos == null) return;
              clickCb?.(node, pos);
            };
            if (clickCb) {
              wrapper.addEventListener("touchstart", handleTouchStart, { passive: true });
              wrapper.addEventListener("touchend", handleTouchEnd);
              wrapper.addEventListener("touchcancel", handleTouchCancel, { passive: true });
              wrapper.addEventListener("mousedown", handleMouseDown);
              wrapper.addEventListener("click", handleClick);
            }
            mathStorage?.listeners?.add(renderMath);
            renderMath();
            return {
              dom: wrapper,
              destroy() {
                mathStorage?.listeners?.delete(renderMath);
                if (clickCb) {
                  wrapper.removeEventListener("touchstart", handleTouchStart);
                  wrapper.removeEventListener("touchend", handleTouchEnd);
                  wrapper.removeEventListener("touchcancel", handleTouchCancel);
                  wrapper.removeEventListener("mousedown", handleMouseDown);
                  wrapper.removeEventListener("click", handleClick);
                }
              },
            };
          };
        },
        // 内置 input rule 会把同一行的 $$x$$ 抢成行内公式 ✗；即时转换统一由
        // template-live 插件负责（$..$ 行内、$$..$$ 块级），此处禁用内置规则
        addInputRules() {
          return [];
        },
        addStorage() {
          return {
            markdown: {
              parse: {
                // 解析规则在此统一注册（含行内与块级），BlockMath 无需重复注册
                setup: mathMarkdownItPlugin,
                updateDOM() {},
              },
              serialize(state: any, node: any) {
                const latex = (node.attrs.latex as string) || "";
                state.write("$" + latex + "$");
              },
            },
          };
        },
      }),
      BlockMath.extend({
        addOptions() {
          return {
            onClick,
            katexOptions: {
              displayMode: true,
              strict: false,
              ...katexOptions,
            },
          };
        },
        addNodeView() {
          const baseOpts = this.options.katexOptions || {};
          const clickCb = this.options.onClick;
          return ({ node, getPos }) => {
            const wrapper = document.createElement("div");
            const innerWrapper = document.createElement("div");
            wrapper.className = "tiptap-mathematics-render";
            if (this.editor.isEditable) {
              wrapper.classList.add("tiptap-mathematics-render--editable");
            }
            innerWrapper.className = "block-math-inner";
            wrapper.dataset.type = "block-math";
            wrapper.setAttribute("data-latex", node.attrs.latex);
            wrapper.appendChild(innerWrapper);
            const mathStorage = (this.editor.storage as any)?.math as
              | { macros?: LatexMacroMap; listeners?: Set<() => void> }
              | undefined;
            const renderMath = () => {
              try {
                const docMacros = mathStorage?.macros;
                const mergedMacros: LatexMacroMap = {
                  ...(baseOpts.macros as LatexMacroMap | undefined),
                  ...(docMacros || {}),
                };
                katex.render(node.attrs.latex, innerWrapper, {
                  ...baseOpts,
                  displayMode: true,
                  trust: false,
                  maxExpand: 1000,
                  macros: mergedMacros,
                });
                wrapper.classList.remove("block-math-error");
              } catch {
                innerWrapper.textContent = node.attrs.latex;
                wrapper.classList.add("block-math-error");
              }
            };
            let downX = 0;
            let downY = 0;
            let hasMouseDown = false;
            let downSel: Selection | null = null;
            let touchStart: { x: number; y: number; at: number; hadRange: boolean } | null = null;
            const handleTouchStart = (event: TouchEvent) => {
              if (event.touches.length !== 1) {
                touchStart = null;
                return;
              }
              const t = event.touches[0];
              const domSel = typeof window !== "undefined" ? window.getSelection() : null;
              const hadDomRange = Boolean(domSel && domSel.rangeCount > 0 && !domSel.isCollapsed);
              const sel = this.editor.state.selection;
              const hadPmRange = !sel.empty && !(sel instanceof NodeSelection);
              touchStart = {
                x: t.clientX,
                y: t.clientY,
                at: Date.now(),
                hadRange: hadDomRange || hadPmRange,
              };
            };
            const handleTouchEnd = (event: TouchEvent) => {
              const start = touchStart;
              touchStart = null;
              if (!start || start.hadRange || event.changedTouches.length !== 1) return;
              if (isSelectionClickSuppressed(this.editor.view)) return;
              if (Date.now() - start.at > 350) return;
              const t = event.changedTouches[0];
              const dx = t.clientX - start.x;
              const dy = t.clientY - start.y;
              if (dx * dx + dy * dy > 100) return;
              event.preventDefault();
              event.stopPropagation();
              const pos = getPos();
              if (pos == null) return;
              clickCb?.(node, pos);
            };
            const handleTouchCancel = () => {
              touchStart = null;
            };
            const handleMouseDown = (event: MouseEvent) => {
              if (event.button !== 0) return;
              downX = event.clientX;
              downY = event.clientY;
              downSel = this.editor.state.selection;
              hasMouseDown = true;
            };
            const handleClick = (event: MouseEvent) => {
              if (
                event.button !== 0 ||
                event.shiftKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                isSelectionClickSuppressed(this.editor.view)
              ) {
                hasMouseDown = false;
                downSel = null;
                return;
              }
              const moved =
                hasMouseDown &&
                (event.clientX - downX) * (event.clientX - downX) +
                  (event.clientY - downY) * (event.clientY - downY) >
                  16;
              const prevSel = downSel;
              hasMouseDown = false;
              downSel = null;
              if (moved) return;
              const domSel = window.getSelection();
              if (domSel && domSel.rangeCount > 0 && !domSel.isCollapsed) return;
              const sel = this.editor.state.selection;
              if (!sel.empty && !(sel instanceof NodeSelection) && (!prevSel || !sel.eq(prevSel))) return;
              event.preventDefault();
              event.stopPropagation();
              const pos = getPos();
              if (pos == null) return;
              clickCb?.(node, pos);
            };
            if (clickCb) {
              wrapper.addEventListener("touchstart", handleTouchStart, { passive: true });
              wrapper.addEventListener("touchend", handleTouchEnd);
              wrapper.addEventListener("touchcancel", handleTouchCancel, { passive: true });
              wrapper.addEventListener("mousedown", handleMouseDown);
              wrapper.addEventListener("click", handleClick);
            }
            mathStorage?.listeners?.add(renderMath);
            renderMath();
            return {
              dom: wrapper,
              destroy() {
                mathStorage?.listeners?.delete(renderMath);
                if (clickCb) {
                  wrapper.removeEventListener("touchstart", handleTouchStart);
                  wrapper.removeEventListener("touchend", handleTouchEnd);
                  wrapper.removeEventListener("touchcancel", handleTouchCancel);
                  wrapper.removeEventListener("mousedown", handleMouseDown);
                  wrapper.removeEventListener("click", handleClick);
                }
              },
            };
          };
        },
        // 同 InlineMath：禁用内置 $$$ input rule，即时转换交给 template-live
        addInputRules() {
          return [];
        },
        addAttributes() {
          return {
            // extend 的 addAttributes 会整体覆盖父级 → latex 须在此重声明
            latex: {
              default: "",
              parseHTML: (el: HTMLElement) => el.getAttribute("data-latex"),
              renderHTML: (attrs: any) => ({ "data-latex": attrs.latex }),
            },
            // 源码是否跨行：单行 $$x$$ 序列化回单行，跨行还原多行（逐字节一致）
            multiline: {
              default: false,
              parseHTML: (el: HTMLElement) => el.getAttribute("data-multiline") === "1",
              renderHTML: (attrs: any) => (attrs.multiline ? { "data-multiline": "1" } : {}),
            },
          };
        },
        addStorage() {
          return {
            markdown: {
              parse: {
                setup() {},
                updateDOM() {},
              },
              serialize(state: any, node: any) {
                const latex = (node.attrs.latex as string) || "";
                state.ensureNewLine();
                if (node.attrs.multiline) {
                  // latex 逐字节写回（getLines 产物自带尾换行/空行）；仅兜底补一个尾换行免闭合 glued
                  const body = latex.endsWith("\n") ? latex : latex + "\n";
                  state.write("$$\n");
                  state.text(body, false);
                  state.write("$$");
                } else {
                  state.write("$$" + latex + "$$");
                }
                state.closeBlock(node);
              },
            },
          };
        },
      }),
    ];
  },
});
