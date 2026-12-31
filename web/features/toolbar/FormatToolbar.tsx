import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import {
  Bold,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code,
  Eraser,
  FileCode,
  Heading,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Palette,
  Presentation,
  Quote,
  Sigma,
  SquareSigma,
  Strikethrough,
  Table2,
  Waves,
} from "lucide-react";
import { HIGHLIGHT_COLORS, TEXT_COLORS, UNDERLINE_STYLES } from "@shared/palette";
import {
  clearHighlight,
  clearTextColor,
  clearUnderline,
  runBlockFormat,
  runHighlightColor,
  runInlineFormat,
  runInsertLink,
  runInsertMath,
  runInsertRuby,
  runTextColor,
  runUnderline,
  selectionHasMark,
  uploadAndInsertImage,
  type CommandContext,
} from "../../editor/commands";

interface FormatToolbarProps {
  cmdCtx: CommandContext;
  editor?: Editor | null;
  activeSlug?: string;
  disabled: boolean;
  slides?: boolean;
  onInsertSlide?: () => void;
}

const SCROLLABLE_OVERFLOW_RE = /(?:auto|scroll|overlay)/;

/**
 * 收集与工具栏浮层定位相关的滚动容器（避免对整个 document 添加多余重复监听）：
 * - 工具栏本身与所有可滚动祖先容器（页面/布局滚动）；
 * - 所在工作区主列 `<main>`（通过单一捕获监听覆盖编辑器内部滚动容器，如 TipTap / CodeMirror `.cm-scroller`）。
 */
export function collectToolbarScrollTargets(barEl: HTMLElement | null): {
  ancestorTargets: HTMLElement[];
  workspaceScope: HTMLElement | null;
} {
  const ancestorTargets: HTMLElement[] = [];
  if (!barEl) {
    return { ancestorTargets, workspaceScope: null };
  }

  const seen = new Set<HTMLElement>();
  let cur: HTMLElement | null = barEl.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (!seen.has(cur)) {
      const style = typeof window !== "undefined" ? window.getComputedStyle(cur) : null;
      const overflow = style ? `${style.overflow} ${style.overflowX} ${style.overflowY}` : "";
      if (SCROLLABLE_OVERFLOW_RE.test(overflow)) {
        seen.add(cur);
        ancestorTargets.push(cur);
      }
    }
    cur = cur.parentElement;
  }

  const workspaceScope = (barEl.closest("main") as HTMLElement | null) ?? barEl.parentElement;
  return { ancestorTargets, workspaceScope };
}

type PopoverKind = "heading" | "underline" | "color" | "hl";

interface PopoverState {
  kind: PopoverKind;
  left: number;
  top: number;
  triggerTop: number;
}

interface TooltipState {
  text: string;
  shortcut?: string;
  left: number;
  top: number;
}

interface ActiveFormats {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  link: boolean;
  headingLevel: number | null;
  bullet: boolean;
  ordered: boolean;
  task: boolean;
  quote: boolean;
  codeblock: boolean;
  underline: boolean;
  textColor: boolean;
  highlight: boolean;
}

const EMPTY_ACTIVE: ActiveFormats = {
  bold: false,
  italic: false,
  strike: false,
  code: false,
  link: false,
  headingLevel: null,
  bullet: false,
  ordered: false,
  task: false,
  quote: false,
  codeblock: false,
  underline: false,
  textColor: false,
  highlight: false,
};

function readActiveFormats(ed: Editor | null): ActiveFormats {
  if (!ed || ed.isDestroyed) return EMPTY_ACTIVE;
  let headingLevel: number | null = null;
  for (const lvl of [1, 2, 3, 4, 5, 6]) {
    if (ed.isActive("heading", { level: lvl })) {
      headingLevel = lvl;
      break;
    }
  }
  return {
    bold: selectionHasMark(ed, "bold"),
    italic: selectionHasMark(ed, "italic"),
    strike: selectionHasMark(ed, "strike"),
    code: ed.isActive("code"),
    link: ed.isActive("link"),
    headingLevel,
    bullet: ed.isActive("bulletList"),
    ordered: ed.isActive("orderedList"),
    task: ed.isActive("taskList"),
    quote: ed.isActive("blockquote"),
    codeblock: ed.isActive("codeBlock"),
    underline: selectionHasMark(ed, "underline"),
    textColor: selectionHasMark(ed, "textColor"),
    highlight: selectionHasMark(ed, "highlight"),
  };
}

