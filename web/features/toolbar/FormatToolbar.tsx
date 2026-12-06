import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bold,
  CheckSquare,
  ChevronDown,
  Code,
  Eraser,
  FileCode,
  Heading,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Languages,
  List,
  ListOrdered,
  Palette,
  Quote,
  Sigma,
  Strikethrough,
  Table2,
  Waves,
} from "lucide-react";
import { HIGHLIGHT_COLORS, TEXT_COLORS } from "@shared/palette";
import {
  clearHighlight,
  clearTextColor,
  runBlockFormat,
  runHighlightColor,
  runInlineFormat,
  runInsertMath,
  runInsertRuby,
  runTextColor,
  runUnderline,
  uploadAndInsertImage,
  type CommandContext,
} from "../../editor/commands";

interface FormatToolbarProps {
  cmdCtx: CommandContext;
  disabled: boolean;
}

type PopoverKind = "heading" | "color" | "hl";

interface PopoverState {
  kind: PopoverKind;
  left: number;
  top: number;
}

function ToolBtn({
  icon: Icon,
  label,
  title,
  active,
  onClick,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  label?: string;
  title: string;
  active?: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      title={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`shrink-0 px-2 py-1.5 sm:px-1.5 sm:py-1 rounded flex items-center gap-0.5 text-xs transition-colors cursor-pointer ${
        active
          ? "text-[var(--accent)] bg-[var(--bg-hover)]"
          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      }`}
    >
      {Icon && <Icon className="w-3.5 h-3.5" />}
      {label && <span className="font-mono text-[10px] leading-none">{label}</span>}
    </button>
  );
}

