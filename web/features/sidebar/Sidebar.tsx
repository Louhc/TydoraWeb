import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Crosshair,
  FilePlus2,
  Files,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Globe,
  GlobeLock,
  Link2,
  ListCollapse,
  ListTree,
  Lock,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { validateSlug } from "@shared/tydora-format";
import { BLOG_FRONTEND_URL, IS_DEMO, getNoteDisplayTitle, isReadOnlyNote, type NoteSummary } from "../../api/notesApi";
import { SIDE_MIN_W, type PullState } from "../../state/useSidebarLayout";
import {
  clearAllFolded,
  isFolded,
  isStarred,
  loadFolded,
  loadStarred,
  normalizeTreeKey,
  setFolded,
  setStarred,
  subscribeFolded,
  subscribeStarred,
} from "../../utils/treeMarkers";
import { leafNameOf } from "../../utils/notePath";
import TreeContextMenu, { type TreeContextMenuItem } from "./TreeContextMenu";
import FolderPickerModal, { type MoveTargetEntry } from "./FolderPickerModal";
import { useTreeMarquee } from "./useTreeMarquee";
import type { SettingsTabId } from "../settings/SettingsModal";

const EXP_KEY = IS_DEMO ? "tydora-demo-expanded" : "tydora-expanded";
const SORT_KEY = IS_DEMO ? "tydora-demo-sort" : "tydora-tree-sort";
const MENU_ICON_CLS = "w-3.5 h-3.5";

type TreeSortKey = "name-asc" | "name-desc" | "updated-desc" | "updated-asc";

const SORT_OPTIONS: ReadonlyArray<{ key: TreeSortKey; label: string }> = [
  { key: "name-asc", label: "名称 A → Z" },
  { key: "name-desc", label: "名称 Z → A" },
  { key: "updated-desc", label: "更新时间 新 → 旧" },
  { key: "updated-asc", label: "更新时间 旧 → 新" },
];

function loadSortKey(): TreeSortKey {
  try {
    const raw = localStorage.getItem(SORT_KEY);
    if (
      raw === "name-asc" ||
      raw === "name-desc" ||
      raw === "updated-desc" ||
      raw === "updated-asc"
    ) {
      return raw;
    }
  } catch {
    /* ignore */
  }
  return "name-asc";
}

function treeIndent(depth: number) {
  return depth === 0 ? 0 : 15 + (depth - 1) * 17;
}

function noteRowState(active: boolean, selected: boolean, selectionSize: number) {
  if (active && !(selected && selectionSize > 1)) return "tree-row-active";
  return selected ? "tree-row-selected" : "tree-depth-hover";
}

interface TreeNode {
  name: string;
  path: string;
  children: TreeNode[];
  note?: NoteSummary;
}

type ContextMenuState =
  | { kind: "note"; x: number; y: number; note: NoteSummary; name: string }
  | {
      kind: "folder";
      x: number;
      y: number;
      path: string;
      name: string;
      isOpen: boolean;
      readOnly: boolean;
      noteCount: number;
    }
  | {
      kind: "foldedRow";
      x: number;
      y: number;
      dirKey: string;
      folderLabel: string;
      foldedPaths: string[];
      isExpanded: boolean;
    }
  | { kind: "blank"; x: number; y: number };

function maxNodeUpdated(node: TreeNode): number {
  if (node.note) return node.note.updated || 0;
  let max = 0;
  for (const child of node.children) {
    const v = maxNodeUpdated(child);
    if (v > max) max = v;
  }
  return max;
}

function maxNodePinnedAt(node: TreeNode): number {
  if (node.note) return node.note.pinned ? node.note.pinnedAt || 1 : 0;
  let max = 0;
  for (const child of node.children) {
    const v = maxNodePinnedAt(child);
    if (v > max) max = v;
  }
  return max;
}

function buildTree(
  notes: NoteSummary[],
  folders: string[] = [],
  sortKey: TreeSortKey = "name-asc",
): TreeNode[] {
  const root: TreeNode[] = [];
  const dirs = new Map<string, TreeNode>();

  const ensureDirPath = (dirPath: string): TreeNode[] => {
    if (!dirPath) return root;
    const parts = dirPath.split("/").filter(Boolean);
    let level = root;
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      let d = dirs.get(acc);
      if (!d) {
        d = { name: part, path: acc, children: [] };
        dirs.set(acc, d);
        level.push(d);
      }
      level = d.children;
    }
    return level;
  };

  for (const folder of folders) {
    ensureDirPath(folder);
  }

  const sorted = [...notes].sort((a, b) => a.slug.localeCompare(b.slug, "zh-Hans-CN"));
  for (const n of sorted) {
    const parts = n.slug.split("/");
    const parent = parts.slice(0, -1).join("/");
    const level = ensureDirPath(parent);
    level.push({ name: parts[parts.length - 1], path: n.slug, children: [], note: n });
  }

  const compareSameKind = (a: TreeNode, b: TreeNode): number => {
    const pinnedDiff = maxNodePinnedAt(b) - maxNodePinnedAt(a);
    if (pinnedDiff !== 0) return pinnedDiff;
    if (sortKey === "name-desc") {
      return b.name.localeCompare(a.name, "zh-Hans-CN");
    }
    if (sortKey === "updated-desc" || sortKey === "updated-asc") {
      const diff = maxNodeUpdated(a) - maxNodeUpdated(b);
      if (diff !== 0) return sortKey === "updated-desc" ? -diff : diff;
    }
    return a.name.localeCompare(b.name, "zh-Hans-CN");
  };

  const sortLevel = (ls: TreeNode[]) => {
    ls.sort((a, b) =>
      !!a.note === !!b.note ? compareSameKind(a, b) : a.note ? 1 : -1,
    );
    ls.forEach((item) => sortLevel(item.children));
  };
  sortLevel(root);
  return root;
}

function collectDescendantNotes(node: TreeNode): NoteSummary[] {
  if (node.note) return [node.note];
  const out: NoteSummary[] = [];
  for (const child of node.children) {
    out.push(...collectDescendantNotes(child));
  }
  return out;
}

function collectAllDirPaths(nodes: TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      if (!n.note) {
        out.push(n.path);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return out;
}

function parentDirOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

function ancestorDirsOf(path: string): string[] {
  const parts = path.split("/");
  const out: string[] = [];
  let acc = "";
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i];
    if (acc) out.push(acc);
  }
  return out;
}

function validateTreeSegment(name: string, kind: "doc" | "folder"): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "名称不能为空";
  if (trimmed.includes("/") || trimmed.includes("\\")) return "名称不能包含斜杠 / 或 \\";
  const check = validateSlug(trimmed, { kind });
  if (!check.valid) return check.message || "名称不合法";
  return null;
}

function buildBlogPostUrl(slug: string): string {
  const origin = typeof location !== "undefined" ? location.origin : "";
  const base = BLOG_FRONTEND_URL.replace(/\/+$/, "");
  const encoded = slug.split("/").map(encodeURIComponent).join("/");
  return `${origin}${base}/${encoded}.html`;
}

function buildEditorUrl(slug: string): string {
  if (typeof location === "undefined") return `?file=${encodeURIComponent(slug)}`;
  const url = new URL(location.href);
  url.searchParams.set("file", slug);
  return url.toString();
}

interface SidebarProps {
  notes: NoteSummary[];
  folders?: string[];
  activeSlug: string;
  creating?: boolean;
  open: boolean;
  isMobile?: boolean;
  showFileIcons?: boolean;
  width: number;
  pulling: PullState | null;
  pullWidth: number;
  onStartPull: (e: React.MouseEvent) => void;
  onCloseMobile?: () => void;
  onSelectNote: (slug: string) => void;
  onCreateNote: (initialDir?: string) => void;
  onCreateFolder: (dirPath: string) => Promise<boolean>;
  onRenameNote: (
    fromSlug: string,
    toSlug: string,
    newTitle?: string,
    options?: { silent?: boolean },
  ) => Promise<boolean>;
  onRenameFolder: (
    fromDir: string,
    toDir: string,
    options?: { silent?: boolean },
  ) => Promise<boolean>;
  onDuplicateNote: (slug: string) => Promise<void>;
  onDeleteSelection: (payload: { slugs: string[]; dirs: string[] }) => void;
  onPublishNote: (slug: string) => Promise<void>;
  onUnpublishNote: (slug: string) => Promise<void>;
  onTogglePinNote: (slug: string, pinned: boolean) => Promise<boolean>;
  onEnableProtection: (slug: string) => Promise<{ ok: boolean; error?: string }>;
  onOpenSettings: (tab?: SettingsTabId) => void;
  onToast: (text: string, type?: "success" | "info" | "danger") => void;
}

