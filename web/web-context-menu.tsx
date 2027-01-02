// 重写后的网页版右键菜单：
// - 全部图标改用 lucide-react（删除 30 个手写 SVG）；
// - 与顶部工具栏共享 shared/palette.ts 与 web/editor/commands.ts；
// - 移除渲染期 setState、移除废弃的 document.execCommand；
// - 图片插入走 /api/assets 上传而非 base64。
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Editor } from "@tiptap/core";
import {
  Scissors,
  Copy,
  ClipboardPaste,
  ClipboardType,
  Trash2,
  Bold,
  Italic,
  Strikethrough,
  Code,
  Link2,
  Languages,
  Palette,
  Underline as UnderlineIcon,
  Quote,
  List,
  ListOrdered,
  CheckSquare,
  Highlighter,
  Heading,
  Plus,
  Image as ImageIcon,
  Minus,
  Table2,
  Sigma,
  ChevronRight,
  Eraser,
  Waves,
  Check,
} from "lucide-react";
import {
  HIGHLIGHT_COLORS,
  TEXT_COLORS,
  UNDERLINE_STYLES,
  type UnderlineStyleId,
} from "@shared/palette";
import { getHighlighterColor, subscribeHighlighter } from "@/Editor/highlighter";
import {
  clearHighlight,
  clearTextColor,
  clearUnderline,
  runBlockFormat,
  runClipboardCopy,
  runClipboardPaste,
  runHighlightColor,
  runInlineFormat,
  runInsertLink,
  runInsertMath,
  runInsertRuby,
  runTextColor,
  runUnderline,
  toggleCurrentHighlight,
  uploadAndInsertImage,
  type CommandContext,
} from "./editor/commands";

type Pos = { x: number; y: number } | null;

interface SubmenuItem {
  name?: string;
  label?: string;
  icon?: React.ReactNode;
  swatch?: string;
  checked?: boolean;
  divider?: boolean;
}

interface SubmenuGroup {
  name: string;
  label: string;
  icon: React.ReactNode;
  submenu: SubmenuItem[];
}

interface WebContextMenuProps {
  editor: Editor | null;
  position: Pos;
  onClose: () => void;
  onToast?: (text: string, type?: "success" | "info" | "danger") => void;
}

const iconCls = "w-4 h-4";

