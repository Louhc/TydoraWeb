import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Check, Copy, Sigma, Trash2, X } from "lucide-react";
import { parseLatexPreamble } from "@shared/latex-preamble";
import LatexCodeEditor, { type LatexCodeEditorHandle } from "../overlays/LatexCodeEditor";
import { useModalDismiss } from "../overlays/useModalDismiss";

interface PreambleSnippet {
  label: string;
  title: string;
  insert: string;
  cursorOffset?: number;
}

const PREAMBLE_SNIPPET_GROUPS: ReadonlyArray<{
  id: string;
  label: string;
  items: PreambleSnippet[];
}> = [
  {
    id: "macros",
    label: "宏定义",
    items: [
      {
        label: "\\newcommand",
        title: "定义无参数命令",
        insert: "\\newcommand{\\cmd}{}\n",
        cursorOffset: 13,
      },
      {
        label: "带参宏 [1]",
        title: "定义带 1 个参数的命令",
        insert: "\\newcommand{\\cmd}[1]{#1}\n",
        cursorOffset: 13,
      },
      {
        label: "\\DeclareMathOperator",
        title: "定义数学算子",
        insert: "\\DeclareMathOperator{\\op}{op}\n",
        cursorOffset: 22,
      },
      {
        label: "\\renewcommand",
        title: "重定义已有命令",
        insert: "\\renewcommand{\\cmd}{}\n",
        cursorOffset: 15,
      },
    ],
  },
  {
    id: "packages",
    label: "兼容包",
    items: [
      { label: "amsmath", title: "引入 amsmath 兼容包", insert: "\\usepackage{amsmath}\n" },
      { label: "amssymb", title: "引入 amssymb 兼容包", insert: "\\usepackage{amssymb}\n" },
      { label: "bm", title: "引入 bm 粗体数学符号兼容包", insert: "\\usepackage{bm}\n" },
      { label: "mathtools", title: "引入 mathtools 兼容包", insert: "\\usepackage{mathtools}\n" },
    ],
  },
  {
    id: "templates",
    label: "常用模板",
    items: [
      {
        label: "ℝ / ℤ / ℕ",
        title: "插入常见数域黑板体宏",
        insert:
          "\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\Z}{\\mathbb{Z}}\n\\newcommand{\\N}{\\mathbb{N}}\n",
      },
      {
        label: "向量 \\vect",
        title: "粗体向量宏",
        insert: "\\newcommand{\\vect}[1]{\\boldsymbol{#1}}\n",
      },
      {
        label: "内积 \\inner",
        title: "双参数内积宏",
        insert: "\\newcommand{\\inner}[2]{\\langle #1, #2 \\rangle}\n",
      },
      {
        label: "可忽略 \\negl",
        title: "密码学常用算子 negl",
        insert: "\\DeclareMathOperator{\\negl}{negl}\n",
      },
    ],
  },
];

interface LatexPreambleDialogProps {
  open: boolean;
  value: string;
  disabled?: boolean;
  onSave: (nextValue: string) => void;
  onClose: () => void;
}

