import type { LatexMacroMap } from "@shared/latex-preamble";

export interface LatexCompletionItem {
  /** 触发匹配的主标签，如 `\frac`、`\alpha` */
  label: string;
  /** 实际插入的源码文本 */
  insert: string;
  /** 插入后光标相对插入起点的偏移（未指定则落在末尾） */
  cursorOffset?: number;
  /** 右侧简短提示（符号或说明） */
  detail: string;
  /** 来源：内置词库或当前文档 YAML 导言区 */
  source: "builtin" | "preamble";
}

const BUILTIN_COMPLETIONS: LatexCompletionItem[] = [
  // 结构与常用命令
  { label: "\\frac", insert: "\\frac{}{}", cursorOffset: 6, detail: "a/b 分数", source: "builtin" },
  { label: "\\dfrac", insert: "\\dfrac{}{}", cursorOffset: 7, detail: "显示分数", source: "builtin" },
  { label: "\\tfrac", insert: "\\tfrac{}{}", cursorOffset: 7, detail: "行内分数", source: "builtin" },
  { label: "\\sqrt", insert: "\\sqrt{}", cursorOffset: 6, detail: "√ 根号", source: "builtin" },
  { label: "\\sum", insert: "\\sum_{i=1}^{n} ", detail: "∑ 求和", source: "builtin" },
  { label: "\\prod", insert: "\\prod_{i=1}^{n} ", detail: "∏ 连乘", source: "builtin" },
  { label: "\\int", insert: "\\int_{a}^{b} ", detail: "∫ 积分", source: "builtin" },
  { label: "\\iint", insert: "\\iint ", detail: "∬ 二重积分", source: "builtin" },
  { label: "\\oint", insert: "\\oint ", detail: "∮ 闭合积分", source: "builtin" },
  { label: "\\lim", insert: "\\lim_{x \\to \\infty} ", detail: "极限", source: "builtin" },
  { label: "\\sup", insert: "\\sup ", detail: "上确界", source: "builtin" },
  { label: "\\inf", insert: "\\inf ", detail: "下确界", source: "builtin" },
  { label: "\\max", insert: "\\max ", detail: "最大值", source: "builtin" },
  { label: "\\min", insert: "\\min ", detail: "最小值", source: "builtin" },
  { label: "\\arg", insert: "\\arg ", detail: "辐角", source: "builtin" },
  { label: "\\log", insert: "\\log ", detail: "对数", source: "builtin" },
  { label: "\\ln", insert: "\\ln ", detail: "自然对数", source: "builtin" },
  { label: "\\exp", insert: "\\exp ", detail: "指数", source: "builtin" },
  { label: "\\sin", insert: "\\sin ", detail: "正弦", source: "builtin" },
  { label: "\\cos", insert: "\\cos ", detail: "余弦", source: "builtin" },
  { label: "\\tan", insert: "\\tan ", detail: "正切", source: "builtin" },
  { label: "\\binom", insert: "\\binom{}{}", cursorOffset: 7, detail: "组合数", source: "builtin" },
  { label: "\\text", insert: "\\text{}", cursorOffset: 6, detail: "正文文本", source: "builtin" },
  { label: "\\mathrm", insert: "\\mathrm{}", cursorOffset: 8, detail: "罗马正体", source: "builtin" },
  { label: "\\mathbf", insert: "\\mathbf{}", cursorOffset: 8, detail: "粗体", source: "builtin" },
  { label: "\\boldsymbol", insert: "\\boldsymbol{}", cursorOffset: 12, detail: "粗体符号", source: "builtin" },
  { label: "\\mathbb", insert: "\\mathbb{}", cursorOffset: 8, detail: "黑板粗体 ℝ", source: "builtin" },
  { label: "\\mathcal", insert: "\\mathcal{}", cursorOffset: 9, detail: "花体 ℒ", source: "builtin" },
  { label: "\\mathfrak", insert: "\\mathfrak{}", cursorOffset: 10, detail: "哥特体", source: "builtin" },
  { label: "\\operatorname", insert: "\\operatorname{}", cursorOffset: 14, detail: "自定义算子", source: "builtin" },
  { label: "\\overline", insert: "\\overline{}", cursorOffset: 10, detail: "上划线", source: "builtin" },
  { label: "\\underline", insert: "\\underline{}", cursorOffset: 11, detail: "下划线", source: "builtin" },
  { label: "\\hat", insert: "\\hat{}", cursorOffset: 5, detail: "尖帽", source: "builtin" },
  { label: "\\widehat", insert: "\\widehat{}", cursorOffset: 9, detail: "宽尖帽", source: "builtin" },
  { label: "\\tilde", insert: "\\tilde{}", cursorOffset: 7, detail: "波浪帽", source: "builtin" },
  { label: "\\vec", insert: "\\vec{}", cursorOffset: 5, detail: "向量箭头", source: "builtin" },
  { label: "\\dot", insert: "\\dot{}", cursorOffset: 5, detail: "一阶导点", source: "builtin" },
  { label: "\\ddot", insert: "\\ddot{}", cursorOffset: 6, detail: "二阶导点", source: "builtin" },
  { label: "\\underbrace", insert: "\\underbrace{}_{}", cursorOffset: 12, detail: "下花括号", source: "builtin" },
  { label: "\\overbrace", insert: "\\overbrace{}^{}", cursorOffset: 11, detail: "上花括号", source: "builtin" },
  { label: "\\overset", insert: "\\overset{}{}", cursorOffset: 9, detail: "上方标注", source: "builtin" },
  { label: "\\underset", insert: "\\underset{}{}", cursorOffset: 10, detail: "下方标注", source: "builtin" },
  { label: "\\left(", insert: "\\left(  \\right)", cursorOffset: 7, detail: "自适应圆括号", source: "builtin" },
  { label: "\\left[", insert: "\\left[  \\right]", cursorOffset: 7, detail: "自适应方括号", source: "builtin" },
  { label: "\\left\\{", insert: "\\left\\{  \\right\\}", cursorOffset: 8, detail: "自适应花括号", source: "builtin" },
  { label: "\\left|", insert: "\\left|  \\right|", cursorOffset: 7, detail: "自适应绝对值", source: "builtin" },
  { label: "\\left\\|", insert: "\\left\\|  \\right\\|", cursorOffset: 8, detail: "自适应范数", source: "builtin" },
  { label: "\\color", insert: "\\color{}{}", cursorOffset: 7, detail: "颜色", source: "builtin" },
  { label: "\\boxed", insert: "\\boxed{}", cursorOffset: 7, detail: "方框高亮", source: "builtin" },
  { label: "\\cancel", insert: "\\cancel{}", cursorOffset: 8, detail: "斜线消去", source: "builtin" },
  { label: "\\quad", insert: "\\quad ", detail: "宽空格", source: "builtin" },
  { label: "\\qquad", insert: "\\qquad ", detail: "双宽空格", source: "builtin" },
  { label: "\\partial", insert: "\\partial ", detail: "∂ 偏导", source: "builtin" },
  { label: "\\nabla", insert: "\\nabla ", detail: "∇ 梯度", source: "builtin" },
  { label: "\\infty", insert: "\\infty ", detail: "∞ 无穷", source: "builtin" },
  { label: "\\forall", insert: "\\forall ", detail: "∀ 任意", source: "builtin" },
  { label: "\\exists", insert: "\\exists ", detail: "∃ 存在", source: "builtin" },
  { label: "\\emptyset", insert: "\\emptyset ", detail: "∅ 空集", source: "builtin" },
  { label: "\\cdots", insert: "\\cdots ", detail: "⋯ 居中省略", source: "builtin" },
  { label: "\\ldots", insert: "\\ldots ", detail: "… 基线省略", source: "builtin" },
  { label: "\\vdots", insert: "\\vdots ", detail: "⋮ 垂直省略", source: "builtin" },
  { label: "\\ddots", insert: "\\ddots ", detail: "⋱ 斜向省略", source: "builtin" },

  // 希腊字母
  { label: "\\alpha", insert: "\\alpha ", detail: "α", source: "builtin" },
  { label: "\\beta", insert: "\\beta ", detail: "β", source: "builtin" },
  { label: "\\gamma", insert: "\\gamma ", detail: "γ", source: "builtin" },
  { label: "\\Gamma", insert: "\\Gamma ", detail: "Γ", source: "builtin" },
  { label: "\\delta", insert: "\\delta ", detail: "δ", source: "builtin" },
  { label: "\\Delta", insert: "\\Delta ", detail: "Δ", source: "builtin" },
  { label: "\\epsilon", insert: "\\epsilon ", detail: "ϵ", source: "builtin" },
  { label: "\\varepsilon", insert: "\\varepsilon ", detail: "ε", source: "builtin" },
  { label: "\\zeta", insert: "\\zeta ", detail: "ζ", source: "builtin" },
  { label: "\\eta", insert: "\\eta ", detail: "η", source: "builtin" },
  { label: "\\theta", insert: "\\theta ", detail: "θ", source: "builtin" },
  { label: "\\Theta", insert: "\\Theta ", detail: "Θ", source: "builtin" },
  { label: "\\lambda", insert: "\\lambda ", detail: "λ", source: "builtin" },
  { label: "\\Lambda", insert: "\\Lambda ", detail: "Λ", source: "builtin" },
  { label: "\\mu", insert: "\\mu ", detail: "μ", source: "builtin" },
  { label: "\\nu", insert: "\\nu ", detail: "ν", source: "builtin" },
  { label: "\\xi", insert: "\\xi ", detail: "ξ", source: "builtin" },
  { label: "\\pi", insert: "\\pi ", detail: "π", source: "builtin" },
  { label: "\\Pi", insert: "\\Pi ", detail: "Π", source: "builtin" },
  { label: "\\rho", insert: "\\rho ", detail: "ρ", source: "builtin" },
  { label: "\\sigma", insert: "\\sigma ", detail: "σ", source: "builtin" },
  { label: "\\Sigma", insert: "\\Sigma ", detail: "Σ", source: "builtin" },
  { label: "\\tau", insert: "\\tau ", detail: "τ", source: "builtin" },
  { label: "\\phi", insert: "\\phi ", detail: "ϕ", source: "builtin" },
  { label: "\\varphi", insert: "\\varphi ", detail: "φ", source: "builtin" },
  { label: "\\Phi", insert: "\\Phi ", detail: "Φ", source: "builtin" },
  { label: "\\chi", insert: "\\chi ", detail: "χ", source: "builtin" },
  { label: "\\psi", insert: "\\psi ", detail: "ψ", source: "builtin" },
  { label: "\\Psi", insert: "\\Psi ", detail: "Ψ", source: "builtin" },
  { label: "\\omega", insert: "\\omega ", detail: "ω", source: "builtin" },
  { label: "\\Omega", insert: "\\Omega ", detail: "Ω", source: "builtin" },

  // 关系与箭头
  { label: "\\le", insert: "\\le ", detail: "≤", source: "builtin" },
  { label: "\\ge", insert: "\\ge ", detail: "≥", source: "builtin" },
  { label: "\\neq", insert: "\\neq ", detail: "≠", source: "builtin" },
  { label: "\\approx", insert: "\\approx ", detail: "≈", source: "builtin" },
  { label: "\\equiv", insert: "\\equiv ", detail: "≡", source: "builtin" },
  { label: "\\sim", insert: "\\sim ", detail: "∼", source: "builtin" },
  { label: "\\propto", insert: "\\propto ", detail: "∝", source: "builtin" },
  { label: "\\pm", insert: "\\pm ", detail: "±", source: "builtin" },
  { label: "\\mp", insert: "\\mp ", detail: "∓", source: "builtin" },
  { label: "\\times", insert: "\\times ", detail: "×", source: "builtin" },
  { label: "\\cdot", insert: "\\cdot ", detail: "·", source: "builtin" },
  { label: "\\div", insert: "\\div ", detail: "÷", source: "builtin" },
  { label: "\\in", insert: "\\in ", detail: "∈", source: "builtin" },
  { label: "\\notin", insert: "\\notin ", detail: "∉", source: "builtin" },
  { label: "\\subset", insert: "\\subset ", detail: "⊂", source: "builtin" },
  { label: "\\subseteq", insert: "\\subseteq ", detail: "⊆", source: "builtin" },
  { label: "\\cup", insert: "\\cup ", detail: "∪", source: "builtin" },
  { label: "\\cap", insert: "\\cap ", detail: "∩", source: "builtin" },
  { label: "\\oplus", insert: "\\oplus ", detail: "⊕", source: "builtin" },
  { label: "\\otimes", insert: "\\otimes ", detail: "⊗", source: "builtin" },
  { label: "\\to", insert: "\\to ", detail: "→", source: "builtin" },
  { label: "\\rightarrow", insert: "\\rightarrow ", detail: "→", source: "builtin" },
  { label: "\\leftarrow", insert: "\\leftarrow ", detail: "←", source: "builtin" },
  { label: "\\leftrightarrow", insert: "\\leftrightarrow ", detail: "↔", source: "builtin" },
  { label: "\\Rightarrow", insert: "\\Rightarrow ", detail: "⇒", source: "builtin" },
  { label: "\\Leftarrow", insert: "\\Leftarrow ", detail: "⇐", source: "builtin" },
  { label: "\\Leftrightarrow", insert: "\\Leftrightarrow ", detail: "⇔", source: "builtin" },
  { label: "\\iff", insert: "\\iff ", detail: "⟺ 当且仅当", source: "builtin" },
  { label: "\\implies", insert: "\\implies ", detail: "⟹ 推出", source: "builtin" },
  { label: "\\mapsto", insert: "\\mapsto ", detail: "↦ 映射", source: "builtin" },
  { label: "\\langle", insert: "\\langle  \\rangle", cursorOffset: 8, detail: "⟨ ⟩ 内积", source: "builtin" },

  // 常用环境
  {
    label: "\\begin{aligned}",
    insert: "\\begin{aligned}\n  a &= b \\\\\n  c &= d\n\\end{aligned}",
    cursorOffset: 18,
    detail: "多行对齐环境",
    source: "builtin",
  },
  {
    label: "\\begin{cases}",
    insert: "\\begin{cases}\n  x, & x \\ge 0 \\\\\n  -x, & x < 0\n\\end{cases}",
    cursorOffset: 16,
    detail: "分段函数环境",
    source: "builtin",
  },
  {
    label: "\\begin{pmatrix}",
    insert: "\\begin{pmatrix}\n  a & b \\\\\n  c & d\n\\end{pmatrix}",
    cursorOffset: 18,
    detail: "圆括号矩阵",
    source: "builtin",
  },
  {
    label: "\\begin{bmatrix}",
    insert: "\\begin{bmatrix}\n  a & b \\\\\n  c & d\n\\end{bmatrix}",
    cursorOffset: 18,
    detail: "方括号矩阵",
    source: "builtin",
  },
  {
    label: "\\begin{vmatrix}",
    insert: "\\begin{vmatrix}\n  a & b \\\\\n  c & d\n\\end{vmatrix}",
    cursorOffset: 18,
    detail: "行列式",
    source: "builtin",
  },
  {
    label: "\\begin{gather}",
    insert: "\\begin{gather}\n  a = b \\\\\n  c = d\n\\end{gather}",
    cursorOffset: 17,
    detail: "多行居中公式",
    source: "builtin",
  },
];