export default function WebContextMenu({
  editor,
  position,
  onClose,
  onToast,
}: WebContextMenuProps) {
  const [closing, setClosing] = useState(false);
  const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
  const [submenuAnchor, setSubmenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const [lastTextColorId, setLastTextColorId] = useState(TEXT_COLORS[0].id);
  const [lastUnderline, setLastUnderline] = useState<UnderlineStyleId>("straight");

  const highlighterColor = useSyncExternalStore(subscribeHighlighter, getHighlighterColor);

  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fadeTimerRef = useRef<number | null>(null);
  const subCloseTimerRef = useRef<number | null>(null);

  const clearFadeTimer = useCallback(() => {
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  }, []);

  const clearSubCloseTimer = useCallback(() => {
    if (subCloseTimerRef.current !== null) {
      window.clearTimeout(subCloseTimerRef.current);
      subCloseTimerRef.current = null;
    }
  }, []);

  const requestClose = useCallback(() => {
    if (fadeTimerRef.current !== null) return;
    setClosing(true);
    setActiveSubmenu(null);
    setSubmenuAnchor(null);
    fadeTimerRef.current = window.setTimeout(() => {
      fadeTimerRef.current = null;
      setClosing(false);
      onClose();
    }, 120);
  }, [onClose]);

  useEffect(() => {
    return () => {
      clearFadeTimer();
      clearSubCloseTimer();
    };
  }, [clearFadeTimer, clearSubCloseTimer]);

  // 打开新位置时重置关闭动画状态（放在 effect 内，绝不在 render 期 setState）
  useLayoutEffect(() => {
    if (!position) return;
    clearFadeTimer();
    setClosing(false);
    setActiveSubmenu(null);
    setSubmenuAnchor(null);

    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const GAP = 6;
    const vv = window.visualViewport;
    const viewLeft = vv ? vv.offsetLeft : 0;
    const viewTop = vv ? vv.offsetTop : 0;
    const viewWidth = vv ? vv.width : window.innerWidth;
    const viewHeight = vv ? vv.height : window.innerHeight;
    let left = position.x;
    let top = position.y;
    if (left + rect.width > viewLeft + viewWidth - GAP) left = position.x - rect.width;
    if (top + rect.height > viewTop + viewHeight - GAP) top = position.y - rect.height;
    left = Math.max(viewLeft + GAP, Math.min(Math.round(left), viewLeft + viewWidth - rect.width - GAP));
    top = Math.max(viewTop + GAP, Math.min(Math.round(top), viewTop + viewHeight - rect.height - GAP));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [position, clearFadeTimer]);

  // 子菜单视口夹取直接写 DOM 坐标，消除浮点坐标状态抖动
  useLayoutEffect(() => {
    const el = submenuRef.current;
    if (!activeSubmenu || !submenuAnchor || !el) return;
    const rect = el.getBoundingClientRect();
    const GAP = 6;
    const vv = window.visualViewport;
    const viewLeft = vv ? vv.offsetLeft : 0;
    const viewTop = vv ? vv.offsetTop : 0;
    const viewWidth = vv ? vv.width : window.innerWidth;
    const viewHeight = vv ? vv.height : window.innerHeight;
    let left = submenuAnchor.x;
    let top = submenuAnchor.y;
    if (left + rect.width > viewLeft + viewWidth - GAP) {
      const parentRect = menuRef.current?.getBoundingClientRect();
      left = parentRect ? parentRect.left - rect.width - 4 : viewLeft + viewWidth - rect.width - GAP;
    }
    if (top + rect.height > viewTop + viewHeight - GAP) {
      top = viewTop + viewHeight - rect.height - GAP;
    }
    el.style.left = `${Math.max(viewLeft + GAP, Math.round(left))}px`;
    el.style.top = `${Math.max(viewTop + GAP, Math.round(top))}px`;
  }, [activeSubmenu, submenuAnchor]);

  // 失焦、外部点击与按键关闭
  useEffect(() => {
    if (!position) return;
    const onOutside = (e: MouseEvent) => {
      if (e.button === 2) return;
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        requestClose();
      }
    };
    const onOutsideTouch = (e: TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        requestClose();
      }
    };
    const onBlur = () => requestClose();
    const onVis = () => {
      if (document.hidden) requestClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        requestClose();
        return;
      }
      const isModifier = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"].includes(e.key);
      if (!isModifier) requestClose();
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("touchstart", onOutsideTouch, { passive: true });
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVis);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("touchstart", onOutsideTouch);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVis);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [position, requestClose]);

  const cmdCtx: CommandContext = useMemo(
    () => ({ mode: "wysiwym", getEditor: () => editor, getSource: () => null, onToast }),
    [editor, onToast],
  );

  const selection = editor && !editor.isDestroyed ? editor.state.selection : null;
  const isCellSelection =
    !!selection &&
    ("$anchorCell" in selection || selection.constructor?.name === "CellSelection");
  const inTable =
    !!editor &&
    !editor.isDestroyed &&
    !!selection &&
    (isCellSelection ||
      (selection.empty && (editor.isActive("tableCell") || editor.isActive("tableHeader"))));

  const execute = (name: string) => {
    if (!editor || editor.isDestroyed) return;
    if (name === "text-color-last") return execute(`text-color:${lastTextColorId}`);
    if (name === "underline-last") return execute(`underline:${lastUnderline}`);

    if (name.startsWith("text-color:")) {
      const id = name.slice("text-color:".length);
      setLastTextColorId(id);
      runTextColor(cmdCtx, id);
      return;
    }
    if (name.startsWith("highlight-color:")) {
      const id = name.slice("highlight-color:".length);
      runHighlightColor(cmdCtx, id);
      return;
    }
    if (name.startsWith("underline:")) {
      const style = name.slice("underline:".length) as UnderlineStyleId;
      setLastUnderline(style);
      runUnderline(cmdCtx, style);
      return;
    }
    if (name.startsWith("heading-")) {
      runBlockFormat(cmdCtx, "heading", Number(name.slice("heading-".length)));
      return;
    }

    const chain = editor.chain().focus();
    switch (name) {
      case "cut":
        void runClipboardCopy(editor, true);
        break;
      case "copy":
        void runClipboardCopy(editor, false);
        break;
      case "paste":
        void runClipboardPaste(editor, false, (f) => uploadAndInsertImage(cmdCtx, f));
        break;
      case "paste-plain":
        void runClipboardPaste(editor, true);
        break;
      case "delete":
        chain.deleteSelection().run();
        break;
      case "bold":
      case "italic":
      case "strike":
      case "code":
        runInlineFormat(cmdCtx, name);
        break;
      case "link":
        runInsertLink(cmdCtx);
        break;
      case "ruby":
        runInsertRuby(cmdCtx);
        break;
      case "quote":
      case "bullet":
      case "ordered":
      case "task":
      case "paragraph":
      case "hr":
      case "table":
      case "codeblock":
        runBlockFormat(cmdCtx, name);
        break;
      case "highlight":
        toggleCurrentHighlight(cmdCtx);
        break;
      case "highlight-clear":
        clearHighlight(cmdCtx);
        break;
      case "text-color-clear":
        clearTextColor(cmdCtx);
        break;
      case "underline-clear":
        clearUnderline(cmdCtx);
        break;
      case "math":
        runInsertMath(cmdCtx, true);
        break;
      case "upload":
        fileRef.current?.click();
        return;
      case "table-row-above":
        chain.addRowBefore().run();
        break;
      case "table-row-below":
        chain.addRowAfter().run();
        break;
      case "table-col-left":
        chain.addColumnBefore().run();
        break;
      case "table-col-right":
        chain.addColumnAfter().run();
        break;
      case "table-row-delete":
        chain.deleteRow().run();
        break;
      case "table-col-delete":
        chain.deleteColumn().run();
        break;
      case "table-delete":
        chain.deleteTable().run();
        break;
      case "table-merge":
        chain.mergeCells().run();
        break;
      case "table-split":
        chain.splitCell().run();
        break;
      case "table-align-left":
        chain.setCellAttribute("align", "left").run();
        break;
      case "table-align-center":
        chain.setCellAttribute("align", "center").run();
        break;
      case "table-align-right":
        chain.setCellAttribute("align", "right").run();
        break;
    }
  };

  const handleAction = (name: string) => {
    execute(name);
    if (name !== "upload") {
      onClose();
      setActiveSubmenu(null);
    }
  };

  const handleImageFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void uploadAndInsertImage(cmdCtx, file);
    onClose();
  };

  const scheduleSubClose = () => {
    clearSubCloseTimer();
    subCloseTimerRef.current = window.setTimeout(() => {
      setActiveSubmenu(null);
      setSubmenuAnchor(null);
      subCloseTimerRef.current = null;
    }, 180);
  };

  const openSubmenu = (e: React.MouseEvent, name: string) => {
    clearSubCloseTimer();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setActiveSubmenu(name);
    setSubmenuAnchor({ x: Math.round(rect.right + 4), y: Math.round(rect.top) });
  };

  const iconRows = useMemo(
    () => [
      [
        { n: "cut", l: "剪切", i: <Scissors className={iconCls} /> },
        { n: "copy", l: "复制", i: <Copy className={iconCls} /> },
        { n: "paste", l: "粘贴", i: <ClipboardPaste className={iconCls} /> },
        { n: "paste-plain", l: "粘贴纯文本", i: <ClipboardType className={iconCls} /> },
        { n: "delete", l: "删除", i: <Trash2 className={iconCls} /> },
        { n: "bold", l: "加粗", i: <Bold className={iconCls} /> },
      ],
      [
        { n: "italic", l: "斜体", i: <Italic className={iconCls} /> },
        { n: "strike", l: "删除线", i: <Strikethrough className={iconCls} /> },
        { n: "code", l: "行内代码", i: <Code className={iconCls} /> },
        { n: "link", l: "链接", i: <Link2 className={iconCls} /> },
        { n: "ruby", l: "注音", i: <Languages className={iconCls} /> },
        { n: "text-color-last", l: "文字颜色", i: <Palette className={iconCls} /> },
      ],
      [
        {
          n: "underline-last",
          l: "下划线",
          i:
            lastUnderline === "wavy" ? (
              <Waves className={iconCls} />
            ) : (
              <UnderlineIcon className={iconCls} />
            ),
        },
        { n: "quote", l: "引用", i: <Quote className={iconCls} /> },
        { n: "bullet", l: "无序列表", i: <List className={iconCls} /> },
        { n: "ordered", l: "有序列表", i: <ListOrdered className={iconCls} /> },
        { n: "task", l: "任务列表", i: <CheckSquare className={iconCls} /> },
        { n: "highlight", l: "高亮", i: <Highlighter className={iconCls} /> },
      ],
    ],
    [lastUnderline],
  );

  const submenus: SubmenuGroup[] = useMemo(
    () => [
      {
        name: "heading",
        label: "标题",
        icon: <Heading className={iconCls} />,
        submenu: [
          ...[1, 2, 3, 4, 5, 6].map((l) => ({ name: `heading-${l}`, label: `${l} 级标题` })),
          { divider: true },
          { name: "paragraph", label: "正文" },
        ],
      },
      {
        name: "insert",
        label: "插入",
        icon: <Plus className={iconCls} />,
        submenu: [
          { name: "upload", label: "上传图片", icon: <ImageIcon className={iconCls} /> },
          { name: "hr", label: "分割线", icon: <Minus className={iconCls} /> },
          { name: "table", label: "表格", icon: <Table2 className={iconCls} /> },
          { name: "codeblock", label: "代码块", icon: <Code className={iconCls} /> },
          { name: "math", label: "块级公式", icon: <Sigma className={iconCls} /> },
        ],
      },
      {
        name: "highlight",
        label: "高亮底色",
        icon: <Highlighter className={iconCls} />,
        submenu: [
          ...HIGHLIGHT_COLORS.map((c) => ({
            name: `highlight-color:${c.id}`,
            label: c.label,
            swatch: c.color,
            checked: c.color.toLowerCase() === highlighterColor.toLowerCase(),
          })),
          { divider: true },
          { name: "highlight-clear", label: "清除高亮", icon: <Eraser className={iconCls} /> },
        ],
      },
      {
        name: "text-color",
        label: "文字颜色",
        icon: <Palette className={iconCls} />,
        submenu: [
          ...TEXT_COLORS.map((c) => ({
            name: `text-color:${c.id}`,
            label: c.label,
            swatch: c.color,
          })),
          { divider: true },
          { name: "text-color-clear", label: "默认颜色", icon: <Eraser className={iconCls} /> },
        ],
      },
      {
        name: "underline",
        label: "下划线",
        icon: <UnderlineIcon className={iconCls} />,
        submenu: [
          ...UNDERLINE_STYLES.map((u) => ({
            name: `underline:${u.id}`,
            label: u.label,
            icon:
              u.id === "wavy" ? (
                <Waves className={iconCls} />
              ) : (
                <UnderlineIcon className={iconCls} />
              ),
          })),
          { divider: true },
          { name: "underline-clear", label: "清除下划线", icon: <Eraser className={iconCls} /> },
        ],
      },
    ],
    [highlighterColor],
  );

  const tableItems: Array<{ name?: string; label?: string; divider?: boolean }> = [
    { name: "table-row-above", label: "上方插入行" },
    { name: "table-row-below", label: "下方插入行" },
    { name: "table-col-left", label: "左侧插入列" },
    { name: "table-col-right", label: "右侧插入列" },
    { divider: true },
    { name: "table-row-delete", label: "删除行" },
    { name: "table-col-delete", label: "删除列" },
    { name: "table-delete", label: "删除表格" },
    { divider: true },
    { name: "table-merge", label: "合并单元格" },
    { name: "table-split", label: "拆分单元格" },
    { divider: true },
    { name: "table-align-left", label: "左对齐" },
    { name: "table-align-center", label: "居中" },
    { name: "table-align-right", label: "右对齐" },
  ];

  if (!position) return null;

  return (
    <div
      ref={menuRef}
      className={`editor-context-menu${closing ? " closing" : ""}`}
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      style={{ left: position.x, top: position.y }}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleImageFile}
      />

      {!inTable &&
        iconRows.map((row, ri) => (
          <div key={ri} className="context-menu-icon-row">
            {row.map((item) => (
              <div
                key={item.n}
                className="context-menu-icon-btn-wrapper"
                data-tooltip={item.l}
              >
                <button
                  className={`context-menu-icon-btn${
                    ["bold", "italic", "strike", "code"].includes(item.n) &&
                    editor?.isActive(item.n)
                      ? " active"
                      : ""
                  }`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleAction(item.n);
                  }}
                >
                  {item.i}
                </button>
              </div>
            ))}
          </div>
        ))}

      {!inTable && <div className="context-menu-divider" />}

      {inTable &&
        tableItems.map((it, i) =>
          it.divider ? (
            <div key={`d${i}`} className="context-menu-divider" />
          ) : (
            <button
              key={it.name}
              className="context-menu-item"
              onMouseDown={(e) => {
                e.preventDefault();
                if (it.name) handleAction(it.name);
              }}
            >
              <span className="context-menu-icon">
                <Table2 className={iconCls} />
              </span>
              <span className="context-menu-label">{it.label}</span>
            </button>
          ),
        )}

      {!inTable &&
        submenus.map((group) => (
          <div
            key={group.name}
            className="context-menu-item-wrapper"
            onMouseEnter={(e) => openSubmenu(e, group.name)}
            onMouseLeave={scheduleSubClose}
          >
            <button
              className="context-menu-item"
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (activeSubmenu === group.name) {
                  setActiveSubmenu(null);
                } else {
                  const wrapper = e.currentTarget.parentElement;
                  if (wrapper) {
                    openSubmenu({ currentTarget: wrapper } as React.MouseEvent<HTMLDivElement>, group.name);
                  }
                }
              }}
            >
              <span className="context-menu-icon">{group.icon}</span>
              <span className="context-menu-label">{group.label}</span>
              <span className="context-menu-arrow">
                <ChevronRight className="w-3.5 h-3.5" />
              </span>
            </button>
            {activeSubmenu === group.name && submenuAnchor && (
              <div
                ref={submenuRef}
                className="context-menu-submenu"
                style={{ left: submenuAnchor.x, top: submenuAnchor.y }}
                onMouseEnter={clearSubCloseTimer}
                onMouseLeave={scheduleSubClose}
              >
                {group.submenu.map((sub, si) =>
                  sub.divider ? (
                    <div key={`sd${si}`} className="context-menu-divider" />
                  ) : (
                    <button
                      key={sub.name}
                      className="context-menu-item"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        if (sub.name) handleAction(sub.name);
                      }}
                    >
                      {sub.swatch ? (
                        <span className="context-menu-icon">
                          <span
                            className="inline-block w-3.5 h-3.5 rounded-[3px] border border-[var(--border)]"
                            style={{ backgroundColor: sub.swatch }}
                          />
                        </span>
                      ) : (
                        <span className="context-menu-icon">{sub.icon ?? null}</span>
                      )}
                      <span className="context-menu-label">{sub.label}</span>
                      {sub.checked && (
                        <span className="context-menu-arrow">
                          <Check className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        ))}
    </div>
  );
}
