import React, { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { TEMPLATE_PLACEHOLDERS } from "../../state/useTemplates";

interface TemplateEditorFormProps {
  heading: string;
  initialLabel?: string;
  initialDesc?: string;
  initialMd?: string;
  submitText?: string;
  onSubmit: (values: { label: string; desc: string; md: string }) => Promise<void> | void;
  onCancel: () => void;
}

/**
 * 复用的自定义文章模板编辑表单（供设置页与新建文章页内联新建共用）：
 * 支持一键插入 `{{title}}`、`{{date}}`、`{{datetime}}`、`{{slug}}`、`{{dir}}` 占位符。
 */
export default function TemplateEditorForm({
  heading,
  initialLabel = "",
  initialDesc = "",
  initialMd = "",
  submitText = "保存模板",
  onSubmit,
  onCancel,
}: TemplateEditorFormProps) {
  const [label, setLabel] = useState(initialLabel);
  const [desc, setDesc] = useState(initialDesc);
  const [md, setMd] = useState(initialMd);
  const [saving, setSaving] = useState(false);

  const labelRef = useRef<HTMLInputElement>(null);
  const mdRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    labelRef.current?.focus();
  }, []);

  const insertPlaceholder = (token: string) => {
    const el = mdRef.current;
    const start = el ? el.selectionStart : md.length;
    const end = el ? el.selectionEnd : md.length;
    const next = md.slice(0, start) + token + md.slice(end);
    setMd(next);
    requestAnimationFrame(() => {
      if (!mdRef.current) return;
      mdRef.current.focus();
      const pos = start + token.length;
      mdRef.current.setSelectionRange(pos, pos);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || saving) return;
    setSaving(true);
    try {
      await onSubmit({ label: label.trim(), desc: desc.trim(), md });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      data-template-editor="1"
      className="rounded-xl bg-t-bg/70 border border-t-border/60 p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[var(--text-primary)]">{heading}</span>
        <button
          type="button"
          onClick={onCancel}
          aria-label="取消编辑模板"
          className="p-1 rounded-md text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <label className="block text-[11px] text-[var(--text-secondary)]">模板名称 *</label>
          <input
            ref={labelRef}
            type="text"
            data-tpl-label="1"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={60}
            placeholder="例如：密码学读书笔记"
            className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)]"
          />
        </div>
        <div className="space-y-1">
          <label className="block text-[11px] text-[var(--text-secondary)]">简短说明（可选）</label>
          <input
            type="text"
            data-tpl-desc="1"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            maxLength={120}
            placeholder="例如：含定义、定理与证明框架"
            className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)]"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <label className="text-[11px] text-[var(--text-secondary)]">初始 Markdown 内容</label>
          <div className="flex flex-wrap items-center gap-1">
            {TEMPLATE_PLACEHOLDERS.map((p) => (
              <button
                key={p.token}
                type="button"
                data-tpl-placeholder={p.token}
                title={`插入 ${p.desc}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertPlaceholder(p.token)}
                className="px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-t-border/55 hover:border-t-accent/60 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer inline-flex items-center gap-1"
              >
                <span className="font-mono text-[var(--accent)]">{p.token}</span>
                <span className="text-[10px] text-[var(--text-tertiary)]">{p.desc.split(" ")[0]}</span>
              </button>
            ))}
          </div>
        </div>
        <textarea
          ref={mdRef}
          data-tpl-md="1"
          value={md}
          onChange={(e) => setMd(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSubmit(e);
            }
          }}
          rows={6}
          spellCheck={false}
          placeholder={"# {{title}}\n\n> 日期：{{date}}\n\n## 要点\n\n"}
          className="w-full px-3 py-2 rounded-lg bg-[var(--bg-secondary)] border border-t-border/60 text-xs font-mono leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] resize-y"
        />
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-[10.5px] text-[var(--text-tertiary)]">
          支持点击上方变量芯片自动填入标题、日期与目录
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            data-tpl-submit="1"
            disabled={!label.trim() || saving}
            className="px-3.5 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold inline-flex items-center gap-1 hover:opacity-90 cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{saving ? "保存中..." : submitText}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
