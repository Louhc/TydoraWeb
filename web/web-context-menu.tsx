// 網頁版右鍵菜單：遷移自桌面 Editor/ContextMenu.tsx（同 layout／同 theme.css class）。
// _web 适配：砍字體子菜單（web 無 fontFamily ext）、toc/wiki-link（ext 未留）、荧光笔模式（web 未掛劃選監聽）；
// 剪貼板走 navigator.clipboard / execCommand；link/math 走 prompt（web 無對話框組件）；upload 走 file input base64。
// 命令語義與桌面 custom-commands 一致：mark 補行內節點、下划线同式取消異式替换、套格式保持選區。
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { applyMarkToInlineNodes } from "@/Editor/extensions/highlight-ext";
import { HIGHLIGHT_COLORS, getHighlighterColor, setHighlighterColor, subscribeHighlighter } from "@/Editor/highlighter";
import { TEXT_COLORS } from "@/Editor/extensions/text-color";
import { suppressRubyAutoExpandOnce } from "@/Editor/extensions/ruby";

type Pos = { x: number; y: number } | null;
const ZH: Record<string, string> = { yellow: "黄", green: "绿", blue: "蓝", pink: "粉", purple: "紫", orange: "橙", red: "红", violet: "紫" };
const I = (d: React.ReactNode) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
);
const ICONS: Record<string, React.ReactNode> = {
  cut: I(<><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><line x1="20" y1="4" x2="8.12" y2="15.88" /><line x1="14.47" y1="14.48" x2="20" y2="20" /><line x1="8.12" y1="8.12" x2="12" y2="12" /></>),
  copy: I(<><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" /></>),
  paste: I(<><path d="M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2" /><rect x="8" y="2" width="8" height="4" rx="1" ry="1" /></>),
  pastePlain: I(<><path d="M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2" /><rect x="8" y="2" width="8" height="4" rx="1" ry="1" /><path d="M9 12h6M12 12v6" /></>),
  trash: I(<path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2" />),
  bold: I(<><path d="M6 4h8a4 4 0 014 4 4 4 0 01-4 4H6z" /><path d="M6 12h9a4 4 0 014 4 4 4 0 01-4 4H6z" /></>),
  italic: I(<><line x1="19" y1="4" x2="10" y2="4" /><line x1="14" y1="20" x2="5" y2="20" /><line x1="15" y1="4" x2="9" y2="20" /></>),
  strike: I(<><path d="M16 4H9a3 3 0 00-2.83 4" /><path d="M14 12a4 4 0 010 8H6" /><line x1="4" y1="12" x2="20" y2="12" /></>),
  code: I(<><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></>),
  link: I(<><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" /></>),
  ruby: I(<><path d="M7 6.5h10" /><text x="12" y="20" textAnchor="middle" fontSize="13" fill="currentColor" stroke="none">あ</text></>),
  textColor: I(<><path d="M5.5 16.5 11 4.5h1.2l5.5 12" /><line x1="7.8" y1="12.6" x2="15.6" y2="12.6" /><line x1="4" y1="20.5" x2="20" y2="20.5" /></>),
  underline: I(<><path d="M7 4v6a5 5 0 0010 0V4" /><line x1="5" y1="20" x2="19" y2="20" /></>),
  underlineWavy: I(<><path d="M7 4v6a5 5 0 0010 0V4" /><path d="M4 20c1.6-2 2.7-2 4.3 0s2.7 2 4.3 0 2.7 2 4.3 0 2.4-1.6 2.8-1.2" /></>),
  underlineDouble: I(<><path d="M7 3v5a5 5 0 0010 0V3" /><line x1="5" y1="17" x2="19" y2="17" /><line x1="5" y1="21" x2="19" y2="21" /></>),
  underlineDashed: I(<><path d="M7 3v5a5 5 0 0010 0V3" /><line x1="4" y1="20" x2="20" y2="20" strokeDasharray="3 3" /></>),
  underlineDotted: I(<><path d="M7 3v5a5 5 0 0010 0V3" /><line x1="5" y1="20" x2="5" y2="20" /><line x1="9" y1="20" x2="9" y2="20" /><line x1="13" y1="20" x2="13" y2="20" /><line x1="17" y1="20" x2="17" y2="20" /></>),
  quote: I(<><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V21z" /><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3z" /></>),
  listUnordered: I(<><line x1="8" y1="6" x2="21" y2="6" /><line x1="8" y1="12" x2="21" y2="12" /><line x1="8" y1="18" x2="21" y2="18" /><circle cx="4" cy="6" r="1" fill="currentColor" /><circle cx="4" cy="12" r="1" fill="currentColor" /><circle cx="4" cy="18" r="1" fill="currentColor" /></>),
  listOrdered: I(<><line x1="10" y1="6" x2="21" y2="6" /><line x1="10" y1="12" x2="21" y2="12" /><line x1="10" y1="18" x2="21" y2="18" /><text x="2" y="8" fontSize="7" fill="currentColor" stroke="none" fontFamily="sans-serif">1</text><text x="2" y="14" fontSize="7" fill="currentColor" stroke="none" fontFamily="sans-serif">2</text><text x="2" y="20" fontSize="7" fill="currentColor" stroke="none" fontFamily="sans-serif">3</text></>),
  checkSquare: I(<><polyline points="9 11 12 14 22 4" /><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" /></>),
  highlight: I(<><path d="M12 2L2 7l10 5 10-5-10-5z" /><path d="M2 17l10 5 10-5" /><path d="M2 12l10 5 10-5" /></>),
  heading: I(<path d="M6 4v16M18 4v16M6 12h12" />),
  plus: I(<><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></>),
  image: I(<><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" /></>),
  minus: I(<line x1="5" y1="12" x2="19" y2="12" />),
  table: I(<><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="3" y1="9" x2="21" y2="9" /><line x1="3" y1="15" x2="21" y2="15" /><line x1="9" y1="3" x2="9" y2="21" /><line x1="15" y1="3" x2="15" y2="21" /></>),
  math: I(<><text x="3" y="17" fontSize="14" fill="currentColor" stroke="none" fontFamily="serif" fontStyle="italic">x</text><line x1="14" y1="5" x2="20" y2="19" /><line x1="20" y1="5" x2="14" y2="19" /></>),
  chevronRight: I(<polyline points="9 18 15 12 9 6" />),
  eraser: I(<><path d="M20 20H8.5L3 14.5a1.5 1.5 0 010-2.1l6.9-6.9a1.5 1.5 0 012.1 0l7 7a1.5 1.5 0 010 2.1z" /><line x1="9" y1="9" x2="16" y2="16" /></>),
  pen: I(<><path d="M15.5 3.5a2.12 2.12 0 013 3L9 16l-4 1 1-4z" /><path d="M4 21h16" /></>),
};

/** 選區整段是否已帶某 mark（桌面 selectionHasMark 之簡化同義版） */
function selectionHasMark(editor: any, name: string): boolean {
  const { from, to, empty } = editor.state.selection;
  if (empty) return editor.isActive(name);
  let all = true;
  editor.state.doc.nodesBetween(from, to, (node: any) => {
    if (node.isText && !node.marks.some((m: any) => m.type.name === name)) all = false;
  });
  return all;
}

export default function WebContextMenu({ editor, position, onClose }: { editor: any; position: Pos; onClose: () => void }) {
  const [closing, setClosing] = useState(false);
  const fadeTimer = useRef<number | null>(null);
  const requestClose = useCallback(() => {
    if (fadeTimer.current != null) return;
    setClosing(true);
    fadeTimer.current = window.setTimeout(() => { fadeTimer.current = null; onClose(); }, 140);
  }, [onClose]);
  useEffect(() => () => { if (fadeTimer.current != null) window.clearTimeout(fadeTimer.current); }, []);
  useEffect(() => {
    if (!position) return;
    if (fadeTimer.current != null) { window.clearTimeout(fadeTimer.current); fadeTimer.current = null; }
  }, [position]);
  useEffect(() => {
    if (!position) return;
    const bye = () => requestClose();
    const vis = () => { if (document.hidden) requestClose(); };
    window.addEventListener("blur", bye);
    document.addEventListener("visibilitychange", vis);
    return () => { window.removeEventListener("blur", bye); document.removeEventListener("visibilitychange", vis); };
  }, [position, requestClose]);

  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [activeSubmenu, setActiveSubmenu] = useState<string | null>(null);
  const [submenuPos, setSubmenuPos] = useState<{ x: number; y: number } | null>(null);
  const [lastTextColor, setLastTextColor] = useState(TEXT_COLORS[0]?.color ?? "#1c7ed6");
  const [lastUnderline, setLastUnderline] = useState<"straight" | "wavy" | "double" | "dashed" | "dotted">("straight");
  const highlighterColor = useSyncExternalStore(subscribeHighlighter, getHighlighterColor);
  const fileRef = useRef<HTMLInputElement>(null);

  const selection = editor?.state.selection;
  const isCellSelection = !!selection && ("$anchorCell" in selection || selection.constructor.name === "CellSelection");
  const inTable = !!editor && !!selection && (isCellSelection || (selection.empty && (editor.isActive("tableCell") || editor.isActive("tableHeader"))));

  const run = (name: string) => {
    if (!editor) return;
    const chain = editor.chain().focus();
    const markToggle = (mark: string) => {
      const apply = editor.state.selection.empty ? !editor.isActive(mark) : !selectionHasMark(editor, mark);
      const set = mark === "bold" ? "setBold" : mark === "italic" ? "setItalic" : "setStrike";
      const unset = mark === "bold" ? "unsetBold" : mark === "italic" ? "unsetItalic" : "unsetStrike";
      chain[apply ? set : unset]().run();
      applyMarkToInlineNodes(editor, mark, apply ? {} : null);
    };
    if (name === "text-color-last") return run("text-color:" + lastTextColor);
    if (name === "underline-last") return run("underline-" + lastUnderline);
    if (name.startsWith("underline-") && ["straight", "wavy", "double", "dashed", "dotted"].includes(name.slice(10))) setLastUnderline(name.slice(10) as any);
    if (name.startsWith("text-color:")) {
      const color = name.slice(11);
      setLastTextColor(color);
      chain.setTextColor(color).run();
      return;
    }
    if (name.startsWith("highlight-color:")) {
      const color = name.slice(16);
      setHighlighterColor(color);
      if (!editor.state.selection.empty) {
        editor.chain().focus().setHighlight({ color }).run();
        applyMarkToInlineNodes(editor, "highlight", { color });
      }
      return;
    }
    switch (name) {
      case "cut":
        document.execCommand("copy");
        chain.deleteSelection().run();
        break;
      case "copy":
        document.execCommand("copy");
        break;
      case "paste":
        void (async () => {
          try {
            const items = await navigator.clipboard.read();
            for (const it of items) {
              if (it.types.includes("text/html")) {
                const html = await (await it.getType("text/html")).text();
                editor.chain().focus().insertContent(html).run();
                return;
              }
            }
            const text = await navigator.clipboard.readText();
            editor.chain().focus().insertContent({ type: "text", text }).run();
          } catch {
            try { const text = await navigator.clipboard.readText(); editor.chain().focus().insertContent({ type: "text", text }).run(); } catch {}
          }
        })();
        break;
      case "paste-plain":
        void navigator.clipboard.readText().then((text) => editor.chain().focus().insertContent({ type: "text", text }).run()).catch(() => {});
        break;
      case "delete":
        chain.deleteSelection().run();
        break;
      case "bold": case "italic": case "strike":
        markToggle(name);
        break;
      case "inline-code":
        chain.toggleCode().run();
        break;
      case "link": {
        const href = window.prompt("链接 URL", "https://");
        if (href) chain.extendMarkRange("link").setLink({ href }).run();
        break;
      }
      case "ruby": {
        const { from, to } = editor.state.selection;
        const selected = editor.state.doc.textBetween(from, to, " ").trim();
        const literal = `{{Ruby|${selected}|}}`;
        const caret = from + literal.length - 2;
        editor.chain().insertContentAt({ from, to }, { type: "text", text: literal }).setTextSelection(caret).run();
        suppressRubyAutoExpandOnce();
        break;
      }
      case "quote": chain.toggleBlockquote().run(); break;
      case "list": chain.toggleBulletList().run(); break;
      case "ordered-list": chain.toggleOrderedList().run(); break;
      case "check": chain.toggleTaskList().run(); break;
      case "highlight": {
        const c = getHighlighterColor();
        chain.toggleHighlight({ color: c }).run();
        applyMarkToInlineNodes(editor, "highlight", { color: c });
        break;
      }
      case "highlight-clear":
        chain.unsetHighlight().run();
        applyMarkToInlineNodes(editor, "highlight", null);
        break;
      case "text-color-clear": chain.unsetTextColor().run(); break;
      case "underline-straight": case "underline-wavy": case "underline-double": case "underline-dashed": case "underline-dotted": {
        const style = name.replace("underline-", "");
        window.dispatchEvent(new CustomEvent("underline-style-changed", { detail: { style } }));
        if (editor.isActive("underline", { style })) {
          chain.unsetMark("underline").run();
          applyMarkToInlineNodes(editor, "underline", null);
        } else {
          const attrs = { style, color: null, width: null };
          chain.setMark("underline", attrs).run();
          applyMarkToInlineNodes(editor, "underline", attrs);
        }
        break;
      }
      case "underline-clear":
        chain.unsetMark("underline").run();
        applyMarkToInlineNodes(editor, "underline", null);
        break;
      case "paragraph": chain.setParagraph().run(); break;
      case "hr": chain.setHorizontalRule().run(); break;
      case "table": chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break;
      case "code": chain.toggleCodeBlock().run(); break;
      case "math": {
        const latex = window.prompt("LaTeX（块级）", "E=mc^2");
        if (latex) chain.insertContent({ type: "blockMath", attrs: { latex } }).run();
        break;
      }
      case "upload": fileRef.current?.click(); break;
      case "table-row-above": chain.addRowBefore().run(); break;
      case "table-row-below": chain.addRowAfter().run(); break;
      case "table-col-left": chain.addColumnBefore().run(); break;
      case "table-col-right": chain.addColumnAfter().run(); break;
      case "table-row-delete": chain.deleteRow().run(); break;
      case "table-col-delete": chain.deleteColumn().run(); break;
      case "table-delete": chain.deleteTable().run(); break;
      case "table-merge": chain.mergeCells().run(); break;
      case "table-split": chain.splitCell().run(); break;
      case "table-align-left": chain.setCellAttribute("align", "left").run(); break;
      case "table-align-center": chain.setCellAttribute("align", "center").run(); break;
      case "table-align-right": chain.setCellAttribute("align", "right").run(); break;
      default:
        if (name.startsWith("heading-")) chain.toggleHeading({ level: Number(name.slice(8)) as any }).run();
    }
  };
  const click = (name: string) => { run(name); onClose(); setActiveSubmenu(null); };

  const onImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f || !editor) return;
    const r = new FileReader();
    r.onload = () => editor.chain().focus().insertContent({ type: "image", attrs: { src: String(r.result), alt: f.name } }).run();
    r.readAsDataURL(f);
    onClose();
  };

  // 定位／夾取（桌面 useLayoutEffect 同款）
  useLayoutEffect(() => {
    if (position && menuRef.current) {
      const rect = menuRef.current.getBoundingClientRect();
      const GAP = 4;
      let left = position.x, top = position.y;
      if (left + rect.width > window.innerWidth - GAP) left = position.x - rect.width;
      if (top + rect.height > window.innerHeight - GAP) top = position.y - rect.height;
      if (left < GAP) left = GAP;
      if (top < GAP) top = GAP;
      menuRef.current.style.left = `${left}px`;
      menuRef.current.style.top = `${top}px`;
    }
  }, [position]);
  useEffect(() => {
    if (activeSubmenu && submenuRef.current && submenuPos) {
      const rect = submenuRef.current.getBoundingClientRect();
      const GAP = 4;
      let { x, y } = submenuPos;
      if (x + rect.width > window.innerWidth - GAP) x = window.innerWidth - rect.width - GAP;
      if (x < GAP) x = GAP;
      if (y + rect.height > window.innerHeight - GAP) y = window.innerHeight - rect.height - GAP;
      if (y < GAP) y = GAP;
      if (x !== submenuPos.x || y !== submenuPos.y) setSubmenuPos({ x, y });
    }
  }, [activeSubmenu, submenuPos]);
  useEffect(() => {
    if (!position) return;
    const outside = (e: MouseEvent) => {
      if (e.button === 2) return;
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) { requestClose(); setActiveSubmenu(null); }
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [position, requestClose]);
  useEffect(() => {
    if (!position) return;
    const key = (e: KeyboardEvent) => {
      const inMenu = !!menuRef.current?.contains(e.target as Node);
      if (e.key === "Escape" || (inMenu && (e.key === "Enter" || e.key === " "))) { e.preventDefault(); e.stopPropagation(); }
      const modifierOnly = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"].includes(e.key);
      const isShortcut = e.ctrlKey || e.metaKey || e.altKey;
      const actsOnSelection = e.key === "Backspace" || e.key === "Delete";
      if (!modifierOnly && !isShortcut && !actsOnSelection && editor?.isEditable) {
        const sel = editor.state.selection;
        if (!sel.empty) { try { editor.commands.setTextSelection(sel.head); } catch {} }
      }
      requestClose(); setActiveSubmenu(null);
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [position, editor, requestClose]);

  const clearCloseTimer = () => { if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; } };
  const scheduleClose = () => { clearCloseTimer(); closeTimer.current = setTimeout(() => { setActiveSubmenu(null); setSubmenuPos(null); closeTimer.current = null; }, 200); };
  const subEnter = (e: React.MouseEvent, item: any) => {
    if (!item.submenu) return;
    clearCloseTimer();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setActiveSubmenu(item.name);
    const GAP = 4, W = 200, H = item.submenu.length * 32 + 8;
    let x = rect.right + GAP, y = rect.top;
    if (x + W > window.innerWidth - GAP) x = rect.left - W - GAP;
    if (y + H > window.innerHeight - GAP) y = window.innerHeight - H - GAP;
    if (y < GAP) y = GAP;
    setSubmenuPos({ x, y });
  };
  useEffect(() => () => clearCloseTimer(), []);

  const [skipAnim, setSkipAnim] = useState(false);
  const lastOpenAt = useRef(0);
  const prevPos = useRef<Pos>(position);
  if (prevPos.current !== position) {
    const rapid = !!position && performance.now() - lastOpenAt.current < 300;
    prevPos.current = position;
    if (position) lastOpenAt.current = performance.now();
    if (closing) setClosing(false);
    if (rapid !== skipAnim) setSkipAnim(rapid);
  }

  const underlineIcon = { straight: ICONS.underline, wavy: ICONS.underlineWavy, double: ICONS.underlineDouble, dashed: ICONS.underlineDashed, dotted: ICONS.underlineDotted }[lastUnderline];
  const rows = useMemo(() => {
    const all = [
      { n: "cut", l: "剪切", i: ICONS.cut }, { n: "copy", l: "复制", i: ICONS.copy }, { n: "paste", l: "粘贴", i: ICONS.paste },
      { n: "paste-plain", l: "粘贴为纯文本", i: ICONS.pastePlain }, { n: "delete", l: "删除", i: ICONS.trash }, { n: "bold", l: "加粗", i: ICONS.bold },
      { n: "italic", l: "斜体", i: ICONS.italic }, { n: "strike", l: "删除线", i: ICONS.strike }, { n: "inline-code", l: "行内代码", i: ICONS.code },
      { n: "link", l: "链接", i: ICONS.link }, { n: "ruby", l: "注音", i: ICONS.ruby }, { n: "text-color-last", l: "文字颜色", i: ICONS.textColor },
      { n: "underline-last", l: "下划线", i: underlineIcon }, { n: "quote", l: "引用", i: ICONS.quote }, { n: "list", l: "无序列表", i: ICONS.listUnordered },
      { n: "ordered-list", l: "有序列表", i: ICONS.listOrdered }, { n: "check", l: "任务列表", i: ICONS.checkSquare }, { n: "highlight", l: "高亮", i: ICONS.highlight },
    ];
    return [all.slice(0, 6), all.slice(6, 12), all.slice(12, 18)];
  }, [underlineIcon]);

  const submenus = useMemo(() => [
    { name: "heading", label: "标题", icon: ICONS.heading, submenu: [
      ...[1, 2, 3, 4, 5, 6].map((l) => ({ name: `heading-${l}`, label: `${l} 级标题` })),
      { divider: true }, { name: "paragraph", label: "正文" },
    ] },
    { name: "insert", label: "插入", icon: ICONS.plus, submenu: [
      { name: "upload", label: "图片", icon: ICONS.image }, { name: "hr", label: "分割线", icon: ICONS.minus },
      { name: "table", label: "表格", icon: ICONS.table }, { name: "code", label: "代码块", icon: ICONS.code },
      { name: "math", label: "块级公式", icon: ICONS.math },
    ] },
    { name: "highlight", label: "高亮", icon: ICONS.pen, submenu: [
      ...HIGHLIGHT_COLORS.map((c: any) => ({ name: `highlight-color:${c.color}`, label: ZH[c.id] ?? c.id, swatch: c.color, checked: c.color.toLowerCase() === highlighterColor.toLowerCase() })),
      { divider: true }, { name: "highlight-clear", label: "清除高亮", icon: ICONS.eraser },
    ] },
    { name: "text-color", label: "文字颜色", icon: ICONS.textColor, submenu: [
      ...TEXT_COLORS.map((c: any) => ({ name: `text-color:${c.color}`, label: ZH[c.id] ?? c.id, swatch: c.color })),
      { divider: true }, { name: "text-color-clear", label: "默认颜色", icon: ICONS.eraser },
    ] },
    { name: "underline", label: "下划线", icon: ICONS.underline, submenu: [
      { name: "underline-straight", label: "直线下划线", icon: ICONS.underline },
      { name: "underline-wavy", label: "波浪下划线", icon: ICONS.underlineWavy },
      { name: "underline-double", label: "双下划线", icon: ICONS.underlineDouble },
      { name: "underline-dashed", label: "虚线下划线", icon: ICONS.underlineDashed },
      { name: "underline-dotted", label: "圆点下划线", icon: ICONS.underlineDotted },
      { divider: true }, { name: "underline-clear", label: "清除下划线", icon: ICONS.eraser },
    ] },
  ], [highlighterColor]);

  const tableItems = [
    { name: "table-row-above", label: "上方插入行" }, { name: "table-row-below", label: "下方插入行" },
    { name: "table-col-left", label: "左侧插入列" }, { name: "table-col-right", label: "右侧插入列" },
    { divider: true },
    { name: "table-row-delete", label: "删除行" }, { name: "table-col-delete", label: "删除列" }, { name: "table-delete", label: "删除表格" },
    { divider: true },
    { name: "table-merge", label: "合并单元格" }, { name: "table-split", label: "拆分单元格" },
    { divider: true },
    { name: "table-align-left", label: "左对齐" }, { name: "table-align-center", label: "居中" }, { name: "table-align-right", label: "右对齐" },
  ];

  if (!position) return null;
  return (
    <div
      ref={menuRef}
      className={`editor-context-menu${closing ? " closing" : ""}${skipAnim ? " no-anim" : ""}`}
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      style={{ left: position.x, top: position.y }}
    >
      <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={onImage} />
      {!inTable && rows.map((row, ri) => (
        <div key={ri} className="context-menu-icon-row">
          {row.map((item) => (
            <div key={item.n} className="context-menu-icon-btn-wrapper" data-tooltip={item.l}>
              <button
                className={`context-menu-icon-btn${["bold", "italic", "strike"].includes(item.n) && editor?.isActive(item.n) ? " active" : ""}`}
                onMouseDown={(e) => { e.preventDefault(); click(item.n); }}
              >{item.i}</button>
            </div>
          ))}
        </div>
      ))}
      {!inTable && <div className="context-menu-divider" />}
      {inTable && tableItems.map((it: any, i) => it.divider
        ? <div key={`d${i}`} className="context-menu-divider" />
        : (
          <button key={it.name} className="context-menu-item" onMouseDown={(e) => { e.preventDefault(); click(it.name); }}>
            <span className="context-menu-icon">{ICONS.table}</span>
            <span className="context-menu-label">{it.label}</span>
          </button>
        ))}
      {!inTable && submenus.map((item: any) => (
        <div key={item.name} className="context-menu-item-wrapper" onMouseEnter={(e) => subEnter(e, item)} onMouseLeave={scheduleClose}>
          <button className="context-menu-item">
            <span className="context-menu-icon">{item.icon}</span>
            <span className="context-menu-label">{item.label}</span>
            <span className="context-menu-arrow">{ICONS.chevronRight}</span>
          </button>
          {activeSubmenu === item.name && submenuPos && (
            <div ref={submenuRef} className="context-menu-submenu" style={{ left: submenuPos.x, top: submenuPos.y }}
              onMouseEnter={clearCloseTimer} onMouseLeave={scheduleClose}>
              {item.submenu.map((sub: any, si: number) => sub.divider
                ? <div key={`sd${si}`} className="context-menu-divider" />
                : (
                  <button key={sub.name} className="context-menu-item" onMouseDown={(e) => { e.preventDefault(); click(sub.name); }}>
                    {sub.swatch
                      ? <span className="context-menu-icon"><span style={{ display: "inline-block", width: 14, height: 14, borderRadius: 3, background: sub.swatch, border: "1px solid var(--border)" }} /></span>
                      : <span className="context-menu-icon">{sub.icon ?? null}</span>}
                    <span className="context-menu-label">{sub.label}</span>
                    {sub.checked ? <span className="context-menu-arrow">✓</span> : null}
                  </button>
                ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