export default function FormatToolbar({ cmdCtx, disabled }: FormatToolbarProps) {
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!popover) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        barRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setPopover(null);
    };
    const onScrollOrResize = () => setPopover(null);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [popover]);

  const togglePopover = (
    kind: PopoverKind,
    panelWidth: number,
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (popover?.kind === kind) {
      setPopover(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - panelWidth - 8);
    const left = Math.max(8, Math.min(rect.left, maxLeft));
    const top = rect.bottom + 6;
    setPopover({ kind, left, top });
  };

  const onFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void uploadAndInsertImage(cmdCtx, file);
  };

  const sep = <div className="h-3.5 w-px bg-[var(--border)]/50 mx-1 shrink-0" />;

  return (
    <div
      ref={barRef}
      onScroll={() => {
        if (popover) setPopover(null);
      }}
      className={`format-toolbar px-2 sm:px-4 py-1 bg-[var(--bg-secondary)]/55 flex items-center gap-0.5 flex-nowrap overflow-x-auto no-scrollbar md:flex-wrap md:overflow-visible shrink-0 z-10 ${
        disabled ? "pointer-events-none opacity-40" : ""
      }`}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={onFilePick}
      />

      {/* 行内格式 */}
      <ToolBtn icon={Bold} title="加粗 (Ctrl+B)" onClick={() => runInlineFormat(cmdCtx, "bold")} />
      <ToolBtn icon={Italic} title="斜体 (Ctrl+I)" onClick={() => runInlineFormat(cmdCtx, "italic")} />
      <ToolBtn icon={Strikethrough} title="删除线" onClick={() => runInlineFormat(cmdCtx, "strike")} />
      <ToolBtn icon={Code} title="行内代码 (Ctrl+E)" onClick={() => runInlineFormat(cmdCtx, "code")} />

      {sep}

      {/* 块级结构 */}
      <button
        type="button"
        title="标题级别"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => togglePopover("heading", 128, e)}
        className={`shrink-0 px-2 py-1.5 sm:px-1.5 sm:py-1 rounded flex items-center gap-0.5 text-xs transition-colors cursor-pointer ${
          popover?.kind === "heading"
            ? "text-[var(--accent)] bg-[var(--bg-hover)]"
            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        }`}
      >
        <Heading className="w-3.5 h-3.5" />
        <ChevronDown className="w-2.5 h-2.5" />
      </button>

      <ToolBtn icon={List} title="无序列表" onClick={() => runBlockFormat(cmdCtx, "bullet")} />
      <ToolBtn icon={ListOrdered} title="有序列表" onClick={() => runBlockFormat(cmdCtx, "ordered")} />
      <ToolBtn icon={CheckSquare} title="任务列表" onClick={() => runBlockFormat(cmdCtx, "task")} />
      <ToolBtn icon={Quote} title="引用块" onClick={() => runBlockFormat(cmdCtx, "quote")} />

      {sep}

      {/* 富内容 */}
      <ToolBtn icon={FileCode} title="代码块" onClick={() => runBlockFormat(cmdCtx, "codeblock")} />
      <ToolBtn icon={Table2} title="插入表格" onClick={() => runBlockFormat(cmdCtx, "table")} />
      <ToolBtn icon={ImageIcon} title="上传图片" onClick={() => fileRef.current?.click()} />
      <ToolBtn icon={Sigma} label="$" title="行内公式" onClick={() => runInsertMath(cmdCtx, false)} />
      <ToolBtn icon={Sigma} label="$$" title="块级公式" onClick={() => runInsertMath(cmdCtx, true)} />

      {sep}

      {/* Tydora 语义模板（与右键菜单共享 shared/palette.ts） */}
      <ToolBtn icon={Waves} title="波浪下划线" onClick={() => runUnderline(cmdCtx, "wavy")} />

      <ToolBtn
        icon={Palette}
        title="文字颜色"
        active={popover?.kind === "color"}
        onClick={(e) => togglePopover("color", 176, e)}
      />

      <ToolBtn
        icon={Highlighter}
        title="高亮底色"
        active={popover?.kind === "hl"}
        onClick={(e) => togglePopover("hl", 176, e)}
      />

      <ToolBtn icon={Languages} title="日文注音 (Ruby)" onClick={() => runInsertRuby(cmdCtx)} />

      {/* Portal 浮层：避免移动端 overflow-x-auto 裁切弹层，同时自动防越界 */}
      {popover &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ left: popover.left, top: popover.top }}
            className="fixed z-50"
            onMouseDown={(e) => e.preventDefault()}
          >
            {popover.kind === "heading" && (
              <div className="w-32 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)]/60 shadow-xl py-1">
                {[1, 2, 3].map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setPopover(null);
                      runBlockFormat(cmdCtx, "heading", lvl);
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer"
                  >
                    <span className="font-medium">标题 H{lvl}</span>
                    <span className="font-mono text-[10px] text-[var(--text-tertiary)]">
                      {"#".repeat(lvl)}
                    </span>
                  </button>
                ))}
                <div className="my-1 border-t border-[var(--border)]/40" />
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setPopover(null);
                    runBlockFormat(cmdCtx, "paragraph");
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  正文段落
                </button>
              </div>
            )}

            {popover.kind === "color" && (
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)]/60 shadow-xl w-44">
                <div className="text-[11px] text-[var(--text-secondary)] mb-2">文字颜色</div>
                <div className="grid grid-cols-6 gap-1.5">
                  {TEXT_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      title={`${c.label} (${c.id})`}
                      data-color-id={c.id}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setPopover(null);
                        runTextColor(cmdCtx, c.id);
                      }}
                      style={{ backgroundColor: c.color }}
                      className="w-5 h-5 rounded-full hover:scale-110 transition-transform cursor-pointer ring-1 ring-[var(--border)]"
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setPopover(null);
                    clearTextColor(cmdCtx);
                  }}
                  className="mt-2 w-full py-1 rounded text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Eraser className="w-3 h-3" />
                  <span>清除颜色</span>
                </button>
              </div>
            )}

            {popover.kind === "hl" && (
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border)]/60 shadow-xl w-44">
                <div className="text-[11px] text-[var(--text-secondary)] mb-2">高亮底色</div>
                <div className="grid grid-cols-6 gap-1.5">
                  {HIGHLIGHT_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      title={`${c.label} (${c.id})`}
                      data-hilite-id={c.id}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setPopover(null);
                        runHighlightColor(cmdCtx, c.id);
                      }}
                      style={{ backgroundColor: c.color }}
                      className="w-5 h-5 rounded-full hover:scale-110 transition-transform cursor-pointer ring-1 ring-[var(--border)]"
                    />
                  ))}
                </div>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setPopover(null);
                    clearHighlight(cmdCtx);
                  }}
                  className="mt-2 w-full py-1 rounded text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Eraser className="w-3 h-3" />
                  <span>清除高亮</span>
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