/** 根据文档 YAML 导言区解析结果生成合并后的自动补全词库（导言区自定义宏优先） */
export function buildLatexCompletions(macros?: LatexMacroMap): LatexCompletionItem[] {
  if (!macros || Object.keys(macros).length === 0) return BUILTIN_COMPLETIONS;

  const preambleItems: LatexCompletionItem[] = [];
  const overridden = new Set<string>();

  for (const [name, expansion] of Object.entries(macros)) {
    if (!name.startsWith("\\")) continue;
    overridden.add(name);
    let insert = name;
    let cursorOffset: number | undefined;
    let detail = "导言区宏";

    if (typeof expansion === "string") {
      const argNums = Array.from(expansion.matchAll(/#([1-9])/g)).map((m) => Number(m[1]));
      const argCount = argNums.length > 0 ? Math.max(...argNums) : 0;
      if (argCount > 0) {
        insert = name + "{}".repeat(argCount);
        cursorOffset = name.length + 1;
      } else {
        insert = `${name} `;
      }
      const preview = expansion.replace(/\s+/g, " ").trim();
      detail = preview.length > 26 ? `${preview.slice(0, 26)}…` : preview || "导言区宏";
    } else {
      insert = `${name}{}`;
      cursorOffset = name.length + 1;
      detail = "宏包函数";
    }

    preambleItems.push({
      label: name,
      insert,
      cursorOffset,
      detail,
      source: "preamble",
    });
  }

  return [
    ...preambleItems,
    ...BUILTIN_COMPLETIONS.filter((item) => !overridden.has(item.label)),
  ];
}

/** 按前缀优先、次选子串匹配筛选补全候选项 */
export function filterLatexCompletions(
  items: LatexCompletionItem[],
  rawQuery: string,
  limit = 10,
): LatexCompletionItem[] {
  const q = rawQuery.toLowerCase();
  if (!q || q === "\\") {
    // 刚输入 `\` 时优先展示导言区宏 + 最常用命令
    return items.slice(0, limit);
  }
  const qNoSlash = q.startsWith("\\") ? q.slice(1) : q;

  const prefixExact: LatexCompletionItem[] = [];
  const prefixCi: LatexCompletionItem[] = [];
  const contains: LatexCompletionItem[] = [];

  for (const item of items) {
    const label = item.label;
    const labelLower = label.toLowerCase();
    if (label.startsWith(rawQuery)) {
      prefixExact.push(item);
    } else if (labelLower.startsWith(q)) {
      prefixCi.push(item);
    } else if (qNoSlash.length > 0 && labelLower.includes(qNoSlash)) {
      contains.push(item);
    }
  }

  return [...prefixExact, ...prefixCi, ...contains].slice(0, limit);
}
