// Tydora Blog Dashboard —— 布局/ chrome 取自用戶設計稿（tydora_blog_dashboard.tsx），
// 配色改用本机黑黄主题 vars（themes.css [data-theme="black-yellow"]）。
// 中央「即時渲染」= 真 TipTap（WebEditor），「源码」= textarea 雙向同步；發布走 buildHtmlDoc。
import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  PanelLeft, PanelRight, Plus, Search, Bold, Italic, Strikethrough, Code, Heading,
  List, ListOrdered, CheckSquare, Quote, FileCode, Table, Sigma, Waves, Palette,
  Highlighter, Languages, Eye, Send, MoreHorizontal, Trash2, Download, Copy,
  ChevronDown, FileText, Settings, ListTree, Clock, Keyboard, Sparkles, X,
  Folder, FolderOpen, ChevronRight, Lock, Link2, Hash,
} from "lucide-react";
import { Editor } from "@tiptap/react";
import WebEditor, { buildWebExtensions, CODE_THEME_VARS } from "./web-editor";
import WebContextMenu from "./web-context-menu";
import WebXhsPanel from "./web-xhs-panel";
import WebSourceEditor, { type WebSourceHandle } from "./web-source-editor";
import { findMarkdownMatches } from "@/Editor/markdown-search";
import { getCachedPositionMap, mdOffsetToPmPos } from "@/Editor/markdown-position-map";
import { LinkIndexService } from "@/wikilink/LinkIndexService";
import { TagIndexService } from "@/tags/TagIndexService";
import { WikiLinkAutocomplete } from "@/wikilink/WikiLinkAutocomplete";
import { TagAutocomplete } from "@/tags/TagAutocomplete";
import { buildHtmlDoc } from "@/export/exporters";
import { collectDocumentCSS, prepareExportElement } from "@/export/dom";