export default function Sidebar({
  notes,
  folders = [],
  activeSlug,
  creating = false,
  open,
  isMobile = false,
  showFileIcons = false,
  width,
  pulling,
  pullWidth,
  onStartPull,
  onCloseMobile,
  onSelectNote,
  onCreateNote,
  onCreateFolder,
  onRenameNote,
  onRenameFolder,
  onDuplicateNote,
  onDeleteSelection,
  onPublishNote,
  onUnpublishNote,
  onTogglePinNote,
  onEnableProtection,
  onOpenSettings,
  onToast,
}: SidebarProps) {
  const [filter, setFilter] = useState<"all" | "draft" | "published">("all");
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<TreeSortKey>(loadSortKey);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(EXP_KEY);
      return raw ? new Set<string>(JSON.parse(raw)) : new Set<string>();
    } catch {
      return new Set<string>();
    }
  });

  // 折叠项（localStorage 持久化）与折叠组展开态（运行时状态）
  const [foldedPaths, setFoldedPathsState] = useState<Set<string>>(() => loadFolded());
  const [expandedFoldedDirs, setExpandedFoldedDirs] = useState<Set<string>>(() => new Set());
  // 星标项（localStorage 持久化）
  const [starredPaths, setStarredPathsState] = useState<Set<string>>(() => loadStarred());

  // 多选、失焦淡化态、内联重命名、右键菜单、移动文件夹弹窗
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [selectionInactive, setSelectionInactive] = useState(false);
  const [editing, setEditing] = useState<{
    path: string;
    isDirectory: boolean;
    initialValue: string;
  } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [moveModalItems, setMoveModalItems] = useState<MoveTargetEntry[] | null>(null);

  // 鼠标拖拽移动状态（支持单选与多选批量拖拽：5px 位移阈值 + 目标高亮 + 悬停自动展开）
  const [dragGhost, setDragGhost] = useState<{
    items: MoveTargetEntry[];
    x: number;
    y: number;
  } | null>(null);
  const [dragOverDir, setDragOverDir] = useState<string | null>(null);
  const dragStartRef = useRef<{
    x: number;
    y: number;
    items: MoveTargetEntry[];
  } | null>(null);
  const dragActiveRef = useRef(false);
  const dragOverDirRef = useRef<string | null>(null);
  const suppressNextClickRef = useRef(false);
  const autoExpandTimerRef = useRef<number | null>(null);
  const autoExpandTargetRef = useRef<string | null>(null);

  const treeRef = useRef<HTMLDivElement>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const ctxTriggerRef = useRef<HTMLElement | null>(null);
  const renameCommittedRef = useRef(false);
  const lastClickedPathRef = useRef<string | null>(null);
  const lastClickRef = useRef<{ path: string; at: number }>({ path: "", at: 0 });
  const selectedPathsRef = useRef(selectedPaths);
  selectedPathsRef.current = selectedPaths;

  const suppressNextClick = useCallback(() => {
    suppressNextClickRef.current = true;
    window.setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 80);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SORT_KEY, sortKey);
    } catch {
      /* ignore */
    }
  }, [sortKey]);

  useEffect(() => {
    if (!sortMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (sortMenuRef.current?.contains(e.target as Node)) return;
      setSortMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [sortMenuOpen]);

  // 点击树以外区域时弱化多选高亮（不清空选区，避免点右键菜单/弹窗时丢选区）
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (treeRef.current?.contains(target)) {
        setSelectionInactive(false);
        return;
      }
      if (
        target.closest(
          ".tree-context-menu, .tree-context-submenu, [role='dialog'], [data-batch-bar]",
        )
      ) {
        return;
      }
      if (selectedPathsRef.current.size > 0) {
        setSelectionInactive(true);
      }
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(EXP_KEY, JSON.stringify([...expanded]));
    } catch {
      /* ignore */
    }
  }, [expanded]);

  useEffect(() => {
    const unsubFold = subscribeFolded(() => setFoldedPathsState(new Set(loadFolded())));
    const unsubStar = subscribeStarred(() => setStarredPathsState(new Set(loadStarred())));
    return () => {
      unsubFold();
      unsubStar();
    };
  }, []);

  useEffect(() => {
    if (!editing) return;
    renameCommittedRef.current = false;
    const inp = renameInputRef.current;
    if (!inp) return;
    inp.focus();
    inp.select();
  }, [editing]);

  const filtered = useMemo(() => {
    const list = notes.filter(
      (n) =>
        (filter === "all" || (filter === "published") === n.published) &&
        (!query ||
          getNoteDisplayTitle(n).toLowerCase().includes(query.toLowerCase()) ||
          n.title.toLowerCase().includes(query.toLowerCase()) ||
          n.slug.toLowerCase().includes(query.toLowerCase())),
    );
    return [...list].sort((a, b) => {
      const pinnedDiff = Number(b.pinned) - Number(a.pinned);
      if (pinnedDiff !== 0) return pinnedDiff;
      const pinnedAtDiff = (b.pinnedAt || 0) - (a.pinnedAt || 0);
      if (pinnedAtDiff !== 0) return pinnedAtDiff;
      if (sortKey === "name-desc") {
        return leafNameOf(b.slug).localeCompare(leafNameOf(a.slug), "zh-Hans-CN");
      }
      if (sortKey === "updated-desc") return (b.updated || 0) - (a.updated || 0);
      if (sortKey === "updated-asc") return (a.updated || 0) - (b.updated || 0);
      return leafNameOf(a.slug).localeCompare(leafNameOf(b.slug), "zh-Hans-CN");
    });
  }, [notes, filter, query, sortKey]);

  const tree = useMemo(() => buildTree(notes, folders, sortKey), [notes, folders, sortKey]);
  const allDirPaths = useMemo(() => collectAllDirPaths(tree), [tree]);
  const noteBySlug = useMemo(() => new Map(notes.map((n) => [n.slug, n])), [notes]);
  const dirSet = useMemo(() => new Set(allDirPaths), [allDirPaths]);
  const treeMode = !query && filter === "all";

  const noteBySlugRef = useRef(noteBySlug);
  noteBySlugRef.current = noteBySlug;
  const dirSetRef = useRef(dirSet);
  dirSetRef.current = dirSet;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const isFolderReadOnly = useCallback((dirPath: string): boolean => {
    const prefix = `${dirPath}/`;
    return notesRef.current.some((n) => n.slug.startsWith(prefix) && isReadOnlyNote(n));
  }, []);

  /** 去重嵌套选区：若父目录与子项同时被选中，仅保留顶层父目录 */
  const resolveTopLevelSelection = useCallback(
    (rawPaths: Iterable<string>): Array<MoveTargetEntry & { readOnly: boolean }> => {
      const unique = [...new Set(rawPaths)].filter(
        (p) => dirSetRef.current.has(p) || noteBySlugRef.current.has(p),
      );
      unique.sort((a, b) => a.length - b.length);
      const selectedDirs: string[] = [];
      const out: Array<MoveTargetEntry & { readOnly: boolean }> = [];
      for (const p of unique) {
        if (selectedDirs.some((d) => p.startsWith(`${d}/`))) continue;
        if (dirSetRef.current.has(p)) {
          selectedDirs.push(p);
          out.push({
            path: p,
            isDirectory: true,
            label: leafNameOf(p),
            readOnly: isFolderReadOnly(p),
          });
        } else {
          const note = noteBySlugRef.current.get(p);
          if (!note) continue;
          out.push({
            path: p,
            isDirectory: false,
            label: leafNameOf(note.slug),
            readOnly: isReadOnlyNote(note),
          });
        }
      }
      return out;
    },
    [isFolderReadOnly],
  );

  const { marqueeBox, onContainerMouseDown: handleMarqueeMouseDown } = useTreeMarquee({
    containerRef: treeRef,
    disabled: Boolean(editing),
    selectedPathsRef,
    onSelectionChange: (next) => {
      setSelectionInactive(false);
      setSelectedPaths(next);
    },
    onSuppressNextClick: suppressNextClick,
    onInteract: () => setSelectionInactive(false),
  });

  // 统计当前树中实际命中的折叠项数量（过滤掉已删除的历史键）
  const activeFoldedCount = useMemo(() => {
    let count = 0;
    for (const p of foldedPaths) {
      if (noteBySlug.has(p) || dirSet.has(p)) count++;
    }
    return count;
  }, [foldedPaths, noteBySlug, dirSet]);

  const hasExpandedDir = useMemo(
    () => allDirPaths.some((d) => expanded.has(d)) || expandedFoldedDirs.size > 0,
    [allDirPaths, expanded, expandedFoldedDirs],
  );

  const toggleDir = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const remapExpandedDirs = useCallback((oldDir: string, newDir: string) => {
    setExpanded((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const p of prev) {
        if (p === oldDir) {
          next.add(newDir);
          changed = true;
        } else if (p.startsWith(`${oldDir}/`)) {
          next.add(newDir + p.slice(oldDir.length));
          changed = true;
        } else {
          next.add(p);
        }
      }
      return changed ? next : prev;
    });
    setExpandedFoldedDirs((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const p of prev) {
        if (p === oldDir) {
          next.add(newDir);
          changed = true;
        } else if (p.startsWith(`${oldDir}/`)) {
          next.add(newDir + p.slice(oldDir.length));
          changed = true;
        } else {
          next.add(p);
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const handleSetFolded = useCallback((paths: string[], folded: boolean) => {
    setFolded(paths, folded);
    setFoldedPathsState(new Set(loadFolded()));
    if (folded) {
      setSelectedPaths((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        for (const p of paths) next.delete(p);
        return next.size === prev.size ? prev : next;
      });
    } else {
      setExpandedFoldedDirs((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set(prev);
        for (const p of paths) {
          const key = normalizeTreeKey(p);
          next.delete(key);
          const prefix = `${key}/`;
          for (const d of [...next]) {
            if (d.startsWith(prefix)) next.delete(d);
          }
        }
        return next;
      });
    }
  }, []);

  const handleToggleFoldedDir = useCallback((dirKey: string) => {
    setExpandedFoldedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirKey)) next.delete(dirKey);
      else next.add(dirKey);
      return next;
    });
  }, []);

  const handleCollapseAll = useCallback(() => {
    setExpanded(new Set());
    setExpandedFoldedDirs(new Set());
  }, []);

  const handleExpandAll = useCallback(() => {
    setExpanded(new Set(allDirPaths));
  }, [allDirPaths]);

  const scrollToTreePath = useCallback((path: string) => {
    const el = treeRef.current?.querySelector(`[data-tree-path="${CSS.escape(path)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      const row = (el.closest(".tree-row, .tree-folder") as HTMLElement | null) ?? (el as HTMLElement);
      row.classList.remove("tree-row-reveal");
      void row.offsetWidth;
      row.classList.add("tree-row-reveal");
      window.setTimeout(() => row.classList.remove("tree-row-reveal"), 900);
    }
  }, []);

  const handleRevealActive = useCallback(() => {
    if (!activeSlug) return;
    const ancestors = ancestorDirsOf(activeSlug);
    if (ancestors.length > 0) {
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const d of ancestors) next.add(d);
        return next;
      });
    }
    // 若当前文章或其祖先目录被折叠，展开对应折叠组使其立即可见（不破坏用户折叠标记）
    const dirsToExpandFolded: string[] = [];
    for (const d of ancestors) {
      if (foldedPaths.has(normalizeTreeKey(d))) {
        dirsToExpandFolded.push(normalizeTreeKey(parentDirOf(d)));
      }
    }
    if (foldedPaths.has(normalizeTreeKey(activeSlug))) {
      dirsToExpandFolded.push(normalizeTreeKey(parentDirOf(activeSlug)));
    }
    if (dirsToExpandFolded.length > 0) {
      setExpandedFoldedDirs((prev) => {
        const next = new Set(prev);
        for (const k of dirsToExpandFolded) next.add(k);
        return next;
      });
    }
    setSelectedPaths(new Set([activeSlug]));
    requestAnimationFrame(() => {
      requestAnimationFrame(() => scrollToTreePath(activeSlug));
    });
  }, [activeSlug, foldedPaths, scrollToTreePath]);

  const startRename = useCallback(
    (path: string, isDirectory: boolean, initialValue: string, readOnly: boolean) => {
      if (readOnly) {
        onToast("只读内容不可重命名", "info");
        return;
      }
      setEditing({ path, isDirectory, initialValue });
    },
    [onToast],
  );

  const commitRename = useCallback(
    async (rawNextName: string) => {
      if (!editing || renameCommittedRef.current) return;
      renameCommittedRef.current = true;
      const current = editing;
      setEditing(null);

      const trimmed = rawNextName.trim();
      if (!trimmed || trimmed === current.initialValue) {
        requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
        return;
      }

      const kind = current.isDirectory ? "folder" : "doc";
      const issue = validateTreeSegment(trimmed, kind);
      if (issue) {
        onToast(issue, "danger");
        requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
        return;
      }

      const parent = parentDirOf(current.path);
      const nextPath = parent ? `${parent}/${trimmed}` : trimmed;
      const fullCheck = validateSlug(nextPath, { kind });
      if (!fullCheck.valid) {
        onToast(fullCheck.message || "路径不合法", "danger");
        requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
        return;
      }

      if (current.isDirectory) {
        const ok = await onRenameFolder(current.path, nextPath);
        if (ok) {
          remapExpandedDirs(current.path, nextPath);
          setSelectedPaths(new Set([nextPath]));
        }
      } else {
        const ok = await onRenameNote(current.path, nextPath);
        if (ok) {
          setSelectedPaths(new Set([nextPath]));
        }
      }
      requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
    },
    [editing, onRenameFolder, onRenameNote, onToast, remapExpandedDirs],
  );

  const cancelRename = useCallback(() => {
    renameCommittedRef.current = true;
    setEditing(null);
    requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
  }, []);

  /** 创建唯一名称的新文件夹并立即进入内联重命名（与桌面端 Tydora 一致） */
  const handleCreateFolder = useCallback(
    async (parentDir = "") => {
      const base = "新建文件夹";
      let leaf = base;
      let candidate = parentDir ? `${parentDir}/${leaf}` : leaf;
      let n = 1;
      while (dirSet.has(candidate) || noteBySlug.has(candidate)) {
        leaf = `${base} ${n++}`;
        candidate = parentDir ? `${parentDir}/${leaf}` : leaf;
      }
      const ok = await onCreateFolder(candidate);
      if (!ok) return;
      if (parentDir) {
        setExpanded((prev) => new Set([...prev, ...ancestorDirsOf(candidate), parentDir]));
      }
      setSelectedPaths(new Set([candidate]));
      setEditing({ path: candidate, isDirectory: true, initialValue: leaf });
    },
    [dirSet, noteBySlug, onCreateFolder],
  );

  /** 工具栏点击「新建文件夹」时的落点目录：选中目录→该目录内；选中文章→其所在目录；否则根目录 */
  const resolveToolbarFolderTarget = useCallback((): string => {
    const sel = selectedPaths.size === 1 ? [...selectedPaths][0] : "";
    if (sel) {
      if (dirSet.has(sel)) return sel;
      if (noteBySlug.has(sel)) return parentDirOf(sel);
    }
    return "";
  }, [selectedPaths, dirSet, noteBySlug]);

  /** 批量/单项移动文章或文件夹至目标目录（供弹窗、多选栏与拖拽共用） */
  const moveEntriesToDir = useCallback(
    async (entries: MoveTargetEntry[], targetDir: string) => {
      if (entries.length === 0) return;
      // 先移目录再移文件，避免路径依赖冲突
      const ordered = [...entries].sort((a, b) => Number(a.isDirectory) === Number(b.isDirectory) ? 0 : a.isDirectory ? -1 : 1);
      const isBatch = ordered.length > 1;
      const movedNewPaths: string[] = [];
      let invalidCount = 0;

      for (const entry of ordered) {
        const leaf = leafNameOf(entry.path);
        const nextPath = targetDir ? `${targetDir}/${leaf}` : leaf;
        if (nextPath === entry.path) continue;
        if (
          entry.isDirectory &&
          (targetDir === entry.path || targetDir.startsWith(`${entry.path}/`))
        ) {
          invalidCount++;
          continue;
        }
        if (entry.isDirectory) {
          const ok = await onRenameFolder(entry.path, nextPath, { silent: isBatch });
          if (ok) {
            remapExpandedDirs(entry.path, nextPath);
            movedNewPaths.push(nextPath);
          }
        } else {
          const note = noteBySlugRef.current.get(entry.path);
          const ok = await onRenameNote(entry.path, nextPath, note?.title, { silent: isBatch });
          if (ok) {
            movedNewPaths.push(nextPath);
          }
        }
      }

      if (invalidCount > 0 && movedNewPaths.length === 0) {
        onToast("不能将文件夹移动到自身子目录下", "danger");
        return;
      }

      if (movedNewPaths.length > 0) {
        if (targetDir) {
          setExpanded((prev) => new Set([...prev, ...ancestorDirsOf(targetDir), targetDir]));
        }
        setSelectedPaths(new Set(movedNewPaths));
        setSelectionInactive(false);
        if (isBatch) {
          onToast(
            `已移动 ${movedNewPaths.length} 项至${targetDir ? `「${targetDir}」` : "根目录"}`,
            "success",
          );
        }
      }
    },
    [onRenameFolder, onRenameNote, onToast, remapExpandedDirs],
  );

  const handleConfirmMove = useCallback(
    async (targetDir: string) => {
      if (!moveModalItems) return;
      const items = moveModalItems;
      setMoveModalItems(null);
      await moveEntriesToDir(items, targetDir);
    },
    [moveModalItems, moveEntriesToDir],
  );

  const requestDeletePaths = useCallback(
    (rawPaths: Iterable<string>) => {
      const topLevel = resolveTopLevelSelection(rawPaths);
      const writable = topLevel.filter((it) => !it.readOnly);
      if (writable.length === 0) {
        if (topLevel.length > 0) onToast("选中的项目为只读保护内容，无法删除", "info");
        return;
      }
      if (writable.length < topLevel.length) {
        onToast("已自动跳过只读保护项", "info");
      }
      const dirs = writable.filter((it) => it.isDirectory).map((it) => it.path);
      const slugs = writable.filter((it) => !it.isDirectory).map((it) => it.path);
      onDeleteSelection({ slugs, dirs });
    },
    [onDeleteSelection, onToast, resolveTopLevelSelection],
  );

  const openMoveModalForPaths = useCallback(
    (rawPaths: Iterable<string>) => {
      const topLevel = resolveTopLevelSelection(rawPaths);
      const writable = topLevel.filter((it) => !it.readOnly);
      if (writable.length === 0) {
        if (topLevel.length > 0) onToast("选中的项目为只读保护内容，无法移动", "info");
        return;
      }
      setMoveModalItems(
        writable.map(({ path, isDirectory, label }) => ({ path, isDirectory, label })),
      );
    },
    [onToast, resolveTopLevelSelection],
  );

  // ── 鼠标拖拽移动（支持单项与多选批量拖拽：5px 阈值、目标目录高亮、悬停自动展开） ──
  const handleTreeNodeMouseDown = useCallback(
    (e: React.MouseEvent, nodePath: string, label: string, isDirectory: boolean, readOnly: boolean) => {
      if (e.button !== 0 || e.altKey || editing || !treeMode) return;
      setSelectionInactive(false);

      let items: MoveTargetEntry[];
      if (selectedPathsRef.current.has(nodePath) && selectedPathsRef.current.size > 1) {
        const writable = resolveTopLevelSelection(selectedPathsRef.current).filter(
          (it) => !it.readOnly,
        );
        if (writable.length === 0) return;
        items = writable.map(({ path, isDirectory: isDir, label: lb }) => ({
          path,
          isDirectory: isDir,
          label: lb,
        }));
      } else {
        if (readOnly) return;
        items = [{ path: nodePath, isDirectory, label }];
      }

      dragStartRef.current = { x: e.clientX, y: e.clientY, items };
      dragActiveRef.current = false;
    },
    [editing, resolveTopLevelSelection, treeMode],
  );

  useEffect(() => {
    const clearAutoExpand = () => {
      if (autoExpandTimerRef.current !== null) {
        window.clearTimeout(autoExpandTimerRef.current);
        autoExpandTimerRef.current = null;
      }
      autoExpandTargetRef.current = null;
    };

    const resolveDropDir = (
      clientX: number,
      clientY: number,
      items: MoveTargetEntry[],
    ): string | null => {
      const container = treeRef.current;
      if (!container || items.length === 0) return null;
      const el = document.elementFromPoint(clientX, clientY);
      if (!el || !container.contains(el)) return null;

      let targetDir = "";
      const row = el.closest<HTMLElement>("[data-tree-path]");
      if (row?.dataset.treePath) {
        targetDir =
          row.dataset.isDir === "1"
            ? row.dataset.treePath
            : parentDirOf(row.dataset.treePath);
      } else {
        targetDir = "";
      }

      // 只要有任意待拖目录会将自己移入自身或其子目录，即视为非法落点
      for (const item of items) {
        if (
          item.isDirectory &&
          (targetDir === item.path || targetDir.startsWith(`${item.path}/`))
        ) {
          return null;
        }
      }
      // 至少有一项父目录与目标目录不同才允许落点
      if (items.every((item) => parentDirOf(item.path) === targetDir)) return null;
      return targetDir;
    };

    const onMouseMove = (e: MouseEvent) => {
      const start = dragStartRef.current;
      if (!start) return;
      if (!dragActiveRef.current) {
        if (Math.abs(e.clientX - start.x) < 5 && Math.abs(e.clientY - start.y) < 5) return;
        dragActiveRef.current = true;
        window.getSelection()?.removeAllRanges();
      }
      setDragGhost({
        items: start.items,
        x: e.clientX,
        y: e.clientY,
      });
      const targetDir = resolveDropDir(e.clientX, e.clientY, start.items);
      dragOverDirRef.current = targetDir;
      setDragOverDir(targetDir);

      // 悬停在折叠文件夹上 450ms 自动展开，方便拖入深层目录
      if (targetDir && !expandedRef.current.has(targetDir)) {
        if (autoExpandTargetRef.current !== targetDir) {
          clearAutoExpand();
          autoExpandTargetRef.current = targetDir;
          autoExpandTimerRef.current = window.setTimeout(() => {
            setExpanded((prev) => {
              if (prev.has(targetDir)) return prev;
              const next = new Set(prev);
              next.add(targetDir);
              return next;
            });
            autoExpandTimerRef.current = null;
          }, 450);
        }
      } else {
        clearAutoExpand();
      }
    };

    const onMouseUp = () => {
      const start = dragStartRef.current;
      const wasActive = dragActiveRef.current;
      const targetDir = dragOverDirRef.current;

      dragStartRef.current = null;
      dragActiveRef.current = false;
      dragOverDirRef.current = null;
      clearAutoExpand();
      setDragGhost(null);
      setDragOverDir(null);

      if (wasActive && start) {
        suppressNextClick();
        if (targetDir !== null) {
          void moveEntriesToDir(start.items, targetDir);
        }
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      clearAutoExpand();
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [moveEntriesToDir, suppressNextClick]);

  const copyText = useCallback(
    (text: string, label: string) => {
      navigator.clipboard
        .writeText(text)
        .then(() => onToast(`已复制${label}`, "info"))
        .catch(() => onToast("复制失败", "danger"));
    },
    [onToast],
  );

  const handleRangeSelect = useCallback((targetPath: string) => {
    const container = treeRef.current;
    if (!container) return;
    const allPaths = Array.from(container.querySelectorAll<HTMLElement>("[data-tree-path]"))
      .map((el) => el.dataset.treePath || "")
      .filter(Boolean);
    const anchor = lastClickedPathRef.current;
    if (!anchor) {
      setSelectedPaths(new Set([targetPath]));
      return;
    }
    const start = allPaths.indexOf(anchor);
    const end = allPaths.indexOf(targetPath);
    if (start === -1 || end === -1) {
      setSelectedPaths(new Set([targetPath]));
      return;
    }
    const [lo, hi] = start < end ? [start, end] : [end, start];
    setSelectedPaths(new Set(allPaths.slice(lo, hi + 1)));
  }, []);

  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (editing) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

      if (e.key === "Escape" && selectedPaths.size > 0) {
        e.preventDefault();
        setSelectedPaths(new Set());
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
        const container = treeRef.current;
        if (!container) return;
        e.preventDefault();
        const allPaths = Array.from(container.querySelectorAll<HTMLElement>("[data-tree-path]"))
          .map((el) => el.dataset.treePath || "")
          .filter(Boolean);
        setSelectionInactive(false);
        setSelectedPaths(new Set(allPaths));
        return;
      }

      const isDeleteKey =
        (e.key === "Delete" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) ||
        ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "d");
      if (isDeleteKey) {
        const paths =
          selectedPaths.size > 0 ? [...selectedPaths] : activeSlug ? [activeSlug] : [];
        if (paths.length === 0) return;
        e.preventDefault();
        requestDeletePaths(paths);
        return;
      }

      if (e.key === "F2") {
        const path =
          selectedPaths.size === 1
            ? [...selectedPaths][0]
            : activeSlug || null;
        if (!path) return;
        e.preventDefault();
        const note = noteBySlug.get(path);
        if (note) {
          startRename(
            note.slug,
            false,
            leafNameOf(note.slug),
            isReadOnlyNote(note),
          );
        } else if (dirSet.has(path)) {
          startRename(path, true, leafNameOf(path), isFolderReadOnly(path));
        }
      }
    },
    [
      editing,
      selectedPaths,
      activeSlug,
      noteBySlug,
      dirSet,
      isFolderReadOnly,
      startRename,
      requestDeletePaths,
    ],
  );

  // 构造右键菜单项
  const contextMenuItems = useMemo<TreeContextMenuItem[]>(() => {
    if (!ctxMenu) return [];

    if (ctxMenu.kind === "blank") {
      const items: TreeContextMenuItem[] = [
        {
          label: "新建文章",
          icon: <FilePlus2 className={MENU_ICON_CLS} />,
          onClick: () => onCreateNote(""),
        },
        {
          label: "新建文件夹",
          icon: <FolderPlus className={MENU_ICON_CLS} />,
          onClick: () => void handleCreateFolder(""),
        },
        {
          label: hasExpandedDir ? "折叠全部文件夹" : "展开全部文件夹",
          icon: hasExpandedDir ? (
            <ChevronsDownUp className={MENU_ICON_CLS} />
          ) : (
            <ChevronsUpDown className={MENU_ICON_CLS} />
          ),
          onClick: hasExpandedDir ? handleCollapseAll : handleExpandAll,
          disabled: allDirPaths.length === 0 && expandedFoldedDirs.size === 0,
          separator: true,
        },
      ];
      if (activeFoldedCount > 0) {
        items.push({
          label: `取消全部折叠（${activeFoldedCount} 项）`,
          icon: <ListTree className={MENU_ICON_CLS} />,
          onClick: () => {
            clearAllFolded();
            setExpandedFoldedDirs(new Set());
            onToast("已取消全部折叠", "info");
          },
        });
      }
      return items;
    }

    if (ctxMenu.kind === "foldedRow") {
      return [
        {
          label: ctxMenu.isExpanded ? "收起已折叠项目" : "展开已折叠项目",
          icon: ctxMenu.isExpanded ? (
            <ChevronsDownUp className={MENU_ICON_CLS} />
          ) : (
            <ChevronsUpDown className={MENU_ICON_CLS} />
          ),
          onClick: () => handleToggleFoldedDir(ctxMenu.dirKey),
        },
        {
          label: `全部取消折叠（${ctxMenu.foldedPaths.length} 项）`,
          icon: <ListTree className={MENU_ICON_CLS} />,
          onClick: () => {
            handleSetFolded(ctxMenu.foldedPaths, false);
            onToast(`已恢复「${ctxMenu.folderLabel}」中的 ${ctxMenu.foldedPaths.length} 个折叠项`, "info");
          },
          separator: true,
        },
      ];
    }

    if (ctxMenu.kind === "folder") {
      const batchTargets =
        selectedPaths.has(ctxMenu.path) && selectedPaths.size > 1
          ? [...selectedPaths]
          : [ctxMenu.path];
      const batchSuffix = batchTargets.length > 1 ? ` (${batchTargets.length} 项)` : "";
      const starred = isStarred(ctxMenu.path);
      const folded = isFolded(ctxMenu.path);

      return [
        {
          label: "在此新建文章",
          icon: <FilePlus2 className={MENU_ICON_CLS} />,
          onClick: () => onCreateNote(ctxMenu.path),
        },
        {
          label: "在此新建子文件夹",
          icon: <FolderPlus className={MENU_ICON_CLS} />,
          onClick: () => void handleCreateFolder(ctxMenu.path),
        },
        {
          label: ctxMenu.isOpen ? "收起此目录" : "展开此目录",
          icon: ctxMenu.isOpen ? (
            <ChevronsDownUp className={MENU_ICON_CLS} />
          ) : (
            <ChevronsUpDown className={MENU_ICON_CLS} />
          ),
          onClick: () => toggleDir(ctxMenu.path),
        },
        {
          label: "重命名",
          icon: <Pencil className={MENU_ICON_CLS} />,
          shortcut: "F2",
          disabled: ctxMenu.readOnly,
          separator: true,
          onClick: () => startRename(ctxMenu.path, true, ctxMenu.name, ctxMenu.readOnly),
        },
        {
          label: `${starred ? "取消标星" : "标星"}${batchSuffix}`,
          icon: (
            <Star
              className={MENU_ICON_CLS}
              style={starred ? { fill: "currentColor" } : undefined}
            />
          ),
          separator: true,
          onClick: () => setStarred(batchTargets, !starred),
        },
        {
          label: `${folded ? "取消折叠" : "折叠"}${batchSuffix}`,
          icon: folded ? (
            <ListTree className={MENU_ICON_CLS} />
          ) : (
            <ListCollapse className={MENU_ICON_CLS} />
          ),
          onClick: () => handleSetFolded(batchTargets, !folded),
        },
        {
          label: `移动到...${batchSuffix}`,
          icon: <FolderInput className={MENU_ICON_CLS} />,
          disabled: batchTargets.length === 1 && ctxMenu.readOnly,
          separator: true,
          onClick: () => openMoveModalForPaths(batchTargets),
        },
        {
          label: "复制目录路径",
          icon: <Link2 className={MENU_ICON_CLS} />,
          onClick: () => copyText(ctxMenu.path, "目录路径"),
        },
        {
          label:
            batchTargets.length > 1
              ? `删除 (${batchTargets.length} 项)`
              : ctxMenu.noteCount > 0
                ? `删除文件夹（${ctxMenu.noteCount} 篇）`
                : "删除空文件夹",
          icon: <Trash2 className={MENU_ICON_CLS} />,
          danger: true,
          disabled: batchTargets.length === 1 && ctxMenu.readOnly,
          separator: true,
          onClick: () => requestDeletePaths(batchTargets),
        },
      ];
    }

    // ctxMenu.kind === "note"
    const { note, name } = ctxMenu;
    const readOnly = isReadOnlyNote(note);
    const batchTargets =
      selectedPaths.has(note.slug) && selectedPaths.size > 1
        ? [...selectedPaths]
        : [note.slug];
    const batchSuffix = batchTargets.length > 1 ? ` (${batchTargets.length} 项)` : "";
    const batchTopLevel = resolveTopLevelSelection(batchTargets);
    const batchAllReadOnly =
      batchTopLevel.length > 0 && batchTopLevel.every((it) => it.readOnly);
    const starred = isStarred(note.slug);
    const folded = isFolded(note.slug);
    const parentDir = parentDirOf(note.slug);

    return [
      {
        label: "新建文章",
        icon: <FilePlus2 className={MENU_ICON_CLS} />,
        onClick: () => onCreateNote(parentDir),
      },
      {
        label: "新建文件夹",
        icon: <FolderPlus className={MENU_ICON_CLS} />,
        onClick: () => void handleCreateFolder(parentDir),
      },
      {
        label: "重命名文件",
        icon: <Pencil className={MENU_ICON_CLS} />,
        shortcut: "F2",
        disabled: readOnly,
        separator: true,
        onClick: () => startRename(note.slug, false, name, readOnly),
      },
      {
        label: `${starred ? "取消标星" : "标星"}${batchSuffix}`,
        icon: (
          <Star
            className={MENU_ICON_CLS}
            style={starred ? { fill: "currentColor" } : undefined}
          />
        ),
        separator: true,
        onClick: () => setStarred(batchTargets, !starred),
      },
      {
        label: `${folded ? "取消折叠" : "折叠"}${batchSuffix}`,
        icon: folded ? (
          <ListTree className={MENU_ICON_CLS} />
        ) : (
          <ListCollapse className={MENU_ICON_CLS} />
        ),
        onClick: () => handleSetFolded(batchTargets, !folded),
      },
      {
        label: "创建副本",
        icon: <Copy className={MENU_ICON_CLS} />,
        separator: true,
        onClick: () => void onDuplicateNote(note.slug),
      },
      {
        label: `移动到...${batchSuffix}`,
        icon: <FolderInput className={MENU_ICON_CLS} />,
        disabled: batchAllReadOnly,
        onClick: () => openMoveModalForPaths(batchTargets),
      },
      {
        label: note.published ? "取消发布" : "发布到博客",
        icon: note.published ? (
          <GlobeLock className={MENU_ICON_CLS} />
        ) : (
          <Globe className={MENU_ICON_CLS} />
        ),
        disabled: readOnly,
        onClick: () =>
          void (note.published ? onUnpublishNote(note.slug) : onPublishNote(note.slug)),
      },
      {
        label: note.pinned ? "取消博客置顶" : "置顶到博客",
        icon: note.pinned ? (
          <PinOff className={MENU_ICON_CLS} />
        ) : (
          <Pin className={MENU_ICON_CLS} />
        ),
        disabled: readOnly,
        onClick: () => void onTogglePinNote(note.slug, !note.pinned),
      },
      ...(note.protected
        ? [
            {
              label: "已只读保护（去设置解除）",
              icon: <ShieldCheck className={MENU_ICON_CLS} />,
              onClick: () => onOpenSettings("actions"),
            },
          ]
        : [
            {
              label: "开启只读保护",
              icon: <Lock className={MENU_ICON_CLS} />,
              disabled: readOnly,
              onClick: () => void onEnableProtection(note.slug),
            },
          ]),
      {
        label: "复制路径",
        icon: <Link2 className={MENU_ICON_CLS} />,
        separator: true,
        onClick: () => copyText(note.slug, "文章路径"),
        children: [
          {
            label: "复制文章路径 (Slug)",
            onClick: () => copyText(note.slug, "文章路径"),
          },
          {
            label: "复制工作台链接",
            onClick: () => copyText(buildEditorUrl(note.slug), "工作台链接"),
          },
          {
            label: "复制博客页面链接",
            disabled: !note.published,
            onClick: () => copyText(buildBlogPostUrl(note.slug), "博客页面链接"),
          },
        ],
      },
      {
        label: `删除${batchSuffix}`,
        icon: <Trash2 className={MENU_ICON_CLS} />,
        danger: true,
        disabled: batchAllReadOnly,
        separator: true,
        onClick: () => requestDeletePaths(batchTargets),
      },
    ];
  }, [
    ctxMenu,
    hasExpandedDir,
    allDirPaths.length,
    expandedFoldedDirs.size,
    activeFoldedCount,
    selectedPaths,
    onCreateNote,
    handleCreateFolder,
    handleCollapseAll,
    handleExpandAll,
    onToast,
    handleToggleFoldedDir,
    handleSetFolded,
    toggleDir,
    startRename,
    copyText,
    openMoveModalForPaths,
    requestDeletePaths,
    resolveTopLevelSelection,
    onDuplicateNote,
    onPublishNote,
    onUnpublishNote,
    onTogglePinNote,
    onEnableProtection,
    onOpenSettings,
  ]);

  const openMoreMenuForNote = useCallback(
    (triggerEl: HTMLElement, note: NoteSummary, name: string) => {
      ctxTriggerRef.current = triggerEl;
      if (!selectedPathsRef.current.has(note.slug)) {
        setSelectedPaths(new Set([note.slug]));
        lastClickedPathRef.current = note.slug;
      }
      const rect = triggerEl.getBoundingClientRect();
      setCtxMenu({
        kind: "note",
        x: rect.right,
        y: rect.bottom + 4,
        note,
        name,
      });
    },
    [],
  );

  const openMoreMenuForFolder = useCallback(
    (
      triggerEl: HTMLElement,
      node: TreeNode,
      isOpen: boolean,
      readOnly: boolean,
      noteCount: number,
    ) => {
      ctxTriggerRef.current = triggerEl;
      if (!selectedPathsRef.current.has(node.path)) {
        setSelectedPaths(new Set([node.path]));
        lastClickedPathRef.current = node.path;
      }
      const rect = triggerEl.getBoundingClientRect();
      setCtxMenu({
        kind: "folder",
        x: rect.right,
        y: rect.bottom + 4,
        path: node.path,
        name: node.name,
        isOpen,
        readOnly,
        noteCount,
      });
    },
    [],
  );

  const handleCloseCtxMenu = useCallback((reason?: "dismiss" | "action") => {
    setCtxMenu(null);
    const trigger = ctxTriggerRef.current;
    ctxTriggerRef.current = null;
    if (!trigger || !trigger.isConnected) return;
    if (reason === "dismiss") {
      requestAnimationFrame(() => {
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
      });
      return;
    }
    // 执行菜单动作后，若焦点未转移到弹窗或重命名输入框，则安全归还至触发按钮
    requestAnimationFrame(() => {
      const active = document.activeElement as HTMLElement | null;
      const movedToInteractive =
        active &&
        active !== document.body &&
        Boolean(active.closest("[role='dialog'], input, textarea"));
      if (!movedToInteractive && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    });
  }, []);

  const dragPathSet = useMemo(
    () => new Set(dragGhost?.items.map((i) => i.path) ?? []),
    [dragGhost],
  );

  // 渲染同级折叠占位行 `... [N]` 与其展开内容
  const renderFoldedSection = (
    foldedNodes: TreeNode[],
    dirKey: string,
    folderLabel: string,
    depth: number,
  ) => {
    if (foldedNodes.length === 0) return null;
    const isGroupExpanded = expandedFoldedDirs.has(dirKey);
    return (
      <React.Fragment key={`folded-${dirKey || "root"}`}>
        <div
          className={`tree-folder tree-node-folded-toggle${isGroupExpanded ? " expanded" : " tree-depth-hover"}`}
          style={{ "--tree-indent": treeIndent(depth) + "px" } as React.CSSProperties}
          title={
            isGroupExpanded
              ? `收起「${folderLabel}」中已折叠的项目（${foldedNodes.length}）`
              : `展开「${folderLabel}」中已折叠的项目（${foldedNodes.length}）`
          }
          data-folded-toggle="1"
          data-folded-dir={dirKey}
          onClick={(e) => {
            e.stopPropagation();
            handleToggleFoldedDir(dirKey);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setCtxMenu({
              kind: "foldedRow",
              x: e.clientX,
              y: e.clientY,
              dirKey,
              folderLabel,
              foldedPaths: foldedNodes.map((n) => n.path),
              isExpanded: isGroupExpanded,
            });
          }}
        >
          <span className={`tree-chevron${isGroupExpanded ? " expanded" : ""}`} aria-hidden="true">
            <ChevronRight className="w-3 h-3" />
          </span>
          <span className="tree-folded-dots">...</span>
          <span className="tree-folded-count">{foldedNodes.length}</span>
        </div>
        {isGroupExpanded && (
          <div className="tree-folded-group">
            {foldedNodes.map((child) => renderNode(child, depth))}
          </div>
        )}
      </React.Fragment>
    );
  };

  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    const isEditing = editing?.path === node.path;
    const isSelected = selectedPaths.has(node.path);
    const starred = starredPaths.has(normalizeTreeKey(node.path));

    if (node.note) {
      const note = node.note;
      const isActive = !creating && note.slug === activeSlug;
      const readOnly = isReadOnlyNote(note);
      const displayLabel = node.name;

      const handleNoteClick = (e: React.MouseEvent) => {
        if (suppressNextClickRef.current) return;
        const now = Date.now();
        const isFastDouble =
          lastClickRef.current.path === note.slug && now - lastClickRef.current.at < 260;
        lastClickRef.current = { path: note.slug, at: now };
        const onName = Boolean((e.target as HTMLElement | null)?.closest?.(".tree-name"));
        if (isFastDouble && onName && !readOnly) {
          e.preventDefault();
          e.stopPropagation();
          startRename(note.slug, false, node.name, readOnly);
          return;
        }
        if (e.shiftKey) {
          e.preventDefault();
          handleRangeSelect(note.slug);
          lastClickedPathRef.current = note.slug;
          onSelectNote(note.slug);
          return;
        }
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          setSelectedPaths((prev) => {
            const next = new Set(prev);
            if (next.has(note.slug)) next.delete(note.slug);
            else next.add(note.slug);
            return next;
          });
          lastClickedPathRef.current = note.slug;
          onSelectNote(note.slug);
          return;
        }
        setSelectedPaths(new Set([note.slug]));
        lastClickedPathRef.current = note.slug;
        onSelectNote(note.slug);
      };

      const handleNoteContextMenu = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (!selectedPaths.has(note.slug)) {
          setSelectedPaths(new Set([note.slug]));
          lastClickedPathRef.current = note.slug;
        }
        setCtxMenu({ kind: "note", x: e.clientX, y: e.clientY, note, name: node.name });
      };

      if (isEditing) {
        return (
          <div
            key={node.path}
            data-tree-path={note.slug}
            data-is-dir="0"
            className="w-full pr-2.5 py-1 rounded-md flex items-center gap-2 bg-[var(--bg-surface)]"
            style={{ paddingLeft: treeIndent(depth) + 8 }}
          >
            <span
              className="file-dot w-[6px] h-[6px] rounded-full shrink-0"
              data-published={note.published ? "1" : "0"}
            />
            <input
              ref={renameInputRef}
              className="tree-name-input"
              defaultValue={editing.initialValue}
              aria-label="文件路径名称"
              title="仅修改 slug 和文件路径；正文 H1 与备用元数据标题不变"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitRename((e.target as HTMLInputElement).value);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelRename();
                }
              }}
              onBlur={(e) => void commitRename(e.target.value)}
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        );
      }

      return (
        <div
          key={node.path}
          style={{ "--tree-indent": treeIndent(depth) + "px" } as React.CSSProperties}
          data-tree-path={note.slug}
          data-is-dir="0"
          data-active={isActive ? "1" : "0"}
          data-published={note.published ? "1" : "0"}
          onContextMenu={handleNoteContextMenu}
          className={`tree-row w-full rounded-md flex items-center transition-colors ${noteRowState(isActive, isSelected, selectedPaths.size)}${starred ? " starred" : ""}${dragPathSet.has(note.slug) ? " opacity-45" : ""}`}
        >
          <button
            type="button"
            onClick={handleNoteClick}
            onMouseDown={(e) => handleTreeNodeMouseDown(e, note.slug, displayLabel, false, readOnly)}
            title={note.slug}
            aria-label={`打开文章：${displayLabel}`}
            aria-current={isActive ? "page" : undefined}
            className={`flex-1 min-w-0 text-left ${isMobile ? "pr-1" : "pr-2.5"} py-[5px] rounded-md flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset`}
            style={{ paddingLeft: treeIndent(depth) + 8 }}
          >
            <span
              className="file-dot w-[6px] h-[6px] rounded-full shrink-0"
              data-published={note.published ? "1" : "0"}
              title={note.published ? "已发布" : "未发布（草稿）"}
            />
            {showFileIcons && <FileText className="w-3.5 h-3.5 shrink-0 opacity-60" aria-hidden="true" />}
            <span className="tree-name text-[12.5px] truncate flex-1">{displayLabel}</span>
            {note.pinned && (
              <span title="博客置顶" className="inline-flex shrink-0">
                <Pin className="w-3 h-3 text-[var(--accent)] opacity-75" aria-hidden="true" />
              </span>
            )}
            {starred && (
              <Star
                className="tree-star w-3 h-3 shrink-0"
                style={{ fill: "currentColor", stroke: "none" }}
                aria-hidden="true"
              />
            )}
            {note.encrypted && (
              <span title="密码锁（已加密）" data-note-encrypted-badge="1" className="inline-flex shrink-0">
                <Lock className="w-3 h-3 text-[var(--accent)]" aria-hidden="true" />
              </span>
            )}
            {note.protected && (
              <span title="只读保护（仅管理员可解除）" className="inline-flex shrink-0">
                <Lock className="w-3 h-3 text-[var(--text-tertiary)]" aria-hidden="true" />
              </span>
            )}
          </button>
          {isMobile && (
            <button
              type="button"
              data-mobile-note-more={note.slug}
              aria-label={`更多操作：${displayLabel}`}
              aria-haspopup="menu"
              aria-expanded={ctxMenu?.kind === "note" && ctxMenu.note.slug === note.slug}
              onClick={(e) => {
                e.stopPropagation();
                openMoreMenuForNote(e.currentTarget, note, node.name);
              }}
              className="min-w-[36px] min-h-[36px] mr-0.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0 inline-flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset"
            >
              <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      );
    }

    // 文件夹节点
    const isOpen = expanded.has(node.path);
    const descendantNotes = collectDescendantNotes(node);
    const noteCount = descendantNotes.length;
    const folderReadOnly = descendantNotes.some((n) => isReadOnlyNote(n));

    const handleFolderClick = (e: React.MouseEvent) => {
      if (suppressNextClickRef.current) return;
      const now = Date.now();
      const isFastDouble =
        lastClickRef.current.path === node.path && now - lastClickRef.current.at < 260;
      lastClickRef.current = { path: node.path, at: now };
      const onName = Boolean((e.target as HTMLElement | null)?.closest?.(".tree-name"));
      if (isFastDouble && onName && !folderReadOnly) {
        e.preventDefault();
        e.stopPropagation();
        startRename(node.path, true, node.name, folderReadOnly);
        return;
      }
      if (e.shiftKey) {
        e.preventDefault();
        handleRangeSelect(node.path);
        lastClickedPathRef.current = node.path;
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setSelectedPaths((prev) => {
          const next = new Set(prev);
          if (next.has(node.path)) next.delete(node.path);
          else next.add(node.path);
          return next;
        });
        lastClickedPathRef.current = node.path;
        return;
      }
      setSelectedPaths(new Set([node.path]));
      lastClickedPathRef.current = node.path;
      toggleDir(node.path);
    };

    const handleFolderContextMenu = (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!selectedPaths.has(node.path)) {
        setSelectedPaths(new Set([node.path]));
        lastClickedPathRef.current = node.path;
      }
      setCtxMenu({
        kind: "folder",
        x: e.clientX,
        y: e.clientY,
        path: node.path,
        name: node.name,
        isOpen,
        readOnly: folderReadOnly,
        noteCount,
      });
    };

    const visibleChildren: TreeNode[] = [];
    const foldedChildren: TreeNode[] = [];
    if (isOpen) {
      for (const child of node.children) {
        if (foldedPaths.has(normalizeTreeKey(child.path))) foldedChildren.push(child);
        else visibleChildren.push(child);
      }
    }

    const isDragTarget = dragOverDir === node.path;

    return (
      <div key={node.path} className={`tree-branch${isDragTarget ? " drag-over-branch" : ""}`}>
        <div
          style={{ "--tree-indent": treeIndent(depth) + "px" } as React.CSSProperties}
          className={`tree-folder group flex items-center rounded-md transition-colors ${
            isDragTarget
              ? "tree-drag-over"
              : isSelected
                ? "tree-row-selected"
                : "tree-depth-hover"
          }${starred ? " starred" : ""}${dragPathSet.has(node.path) ? " opacity-45" : ""}`}
          onContextMenu={handleFolderContextMenu}
        >
          {isEditing ? (
            <div
              data-tree-path={node.path}
              data-is-dir="1"
              className="flex-1 min-w-0 pr-2 py-1 flex items-center gap-1.5 text-xs"
              style={{ paddingLeft: treeIndent(depth) + 8 }}
            >
              {isOpen ? (
                <ChevronDown className="w-3 h-3 shrink-0 opacity-70" />
              ) : (
                <ChevronRight className="w-3 h-3 shrink-0 opacity-70" />
              )}
              {isOpen ? (
                <FolderOpen className="w-[13px] h-[13px] shrink-0 text-[var(--accent)] opacity-75" />
              ) : (
                <Folder className="w-[13px] h-[13px] shrink-0 tree-muted" />
              )}
              <input
                ref={renameInputRef}
                className="tree-name-input"
                defaultValue={editing.initialValue}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitRename((e.target as HTMLInputElement).value);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelRename();
                  }
                }}
                onBlur={(e) => void commitRename(e.target.value)}
                onClick={(e) => e.stopPropagation()}
              />
            </div>
          ) : (
            <>
              <button
                type="button"
                data-tree-path={node.path}
                data-is-dir="1"
                onClick={handleFolderClick}
                onMouseDown={(e) =>
                  handleTreeNodeMouseDown(e, node.path, node.name, true, folderReadOnly)
                }
                title={node.path}
                aria-label={`${isOpen ? "收起" : "展开"}文件夹：${node.name}`}
                aria-expanded={isOpen}
                className="flex-1 min-w-0 text-left pr-2 py-[5px] flex items-center gap-1.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset"
                style={{ paddingLeft: treeIndent(depth) + 8 }}
              >
                <span
                  className={`tree-chevron${isOpen ? " expanded" : ""}`}
                  aria-hidden="true"
                >
                  <ChevronRight className="w-3 h-3 shrink-0 opacity-70" />
                </span>
                {isOpen ? (
                  <FolderOpen className="w-[13px] h-[13px] shrink-0 text-[var(--accent)] opacity-75" />
                ) : (
                  <Folder className="w-[13px] h-[13px] shrink-0 tree-muted" />
                )}
                <span className="tree-name truncate flex-1">{node.name}</span>
                {starred && (
                  <Star
                    className="tree-star w-3 h-3 shrink-0"
                    style={{ fill: "currentColor", stroke: "none" }}
                    aria-hidden="true"
                  />
                )}
                <span
                  className={`tree-muted font-mono text-[10.5px] tabular-nums transition-opacity duration-150 ${
                    isMobile ? "" : "group-hover:opacity-0"
                  }`}
                >
                  {noteCount}
                </span>
              </button>
              <button
                type="button"
                data-mobile-folder-create={isMobile ? node.path : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  onCreateNote(node.path);
                }}
                title={`在「${node.path}」下新建文章`}
                aria-label={`在 ${node.path} 下新建文章`}
                className={`${
                  isMobile
                    ? "flex w-10 h-10"
                    : "flex w-6 h-6 absolute right-1 top-1/2 -translate-y-1/2 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto"
                } items-center justify-center rounded text-[var(--text-tertiary)] hover:text-[var(--accent)] hover:bg-[var(--bg-surface)] transition-all duration-150 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]`}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              {isMobile && (
                <button
                  type="button"
                  data-mobile-folder-more={node.path}
                  aria-label={`文件夹更多操作：${node.name}`}
                  aria-haspopup="menu"
                  aria-expanded={ctxMenu?.kind === "folder" && ctxMenu.path === node.path}
                  onClick={(e) => {
                    e.stopPropagation();
                    openMoreMenuForFolder(e.currentTarget, node, isOpen, folderReadOnly, noteCount);
                  }}
                  className="min-w-10 min-h-10 mr-0.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0 inline-flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </>
          )}
        </div>
        {isOpen && (
          <div
            className="tree-children"
            style={{ "--tree-depth": depth } as React.CSSProperties}
          >
            {visibleChildren.length === 0 && foldedChildren.length === 0 ? (
              <div
                className="py-1 text-[11px] italic text-[var(--text-tertiary)] select-none"
                style={{ paddingLeft: treeIndent(depth + 1) + 8 }}
              >
                空文件夹 · 可通过上方“新建”添加文章
              </div>
            ) : (
              <>
                {visibleChildren.map((child) => renderNode(child, depth + 1))}
                {renderFoldedSection(
                  foldedChildren,
                  normalizeTreeKey(node.path),
                  node.name,
                  depth + 1,
                )}
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  // 根节点按折叠状态分组
  const { visibleRoot, foldedRoot } = useMemo(() => {
    const vis: TreeNode[] = [];
    const fld: TreeNode[] = [];
    for (const node of tree) {
      if (foldedPaths.has(normalizeTreeKey(node.path))) fld.push(node);
      else vis.push(node);
    }
    return { visibleRoot: vis, foldedRoot: fld };
  }, [tree, foldedPaths]);

  const isResizing = !isMobile && pulling?.side === "left";
  const computedWidth = open ? (isResizing ? pullWidth : width) : 0;

  return (
    <aside
      style={isMobile ? undefined : { width: computedWidth }}
      aria-hidden={isMobile && !open ? true : undefined}
      aria-label="文章与文件夹"
      className={
        isMobile
          ? `side-left side-mobile fixed inset-y-0 left-0 z-40 w-[min(84vw,320px)] bg-[var(--bg-secondary)] border-r border-t-border/60 shadow-2xl flex flex-col transition-transform duration-200 ease-out overflow-hidden ${
              open ? "translate-x-0" : "-translate-x-full pointer-events-none"
            }`
          : `side-left relative shrink-0 bg-[var(--bg-secondary)] flex flex-col transition-all duration-200 ease-out overflow-hidden ${
              open ? "opacity-100" : "opacity-0 pointer-events-none"
            }${isResizing ? " resizing" : ""}${open && isResizing && pullWidth < SIDE_MIN_W ? " pushing-in" : ""}`
      }
    >
      {!isMobile && open && (
        <div
          className="side-handle left"
          title="拖动调宽 · 单击收起"
          onMouseDown={onStartPull}
        />
      )}

      {/* 顶部搜索框 + 新建按钮（移动端附带关闭按钮） */}
      <div className="px-3 pt-3 pb-2 space-y-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-[var(--text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题或路径..."
              aria-label="筛选文章"
              className="w-full min-h-10 sm:min-h-8 bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] pl-8 pr-8 py-1.5 rounded-md border border-transparent focus:border-t-accent/60 focus:outline-none transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="清空文章筛选"
                className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 inline-flex items-center justify-center rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => onCreateNote("")}
            title="新建文章"
            className={`shrink-0 h-10 sm:h-[30px] px-2.5 rounded-md text-xs font-semibold flex items-center gap-1 transition-all cursor-pointer ${
              creating
                ? "bg-[var(--bg-surface)] text-[var(--accent)] ring-1 ring-t-accent/60"
                : "bg-[var(--accent)] hover:opacity-90 text-[var(--bg-secondary)]"
            }`}
          >
            <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
            <span>新建</span>
          </button>
          {isMobile && onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="关闭侧栏"
              className="shrink-0 h-10 w-10 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* 状态筛选 */}
        <div className="grid grid-cols-3 gap-0.5 p-0.5 rounded-md bg-t-bg/70">
          {(
            [
              ["all", "全部"],
              ["draft", "草稿"],
              ["published", "已发布"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={`min-h-9 sm:min-h-7 py-1 text-[11px] rounded font-medium transition-colors cursor-pointer ${
                filter === k
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* 文件树工具行（排序 + 新建文件夹 + 定位当前文章 + 折叠/展开全部） */}
        {treeMode && (
          <div className="flex items-center justify-between px-0.5 pt-0.5 text-[11px] text-[var(--text-tertiary)]">
            <span className="truncate select-none">
              {activeFoldedCount > 0 ? `已折叠 ${activeFoldedCount} 项` : "文件树"}
            </span>
            <div className="flex items-center gap-0.5 shrink-0">
              <div className="relative" ref={sortMenuRef}>
                <button
                  type="button"
                  onClick={() => setSortMenuOpen((v) => !v)}
                  title="排序方式"
                  aria-label="排序方式"
                  aria-expanded={sortMenuOpen}
                  className={`h-10 w-10 sm:h-7 sm:w-7 inline-flex items-center justify-center rounded hover:bg-[var(--bg-hover)] transition-colors cursor-pointer ${
                    sortKey !== "name-asc"
                      ? "text-[var(--accent)]"
                      : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <ArrowUpDown className="w-3.5 h-3.5" />
                </button>
                {sortMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full mt-1 w-40 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] shadow-xl p-1 z-30"
                  >
                    {SORT_OPTIONS.map((opt) => {
                      const active = sortKey === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            setSortKey(opt.key);
                            setSortMenuOpen(false);
                          }}
                          className={`w-full px-2 py-1.5 rounded-md text-left text-[11.5px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          <span>{opt.label}</span>
                          {active && <Check className="w-3 h-3 text-[var(--accent)] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleCreateFolder(resolveToolbarFolderTarget())}
                title="新建文件夹"
                aria-label="新建文件夹"
                className="h-10 w-10 sm:h-7 sm:w-7 inline-flex items-center justify-center rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRevealActive}
                disabled={!activeSlug}
                title="定位当前文章"
                aria-label="定位当前文章"
                className="h-10 w-10 sm:h-7 sm:w-7 inline-flex items-center justify-center rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={hasExpandedDir ? handleCollapseAll : handleExpandAll}
                disabled={allDirPaths.length === 0 && expandedFoldedDirs.size === 0}
                title={hasExpandedDir ? "折叠全部" : "展开全部"}
                aria-label={hasExpandedDir ? "折叠全部" : "展开全部"}
                className="h-10 w-10 sm:h-7 sm:w-7 inline-flex items-center justify-center rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
              >
                {hasExpandedDir ? (
                  <ChevronsDownUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronsUpDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        )}

        {/* 多选批量操作条（选中 >= 2 项时出现） */}
        {selectedPaths.size > 1 && (
          <div
            data-batch-bar="1"
            className="flex items-center justify-between gap-1 px-2 py-1 rounded-md bg-t-accent/14 border border-t-accent/35 text-[11px] text-[var(--text-primary)]"
          >
            <span className="font-medium truncate tabular-nums">
              已选 {selectedPaths.size} 项
            </span>
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => openMoveModalForPaths(selectedPaths)}
                title="批量移动到..."
                aria-label="批量移动到"
                className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <FolderInput className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const list = [...selectedPaths];
                  const allStarred = list.every((p) => isStarred(p));
                  setStarred(list, !allStarred);
                }}
                title="批量标星 / 取消标星"
                aria-label="批量标星"
                className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
              >
                <Star className="w-3.5 h-3.5" />
              </button>
              {treeMode && (
                <button
                  type="button"
                  onClick={() => {
                    const list = [...selectedPaths];
                    const allFolded = list.every((p) => isFolded(p));
                    handleSetFolded(list, !allFolded);
                  }}
                  title="批量折叠"
                  aria-label="批量折叠"
                  className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ListCollapse className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => requestDeletePaths(selectedPaths)}
                title="批量删除 (Delete)"
                aria-label="批量删除"
                className="p-1 rounded hover:bg-t-danger/15 text-[var(--danger)] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setSelectedPaths(new Set())}
                title="取消多选 (Esc)"
                aria-label="取消多选"
                className="h-10 w-10 sm:h-7 sm:w-7 inline-flex items-center justify-center rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 文章列表 / 文件树（支持空白处拖动框选多选与多选批量拖拽移动） */}
      <div
        ref={treeRef}
        tabIndex={-1}
        onKeyDown={handleTreeKeyDown}
        onMouseDown={handleMarqueeMouseDown}
        onClick={(e) => {
          if (suppressNextClickRef.current) return;
          if (e.target === e.currentTarget) setSelectedPaths(new Set());
        }}
        onContextMenu={(e) => {
          if (!treeMode) return;
          const target = e.target as HTMLElement;
          if (target.closest("[data-tree-path], [data-folded-toggle]")) return;
          e.preventDefault();
          setCtxMenu({ kind: "blank", x: e.clientX, y: e.clientY });
        }}
        className={`sidebar-tree-body no-scrollbar relative flex-1 overflow-y-auto px-2 pt-[5px] pb-24 min-h-0 outline-none select-none${
          dragGhost ? " dragging" : ""
        }${dragOverDir === "" ? " drag-over-root" : ""}${
          marqueeBox ? " marquee-selecting" : ""
        }${selectionInactive ? " selection-inactive" : ""}`}
      >
        {treeMode ? (
          tree.length === 0 ? (
            <div className="text-center py-10 px-4 space-y-3 text-xs text-[var(--text-tertiary)]">
              <p>暂无文章或文件夹</p>
              <button
                type="button"
                onClick={() => onCreateNote("")}
                className="mx-auto min-h-10 px-3 rounded-md bg-t-accent/12 text-[var(--accent)] inline-flex items-center gap-1.5 hover:bg-t-accent/20 cursor-pointer"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                <span>新建第一篇文章</span>
              </button>
            </div>
          ) : (
            <>
              {visibleRoot.map((node) => renderNode(node, 0))}
              {renderFoldedSection(foldedRoot, "", "根目录", 0)}
            </>
          )
        ) : filtered.length === 0 ? (
          <div className="text-center py-10 text-xs text-[var(--text-tertiary)]">
            没有匹配的文章
          </div>
        ) : (
          filtered.map((n) => {
            const isActive = !creating && n.slug === activeSlug;
            const isSelected = selectedPaths.has(n.slug);
            const starred = starredPaths.has(normalizeTreeKey(n.slug));
            const leafName = leafNameOf(n.slug);
            return (
              <div
                key={n.slug}
                data-tree-path={n.slug}
                data-is-dir="0"
                data-active={isActive ? "1" : "0"}
                data-published={n.published ? "1" : "0"}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!selectedPaths.has(n.slug)) {
                    setSelectedPaths(new Set([n.slug]));
                    lastClickedPathRef.current = n.slug;
                  }
                  setCtxMenu({
                    kind: "note",
                    x: e.clientX,
                    y: e.clientY,
                    note: n,
                    name: leafName,
                  });
                }}
                className={`tree-row w-full rounded-md flex items-center transition-colors ${noteRowState(isActive, isSelected, selectedPaths.size)}${starred ? " starred" : ""}`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    if (suppressNextClickRef.current) return;
                    if (e.shiftKey) {
                      e.preventDefault();
                      handleRangeSelect(n.slug);
                      lastClickedPathRef.current = n.slug;
                      onSelectNote(n.slug);
                      return;
                    }
                    if (e.ctrlKey || e.metaKey) {
                      e.preventDefault();
                      setSelectedPaths((prev) => {
                        const next = new Set(prev);
                        if (next.has(n.slug)) next.delete(n.slug);
                        else next.add(n.slug);
                        return next;
                      });
                      lastClickedPathRef.current = n.slug;
                      onSelectNote(n.slug);
                      return;
                    }
                    setSelectedPaths(new Set([n.slug]));
                    lastClickedPathRef.current = n.slug;
                    onSelectNote(n.slug);
                  }}
                  title={n.slug}
                  aria-label={`打开文章：${leafName}`}
                  aria-current={isActive ? "page" : undefined}
                  className={`flex-1 min-w-0 text-left pl-2.5 ${isMobile ? "pr-1" : "pr-2.5"} py-2 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="file-dot w-[6px] h-[6px] rounded-full shrink-0"
                      data-published={n.published ? "1" : "0"}
                      title={n.published ? "已发布" : "未发布（草稿）"}
                    />
                    <FileText className="w-3.5 h-3.5 shrink-0 opacity-50" aria-hidden="true" />
                    <span className="tree-name text-[12.5px] truncate flex-1">
                      {leafName}
                    </span>
                    {n.pinned && (
                      <span title="博客置顶" className="inline-flex shrink-0">
                        <Pin className="w-3 h-3 text-[var(--accent)] opacity-75" aria-hidden="true" />
                      </span>
                    )}
                    {starred && (
                      <Star
                        className="tree-star w-3 h-3 shrink-0"
                        style={{ fill: "currentColor", stroke: "none" }}
                        aria-hidden="true"
                      />
                    )}
                    {n.encrypted && (
                      <span title="密码锁（已加密）" data-note-encrypted-badge="1" className="inline-flex shrink-0">
                        <Lock className="w-3 h-3 text-[var(--accent)]" aria-hidden="true" />
                      </span>
                    )}
                    {n.protected && (
                      <span title="只读保护（仅管理员可解除）" className="inline-flex shrink-0">
                        <Lock className="w-3 h-3 text-[var(--text-tertiary)]" aria-hidden="true" />
                      </span>
                    )}
                  </div>
                  <div className="mt-1 pl-3.5 text-[10px] text-[var(--text-tertiary)]">
                    <span className="font-mono truncate max-w-[120px]">{n.slug}</span>
                  </div>
                </button>
                {isMobile && (
                  <button
                    type="button"
                    data-mobile-note-more={n.slug}
                    aria-label={`更多操作：${leafName}`}
                    aria-haspopup="menu"
                    aria-expanded={ctxMenu?.kind === "note" && ctxMenu.note.slug === n.slug}
                    onClick={(e) => {
                      e.stopPropagation();
                      openMoreMenuForNote(e.currentTarget, n, leafName);
                    }}
                    className="min-w-[36px] min-h-[36px] mr-1 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0 inline-flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-inset"
                  >
                    <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })
        )}

        {marqueeBox && (
          <div
            className="tree-marquee-rect"
            data-tree-marquee="1"
            aria-hidden="true"
            style={{
              left: marqueeBox.left,
              top: marqueeBox.top,
              width: marqueeBox.width,
              height: marqueeBox.height,
            }}
          />
        )}
      </div>

      {/* 底部：文章计数 + 环境标识 + 设置入口按钮（对齐桌面端 Tydora 左下角设置） */}
      <div className="px-3 py-2 pb-safe bg-[var(--bg-secondary)] border-t border-t-border/30 flex items-center justify-between gap-2 shrink-0 text-[11px] text-[var(--text-tertiary)]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="tabular-nums truncate">共 {notes.length} 篇文章</span>
          {IS_DEMO && (
            <span className="font-mono text-[10px] font-semibold text-[var(--accent)] shrink-0">
              DEMO
            </span>
          )}
        </div>
        <button
          type="button"
          data-sidebar-settings="1"
          onClick={() => onOpenSettings()}
          title="工作台设置 (Ctrl+,)"
          aria-label="打开工作台设置"
          className="px-2 py-1 rounded-md text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
        >
          <Settings className="w-3.5 h-3.5" />
          <span>设置</span>
        </button>
      </div>

      {ctxMenu && (
        <TreeContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={contextMenuItems}
          onClose={handleCloseCtxMenu}
        />
      )}

      <FolderPickerModal
        open={moveModalItems !== null && moveModalItems.length > 0}
        items={moveModalItems ?? []}
        existingDirs={allDirPaths}
        onConfirm={(dir) => void handleConfirmMove(dir)}
        onCancel={() => setMoveModalItems(null)}
      />

      {dragGhost &&
        createPortal(
          <div
            className="tree-drag-ghost"
            style={{ left: dragGhost.x + 14, top: dragGhost.y + 12 }}
          >
            {dragGhost.items.length > 1 ? (
              <>
                <Files className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span>已选 {dragGhost.items.length} 项</span>
              </>
            ) : dragGhost.items[0]?.isDirectory ? (
              <>
                <Folder className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate max-w-[160px]">{dragGhost.items[0].label}</span>
              </>
            ) : (
              <>
                <FileText className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate max-w-[160px]">{dragGhost.items[0]?.label}</span>
              </>
            )}
            {dragOverDir !== null && (
              <span className="text-[10px] text-[var(--accent)] font-mono shrink-0">
                → {dragOverDir || "根目录"}
              </span>
            )}
          </div>,
          document.body,
        )}
    </aside>
  );
}
