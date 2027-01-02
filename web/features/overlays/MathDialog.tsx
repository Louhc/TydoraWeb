import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import katex from "katex";
import type { LatexMacroMap } from "@shared/latex-preamble";
import { formatLatexMath } from "@shared/latex-format";
import {
  AlertCircle,
  BookOpen,
  Check,
  Copy,
  Grid2x2,
  Sigma,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import LatexCodeEditor, {
  type LatexCodeEditorHandle,
  type LatexErrorRange,
} from "./LatexCodeEditor";
import { useModalDismiss } from "./useModalDismiss";
import { isTouchDevice } from "../../state/viewportLock";

export interface MathDialogState {
  latex: string;
  block: boolean;
  /** 编辑已有公式节点时的 ProseMirror 文档位置；新建公式时为 null */
  pos: number | null;
  /** `$` / `$$` 回车触发时需原位替换的 ProseMirror 文本区间 */
  replace?: { from: number; to: number };
  /** 源码模式下通过快捷键打开已有公式时需原位替换的字符区间 */
  sourceReplace?: { from: number; to: number };
}

interface MathDialogProps {
  latex: string;
  block: boolean;
  lockBlock?: boolean;
  canDelete?: boolean;
  readOnly?: boolean;
  showLineNumbers?: boolean;
  macros?: LatexMacroMap;
  onConfirm: (latex: string, block: boolean) => void;
  onDelete?: () => void;
  onCancel: () => void;
}

interface MathSnippet {
  label: string;
  preview: string;
  insert: string;
  /** 插入后光标相对插入起点的偏移（未指定则落在末尾） */
  cursorOffset?: number;
}

type SnippetCategoryId = "common" | "greek" | "relations" | "env";

const SNIPPET_CATEGORIES: ReadonlyArray<{
  id: SnippetCategoryId;
  label: string;
  items: MathSnippet[];
}> = [
  {
    id: "common",
    label: "常用",
    items: [
      { label: "分数", preview: "a/b", insert: "\\frac{}{}", cursorOffset: 6 },
      { label: "根号", preview: "√x", insert: "\\sqrt{}", cursorOffset: 6 },
      { label: "上标", preview: "x²", insert: "^{}", cursorOffset: 2 },
      { label: "下标", preview: "xᵢ", insert: "_{}", cursorOffset: 2 },
      { label: "求和", preview: "∑", insert: "\\sum_{i=1}^{n} " },
      { label: "积分", preview: "∫", insert: "\\int_{a}^{b} " },
      { label: "极限", preview: "lim", insert: "\\lim_{x \\to \\infty} " },
      { label: "偏导", preview: "∂", insert: "\\partial " },
      { label: "正文", preview: "text", insert: "\\text{}", cursorOffset: 6 },
      { label: "黑板体", preview: "ℝ", insert: "\\mathbb{}", cursorOffset: 8 },
      { label: "括号", preview: "( )", insert: "\\left(  \\right)", cursorOffset: 7 },
    ],
  },
  {
    id: "greek",
    label: "希腊",
    items: [
      { label: "α", preview: "α", insert: "\\alpha " },
      { label: "β", preview: "β", insert: "\\beta " },
      { label: "γ", preview: "γ", insert: "\\gamma " },
      { label: "δ", preview: "δ", insert: "\\delta " },
      { label: "ε", preview: "ε", insert: "\\varepsilon " },
      { label: "θ", preview: "θ", insert: "\\theta " },
      { label: "λ", preview: "λ", insert: "\\lambda " },
      { label: "μ", preview: "μ", insert: "\\mu " },
      { label: "π", preview: "π", insert: "\\pi " },
      { label: "σ", preview: "σ", insert: "\\sigma " },
      { label: "φ", preview: "φ", insert: "\\varphi " },
      { label: "ω", preview: "ω", insert: "\\omega " },
      { label: "Δ", preview: "Δ", insert: "\\Delta " },
      { label: "Σ", preview: "Σ", insert: "\\Sigma " },
      { label: "Ω", preview: "Ω", insert: "\\Omega " },
    ],
  },
  {
    id: "relations",
    label: "关系箭头",
    items: [
      { label: "≤", preview: "≤", insert: "\\le " },
      { label: "≥", preview: "≥", insert: "\\ge " },
      { label: "≠", preview: "≠", insert: "\\neq " },
      { label: "≈", preview: "≈", insert: "\\approx " },
      { label: "≡", preview: "≡", insert: "\\equiv " },
      { label: "±", preview: "±", insert: "\\pm " },
      { label: "·", preview: "·", insert: "\\cdot " },
      { label: "×", preview: "×", insert: "\\times " },
      { label: "∈", preview: "∈", insert: "\\in " },
      { label: "⊆", preview: "⊆", insert: "\\subseteq " },
      { label: "∞", preview: "∞", insert: "\\infty " },
      { label: "→", preview: "→", insert: "\\to " },
      { label: "⇒", preview: "⇒", insert: "\\Rightarrow " },
      { label: "⇔", preview: "⇔", insert: "\\Leftrightarrow " },
      { label: "↦", preview: "↦", insert: "\\mapsto " },
    ],
  },
  {
    id: "env",
    label: "环境",
    items: [
      {
        label: "对齐",
        preview: "align",
        insert: "\\begin{aligned}\n  a &= b \\\\\n  c &= d\n\\end{aligned}",
        cursorOffset: 18,
      },
      {
        label: "分段",
        preview: "cases",
        insert: "\\begin{cases}\n  x, & x \\ge 0 \\\\\n  -x, & x < 0\n\\end{cases}",
        cursorOffset: 16,
      },
      {
        label: "圆矩阵",
        preview: "( )",
        insert: "\\begin{pmatrix}\n  a & b \\\\\n  c & d\n\\end{pmatrix}",
        cursorOffset: 18,
      },
      {
        label: "方矩阵",
        preview: "[ ]",
        insert: "\\begin{bmatrix}\n  a & b \\\\\n  c & d\n\\end{bmatrix}",
        cursorOffset: 18,
      },
      {
        label: "行列式",
        preview: "| |",
        insert: "\\begin{vmatrix}\n  a & b \\\\\n  c & d\n\\end{vmatrix}",
        cursorOffset: 18,
      },
      {
        label: "多行居中",
        preview: "gather",
        insert: "\\begin{gather}\n  a = b \\\\\n  c = d\n\\end{gather}",
        cursorOffset: 17,
      },
    ],
  },
];

type MatrixEnvType = "pmatrix" | "bmatrix" | "vmatrix" | "cases";

function buildMatrixSkeleton(rows: number, cols: number, env: MatrixEnvType): string {
  const bodyLines: string[] = [];
  for (let r = 0; r < rows; r++) {
    const cells: string[] = [];
    if (env === "cases") {
      cells.push(`f_${r + 1}(x),`, `\\text{cond}_${r + 1}`);
    } else {
      for (let c = 0; c < cols; c++) {
        cells.push(`a_{${r + 1}${c + 1}}`);
      }
    }
    const suffix = r < rows - 1 ? " \\\\" : "";
    bodyLines.push(`  ${cells.join(" & ")}${suffix}`);
  }
  return `\\begin{${env}}\n${bodyLines.join("\n")}\n\\end{${env}}`;
}

function parseKatexError(err: unknown): { message: string; range: LatexErrorRange | null } {
  const raw = err instanceof Error ? err.message : String(err);
  const message = raw.replace(/^KaTeX parse error:\s*/i, "");
  const e = err as { position?: unknown; length?: unknown } | null;
  if (e && typeof e.position === "number" && Number.isFinite(e.position) && e.position >= 0) {
    const len = typeof e.length === "number" && e.length > 0 ? e.length : 1;
    return { message, range: { from: e.position, to: e.position + len } };
  }
  return { message, range: null };
}

export default function MathDialog({
  latex: initialLatex,
  block: initialBlock,
  lockBlock = false,
  canDelete = false,
  readOnly = false,
  showLineNumbers = true,
  macros,
  onConfirm,
  onDelete,
  onCancel,
}: MathDialogProps) {
  const [latex, setLatex] = useState(initialLatex);
  const [block, setBlock] = useState(initialBlock);
  const [copied, setCopied] = useState(false);
  const [formattedHint, setFormattedHint] = useState(false);
  const [snippetTab, setSnippetTab] = useState<SnippetCategoryId>("common");
  const [showMatrixBuilder, setShowMatrixBuilder] = useState(false);
  const [matrixRows, setMatrixRows] = useState(2);
  const [matrixCols, setMatrixCols] = useState(2);
  const [matrixEnv, setMatrixEnv] = useState<MatrixEnvType>("pmatrix");
  const [showPreamblePanel, setShowPreamblePanel] = useState(false);

  const editorRef = useRef<LatexCodeEditorHandle>(null);

  const preambleEntries = useMemo(() => {
    if (!macros) return [];
    return Object.entries(macros).map(([name, val]) => ({
      name,
      preview: typeof val === "string" ? val.replace(/\s+/g, " ").trim() : "[内置宏包函数]",
    }));
  }, [macros]);

  const preview = useMemo(() => {
    if (!latex.trim()) {
      return { html: "", error: null as string | null, errorRange: null as LatexErrorRange | null };
    }
    try {
      const html = katex.renderToString(latex, {
        displayMode: block,
        throwOnError: true,
        strict: false,
        trust: false,
        maxExpand: 1000,
        ...(macros ? { macros: { ...macros } } : {}),
      });
      return { html, error: null as string | null, errorRange: null as LatexErrorRange | null };
    } catch (e) {
      const parsed = parseKatexError(e);
      return { html: "", error: parsed.message, errorRange: parsed.range };
    }
  }, [latex, block, macros]);

  const isDirty = !readOnly && (latex !== initialLatex || block !== initialBlock);
  const { backdropProps, nudging, dismissHint } = useModalDismiss({
    dirty: isDirty,
    onClose: onCancel,
  });

  useEffect(() => {
    if (readOnly) return;
    const touchDevice = isTouchDevice();
    const raf = requestAnimationFrame(() => {
      if (touchDevice) {
        editorRef.current?.focusEnd();
      } else {
        editorRef.current?.selectAll();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [readOnly]);

  const handleConfirm = useCallback(() => {
    if (readOnly || !latex.trim()) return;
    onConfirm(latex.trim(), block);
  }, [readOnly, latex, block, onConfirm]);

  const handleFormat = useCallback(() => {
    if (readOnly || !latex.trim()) return;
    const formatted = formatLatexMath(latex, { block });
    if (formatted && formatted !== latex) {
      editorRef.current?.applyFormatted(formatted);
      setFormattedHint(true);
      window.setTimeout(() => setFormattedHint(false), 1400);
    }
  }, [readOnly, latex, block]);

  const handleInsertSnippet = useCallback(
    (snippet: MathSnippet) => {
      if (readOnly) return;
      editorRef.current?.insertSnippet(snippet.insert, snippet.cursorOffset);
    },
    [readOnly],
  );

  const handleInsertMatrix = useCallback(() => {
    if (readOnly) return;
    const skeleton = buildMatrixSkeleton(matrixRows, matrixCols, matrixEnv);
    editorRef.current?.insertSnippet(skeleton, skeleton.indexOf("\n") + 3);
    setShowMatrixBuilder(false);
  }, [readOnly, matrixRows, matrixCols, matrixEnv]);

  const handleInsertMacro = useCallback(
    (name: string) => {
      if (readOnly) return;
      const val = macros?.[name];
      if (typeof val === "string") {
        const argNums = Array.from(val.matchAll(/#([1-9])/g)).map((m) => Number(m[1]));
        const argCount = argNums.length > 0 ? Math.max(...argNums) : 0;
        if (argCount > 0) {
          editorRef.current?.insertSnippet(name + "{}".repeat(argCount), name.length + 1);
          return;
        }
      }
      editorRef.current?.insertSnippet(`${name} `);
    },
    [readOnly, macros],
  );

  const handleCopyLatex = useCallback(async () => {
    if (!latex.trim()) return;
    try {
      await navigator.clipboard.writeText(latex.trim());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* 剪贴板权限受限时静默忽略 */
    }
  }, [latex]);

  const activeCategory =
    SNIPPET_CATEGORIES.find((c) => c.id === snippetTab) ?? SNIPPET_CATEGORIES[0];

  const titleText = readOnly ? "查看公式" : canDelete ? "编辑 LaTeX 公式" : "插入 LaTeX 公式";

  return createPortal(
    <div
      className="math-dialog-overlay fixed inset-0 z-[10000] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      {...backdropProps}
      role="dialog"
      aria-modal="true"
      aria-label={titleText}
    >
      <div
        className={`math-dialog w-full max-w-[600px] max-h-[90dvh] flex flex-col rounded-2xl bg-[var(--bg-surface)] border border-t-border/75 shadow-2xl overflow-hidden ${nudging ? "modal-nudge" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏：标题 + 行内/块级切换 + 关闭 */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-t-border/50 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-t-accent/12 text-[var(--accent)] flex items-center justify-center shrink-0">
              <Sigma className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-semibold text-[var(--text-primary)] truncate">
              {titleText}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {lockBlock || readOnly ? (
              <span className="px-2 py-0.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/60 text-[11px] font-mono text-[var(--text-secondary)]">
                {block ? "块级 $$" : "行内 $"}
              </span>
            ) : (
              <div
                className="flex items-center p-0.5 rounded-lg bg-[var(--bg-primary)] border border-t-border/50"
                role="group"
                aria-label="公式形态"
              >
                <button
                  type="button"
                  onClick={() => setBlock(false)}
                  className={`px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                    !block
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-sm"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  行内 <span className="font-mono opacity-75">$</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBlock(true)}
                  className={`px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                    block
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium shadow-sm"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  块级 <span className="font-mono opacity-75">$$</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onCancel}
              aria-label="关闭"
              className="p-1.5 rounded-lg text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 主体区域 */}
        <div className="p-4 sm:p-5 space-y-3 overflow-y-auto min-h-0">
          {/* 实时 KaTeX 渲染预览 */}
          <div className="relative rounded-xl border border-t-border/60 bg-[var(--bg-primary)] overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-t-border/35 bg-t-panel/45">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[10px] font-medium tracking-wide uppercase text-[var(--text-tertiary)]">
                  实时预览
                </span>
                {preambleEntries.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowPreamblePanel((v) => !v)}
                    title="查看当前文档 YAML 导言区可用宏"
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border transition-colors cursor-pointer ${
                      showPreamblePanel
                        ? "bg-t-accent/15 border-t-accent/45 text-[var(--accent)]"
                        : "bg-[var(--bg-secondary)] border-t-border/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <BookOpen className="w-3 h-3" />
                    <span>导言区 · {preambleEntries.length} 宏</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {!readOnly && (
                  <button
                    type="button"
                    onClick={handleFormat}
                    disabled={!latex.trim()}
                    title="格式化 LaTeX（Shift+Alt+F）"
                    data-math-format-btn="1"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
                  >
                    {formattedHint ? (
                      <>
                        <Check className="w-3 h-3 text-[var(--status-published)]" />
                        <span className="text-[var(--status-published)]">已格式化</span>
                      </>
                    ) : (
                      <>
                        <Wand2 className="w-3 h-3" />
                        <span>格式化</span>
                      </>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyLatex()}
                  disabled={!latex.trim()}
                  title="复制 LaTeX 源码"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3 h-3 text-[var(--status-published)]" />
                      <span className="text-[var(--status-published)]">已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>复制</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {showPreamblePanel && preambleEntries.length > 0 && (
              <div className="px-3 py-2 border-b border-t-border/35 bg-[var(--bg-secondary)]/70 max-h-[110px] overflow-y-auto">
                <div className="flex flex-wrap gap-1.5">
                  {preambleEntries.map((entry) => (
                    <button
                      key={entry.name}
                      type="button"
                      disabled={readOnly}
                      title={`${entry.name} → ${entry.preview}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleInsertMacro(entry.name)}
                      className="px-2 py-0.5 rounded-md border border-t-border/60 bg-[var(--bg-primary)] hover:border-t-accent/60 text-[11px] font-mono inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:cursor-default"
                    >
                      <span className="text-[var(--accent)] font-medium">{entry.name}</span>
                      <span className="text-[10px] text-[var(--text-tertiary)] max-w-[140px] truncate">
                        {entry.preview}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div
              className={`math-dialog-preview min-h-[76px] max-h-[210px] overflow-auto px-4 flex items-center justify-center ${
                block ? "py-5" : "py-4"
              }`}
            >
              {preview.error ? (
                <div className="math-dialog-preview-error w-full rounded-lg bg-t-danger/10 border border-t-danger/30 px-3 py-2 flex items-start gap-2 text-xs text-[var(--danger)]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="break-words font-mono leading-relaxed">{preview.error}</span>
                </div>
              ) : preview.html ? (
                <div
                  className="math-dialog-preview-render w-full text-center text-[var(--text-primary)] text-[15px] overflow-x-auto"
                  dangerouslySetInnerHTML={{ __html: preview.html }}
                />
              ) : (
                <span className="text-xs text-[var(--text-tertiary)] select-none">
                  输入 LaTeX 公式后实时预览效果
                </span>
              )}
            </div>
          </div>

          {/* 快捷模板符号区（轻量分类 + 矩阵骨架生成器） */}
          {!readOnly && (
            <div className="space-y-2" data-math-snippets="1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1" role="tablist" aria-label="符号分类">
                  {SNIPPET_CATEGORIES.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      role="tab"
                      aria-selected={snippetTab === cat.id}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setSnippetTab(cat.id);
                        setShowMatrixBuilder(false);
                      }}
                      className={`px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                        snippetTab === cat.id && !showMatrixBuilder
                          ? "bg-t-accent/14 text-[var(--accent)] font-medium"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setShowMatrixBuilder((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
                    showMatrixBuilder
                      ? "bg-t-accent/14 border-t-accent/45 text-[var(--accent)] font-medium"
                      : "border-t-border/60 bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-t-accent/50"
                  }`}
                >
                  <Grid2x2 className="w-3 h-3" />
                  <span>矩阵生成</span>
                </button>
              </div>

              {showMatrixBuilder ? (
                <div className="rounded-xl border border-t-border/60 bg-[var(--bg-secondary)]/65 p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                      <span>样式</span>
                      <select
                        value={matrixEnv}
                        onChange={(e) => setMatrixEnv(e.target.value as MatrixEnvType)}
                        className="px-1.5 py-0.5 rounded-md border border-t-border/70 bg-[var(--bg-primary)] text-[11px] text-[var(--text-primary)] outline-none"
                      >
                        <option value="pmatrix">pmatrix ( )</option>
                        <option value="bmatrix">bmatrix [ ]</option>
                        <option value="vmatrix">vmatrix | |</option>
                        <option value="cases">cases 分段</option>
                      </select>
                    </label>
                    <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                      <span>行</span>
                      <select
                        value={matrixRows}
                        onChange={(e) => setMatrixRows(Number(e.target.value))}
                        className="px-1.5 py-0.5 rounded-md border border-t-border/70 bg-[var(--bg-primary)] text-[11px] text-[var(--text-primary)] outline-none"
                      >
                        {[2, 3, 4, 5].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </label>
                    {matrixEnv !== "cases" && (
                      <label className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
                        <span>列</span>
                        <select
                          value={matrixCols}
                          onChange={(e) => setMatrixCols(Number(e.target.value))}
                          className="px-1.5 py-0.5 rounded-md border border-t-border/70 bg-[var(--bg-primary)] text-[11px] text-[var(--text-primary)] outline-none"
                        >
                          {[2, 3, 4, 5].map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={handleInsertMatrix}
                    className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-[var(--accent)] text-[var(--bg-secondary)] hover:opacity-90 transition-opacity cursor-pointer"
                  >
                    插入骨架
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeCategory.items.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      title={`${s.label}：${s.insert.replace(/\n/g, " ")}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleInsertSnippet(s)}
                      className="px-2 py-1 rounded-md border border-t-border/60 bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] hover:border-t-accent/60 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      <span className="font-mono text-[var(--accent)]">{s.preview}</span>
                      {s.label !== s.preview && <span>{s.label}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* LaTeX 源码输入区（CodeMirror 6：高亮、括号配对、\ 自动补全、报错定位） */}
          <div className="space-y-1">
            <LatexCodeEditor
              ref={editorRef}
              value={latex}
              onChange={setLatex}
              readOnly={readOnly}
              showLineNumbers={showLineNumbers}
              macros={macros}
              errorRange={preview.errorRange}
              onConfirm={handleConfirm}
              onFormat={handleFormat}
              placeholder={
                block
                  ? "例如：E = mc^2 或输入 \\ 触发命令补全"
                  : "例如：x^2 + y^2 = z^2（输入 \\ 触发补全）"
              }
            />
          </div>
        </div>

        {/* 底部操作栏 */}
        <div className="px-4 sm:px-5 py-3 border-t border-t-border/50 bg-t-panel/35 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {canDelete && !readOnly && onDelete && (
              <button
                type="button"
                onClick={onDelete}
                className="px-2.5 py-1.5 rounded-lg text-xs text-[var(--danger)] hover:bg-t-danger/10 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除</span>
              </button>
            )}
            {!readOnly && (
              <span
                className={`hidden sm:inline text-[11px] truncate ${
                  dismissHint ? "text-amber-500 font-medium" : "text-[var(--text-tertiary)]"
                }`}
              >
                {dismissHint ?? "Ctrl+Enter 确认 · Shift+Alt+F 格式化 · Esc 取消"}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onCancel}
              className="px-3.5 py-1.5 min-h-[34px] rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              {readOnly ? "关闭" : "取消"}
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={handleConfirm}
                disabled={!latex.trim()}
                className="px-4 py-1.5 min-h-[34px] rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--bg-secondary)] hover:opacity-90 disabled:opacity-40 disabled:pointer-events-none transition-opacity cursor-pointer"
              >
                确认
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