function isSameActiveFormats(a: ActiveFormats, b: ActiveFormats): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.link === b.link &&
    a.headingLevel === b.headingLevel &&
    a.bullet === b.bullet &&
    a.ordered === b.ordered &&
    a.task === b.task &&
    a.quote === b.quote &&
    a.codeblock === b.codeblock &&
    a.underline === b.underline &&
    a.textColor === b.textColor &&
    a.highlight === b.highlight
  );
}

/** 自定义注音（Ruby）线性图标（Lucide 24×24 规格）：上方注音短横 + 下方「文」 */
function RubyIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M5 4h3.5" />
      <path d="M10.75 4h2.5" />
      <path d="M15.5 4h3.5" />
      <path d="M12 7.5v2.5" />
      <path d="M5.5 10h13" />
      <path d="M16 10c-1 4.5-4 8-10 10.5" />
      <path d="M8.5 12.5c2 3.5 5 6.2 9.5 8" />
    </svg>
  );
}

function ToolBtn({
  icon: Icon,
  label,
  tip,
  shortcut,
  active,
  hasDropdown,
  expanded,
  className = "",
  onClick,
  onHoverTip,
  disabled,
}: {
  disabled: boolean;
  icon?: React.ComponentType<{ className?: string }>;
  label?: string;
  tip: string;
  shortcut?: string;
  active?: boolean;
  hasDropdown?: boolean;
  expanded?: boolean;
  className?: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onHoverTip: (tip: TooltipState | null) => void;
}) {
  const showTip = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    onHoverTip({
      text: tip,
      shortcut,
      left: rect.left + rect.width / 2,
      top: rect.bottom + 6,
    });
  };

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={shortcut ? `${tip} (${shortcut})` : tip}
      aria-pressed={active}
      aria-haspopup={hasDropdown ? "dialog" : undefined}
      aria-expanded={hasDropdown ? Boolean(expanded) : undefined}
      onMouseEnter={(e) => showTip(e.currentTarget)}
      onMouseLeave={() => onHoverTip(null)}
      onFocus={(e) => showTip(e.currentTarget)}
      onBlur={() => onHoverTip(null)}
      onClick={(e) => {
        onHoverTip(null);
        onClick(e);
      }}
      className={`format-tool-button shrink-0 min-h-[40px] min-w-[40px] sm:min-h-[32px] sm:min-w-[32px] px-2 py-1.5 sm:px-1.5 sm:py-1 rounded-md flex items-center justify-center gap-0.5 text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        active
          ? "text-[var(--accent)] bg-t-accent/15 ring-1 ring-t-accent/45"
          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      } ${className}`}
    >
      {Icon && <Icon className="w-3.5 h-3.5" aria-hidden="true" />}
      {label && <span className="font-mono text-[10.5px] leading-none font-medium">{label}</span>}
      {hasDropdown && <ChevronDown className="w-2.5 h-2.5 opacity-75" aria-hidden="true" />}
    </button>
  );
}