export default function LatexPreambleDialog({
  open,
  value,
  disabled = false,
  onSave,
  onClose,
}: LatexPreambleDialogProps) {
  const [draft, setDraft] = useState(value);
  const [activeGroup, setActiveGroup] = useState<string>(PREAMBLE_SNIPPET_GROUPS[0].id);
  const [copied, setCopied] = useState(false);
  const editorRef = useRef<LatexCodeEditorHandle>(null);

  useEffect(() => {
    if (open) {
      setDraft(value);
      setCopied(false);
    }
  }, [open, value]);

  const handleConfirm = useCallback(() => {
    if (disabled) {
      onClose();
      return;
    }
    onSave(draft);
    onClose();
  }, [disabled, draft, onClose, onSave]);

  const dismiss = useModalDismiss({
    open,
    dirty: !disabled && draft !== value,
    onClose,
  });

  const parsedPreamble = useMemo(() => parseLatexPreamble(draft), [draft]);

  const handleInsertSnippet = (snippet: PreambleSnippet) => {
    if (disabled) return;
    if (editorRef.current) {
      editorRef.current.insertSnippet(snippet.insert, snippet.cursorOffset);
      return;
    }
    setDraft((prev) => (prev && !prev.endsWith("\n") ? `${prev}\n${snippet.insert}` : `${prev}${snippet.insert}`));
  };

  const handleCopy = async () => {
    if (!draft.trim()) return;
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* 剪贴板不可用时静默忽略 */
    }
  };

  if (!open || typeof document === "undefined") return null;

  const currentGroup = PREAMBLE_SNIPPET_GROUPS.find((g) => g.id === activeGroup) ?? PREAMBLE_SNIPPET_GROUPS[0];
  const statusParts: string[] = [];
  if (parsedPreamble.macroCount > 0) statusParts.push(`已加载 ${parsedPreamble.macroCount} 个自定义宏`);
  if (parsedPreamble.enabledPackages.length > 0) {
    statusParts.push(`兼容包：${parsedPreamble.enabledPackages.join(", ")}`);
  }

  return createPortal(
    <div
      className="fm-latex-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="编辑 LaTeX 导言区"
      data-latex-preamble-dialog="1"
      {...dismiss.backdropProps}
    >
      <div
        className={`fm-latex-modal ${dismiss.nudging ? "modal-nudge" : ""}`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="fm-latex-modal-header">
          <div className="fm-latex-modal-title">
            <Sigma size={16} aria-hidden="true" />
            <h2>LaTeX 导言区</h2>
            {disabled && <span className="fm-latex-readonly-badge">只读</span>}
          </div>
          <button
            type="button"
            className="fm-latex-modal-close"
            aria-label="关闭 LaTeX 导言区弹窗"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        {/* 导言区工具栏 */}
        <div className="fm-latex-toolbar" data-latex-preamble-toolbar="1">
          <div className="fm-latex-toolbar-tabs" role="tablist" aria-label="快捷片段分类">
            {PREAMBLE_SNIPPET_GROUPS.map((group) => (
              <button
                key={group.id}
                type="button"
                role="tab"
                aria-selected={group.id === currentGroup.id}
                className={`fm-latex-toolbar-tab ${group.id === currentGroup.id ? "is-active" : ""}`}
                onClick={() => setActiveGroup(group.id)}
              >
                {group.label}
              </button>
            ))}
          </div>
          <div className="fm-latex-toolbar-actions">
            <button
              type="button"
              className="fm-latex-toolbar-icon-btn"
              disabled={!draft.trim()}
              title="复制导言区源码"
              onClick={() => void handleCopy()}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
            {!disabled && (
              <button
                type="button"
                className="fm-latex-toolbar-icon-btn is-danger"
                disabled={!draft.trim()}
                title="清空导言区"
                onClick={() => setDraft("")}
              >
                <Trash2 size={13} />
                <span>清空</span>
              </button>
            )}
          </div>
        </div>

        <div className="fm-latex-snippet-row" aria-label="插入快捷模板">
          {currentGroup.items.map((snippet) => (
            <button
              key={snippet.label}
              type="button"
              className="fm-latex-snippet-btn"
              disabled={disabled}
              title={snippet.title}
              onClick={() => handleInsertSnippet(snippet)}
            >
              {snippet.label}
            </button>
          ))}
        </div>

        <div className="fm-latex-modal-editor" data-latex-preamble="1">
          <LatexCodeEditor
            ref={editorRef}
            value={draft}
            onChange={setDraft}
            readOnly={disabled}
            showLineNumbers
            macros={parsedPreamble.macros}
            placeholder={"\\usepackage{bm}\n\\DeclareMathOperator{\\negl}{negl}\n\\newcommand{\\Rq}{\\mathcal{R}_q}"}
            onConfirm={handleConfirm}
          />
        </div>

        <div className="fm-latex-modal-status">
          <span className="fm-latex-status">
            {statusParts.length > 0
              ? statusParts.join(" · ")
              : "支持 \\newcommand / \\DeclareMathOperator / 常见数学包，保存后全篇公式即时生效"}
          </span>
          {parsedPreamble.unsupportedPackages.length > 0 && (
            <div className="fm-latex-warning" role="status" data-latex-unsupported="1">
              <AlertTriangle aria-hidden="true" />
              <span>
                KaTeX 不支持宏包：{parsedPreamble.unsupportedPackages.join(", ")}（仅支持自定义宏与常见数学包）
              </span>
            </div>
          )}
          {parsedPreamble.warnings.length > 0 && (
            <div className="fm-latex-warning" role="status">
              <AlertTriangle aria-hidden="true" />
              <span>{parsedPreamble.warnings[0]}</span>
            </div>
          )}
        </div>

        <footer className="fm-latex-modal-footer">
          <span className="fm-latex-shortcut-hint">
            {dismiss.dismissHint ?? "Ctrl / ⌘ + Enter 保存"}
          </span>
          <div className="fm-latex-modal-buttons">
            <button type="button" className="fm-latex-btn-secondary" onClick={onClose}>
              {disabled ? "关闭" : "取消"}
            </button>
            {!disabled && (
              <button
                type="button"
                className="fm-latex-btn-primary"
                data-latex-preamble-save="1"
                onClick={handleConfirm}
              >
                保存生效
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