const TOKEN_KEY = "tydora-blog-token";
const GUEST_KEY = "tydora-dev-guest";
// developer 模式：/dev/ 前綴 → 免 token、讀寫独立 dev 庫（/dev/api → 3083）✓ prod 不动。
const DEV = typeof location !== "undefined" && location.pathname.startsWith("/dev/");
const EXP_KEY = DEV ? "tydora-dev-expanded" : "tydora-expanded";
const POS_KEY = DEV ? "tydora-dev-pos" : "tydora-pos";
// 侧栏布局记忆（开合＋宽度），语义同桌面 zmd-sidebar-width / zmd-right-sidebar-*
const SIDE_KEY = DEV ? "tydora-dev-side" : "tydora-side";
// 与桌面 Sidebar.tsx 同一组常量（手柄与探出条共用，避免两处数字漂移）
const SIDE_MIN_W = 180;
const SIDE_MAX_W = 800;
// 松手时实时宽度低于此值 → 收起，且不写宽度（保留记忆值供下次拉出）
const SIDE_COLLAPSE_W = 120;
// 「算拖动」的位移阈值：col-resize 光标下按下后手往往带几像素位移，太小会把点击误判成拖动
const SIDE_DRAG_PX = 10;
type SideCfg = { lo: boolean; ro: boolean; lw: number; rw: number };
function loadSideCfg(): SideCfg {
  const def: SideCfg = { lo: true, ro: true, lw: 240, rw: 280 };
  try {
    const p = JSON.parse(localStorage.getItem(SIDE_KEY) || "{}");
    return {
      lo: typeof p.lo === "boolean" ? p.lo : def.lo,
      ro: typeof p.ro === "boolean" ? p.ro : def.ro,
      lw: Number.isFinite(p.lw) ? Math.max(SIDE_MIN_W, Math.min(SIDE_MAX_W, p.lw)) : def.lw,
      rw: Number.isFinite(p.rw) ? Math.max(SIDE_MIN_W, Math.min(SIDE_MAX_W, p.rw)) : def.rw,
    };
  } catch { return def; }
}
const API_BASE = DEV ? "/dev/api" : "/api";
// 圖片 /assets/ 前綴的顯示層 base（dev 与 prod 各自 alias 到同一份 assets）
(window as any).__blogAssetsBase = DEV ? "/dev/assets" : "/assets";
function getGuest(): string {
  let g = localStorage.getItem(GUEST_KEY) || "";
  if (!g) {
    // HTTP 非安全上下文無 crypto.randomUUID → fallback getRandomValues ✓
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") g = crypto.randomUUID();
    else {
      const b = crypto.getRandomValues(new Uint8Array(16));
      g = [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + x.toString(16).padStart(2, "0")).join("");
    }
    localStorage.setItem(GUEST_KEY, g);
  }
  return g;
}
function getToken(): string {
  if (DEV) return "dev-no-auth";
  let t = localStorage.getItem(TOKEN_KEY) || "";
  if (!t) { t = (window.prompt("博客管理 token（服务器 /root/blog/token）") || "").trim(); if (t) localStorage.setItem(TOKEN_KEY, t); }
  return t;
}
async function api(method: string, path: string, body?: unknown): Promise<any> {
  const url = path.startsWith("/api") ? API_BASE + path.slice(4) : path;
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${getToken()}` };
  if (DEV) headers["x-guest-id"] = getGuest();
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}
type Note = { slug: string; title: string; updated: number; published: boolean; protected?: boolean; owner?: string };
type TreeNode = { name: string; path: string; children: TreeNode[]; note?: Note };
function buildTree(notes: Note[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirs = new Map<string, TreeNode>();
  const sorted = [...notes].sort((a, b) => a.slug.localeCompare(b.slug, "zh-Hans-CN"));
  for (const n of sorted) {
    const parts = n.slug.split("/");
    let level = root;
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? acc + "/" + parts[i] : parts[i];
      let d = dirs.get(acc);
      if (!d) { d = { name: parts[i], path: acc, children: [] }; dirs.set(acc, d); level.push(d); }
      level = d.children;
    }
    level.push({ name: parts[parts.length - 1], path: n.slug, children: [], note: n });
  }
  const sortLevel = (ls: TreeNode[]) => {
    ls.sort((a, b) => (!!a.note === !!b.note) ? a.name.localeCompare(b.name, "zh-Hans-CN") : (a.note ? 1 : -1));
    ls.forEach((n) => sortLevel(n.children));
  };
  sortLevel(root);
  return root;
}
type Toast = { id: number; text: string; type: "success" | "info" | "danger" };
const hhmmss = (d: Date) => d.toTimeString().slice(0, 8);
const relTime = (ts: number) => {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return "刚刚";
  if (s < 3600) return Math.floor(s / 60) + " 分钟前";
  if (s < 86400) return Math.floor(s / 3600) + " 小时前";
  return Math.floor(s / 86400) + " 天前";
};
const COLORS = ["#f6d679", "#e06c75", "#98c379", "#61afef", "#c678dd", "#56b6c2", "#d19a66", "#abb2bf", "#ff7b72", "#7ee787", "#79c0ff", "#ffa657"];
const HILITES = ["#f6d679", "#e0af68", "#9ece6a", "#7aa2f7", "#bb9af7", "#f7768e"];

function ToolbarBtn({ icon: Icon, label, title, onClick, active }: { icon?: any; label?: string; title: string; onClick: () => void; active?: boolean }) {
  return (
    <button title={title} onClick={onClick}
      className={`px-2 py-1.5 rounded-md flex items-center gap-1 text-xs transition-colors cursor-pointer ${active ? "text-[var(--accent)] bg-[var(--bg-hover)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"}`}>
      {Icon && <Icon className="w-3.5 h-3.5" />}
      {label && <span className="font-mono text-[11px]">{label}</span>}
    </button>
  );
}

export default function Dashboard() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [active, setActive] = useState("");
  const [md, setMd] = useState("");
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<"wysiwym" | "source">("wysiwym");
  const [ctxPos, setCtxPos] = useState<{ x: number; y: number } | null>(null);
  const [xhsOpen, setXhsOpen] = useState(false);
  const [frOpen, setFrOpen] = useState(false);
  const [frShowReplace, setFrShowReplace] = useState(false);
  const [frQuery, setFrQuery] = useState("");
  const [frReplace, setFrReplace] = useState("");
  const [frIdx, setFrIdx] = useState(0);
  const [ac, setAc] = useState<{ kind: "wiki" | "tag"; query: string; x: number; y: number; from: number } | null>(null);
  const [tagPanel, setTagPanel] = useState<string | null>(null);
  const [backlinksOpen, setBacklinksOpen] = useState(false);
  // Ctrl+/ （桌面 toggle-mode 同款）：IR ↔ 源碼
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        setCtxPos(null);
        capturePos(activeRef.current, modeRef.current);
        setMode((m) => (m === "wysiwym" ? "source" : "wysiwym"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { setCtxPos(null); }, [active, mode]);
  const [sideCfg] = useState(loadSideCfg);
  const [leftOpen, setLeftOpen] = useState(sideCfg.lo);
  const [rightOpen, setRightOpen] = useState(sideCfg.ro);
  const [leftWidth, setLeftWidth] = useState(sideCfg.lw);
  const [rightWidth, setRightWidth] = useState(sideCfg.rw);
  useEffect(() => { try { localStorage.setItem(SIDE_KEY, JSON.stringify({ lo: leftOpen, ro: rightOpen, lw: leftWidth, rw: rightWidth })); } catch {} }, [leftOpen, rightOpen, leftWidth, rightWidth]);
  // ── 侧栏边界拖动（迁自桌面 App.tsx startSidebarPull）：拉出 / 压回 / 调宽三种手感统一 ──
  // 折叠态：编辑器边缘按下往外拖 = 跟手拉出（拖过阈值才展开）；只按一下 = 展开到记忆宽度。
  // 展开态：拖 = 调宽；压到收起阈值以下松手 = 收起；只按一下 = 收起（保留点边界收起的手感）。
  // 拖动期间的宽度只活在 pullWidth 里，不写回 leftWidth/rightWidth —— 避免把「拖到一半」的值持久化。
  const [pulling, setPulling] = useState<{ side: "left" | "right"; startX: number; startWidth: number; wasCollapsed: boolean } | null>(null);
  const [pullWidth, setPullWidth] = useState(0);
  const pullWidthRef = useRef(0);
  const pullMovedRef = useRef(false);
  const pullExpandedRef = useRef(false);
  const startSidebarPull = useCallback(
    (side: "left" | "right") => (e: React.MouseEvent) => {
      e.preventDefault();
      const wasCollapsed = side === "left" ? !leftOpen : !rightOpen;
      const startWidth = wasCollapsed ? 0 : side === "left" ? leftWidth : rightWidth;
      pullMovedRef.current = false;
      pullExpandedRef.current = !wasCollapsed;
      pullWidthRef.current = startWidth;
      setPullWidth(startWidth);
      setPulling({ side, startX: e.clientX, startWidth, wasCollapsed });
    },
    [leftOpen, rightOpen, leftWidth, rightWidth],
  );
  useEffect(() => {
    if (!pulling) return;
    const onMove = (e: MouseEvent) => {
      const delta = e.clientX - pulling.startX;
      if (Math.abs(delta) >= SIDE_DRAG_PX) pullMovedRef.current = true;
      // 左栏往右、右栏往左才是「变宽 / 拉出来」
      const outward = pulling.side === "left" ? delta : -delta;
      const live = Math.max(0, Math.min(SIDE_MAX_W, pulling.startWidth + outward));
      // 折叠态：真的开始拖了才展开（只按一下时不闪一条 0 宽的侧栏）
      if (pulling.wasCollapsed && !pullExpandedRef.current && pullMovedRef.current) {
        pullExpandedRef.current = true;
        if (pulling.side === "left") setLeftOpen(true);
        else setRightOpen(true);
      }
      pullWidthRef.current = live;
      setPullWidth(live);
    };
    const onUp = () => {
      const live = pullWidthRef.current;
      const moved = pullMovedRef.current;
      const expanded = pullExpandedRef.current;
      const { side, wasCollapsed } = pulling;
      setPulling(null);
      if (!moved) {
        // 只按了一下：展开态 → 收起；折叠态 → 展开到记忆宽度（宽度交给 leftWidth/rightWidth）
        if (wasCollapsed) { if (side === "left") setLeftOpen(true); else setRightOpen(true); }
        else if (side === "left") setLeftOpen(false);
        else setRightOpen(false);
        return;
      }
      if (!expanded) return;
      if (live < SIDE_COLLAPSE_W) {
        // 压/拉得不够 → 收起（不写宽度，保留记忆值）
        if (side === "left") setLeftOpen(false);
        else setRightOpen(false);
      } else {
        const w = Math.max(SIDE_MIN_W, Math.min(SIDE_MAX_W, live));
        if (side === "left") setLeftWidth(w);
        else setRightWidth(w);
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [pulling]);
  const [rightTab, setRightTab] = useState<"toc" | "settings">("toc");
  const [filter, setFilter] = useState<"all" | "draft" | "published">("all");
  const [query, setQuery] = useState("");
  const [popover, setPopover] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [saveState, setSaveState] = useState<"saved" | "saving">("saved");
  const [lastSaved, setLastSaved] = useState("--:--:--");
  const [delOpen, setDelOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try { const raw = localStorage.getItem(EXP_KEY); return raw ? new Set<string>(JSON.parse(raw)) : new Set<string>(); } catch { return new Set<string>(); }
  });
  useEffect(() => { try { localStorage.setItem(EXP_KEY, JSON.stringify([...expanded])); } catch {} }, [expanded]);
  const saveTimer = useRef<number | null>(null);
  const cmRef = useRef<WebSourceHandle | null>(null);
  const mdRef = useRef(md); mdRef.current = md;
  const titleRef = useRef(title); titleRef.current = title;
  const activeRef = useRef(active); activeRef.current = active;
  const modeRef = useRef(mode); modeRef.current = mode;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const posRef = useRef<Record<string, { irPos?: number; srcPos?: number; irScroll?: number; srcScroll?: number }>>(
    (() => { try { return JSON.parse(localStorage.getItem(POS_KEY) || "{}"); } catch { return {}; } })()
  );
  const savePos = () => { try { localStorage.setItem(POS_KEY, JSON.stringify(posRef.current)); } catch {} };
  const capturePos = (slug: string, m: "wysiwym" | "source") => {
    if (!slug) return;
    const rec = (posRef.current[slug] ||= {});
    if (m === "source") {
      rec.srcPos = cmRef.current?.cursor() ?? 0;
      rec.srcScroll = (document.querySelector(".cm-scroller") as HTMLElement | null)?.scrollTop ?? 0;
    } else {
      const ed = liveEditor();
      rec.irPos = ed?.state.selection.head ?? 0;
      rec.irScroll = (document.querySelector(".tiptap-editor") as HTMLElement | null)?.scrollTop ?? scrollRef.current?.scrollTop ?? 0;
    }
    savePos();
  };
  useEffect(() => {
    const onUnload = () => capturePos(activeRef.current, modeRef.current);
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);
  // 復位：再次打開同一篇時，光标與滾動回到上次位置；首次打開保持开头／頂部
  useEffect(() => {
    let tries = 0;
    const t = window.setInterval(() => {
      tries++;
      const rec = posRef.current[active];
      if (!rec || tries > 40) { window.clearInterval(t); return; }
      if (mode === "source") {
        const cm = cmRef.current;
        if (cm) {
          const p = rec.srcPos ?? 0;
          cm.select(p, p);
          const sc = document.querySelector(".cm-scroller") as HTMLElement | null;
          if (sc) sc.scrollTop = rec.srcScroll ?? 0;
          window.clearInterval(t);
        }
      } else {
        const ed = liveEditor();
        if (ed) {
          const p = Math.min(rec.irPos ?? 0, ed.state.doc.content.size);
          ed.commands.setTextSelection(p);
          const sc = (document.querySelector(".tiptap-editor") as HTMLElement | null) ?? scrollRef.current;
          if (sc) sc.scrollTop = rec.irScroll ?? 0;
          window.clearInterval(t);
        }
      }
    }, 50);
    return () => window.clearInterval(t);
  }, [active, mode]);

  const toast = useCallback((text: string, type: Toast["type"] = "success") => {
    const id = Date.now() + Math.random();
    setToasts((p) => [...p, { id, text, type }]);
    window.setTimeout(() => setToasts((p) => p.filter((t) => t.id !== id)), 3200);
  }, []);

  const refresh = useCallback(async () => {
    const list = await api("GET", "/api/notes");
    setNotes(list);
    return list;
  }, []);
  const open = useCallback(async (slug: string) => {
    capturePos(activeRef.current, modeRef.current);
    const n = await api("GET", encodeURI("/api/notes/" + slug));
    setActive(slug); setMd(n.md); setTitle(n.title);
  }, []);
  useEffect(() => {
    refresh().then((l) => {
      // 博客前端「编辑此文」深链：?file=<slug> 直接打开指定篇（无则回首篇）
      const want = new URLSearchParams(location.search).get("file") || "";
      if (want && l.some((n: { slug: string }) => n.slug === want)) open(want);
      else if (l[0]) open(l[0].slug);
    }).catch((e) => toast("加载失败：" + e.message, "danger"));
  }, []);

  const scheduleSave = useCallback((nextMd: string, nextTitle?: string) => {
    if (readOnlyRef.current) return;
    setSaveState("saving");
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      try {
        await api("PUT", encodeURI("/api/notes/" + activeRef.current), { title: nextTitle ?? titleRef.current, md: nextMd });
        setSaveState("saved"); setLastSaved(hhmmss(new Date()));
        refresh();
      } catch (e) { setSaveState("saved"); toast("保存失败：" + (e as Error).message, "danger"); }
    }, 700);
  }, [refresh, toast]);

  const onEditorChange = (next: string) => { setMd(next); scheduleSave(next); };
  const onSourceChange = (v: string) => { setMd(v); scheduleSave(v); };

  // 雙链／標籤索引：以 web 庫全部筆記內容重建（純內存，不碰 Tauri fs）
  const notesRef = useRef(notes); notesRef.current = notes;
  useEffect(() => {
    let dead = false;
    (async () => {
      const full = await Promise.all(notes.map(async (n) => {
        if ((n as any).md) return n;
        try { return await api("GET", encodeURI("/api/notes/" + n.slug)); } catch { return n; }
      }));
      if (dead) return;
      LinkIndexService.clear();
      TagIndexService.clear();
      for (const n of full) {
        const content = (n as any).md ?? "";
        LinkIndexService.addFileLinksInternal(n.slug, n.title, content);
        TagIndexService.addFileTagsInternalSync(n.slug, content);
      }
    })();
    return () => { dead = true; };
  }, [notes]);

  // 雙链／標籤：點擊跳轉、觸發補全
  useEffect(() => {
    const onWikiClick = (e: Event) => {
      const note = decodeURIComponent((e as CustomEvent).detail?.noteName ?? "");
      const target = notesRef.current.find((n) => n.title === note || n.slug === note || n.slug.endsWith("/" + note));
      if (target) open(target.slug);
    };
    const onTagClick = (e: Event) => { setTagPanel((e as CustomEvent).detail?.tag ?? null); };
    const onWikiTrigger = (e: Event) => { const d = (e as CustomEvent).detail; setAc({ kind: "wiki", query: d.query, x: d.screenPosition?.x ?? 0, y: d.screenPosition?.y ?? 0, from: d.editorPosition }); };
    const onTagTrigger = (e: Event) => { const d = (e as CustomEvent).detail; setAc({ kind: "tag", query: d.query, x: d.screenPosition?.x ?? 0, y: d.screenPosition?.y ?? 0, from: d.editorPosition }); };
    window.addEventListener("wiki-link-click", onWikiClick);
    window.addEventListener("tag-click", onTagClick);
    window.addEventListener("wiki-link-trigger", onWikiTrigger);
    window.addEventListener("tag-trigger", onTagTrigger);
    return () => {
      window.removeEventListener("wiki-link-click", onWikiClick);
      window.removeEventListener("tag-click", onTagClick);
      window.removeEventListener("wiki-link-trigger", onWikiTrigger);
      window.removeEventListener("tag-trigger", onTagTrigger);
    };
  }, [open]);
  const acSelect = (value: string) => {
    if (!ac) return;
    const ed = liveEditor();
    const text = ac.kind === "wiki" ? `[[${value}]]` : `#${value}`;
    if (ed) {
      const head = ed.state.selection.head;
      ed.chain().focus().deleteRange({ from: ac.from, to: head }).insertContent(text).run();
    }
    setAc(null);
  };
  const onTitleChange = (t: string) => { setTitle(t); scheduleSave(mdRef.current, t); };

  const filtered = useMemo(() => notes.filter((n) =>
    (filter === "all" || (filter === "published") === n.published) &&
    (!query || n.title.toLowerCase().includes(query.toLowerCase()) || n.slug.toLowerCase().includes(query.toLowerCase()))
  ), [notes, filter, query]);
  const cur = notes.find((n) => n.slug === active);
  const readOnly = !!cur && (!!cur.protected || (!!cur.owner && cur.owner !== getGuest()));
  const readOnlyRef = useRef(readOnly); readOnlyRef.current = readOnly;
  const tree = useMemo(() => buildTree(notes), [notes]);
  const treeMode = !query && filter === "all";
  const toggleDir = (path: string) => setExpanded((p) => { const n = new Set(p); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  const renderTree = (nodes: TreeNode[], depth: number): React.ReactNode[] => nodes.map((n) => {
    if (n.note) {
      const isAct = n.note.slug === active;
      return (
        <button key={n.path} onClick={() => open(n.note!.slug)} title={n.note.slug}
          className={`w-full text-left pr-2 py-1.5 rounded-md flex items-center gap-1.5 transition-colors cursor-pointer ${isAct ? "bg-[var(--bg-surface)] text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"}`}
          style={{ paddingLeft: depth * 14 + 8 }}>
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${n.note.published ? "bg-[#9ece6a]" : "bg-[var(--text-tertiary)]"}`} />
          <FileText className="w-3.5 h-3.5 shrink-0 opacity-60" />
          <span className="text-xs truncate flex-1">{n.note.title || n.name}</span>
          {n.note.protected && <Lock className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />}
          <span className="text-[10px] shrink-0 opacity-70">{relTime(n.note.updated)}</span>
        </button>
      );
    }
    const open_ = expanded.has(n.path);
    const count = (function cnt(x: TreeNode): number { return x.note ? 1 : x.children.reduce((a, c) => a + cnt(c), 0); })(n);
    return (
      <div key={n.path}>
        <button onClick={() => toggleDir(n.path)} title={n.path}
          className="w-full text-left pr-2 py-1.5 rounded-md flex items-center gap-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          style={{ paddingLeft: depth * 14 + 4 }}>
          {open_ ? <ChevronDown className="w-3 h-3 shrink-0" /> : <ChevronRight className="w-3 h-3 shrink-0" />}
          {open_ ? <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" /> : <Folder className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />}
          <span className="truncate flex-1 font-medium">{n.name}</span>
          <span className="text-[10px] opacity-70">{count}</span>
        </button>
        {open_ && <div className="space-y-0.5">{renderTree(n.children, depth + 1)}</div>}
      </div>
    );
  });
  const toc = useMemo(() => {
    const out: { level: number; text: string }[] = [];
    for (const m of md.matchAll(/^(#{1,3})\s+(.+)$/gm)) out.push({ level: m[1].length, text: m[2].trim() });
    return out;
  }, [md]);

  // ── 工具欄動作：源码模式包選區；即時渲染模式走 TipTap 命令 ──
  const liveEditor = (): any => {
    for (const el of Array.from(document.querySelectorAll(".ProseMirror"))) {
      const ed = (el as any).editor;
      if (ed && !el.classList.contains("tiptap-export-content")) return ed;
    }
    return null;
  };
  // 導出克隆：web _live ruby 節點文本含重複讀音（測量殘留），克隆時歸一為 base＋單讀音，
  // 並以 canvas 實測 px 寬覆蓋 em 估值，免卡片注音重複／寬度失真。僅顯示層，不碰序列化。
  const cloneForExport = (): HTMLElement | null => {
    const d = liveEditor()?.view?.dom;
    if (!d) return null;
    const c = d.cloneNode(true) as HTMLElement;
    const cs = getComputedStyle(d);
    const ctx = document.createElement("canvas").getContext("2d");
    if (ctx) ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
    c.querySelectorAll<HTMLElement>(".md-ruby[data-rt]").forEach((el) => {
      const rt = (el.getAttribute("data-rt") ?? "").trim();
      let t = el.textContent ?? "";
      while (rt && t.endsWith(rt)) t = t.slice(0, t.length - rt.length);
      el.textContent = t;
      if (ctx) {
        el.style.setProperty("--ruby-base-w", `${ctx.measureText(t).width.toFixed(2)}px`);
        el.style.setProperty("--ruby-rt-w", `${(ctx.measureText(rt).width + 2).toFixed(2)}px`);
      }
    });
    return c;
  };
  // ── 查找／替換（Ctrl+F / Ctrl+H）：一律在 Markdown 原文匹配（同桌面口徑）──
  const frMatches = useMemo(() => (frOpen && frQuery ? findMarkdownMatches(md, frQuery) : []), [frOpen, frQuery, md]);
  useEffect(() => {
    const ed = liveEditor();
    if (!ed) return;
    if (frOpen && frQuery) ed.commands.setSearchHighlight(frQuery);
    else ed.commands.clearSearchHighlight();
  }, [frOpen, frQuery, mode, active]);
  const frGoto = (i: number) => {
    if (!frMatches.length) return;
    const n = ((i % frMatches.length) + frMatches.length) % frMatches.length;
    setFrIdx(n);
    const m = frMatches[n];
    if (mode === "source") { cmRef.current?.select(m.mdFrom, m.mdTo); return; }
    const ed = liveEditor();
    if (!ed) return;
    const map = getCachedPositionMap(ed);
    const from = mdOffsetToPmPos(map, m.mdFrom);
    const to = mdOffsetToPmPos(map, m.mdTo);
    ed.commands.setTextSelection({ from, to });
    ed.commands.scrollIntoView();
    ed.commands.setSearchHighlightCurrent(m.mdFrom, m.mdTo);
  };
  const frApply = (next: string) => {
    setMd(next); scheduleSave(next);
    if (mode === "wysiwym") liveEditor()?.commands.setContent(next);
  };
  const frReplaceOne = () => {
    const m = frMatches[frIdx];
    if (!m) return;
    frApply(md.slice(0, m.mdFrom) + frReplace + md.slice(m.mdTo));
  };
  const frReplaceAll = () => {
    if (!frMatches.length) return;
    let out = md;
    for (let i = frMatches.length - 1; i >= 0; i--) {
      const m = frMatches[i];
      out = out.slice(0, m.mdFrom) + frReplace + out.slice(m.mdTo);
    }
    frApply(out);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) { e.preventDefault(); setFrOpen(true); setFrShowReplace(false); }
      else if ((e.ctrlKey || e.metaKey) && (e.key === "h" || e.key === "H")) { e.preventDefault(); setFrOpen(true); setFrShowReplace(true); }
      else if (e.key === "Escape" && frOpen) { setFrOpen(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [frOpen]);
  const wrapSource = (pre: string, suf: string, ph: string) => { cmRef.current?.wrap(pre, suf, ph); };
  const insertSource = (t: string) => { cmRef.current?.insert(t); };
  const fmt = (kind: string) => {
    if (mode === "source") {
      const map: Record<string, [string, string, string]> = { bold: ["**", "**", "粗体文字"], italic: ["*", "*", "斜体文字"], strike: ["~~", "~~", "删除文字"], code: ["`", "`", "code"] };
      const [p, s, ph] = map[kind]; wrapSource(p, s, ph); return;
    }
    const ed = liveEditor(); if (!ed) return;
    const c = ed.chain().focus();
    ({ bold: () => c.toggleBold(), italic: () => c.toggleItalic(), strike: () => c.toggleStrike(), code: () => c.toggleCode() } as any)[kind]().run();
  };
  const block = (kind: string, lvl?: number) => {
    if (mode === "source") {
      const map: Record<string, string> = { h: "#".repeat(lvl || 1) + " ", bullet: "- ", ordered: "1. ", task: "- [ ] ", quote: "> ", codeblock: "```ts\nconst x = 42;\n```", table: "| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |" };
      insertSource(map[kind]); return;
    }
    const ed = liveEditor(); if (!ed) return;
    const c = ed.chain().focus();
    if (kind === "h") c.toggleHeading({ level: lvl || 1 }).run();
    else if (kind === "bullet") c.toggleBulletList().run();
    else if (kind === "ordered") c.toggleOrderedList().run();
    else if (kind === "task") c.toggleTaskList().run();
    else if (kind === "quote") c.toggleBlockquote().run();
    else if (kind === "codeblock") c.toggleCodeBlock().run();
    else if (kind === "table") c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
  };
  const math = (blockMath: boolean) => {
    const latex = window.prompt(blockMath ? "LaTeX（块级）" : "LaTeX（行内）", blockMath ? "tag \\leftarrow \\{0,1\\}^\\lambda" : "q=(1-f)n");
    if (!latex) return;
    if (mode === "source") { insertSource(blockMath ? `$$\n${latex}\n$$` : `$${latex}$`); return; }
    const ed = liveEditor(); if (!ed) return;
    ed.chain().focus().insertContent({ type: blockMath ? "blockMath" : "inlineMath", attrs: { latex } }).run();
  };
  const template = (t: string) => { if (mode === "source") insertSource(t); else liveEditor()?.chain().focus().insertContent(t).run(); };

  const handleCreate = async () => {
    const slug = (window.prompt("新文章 slug（可含中文/子目录）") || "").trim();
    if (!slug) return;
    try { await api("PUT", encodeURI("/api/notes/" + slug), { title: slug, md: "# " + slug + "\n\n" }); await refresh(); open(slug); toast("已创建新草稿", "info"); }
    catch (e) { toast("创建失败：" + (e as Error).message, "danger"); }
  };
  const handlePublish = async () => {
    if (!active) return;
    try {
      await api("PUT", encodeURI("/api/notes/" + active), { title, md });
      let dom: HTMLElement; let temp: Editor | null = null;
      const live = liveEditor();
      if (mode === "wysiwym" && live) dom = live.view.dom.cloneNode(true) as HTMLElement;
      else {
        temp = new Editor({ extensions: buildWebExtensions(), content: md });
        dom = temp.view.dom.cloneNode(true) as HTMLElement;
      }
      const { cleanup } = prepareExportElement(dom, "black-yellow", false, title);
      for (const [k, v] of Object.entries(CODE_THEME_VARS)) dom.style.setProperty(k, v);
      const html = buildHtmlDoc(dom, collectDocumentCSS(), "black-yellow", title);
      cleanup(); temp?.destroy();
      const r = await api("POST", "/api/publish", { slug: active, title, html });
      toast(`《${title || active}》已构建并发布`, "success");
      refresh();
      void r;
    } catch (e) { toast("发布失败：" + (e as Error).message, "danger"); }
  };
  const handleDelete = async () => {
    setDelOpen(false);
    try { await api("DELETE", encodeURI("/api/notes/" + active)); const l = await refresh(); if (l[0]) open(l[0].slug); else { setActive(""); setMd(""); setTitle(""); } toast("已删除文章", "danger"); }
    catch (e) { toast("删除失败：" + (e as Error).message, "danger"); }
  };
  const handleExport = () => {
    const doc = { format: "tydora", version: 1, title, created: Date.now(), updated: Date.now(), body: md };
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = (active || "post") + ".tydora"; a.click();
    URL.revokeObjectURL(a.href); toast("已导出 .tydora", "success");
  };
  const handleCopy = async () => {
    try { await navigator.clipboard.writeText(md); toast("已复制源码到剪贴板", "info"); }
    catch { toast("复制失败，请手动全选复制", "danger"); }
  };

  const sep = <div className="h-4 w-px bg-[var(--border)] mx-1.5" />;
  return (
    <div className="dash-shell h-screen w-screen flex overflow-hidden bg-[var(--bg-primary)] text-[var(--text-primary)] text-sm" onClick={() => popover && setPopover(null)}>
      {/* 1. LEFT SIDAR */}
      <aside style={{ width: leftOpen ? (pulling?.side === "left" ? pullWidth : leftWidth) : 0 }}
        className={`side-left relative shrink-0 bg-[var(--bg-secondary)] border-r border-[var(--border)] flex flex-col transition-all duration-200 ease-out overflow-hidden ${leftOpen ? "opacity-100" : "opacity-0 border-r-0"}${pulling?.side === "left" ? " resizing" : ""}${leftOpen && pulling?.side === "left" && pullWidth < SIDE_MIN_W ? " pushing-in" : ""}`}>
        {leftOpen && <div className="side-handle left" title="拖动调宽 · 单击收起" onMouseDown={startSidebarPull("left")} />}
        <div className="h-12 px-4 flex items-center justify-between border-b border-[var(--border)] shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-6 h-6 rounded-md bg-[var(--accent)] flex items-center justify-center shadow-sm">
              <Sparkles className="w-3.5 h-3.5 text-[var(--bg-secondary)]" />
            </div>
            <span className="font-semibold text-sm tracking-tight">Tydora Blog</span>
          </div>
          <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-hover)] ${DEV ? "text-[var(--danger)] font-bold" : "text-[var(--text-secondary)]"}`}>{DEV ? "DEV" : "v2.0"}</span>
        </div>
        <div className="p-3 space-y-2.5 shrink-0">
          <button onClick={handleCreate} className="w-full py-2 px-3 rounded-lg bg-[var(--accent)] hover:opacity-90 text-[var(--bg-secondary)] font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors shadow-sm cursor-pointer">
            <Plus className="w-4 h-4 stroke-[2.5]" /><span>新建文章</span>
          </button>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索标题或 slug..."
              className="w-full bg-[var(--bg-input)] text-xs placeholder-[var(--text-tertiary)] pl-8 pr-2.5 py-1.5 rounded-md border border-[var(--border)] focus:outline-none focus:border-[var(--accent)] transition-colors" />
          </div>
          <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border)]">
            {([["all", "全部"], ["draft", "草稿"], ["published", "已发布"]] as const).map(([k, label]) => (
              <button key={k} onClick={() => setFilter(k)}
                className={`py-1 text-[11px] rounded-md font-medium transition-colors cursor-pointer ${filter === k ? "bg-[var(--bg-surface)] text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-1">
          {treeMode ? (
            tree.length === 0 ? <div className="text-center py-8 text-xs text-[var(--text-secondary)]">没有找到匹配的文章</div> :
              <div className="space-y-0.5">{renderTree(tree, 0)}</div>
          ) : filtered.length === 0 ? <div className="text-center py-8 text-xs text-[var(--text-secondary)]">没有找到匹配的文章</div> :
            filtered.map((n) => (
              <button key={n.slug} onClick={() => open(n.slug)}
                className={`w-full text-left px-3 py-2.5 rounded-lg transition-all cursor-pointer ${n.slug === active ? "bg-[var(--bg-surface)] text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"}`}>
                <div className="flex items-center gap-2">
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${n.published ? "bg-[#9ece6a]" : "bg-[var(--text-tertiary)]"}`} title={n.published ? "已发布" : "草稿"} />
                  <span className="text-xs font-medium truncate flex-1">{n.title || "未命名文章"}</span>
                  {n.protected && <Lock className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />}
                </div>
                <div className="mt-1.5 pl-3.5 flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span className="font-mono truncate max-w-[115px]">{n.slug}</span>
                  <span className="shrink-0">{relTime(n.updated)}</span>
                </div>
              </button>
            ))}
        </div>
        <div className="px-3.5 py-2.5 border-t border-[var(--border)] flex items-center justify-between text-[11px] text-[var(--text-secondary)] shrink-0">
          <span className="flex items-center gap-1.5"><Keyboard className="w-3.5 h-3.5" /><span>{notes.length} 篇</span></span>
          <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-hover)]">⌘ \</kbd>
        </div>
      </aside>

      {/* 2. CENTER */}
      <main className="flex-1 flex flex-col min-w-0 bg-[var(--bg-primary)] relative">
        {/* 侧栏边界热区（迁自桌面 editor-edge-grab / editor-edge-reveal）：
            展开态 grab = 拖调宽 / 单击收起；折叠态 reveal = 拖拉出 / 单击展开。
            z-8 低于 header(z-20)/toolbar(z-10)，顶栏一带仍由顶栏优先响应。 */}
        {leftOpen && <div className="edge-grab left" title="收起侧栏" onMouseDown={startSidebarPull("left")} />}
        {rightOpen && <div className="edge-grab right" title="收起侧栏" onMouseDown={startSidebarPull("right")} />}
        {!leftOpen && <div className="edge-reveal left" title="展开侧栏" onMouseDown={startSidebarPull("left")} />}
        {!rightOpen && <div className="edge-reveal right" title="展开侧栏" onMouseDown={startSidebarPull("right")} />}
        <header className="h-12 px-4 border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button onClick={() => setLeftOpen((p) => !p)} title="切换左侧文章栏" className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"><PanelLeft className="w-4 h-4" /></button>
            <div className="h-4 w-px bg-[var(--border)]" />
            <div className="flex items-center gap-2 text-xs">
              {saveState === "saving" ? (<><span className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse" /><span className="text-[var(--accent)]">保存中...</span></>)
                : (<><span className="w-2 h-2 rounded-full bg-[#9ece6a]" /><span className="text-[var(--text-secondary)] hidden sm:inline">已保存 <span className="font-mono">{lastSaved}</span></span></>)}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center p-0.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)]">
              {([["wysiwym", "即时渲染"], ["source", "源码"]] as const).map(([k, label]) => (
                <button key={k} onClick={() => { capturePos(activeRef.current, mode); setMode(k); }} title={label}
                  className={`group relative px-2 py-1 rounded-md transition-colors cursor-pointer ${mode === k ? "bg-[var(--bg-surface)] text-[var(--accent)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}>
                  {k === "wysiwym" ? (
                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="4" y="2" width="16" height="20" rx="2" />
                      <path d="M8 7h8" strokeWidth="3" />
                      <path d="M8 12h8" />
                      <path d="M8 16h5" />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="4" y="2" width="16" height="20" rx="2" />
                      <path d="M9.5 9.5 7.5 12l2 2.5" />
                      <path d="M14.5 9.5l2 2.5-2 2.5" />
                      <path d="M13 8.5l-2 7" />
                    </svg>
                  )}
                  <span className="mode-tip pointer-events-none absolute left-1/2 top-full z-50 mt-1 -translate-x-1/2 whitespace-nowrap rounded border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] opacity-0 shadow-lg transition-opacity">{label}</span>
                </button>
              ))}
            </div>
            <button onClick={() => window.open(DEV ? "/dev/" : "/", "_blank")} className="px-2.5 py-1.5 rounded-md text-xs font-medium hover:bg-[var(--bg-hover)] flex items-center gap-1.5 transition-colors cursor-pointer"><Eye className="w-3.5 h-3.5" /><span className="hidden md:inline">前台</span></button>
            <button onClick={() => setBacklinksOpen((p) => !p)} title="反向链接与出链" className={`p-1.5 rounded-md transition-colors cursor-pointer ${backlinksOpen ? "text-[var(--accent)] bg-[var(--bg-hover)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"}`}><Link2 className="w-4 h-4" /></button>
            <button onClick={() => setTagPanel(tagPanel ? null : "")} title="标签面板" className={`p-1.5 rounded-md transition-colors cursor-pointer ${tagPanel !== null ? "text-[var(--accent)] bg-[var(--bg-hover)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"}`}><Hash className="w-4 h-4" /></button>
            <button onClick={handlePublish} disabled={readOnly} className={`px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--accent)] hover:opacity-90 text-[var(--bg-secondary)] flex items-center gap-1.5 transition-colors cursor-pointer ${readOnly ? "opacity-40 pointer-events-none" : ""}`}><Send className="w-3.5 h-3.5" /><span>发布</span></button>
            <button onClick={() => setRightOpen((p) => !p)} title="切换右侧大纲与设置" className={`p-1.5 rounded-md transition-colors cursor-pointer ${rightOpen ? "text-[var(--accent)] bg-[var(--bg-hover)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"}`}><PanelRight className="w-4 h-4" /></button>
            <div className="relative" onClick={(e) => e.stopPropagation()}>
              <button onClick={() => setPopover(popover === "more" ? null : "more")} title="更多操作" className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"><MoreHorizontal className="w-4 h-4" /></button>
              {popover === "more" && (
                <div className="absolute right-0 mt-2 w-44 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] shadow-xl py-1.5 z-40">
                  <button onClick={() => { setPopover(null); setXhsOpen(true); }} disabled={readOnly || !active} className={`w-full px-3 py-2 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer ${readOnly || !active ? "opacity-40 pointer-events-none" : ""}`}><Sparkles className="w-3.5 h-3.5 text-[var(--text-secondary)]" /><span>小红书卡片</span></button>
                  <button onClick={() => { setPopover(null); handleExport(); }} className="w-full px-3 py-2 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"><Download className="w-3.5 h-3.5 text-[var(--text-secondary)]" /><span>导出 .tydora</span></button>
                  <button onClick={() => { setPopover(null); handleCopy(); }} className="w-full px-3 py-2 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"><Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" /><span>复制源码</span></button>
                  <div className="my-1 border-t border-[var(--border)]" />
                  <button onClick={() => { setPopover(null); setDelOpen(true); }} disabled={readOnly} className={`w-full px-3 py-2 text-left text-xs text-[var(--danger)] hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer ${readOnly ? "opacity-40 pointer-events-none" : ""}`}><Trash2 className="w-3.5 h-3.5" /><span>删除文章</span></button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Toolbar */}
        <div className={`px-4 py-1.5 border-b border-[var(--border)] bg-[var(--bg-secondary)] flex items-center gap-1 flex-wrap shrink-0 z-10 ${readOnly ? "pointer-events-none opacity-40" : ""}`} onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-0.5">
            <ToolbarBtn icon={Bold} title="粗体 (Ctrl+B)" onClick={() => fmt("bold")} />
            <ToolbarBtn icon={Italic} title="斜体 (Ctrl+I)" onClick={() => fmt("italic")} />
            <ToolbarBtn icon={Strikethrough} title="删除线" onClick={() => fmt("strike")} />
            <ToolbarBtn icon={Code} title="行内代码 (Ctrl+E)" onClick={() => fmt("code")} />
          </div>
          {sep}
          <div className="flex items-center gap-0.5 relative">
            <button onClick={() => setPopover(popover === "heading" ? null : "heading")} title="标题级别" className="px-2 py-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-1 text-xs transition-colors cursor-pointer"><Heading className="w-3.5 h-3.5" /><ChevronDown className="w-3 h-3" /></button>
            {popover === "heading" && (
              <div className="absolute left-0 top-full mt-1.5 w-32 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] shadow-xl py-1 z-30">
                {[1, 2, 3].map((l) => (
                  <button key={l} onClick={() => { setPopover(null); block("h", l); }} className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center justify-between cursor-pointer"><span className="font-semibold">标题 H{l}</span><span className="font-mono text-[10px] text-[var(--text-secondary)]">{"#".repeat(l)}</span></button>
                ))}
              </div>
            )}
            <ToolbarBtn icon={List} title="无序列表" onClick={() => block("bullet")} />
            <ToolbarBtn icon={ListOrdered} title="有序列表" onClick={() => block("ordered")} />
            <ToolbarBtn icon={CheckSquare} title="任务列表" onClick={() => block("task")} />
            <ToolbarBtn icon={Quote} title="引用块" onClick={() => block("quote")} />
          </div>
          {sep}
          <div className="flex items-center gap-0.5">
            <ToolbarBtn icon={FileCode} title="代码块" onClick={() => block("codeblock")} />
            <ToolbarBtn icon={Table} title="插入表格" onClick={() => block("table")} />
            <ToolbarBtn icon={Sigma} label="$" title="行内数学公式" onClick={() => math(false)} />
            <ToolbarBtn icon={Sigma} label="$$" title="块级数学公式" onClick={() => math(true)} />
          </div>
          {sep}
          <div className="flex items-center gap-0.5 relative">
            <ToolbarBtn icon={Waves} title="波浪下划线" onClick={() => template("{{Wavy|||波浪文字}}")} />
            <div className="relative">
              <ToolbarBtn icon={Palette} title="文字颜色" active={popover === "color"} onClick={() => setPopover(popover === "color" ? null : "color")} />
              {popover === "color" && (
                <div className="absolute left-0 top-full mt-1.5 p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] shadow-xl z-30 w-44">
                  <div className="text-[11px] text-[var(--text-secondary)] mb-2">选择文字颜色</div>
                  <div className="grid grid-cols-6 gap-1.5">
                    {COLORS.map((c) => <button key={c} title={c} onClick={() => { setPopover(null); template(`{{Color|${c}|彩色文字}}`); }} style={{ backgroundColor: c }} className="w-5 h-5 rounded-full hover:scale-110 transition-transform cursor-pointer ring-1 ring-white/20" />)}
                  </div>
                </div>
              )}
            </div>
            <div className="relative">
              <ToolbarBtn icon={Highlighter} title="高亮底色" active={popover === "hl"} onClick={() => setPopover(popover === "hl" ? null : "hl")} />
              {popover === "hl" && (
                <div className="absolute left-0 top-full mt-1.5 p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] shadow-xl z-30 w-44">
                  <div className="text-[11px] text-[var(--text-secondary)] mb-2">选择高亮底色</div>
                  <div className="grid grid-cols-6 gap-1.5">
                    {HILITES.map((c) => <button key={c} title={c} onClick={() => { setPopover(null); template(`{{Hilite|${c}|高亮文字}}`); }} style={{ backgroundColor: c }} className="w-5 h-5 rounded-full hover:scale-110 transition-transform cursor-pointer ring-1 ring-white/20" />)}
                  </div>
                </div>
              )}
            </div>
            <ToolbarBtn icon={Languages} title="日文注音" onClick={() => template("{{Ruby|漢字|かんじ}}")} />
          </div>
        </div>

        {/* Editor surface */}
        {readOnly && (
          <div className="px-4 py-1.5 text-[11px] text-[var(--accent)] bg-[var(--bg-secondary)] border-b border-[var(--border)] flex items-center gap-1.5 shrink-0">
            <Lock className="w-3 h-3" />只读展示篇／他人草稿：可浏览，不可修改。点「新建文章」创建你自己的可写篇。
          </div>
        )}
        <div ref={scrollRef} className="flex-1 overflow-y-auto">
          {!active ? <div className="text-center py-16 text-xs text-[var(--text-secondary)]">无文章，点「新建文章」。</div> :
            mode === "wysiwym" ? (
              <div className="h-full max-w-[860px] mx-auto" onContextMenu={(e) => { if (readOnly) return; e.preventDefault(); setCtxPos({ x: e.clientX, y: e.clientY }); }}>
                <WebEditor key={active} value={md} onChange={onEditorChange} showToolbar={false} editable={!readOnly} />
              </div>
            ) : (
              <div className="h-full max-w-[860px] mx-auto px-8 py-6">
                <WebSourceEditor ref={cmRef} key={active + ":src"} value={md} onChange={onSourceChange} readOnly={readOnly} />
              </div>
            )}
        </div>
        {frOpen && (
          <div className="absolute right-4 top-14 z-40 w-80 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] shadow-xl p-2 flex flex-col gap-1.5">
            <div className="flex items-center gap-1">
              <input autoFocus value={frQuery} onChange={(e) => { setFrQuery(e.target.value); setFrIdx(0); }}
                onKeyDown={(e) => { if (e.key === "Enter") frGoto(frIdx + (e.shiftKey ? -1 : 1)); }}
                placeholder="查找（Markdown 原文）" className="flex-1 px-2 py-1 rounded bg-[var(--bg-secondary)] border border-[var(--border)] text-xs focus:outline-none" />
              <span className="text-[10px] font-mono text-[var(--text-secondary)] shrink-0">{frMatches.length ? frIdx + 1 : 0}/{frMatches.length}</span>
              <button onClick={() => frGoto(frIdx - 1)} className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] text-xs cursor-pointer">↑</button>
              <button onClick={() => frGoto(frIdx + 1)} className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] text-xs cursor-pointer">↓</button>
              <button onClick={() => setFrOpen(false)} className="px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] text-xs cursor-pointer">✕</button>
            </div>
            {frShowReplace && (
              <div className="flex items-center gap-1">
                <input value={frReplace} onChange={(e) => setFrReplace(e.target.value)} placeholder="替换为"
                  className="flex-1 px-2 py-1 rounded bg-[var(--bg-secondary)] border border-[var(--border)] text-xs focus:outline-none" />
                <button onClick={frReplaceOne} className="px-2 py-1 rounded bg-[var(--bg-hover)] text-xs cursor-pointer">替换</button>
                <button onClick={frReplaceAll} className="px-2 py-1 rounded bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold cursor-pointer">全替</button>
              </div>
            )}
            {!frShowReplace && <button onClick={() => setFrShowReplace(true)} className="self-start text-[10px] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer">展开替换 (Ctrl+H)</button>}
          </div>
        )}
        {ac && ac.kind === "wiki" && (
          <WikiLinkAutocomplete query={ac.query} position={{ x: ac.x, y: ac.y }} onSelect={acSelect} onClose={() => setAc(null)} />
        )}
        {ac && ac.kind === "tag" && (
          <TagAutocomplete query={ac.query} position={{ x: ac.x, y: ac.y }} onSelect={acSelect} onClose={() => setAc(null)} />
        )}
        {backlinksOpen && (
          <div className="absolute right-4 top-14 z-40 w-72 max-h-[60vh] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] shadow-xl p-3">
            <div className="flex items-center justify-between mb-2"><span className="text-xs font-semibold">反向链接 / 出链</span><button onClick={() => setBacklinksOpen(false)} className="text-xs cursor-pointer">✕</button></div>
            <div className="text-[10px] text-[var(--text-secondary)] mb-1">反链（引用本篇）</div>
            {LinkIndexService.getBacklinks(title).length === 0 && <div className="text-[10px] text-[var(--text-secondary)] mb-2">无</div>}
            {LinkIndexService.getBacklinks(title).map((n) => (
              <button key={n} onClick={() => { const t = notes.find((x) => x.title === n || x.slug === n); if (t) open(t.slug); }} className="block w-full text-left px-2 py-1 rounded text-xs hover:bg-[var(--bg-hover)] cursor-pointer">{n}</button>
            ))}
            <div className="text-[10px] text-[var(--text-secondary)] mb-1 mt-2">出链（本篇引用）</div>
            {LinkIndexService.getOutlinks(active).length === 0 && <div className="text-[10px] text-[var(--text-secondary)]">无</div>}
            {LinkIndexService.getOutlinks(active).map((p) => (
              <button key={p} onClick={() => { const t = notes.find((x) => x.slug === p); if (t) open(t.slug); }} className="block w-full text-left px-2 py-1 rounded text-xs hover:bg-[var(--bg-hover)] cursor-pointer">{p}</button>
            ))}
          </div>
        )}
        {tagPanel !== null && (
          <div className="absolute right-4 top-14 z-40 w-72 max-h-[60vh] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] shadow-xl p-3">
            <div className="flex items-center justify-between mb-2"><span className="text-xs font-semibold">{tagPanel ? `#${tagPanel}` : "标签"}</span><button onClick={() => setTagPanel(null)} className="text-xs cursor-pointer">✕</button></div>
            {!tagPanel && TagIndexService.getAllTags().map((t) => (
              <button key={t} onClick={() => setTagPanel(t)} className="block w-full text-left px-2 py-1 rounded text-xs hover:bg-[var(--bg-hover)] cursor-pointer">#{t} <span className="text-[var(--text-secondary)]">({TagIndexService.getTagFiles(t).length})</span></button>
            ))}
            {!tagPanel && TagIndexService.getAllTags().length === 0 && <div className="text-[10px] text-[var(--text-secondary)]">无标签</div>}
            {tagPanel && TagIndexService.getTagFiles(tagPanel).map((p) => (
              <button key={p} onClick={() => { const t = notes.find((x) => x.slug === p); if (t) open(t.slug); }} className="block w-full text-left px-2 py-1 rounded text-xs hover:bg-[var(--bg-hover)] cursor-pointer">{p}</button>
            ))}
            {tagPanel && <button onClick={() => setTagPanel("")} className="mt-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer">← 全部标签</button>}
          </div>
        )}
        <WebContextMenu editor={liveEditor()} position={ctxPos} onClose={() => setCtxPos(null)} />
        <WebXhsPanel open={xhsOpen} onClose={() => setXhsOpen(false)} content={md} title={title} getContentElement={cloneForExport} />
      </main>

      {/* 3. RIGHT DRAWER */}
      <aside style={{ width: rightOpen ? (pulling?.side === "right" ? pullWidth : rightWidth) : 0 }}
        className={`side-right relative shrink-0 bg-[var(--bg-secondary)] border-l border-[var(--border)] flex flex-col transition-all duration-200 ease-out overflow-hidden ${rightOpen ? "opacity-100" : "opacity-0 border-l-0"}${pulling?.side === "right" ? " resizing" : ""}${rightOpen && pulling?.side === "right" && pullWidth < SIDE_MIN_W ? " pushing-in" : ""}`}>
        {rightOpen && <div className="side-handle right" title="拖动调宽 · 单击收起" onMouseDown={startSidebarPull("right")} />}
        <div className="h-12 px-3 flex items-center gap-1 border-b border-[var(--border)] shrink-0">
          {([["toc", "大纲", ListTree], ["settings", "设置", Settings]] as const).map(([k, label, Icon]) => (
            <button key={k} onClick={() => setRightTab(k)} className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${rightTab === k ? "bg-[var(--bg-surface)] text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}><Icon className="w-3.5 h-3.5" />{label}</button>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          {rightTab === "toc" ? (
            toc.length === 0 ? <div className="text-xs text-[var(--text-secondary)] py-6 text-center">暂无标题</div> :
              <div className="space-y-0.5">
                {toc.map((t, i) => (
                  <button key={i} onClick={() => {
                    const hs = [...document.querySelectorAll(".ProseMirror h1, .ProseMirror h2, .ProseMirror h3")];
                    const el = hs.find((h) => h.textContent?.trim() === t.text);
                    el?.scrollIntoView({ behavior: "smooth", block: "center" });
                  }} className={`w-full text-left py-1 rounded-md text-xs truncate hover:bg-[var(--bg-hover)] cursor-pointer ${t.level === 1 ? "font-semibold text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`} style={{ paddingLeft: (t.level - 1) * 12 + 8 }}>
                    {t.text}
                  </button>
                ))}
              </div>
          ) : (
            <div className="space-y-3 text-xs">
              <div>
                <div className="text-[var(--text-secondary)] mb-1 flex items-center gap-1.5"><FileText className="w-3.5 h-3.5" />标题</div>
                <input value={title} onChange={(e) => onTitleChange(e.target.value)} disabled={readOnly} className="w-full bg-[var(--bg-input)] px-2.5 py-1.5 rounded-md border border-[var(--border)] focus:outline-none focus:border-[var(--accent)] disabled:opacity-50" />
              </div>
              <div>
                <div className="text-[var(--text-secondary)] mb-1">slug</div>
                <div className="font-mono text-[11px] px-2.5 py-1.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] break-all">{active}</div>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)] flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" />更新</span>
                <span className="font-mono text-[11px]">{cur ? relTime(cur.updated) : "-"}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)]">状态</span>
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${cur?.published ? "bg-[#9ece6a]/15 text-[#9ece6a]" : "bg-[var(--bg-hover)] text-[var(--text-secondary)]"}`}>{cur?.published ? "已发布" : "草稿"}</span>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Delete modal */}
      {delOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={() => setDelOpen(false)}>
          <div className="w-80 rounded-xl bg-[var(--bg-surface)] border border-[var(--border)] shadow-2xl p-4" onClick={(e) => e.stopPropagation()}>
            <div className="text-sm font-semibold mb-2">删除文章</div>
            <div className="text-xs text-[var(--text-secondary)] mb-4">确认删除《{title || active}》？服务器 .tydora 与静态页一并移除。</div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setDelOpen(false)} className="px-3 py-1.5 rounded-md text-xs hover:bg-[var(--bg-hover)] cursor-pointer">取消</button>
              <button onClick={handleDelete} className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--danger)] text-white cursor-pointer">删除</button>
            </div>
          </div>
        </div>
      )}

      {/* Toasts */}
      <div className="fixed bottom-4 right-4 z-50 space-y-2">
        {toasts.map((t) => (
          <div key={t.id} className={`px-3.5 py-2 rounded-lg border shadow-xl text-xs flex items-center gap-2 ${t.type === "success" ? "bg-[var(--bg-surface)] border-[#9ece6a]/40 text-[#9ece6a]" : t.type === "danger" ? "bg-[var(--bg-surface)] border-[var(--danger)]/40 text-[var(--danger)]" : "bg-[var(--bg-surface)] border-[var(--accent)]/40 text-[var(--accent)]"}`}>
            <span>{t.text}</span>
            <button onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))} className="opacity-60 hover:opacity-100 cursor-pointer"><X className="w-3 h-3" /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