export default function FormatToolbar({
  cmdCtx,
  editor = null,
  activeSlug = "",
  disabled,
  slides = false,
  onInsertSlide,
}: FormatToolbarProps) {
  const [popover, setPopover] = useState<PopoverState | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [active, setActive] = useState<ActiveFormats>(EMPTY_ACTIVE);
  const barRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const popoverOpen = popover !== null;

  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const frame = bar?.parentElement;
    if (!bar || !frame) return;

    const update = () => {
      // 按包含箭头的整行宽度判定是否溢出，避免箭头本身导致无法收起。
      const overflow = bar.scrollWidth > frame.clientWidth + 1;
      setCanScrollLeft(overflow && bar.scrollLeft > 1);
      setCanScrollRight(overflow && bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 1);
    };
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    observer.observe(bar);
    for (const button of bar.querySelectorAll("button")) observer.observe(button);
    bar.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      bar.removeEventListener("scroll", update);
    };
  }, [slides, cmdCtx.mode]);

  // 保留触控板原生横滚和浏览器缩放，普通鼠标滚轮用于浏览溢出的工具。
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY || bar.scrollWidth <= bar.clientWidth) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? bar.clientWidth : 1;
      event.preventDefault();
      bar.scrollLeft += event.deltaY * unit;
    };
    bar.addEventListener("wheel", onWheel, { passive: false });
    return () => bar.removeEventListener("wheel", onWheel);
  }, []);

  // 在原按钮上捕获鼠标，短按保持点击语义，横向拖动后拦截松手产生的 click。
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    let drag: { id: number; x: number; left: number } | null = null;
    let dragged = false;
    const start = (event: PointerEvent) => {
      dragged = false;
      if (event.pointerType !== "mouse" || event.button !== 0 || bar.scrollWidth <= bar.clientWidth) return;
      const target = event.target instanceof Element ? event.target.closest("button") : null;
      (target ?? bar).setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX, left: bar.scrollLeft };
    };
    const move = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      if (!dragged) {
        if (Math.abs(dx) < 5) return;
        dragged = true;
        bar.dataset.dragging = "true";
        setTooltip(null);
        setPopover(null);
      }
      bar.scrollLeft = drag.left - dx;
    };
    const end = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      delete bar.dataset.dragging;
    };
    const preventDragClick = (event: MouseEvent) => {
      if (!dragged || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
      dragged = false;
    };
    bar.addEventListener("pointerdown", start);
    bar.addEventListener("pointermove", move);
    bar.addEventListener("lostpointercapture", end);
    bar.addEventListener("click", preventDragClick, true);
    return () => {
      bar.removeEventListener("pointerdown", start);
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("lostpointercapture", end);
      bar.removeEventListener("click", preventDragClick, true);
    };
  }, []);

  // 切换文章、切换编辑模式或进入只读态时，立即关闭工具栏浮层与提示，防止跨文档残留
  useEffect(() => {
    setPopover(null);
    setTooltip(null);
  }, [activeSlug, cmdCtx.mode, disabled]);

  // 实时追踪 TipTap 光标/选区格式激活态（即时渲染模式下高亮对应按钮，随实例重建可靠重绑）
  useEffect(() => {
    if (cmdCtx.mode !== "wysiwym") {
      setActive(EMPTY_ACTIVE);
      return;
    }
    const ed = editor ?? cmdCtx.getEditor();
    if (!ed || ed.isDestroyed) {
      setActive(EMPTY_ACTIVE);
      return;
    }

    const sync = () => {
      const next = readActiveFormats(ed);
      setActive((prev) => (isSameActiveFormats(prev, next) ? prev : next));
    };
    sync();
    ed.on("selectionUpdate", sync);
    ed.on("transaction", sync);
    ed.on("focus", sync);

    return () => {
      if (!ed.isDestroyed) {
        ed.off("selectionUpdate", sync);
        ed.off("transaction", sync);
        ed.off("focus", sync);
      }
    };
  }, [cmdCtx, activeSlug, editor]);

  useEffect(() => {
    if (!popoverOpen) return;

    const closeOverlays = () => {
      setPopover(null);
      setTooltip(null);
    };

    const onDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && (popoverRef.current?.contains(target) || (target instanceof Element && target.closest(".format-tool-button[aria-haspopup]")))) {
        return;
      }
      closeOverlays();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeOverlays();
      }
    };

    const onRelevantScroll = (e: Event) => {
      const target = e.target;
      // 允许浮层内部自身滚动（若有），其余页面/祖先/编辑器内部滚动立即关闭浮层防止错位漂移
      if (
        popoverRef.current &&
        typeof Node !== "undefined" &&
        target instanceof Node &&
        popoverRef.current.contains(target)
      ) {
        return;
      }
      closeOverlays();
    };

    const { ancestorTargets, workspaceScope } = collectToolbarScrollTargets(barRef.current);

    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", closeOverlays, { passive: true });
    window.addEventListener("scroll", onRelevantScroll, { passive: true });
    for (const anc of ancestorTargets) {
      anc.addEventListener("scroll", onRelevantScroll, { passive: true });
    }
    // 单一捕获监听覆盖工作区 <main> 内部任意编辑器滚动容器（TipTap / CodeMirror .cm-scroller）
    workspaceScope?.addEventListener("scroll", onRelevantScroll, { capture: true, passive: true });
    const vv = window.visualViewport;
    vv?.addEventListener("resize", closeOverlays);
    vv?.addEventListener("scroll", closeOverlays);

    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", closeOverlays);
      window.removeEventListener("scroll", onRelevantScroll);
      for (const anc of ancestorTargets) {
        anc.removeEventListener("scroll", onRelevantScroll);
      }
      workspaceScope?.removeEventListener("scroll", onRelevantScroll, { capture: true });
      vv?.removeEventListener("resize", closeOverlays);
      vv?.removeEventListener("scroll", closeOverlays);
    };
  }, [popoverOpen]);

  useLayoutEffect(() => {
    const panel = popoverRef.current;
    if (!popover || !panel) return;
    const rect = panel.getBoundingClientRect();
    const gap = 8;
    const left = Math.max(gap, Math.min(popover.left, window.innerWidth - rect.width - gap));
    let top = popover.top;
    if (top + rect.height > window.innerHeight - gap) {
      const above = popover.triggerTop - rect.height - 6;
      top = above >= gap ? above : Math.max(gap, window.innerHeight - rect.height - gap);
    }
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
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
    setPopover({ kind, left, top, triggerTop: rect.top });
  };

  const onFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void uploadAndInsertImage(cmdCtx, file);
  };

  const toolProps = { disabled, onHoverTip: setTooltip };
  const sep = <div className="format-toolbar-separator h-4 w-px bg-t-border/60 mx-1 shrink-0" aria-hidden="true" />;
  const slideShortcut = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘+Enter"
    : "Ctrl+Enter";

  const toolbar = (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="编辑格式工具栏"
      onMouseDown={(event) => {
        if (event.button === 0 && event.currentTarget.contains(event.target as Node)) event.preventDefault();
      }}
      onScroll={() => {
        if (popover) setPopover(null);
        if (tooltip) setTooltip(null);
      }}
      className={`format-toolbar px-2 sm:px-4 py-1 flex flex-1 items-center gap-0.5 min-w-0 flex-nowrap overflow-x-auto overflow-y-hidden no-scrollbar overscroll-x-contain ${
        disabled ? "opacity-40 [&>button]:pointer-events-none" : ""
      }`}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
        className="hidden"
        onChange={onFilePick}
      />

      {/* 行内格式 */}
      <ToolBtn
        icon={Bold}
        tip="加粗"
        shortcut="⌘B"
        active={active.bold}
        {...toolProps}
        onClick={() => runInlineFormat(cmdCtx, "bold")}
      />
      <ToolBtn
        icon={Italic}
        tip="斜体"
        shortcut="⌘I"
        active={active.italic}
        {...toolProps}
        onClick={() => runInlineFormat(cmdCtx, "italic")}
      />
      <ToolBtn
        icon={Strikethrough}
        tip="删除线"
        active={active.strike}
        {...toolProps}
        onClick={() => runInlineFormat(cmdCtx, "strike")}
      />
      <ToolBtn
        icon={Code}
        tip="行内代码"
        shortcut="⌘E"
        active={active.code}
        {...toolProps}
        onClick={() => runInlineFormat(cmdCtx, "code")}
      />

      {sep}

      {/* 块级结构 */}
      <ToolBtn
        icon={Heading}
        label={active.headingLevel ? String(active.headingLevel) : undefined}
        tip="标题级别"
        active={popover?.kind === "heading" || active.headingLevel !== null}
        hasDropdown
        expanded={popover?.kind === "heading"}
        className="w-[52px] sm:w-[48px]"
        {...toolProps}
        onClick={(e) => togglePopover("heading", 144, e)}
      />
      <ToolBtn
        icon={List}
        tip="无序列表"
        active={active.bullet}
        {...toolProps}
        onClick={() => runBlockFormat(cmdCtx, "bullet")}
      />
      <ToolBtn
        icon={ListOrdered}
        tip="有序列表"
        active={active.ordered}
        {...toolProps}
        onClick={() => runBlockFormat(cmdCtx, "ordered")}
      />
      <ToolBtn
        icon={CheckSquare}
        tip="任务列表"
        active={active.task}
        {...toolProps}
        onClick={() => runBlockFormat(cmdCtx, "task")}
      />
      <ToolBtn
        icon={Quote}
        tip="引用块"
        active={active.quote}
        {...toolProps}
        onClick={() => runBlockFormat(cmdCtx, "quote")}
      />

      {sep}

      {/* 富内容 */}
      <ToolBtn
        icon={FileCode}
        tip="代码块"
        active={active.codeblock}
        {...toolProps}
        onClick={() => runBlockFormat(cmdCtx, "codeblock")}
      />
      <ToolBtn
        icon={Link2}
        tip="超链接"
        shortcut="⌘K"
        active={active.link}
        {...toolProps}
        onClick={() => runInsertLink(cmdCtx)}
      />
      {sep}

      {slides && cmdCtx.mode === "wysiwym" && (
        <>
          <ToolBtn
            icon={Presentation}
            tip="插入下一页"
            shortcut={slideShortcut}
            {...toolProps}
            onClick={() => onInsertSlide?.()}
          />
          {sep}
        </>
      )}

      <ToolBtn {...toolProps} icon={ImageIcon} tip="上传图片" onClick={() => fileRef.current?.click()} />
      <ToolBtn {...toolProps} icon={Table2} tip="插入表格" onClick={() => runBlockFormat(cmdCtx, "table")} />
      <ToolBtn {...toolProps} icon={Sigma} tip="插入行内公式" onClick={() => runInsertMath(cmdCtx, false)} />
      <ToolBtn {...toolProps} icon={SquareSigma} tip="插入块级公式" onClick={() => runInsertMath(cmdCtx, true)} />
      {sep}
      <ToolBtn
        {...toolProps}
        icon={Waves}
        tip="下划线样式"
        active={active.underline}
        hasDropdown
        expanded={popover?.kind === "underline"}
        onClick={(e) => togglePopover("underline", 156, e)}
      />
      <ToolBtn
        {...toolProps}
        icon={Palette}
        tip="文字颜色"
        active={active.textColor}
        hasDropdown
        expanded={popover?.kind === "color"}
        onClick={(e) => togglePopover("color", 176, e)}
      />
      <ToolBtn
        {...toolProps}
        icon={Highlighter}
        tip="高亮底色"
        active={active.highlight}
        hasDropdown
        expanded={popover?.kind === "hl"}
        onClick={(e) => togglePopover("hl", 176, e)}
      />
      <ToolBtn {...toolProps} icon={RubyIcon} tip="插入注音（Ruby）" shortcut="⌘G" onClick={() => runInsertRuby(cmdCtx)} />

      {/* 零延迟自定义悬浮提示（含快捷键角标） */}
      {tooltip &&
        !popover &&
        createPortal(
          <div
            role="tooltip"
            style={{
              left: Math.max(150, Math.min(tooltip.left, window.innerWidth - 150)),
              top: Math.min(tooltip.top, window.innerHeight - 44),
              transform: "translateX(-50%)",
            }}
            className="fixed z-50 pointer-events-none max-w-[calc(100vw-24px)] w-max px-2 py-1 rounded-md bg-[var(--bg-surface)] border border-[var(--border)] shadow-lg text-[11px] text-[var(--text-primary)] whitespace-normal flex items-center justify-center gap-1.5"
          >
            <span>{tooltip.text}</span>
            {tooltip.shortcut && (
              <kbd className="font-mono text-[10px] px-1 py-0.2 rounded bg-[var(--bg-secondary)] text-[var(--text-secondary)] border border-[var(--border)]">
                {tooltip.shortcut}
              </kbd>
            )}
          </div>,
          document.body,
        )}

      {/* Portal 浮层：避免移动端 overflow-x-auto 裁切弹层，同时自动防越界 */}
      {popover &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ left: popover.left, top: popover.top }}
            role="dialog"
            aria-label="格式选项"
            className="format-popover fixed z-50 max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] overflow-y-auto"
            onMouseDown={(e) => e.preventDefault()}
          >
            {popover.kind === "heading" && (
              <div className="w-36 rounded-lg bg-[var(--bg-surface)] border border-t-border/60 shadow-xl py-1">
                {[1, 2, 3, 4, 5, 6].map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setPopover(null);
                      runBlockFormat(cmdCtx, "heading", lvl);
                    }}
                    className={`w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer ${
                      active.headingLevel === lvl
                        ? "text-[var(--accent)] font-semibold"
                        : "text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="font-medium">标题 H{lvl}</span>
                    <span className="font-mono text-[10px] text-[var(--text-tertiary)]">
                      {"#".repeat(lvl)}
                    </span>
                  </button>
                ))}
                <div className="my-1 border-t border-t-border/40" />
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

            {popover.kind === "underline" && (
              <div className="w-40 rounded-lg bg-[var(--bg-surface)] border border-t-border/60 shadow-xl py-1">
                {UNDERLINE_STYLES.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setPopover(null);
                      runUnderline(cmdCtx, u.id);
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer"
                  >
                    <span>{u.label}</span>
                    <span className="font-mono text-[10px] text-[var(--text-tertiary)]">
                      {u.templateName}
                    </span>
                  </button>
                ))}
                <div className="my-1 border-t border-t-border/40" />
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setPopover(null);
                    clearUnderline(cmdCtx);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 cursor-pointer"
                >
                  <Eraser className="w-3 h-3" />
                  <span>清除下划线</span>
                </button>
              </div>
            )}

            {popover.kind === "color" && (
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-t-border/60 shadow-xl w-44">
                <div className="text-[11px] text-[var(--text-secondary)] mb-2">文字颜色</div>
                <div className="grid grid-cols-6 gap-1.5">
                  {TEXT_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      title={`${c.label} (${c.id})`}
                      aria-label={`文字颜色 ${c.label}`}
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
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-t-border/60 shadow-xl w-44">
                <div className="text-[11px] text-[var(--text-secondary)] mb-2">高亮底色</div>
                <div className="grid grid-cols-6 gap-1.5">
                  {HIGHLIGHT_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      title={`${c.label} (${c.id})`}
                      aria-label={`高亮底色 ${c.label}`}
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

  const scrollButton = (direction: -1 | 1) => {
    if (!canScrollLeft && !canScrollRight) return null;
    const left = direction === -1;
    const Arrow = left ? ChevronLeft : ChevronRight;
    return (
      <button
        type="button"
        aria-label={left ? "向左滚动格式工具栏" : "向右滚动格式工具栏"}
        disabled={left ? !canScrollLeft : !canScrollRight}
        className="flex w-7 shrink-0 items-center justify-center text-[var(--text-secondary)] enabled:cursor-pointer enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--accent)] disabled:opacity-30 focus-visible:outline-offset-[-3px]"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const bar = barRef.current;
          if (!bar) return;
          bar.scrollBy({
            left: direction * Math.max(40, bar.clientWidth - 48),
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
          });
        }}
      >
        <Arrow className="w-4 h-4" aria-hidden="true" />
      </button>
    );
  };

  return (
    <div className="format-toolbar-frame flex min-w-0 shrink-0 z-10 bg-t-panel/55 border-b border-t-border/25">
      {scrollButton(-1)}
      {toolbar}
      {scrollButton(1)}
    </div>
  );
}
