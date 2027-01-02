import React, { useEffect, useState } from "react";
import type { Editor } from "@tiptap/core";
import {
  Bold,
  Code,
  Highlighter,
  Italic,
  Languages,
  Link2,
  MoreHorizontal,
  Sigma,
} from "lucide-react";
import {
  runInlineFormat,
  runInsertLink,
  runInsertMath,
  runInsertRuby,
  selectionHasMark,
  toggleCurrentHighlight,
  type CommandContext,
} from "../../editor/commands";
import { isTouchDevice } from "../../state/viewportLock";

interface TouchQuickBarProps {
  editor: Editor | null;
  cmdCtx: CommandContext;
  disabled: boolean;
  onOpenContextMenu: (pos: { x: number; y: number }) => void;
}

/**
 * iPad / 触屏编辑区底部快捷浮条：
 * - 锚定在编辑区容器底部（#root 已随 Visual Viewport 同步，软键盘弹起时自动浮在键盘上方）；
 * - 提供高频格式/插入一键操作，右侧 `···` 直接唤起完整编辑区右键菜单（WebContextMenu）；
 * - 仅在触屏设备显示，桌面端零渲染。
 */
export default function TouchQuickBar({
  editor,
  cmdCtx,
  disabled,
  onOpenContextMenu,
}: TouchQuickBarProps) {
  const [isTouch, setIsTouch] = useState(false);
  const [focused, setFocused] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    setIsTouch(isTouchDevice());
  }, []);

  useEffect(() => {
    if (!isTouch || !editor || editor.isDestroyed) {
      setFocused(false);
      return;
    }
    setFocused(editor.isFocused);
    const bump = () => setTick((t) => (t + 1) & 0xffff);
    const onFocus = () => {
      setFocused(true);
      bump();
    };
    const onBlur = () => {
      setFocused(false);
      bump();
    };
    editor.on("selectionUpdate", bump);
    editor.on("transaction", bump);
    editor.on("focus", onFocus);
    editor.on("blur", onBlur);
    return () => {
      editor.off("selectionUpdate", bump);
      editor.off("transaction", bump);
      editor.off("focus", onFocus);
      editor.off("blur", onBlur);
    };
  }, [isTouch, editor]);

  const hasSelection = Boolean(editor && !editor.isDestroyed && !editor.state.selection.empty);
  if (!isTouch || disabled || !editor || editor.isDestroyed || (!focused && !hasSelection)) {
    return null;
  }

  const isBold = selectionHasMark(editor, "bold");
  const isItalic = selectionHasMark(editor, "italic");
  const isCode = selectionHasMark(editor, "code");
  const isHighlight = selectionHasMark(editor, "highlight");

  const keepFocus = (e: React.MouseEvent | React.PointerEvent) => {
    e.preventDefault();
  };

  const handleOpenMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    onOpenContextMenu({
      x: Math.round(rect.right),
      y: Math.round(rect.top - 8),
    });
  };

  const btnCls = (active = false) =>
    `min-w-[36px] min-h-[36px] px-2 rounded-lg inline-flex items-center justify-center shrink-0 touch-manipulation transition-colors cursor-pointer active:scale-[0.95] ${
      active
        ? "bg-t-accent/18 text-[var(--accent)]"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
    }`;

  return (
    <div
      className="touch-quick-bar-wrap pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-3"
      aria-label="触屏快捷编辑栏"
    >
      <div
        className="touch-quick-bar pointer-events-auto max-w-full overflow-x-auto flex items-center gap-0.5 px-1.5 py-1 rounded-2xl bg-[var(--bg-surface)]/92 backdrop-blur-md border border-t-border/75 shadow-lg"
        onMouseDown={keepFocus}
      >
        <button
          type="button"
          aria-label="粗体"
          aria-pressed={isBold}
          onMouseDown={keepFocus}
          onClick={() => runInlineFormat(cmdCtx, "bold")}
          className={btnCls(isBold)}
        >
          <Bold className="w-4 h-4" />
        </button>
        <button
          type="button"
          aria-label="斜体"
          aria-pressed={isItalic}
          onMouseDown={keepFocus}
          onClick={() => runInlineFormat(cmdCtx, "italic")}
          className={btnCls(isItalic)}
        >
          <Italic className="w-4 h-4" />
        </button>
        <button
          type="button"
          aria-label="荧光笔高亮"
          aria-pressed={isHighlight}
          onMouseDown={keepFocus}
          onClick={() => toggleCurrentHighlight(cmdCtx)}
          className={btnCls(isHighlight)}
        >
          <Highlighter className="w-4 h-4" />
        </button>
        <button
          type="button"
          aria-label="行内代码"
          aria-pressed={isCode}
          onMouseDown={keepFocus}
          onClick={() => runInlineFormat(cmdCtx, "code")}
          className={btnCls(isCode)}
        >
          <Code className="w-4 h-4" />
        </button>

        <span className="w-px h-5 bg-[var(--border)]/70 mx-1 shrink-0" aria-hidden="true" />

        <button
          type="button"
          aria-label="插入公式"
          onMouseDown={keepFocus}
          onClick={() => runInsertMath(cmdCtx, false)}
          className={btnCls()}
        >
          <Sigma className="w-4 h-4" />
        </button>
        <button
          type="button"
          aria-label="插入超链接"
          onMouseDown={keepFocus}
          onClick={() => runInsertLink(cmdCtx)}
          className={btnCls()}
        >
          <Link2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          aria-label="插入注音"
          onMouseDown={keepFocus}
          onClick={() => runInsertRuby(cmdCtx)}
          className={btnCls()}
        >
          <Languages className="w-4 h-4" />
        </button>

        <span className="w-px h-5 bg-[var(--border)]/70 mx-1 shrink-0" aria-hidden="true" />

        <button
          type="button"
          aria-label="打开完整编辑菜单"
          data-touch-context-menu-btn="1"
          onMouseDown={keepFocus}
          onClick={handleOpenMenu}
          className={btnCls()}
        >
          <MoreHorizontal className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
