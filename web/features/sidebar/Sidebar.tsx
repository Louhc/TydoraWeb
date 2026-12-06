import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Crosshair,
  FilePlus2,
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
  Pencil,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { BLOG_FRONTEND_URL, IS_DEMO, isReadOnlyNote, type NoteSummary } from "../../api/notesApi";
import { SIDE_MIN_W, type PullState } from "../../state/useSidebarLayout";
import { formatRelativeTime } from "../../utils/markdownMeta";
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
import TreeContextMenu, { type TreeContextMenuItem } from "./TreeContextMenu";
import FolderPickerModal from "./FolderPickerModal";

const EXP_KEY = IS_DEMO ? "tydora-demo-expanded" : "tydora-expanded";
const MENU_ICON_CLS = "w-3.5 h-3.5";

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

interface MoveModalState {
  path: string;
  label: string;
  isDirectory: boolean;
}

function buildTree(notes: NoteSummary[], folders: string[] = []): TreeNode[] {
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

  const sortLevel = (ls: TreeNode[]) => {
    ls.sort((a, b) =>
      !!a.note === !!b.note
        ? a.name.localeCompare(b.name, "zh-Hans-CN")
        : a.note
          ? 1
          : -1,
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

function validateTreeSegment(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "名称不能为空";
  if (trimmed.includes("/") || trimmed.includes("\\")) return "名称不能包含斜杠 / 或 \\";
  if (trimmed.includes("..")) return "名称不能包含 ..";
  if (/[\x00-\x1f]/.test(trimmed)) return "名称包含非法控制字符";
  if (trimmed.length > 120) return "名称过长（上限 120 个字符）";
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
  width: number;
  pulling: PullState | null;
  pullWidth: number;
  onStartPull: (e: React.MouseEvent) => void;
  onCloseMobile?: () => void;
  onSelectNote: (slug: string) => void;
  onCreateNote: (initialDir?: string) => void;
  onCreateFolder: (dirPath: string) => Promise<boolean>;
  onRenameNote: (fromSlug: string, toSlug: string, newTitle?: string) => Promise<boolean>;
  onRenameFolder: (fromDir: string, toDir: string) => Promise<boolean>;
  onDuplicateNote: (slug: string) => Promise<void>;
  onDeleteNotes: (slugs: string[]) => void;
  onDeleteFolder: (dirPath: string, noteCount: number) => void;
  onPublishNote: (slug: string) => Promise<void>;
  onUnpublishNote: (slug: string) => Promise<void>;
  onToast: (text: string, type?: "success" | "info" | "danger") => void;
}

export default function Sidebar({
  notes,
  folders = [],
  activeSlug,
  creating = false,
  open,
  isMobile = false,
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
  onDeleteNotes,
  onDeleteFolder,
  onPublishNote,
  onUnpublishNote,
  onToast,
}: SidebarProps) {
  const [filter, setFilter] = useState<"all" | "draft" | "published">("all");
  const [query, setQuery] = useState("");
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

  // 多选、内联重命名、右键菜单、移动文件夹弹窗
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<{
    path: string;
    isDirectory: boolean;
    initialValue: string;
  } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [moveModal, setMoveModal] = useState<MoveModalState | null>(null);

  // 鼠标拖拽移动状态（迁移自桌面端 Tydora：5px 位移阈值 + 目标高亮 + 悬停自动展开）
  const [dragGhost, setDragGhost] = useState<{
    srcPath: string;
    label: string;
    isDirectory: boolean;
    x: number;
    y: number;
  } | null>(null);
  const [dragOverDir, setDragOverDir] = useState<string | null>(null);
  const dragStartRef = useRef<{
    x: number;
    y: number;
    path: string;
    label: string;
    isDirectory: boolean;
  } | null>(null);
  const dragActiveRef = useRef(false);
  const dragOverDirRef = useRef<string | null>(null);
  const suppressNextClickRef = useRef(false);
  const autoExpandTimerRef = useRef<number | null>(null);
  const autoExpandTargetRef = useRef<string | null>(null);

  const treeRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameCommittedRef = useRef(false);
  const lastClickedPathRef = useRef<string | null>(null);
  const lastClickRef = useRef<{ path: string; at: number }>({ path: "", at: 0 });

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

  const filtered = useMemo(
    () =>
      notes.filter(
        (n) =>
          (filter === "all" || (filter === "published") === n.published) &&
          (!query ||
            n.title.toLowerCase().includes(query.toLowerCase()) ||
            n.slug.toLowerCase().includes(query.toLowerCase())),
      ),
    [notes, filter, query],
  );

  const tree = useMemo(() => buildTree(notes, folders), [notes, folders]);
  const allDirPaths = useMemo(() => collectAllDirPaths(tree), [tree]);
  const noteBySlug = useMemo(() => new Map(notes.map((n) => [n.slug, n])), [notes]);
  const dirSet = useMemo(() => new Set(allDirPaths), [allDirPaths]);
  const treeMode = !query && filter === "all";

  const noteBySlugRef = useRef(noteBySlug);
  noteBySlugRef.current = noteBySlug;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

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

      const issue = validateTreeSegment(trimmed);
      if (issue) {
        onToast(issue, "danger");
        requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
        return;
      }

      const parent = parentDirOf(current.path);
      const nextPath = parent ? `${parent}/${trimmed}` : trimmed;

      if (current.isDirectory) {
        const ok = await onRenameFolder(current.path, nextPath);
        if (ok) {
          remapExpandedDirs(current.path, nextPath);
          setSelectedPaths(new Set([nextPath]));
        }
      } else {
        const ok = await onRenameNote(current.path, nextPath, trimmed);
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

  /** 执行文章或文件夹移动到目标目录（供弹窗与拖拽共用） */
  const moveEntryToDir = useCallback(
    async (srcPath: string, isDirectory: boolean, targetDir: string) => {
      const leaf = srcPath.split("/").pop() || srcPath;
      const nextPath = targetDir ? `${targetDir}/${leaf}` : leaf;
      if (nextPath === srcPath) return;
      if (isDirectory && (targetDir === srcPath || targetDir.startsWith(`${srcPath}/`))) {
        onToast("不能将文件夹移动到自身子目录下", "danger");
        return;
      }

      if (isDirectory) {
        const ok = await onRenameFolder(srcPath, nextPath);
        if (ok) {
          remapExpandedDirs(srcPath, nextPath);
          if (targetDir) {
            setExpanded((prev) => new Set([...prev, ...ancestorDirsOf(nextPath), targetDir]));
          }
          setSelectedPaths(new Set([nextPath]));
        }
      } else {
        const note = noteBySlugRef.current.get(srcPath);
        const ok = await onRenameNote(srcPath, nextPath, note?.title);
        if (ok) {
          if (targetDir) {
            setExpanded((prev) => new Set([...prev, ...ancestorDirsOf(nextPath), targetDir]));
          }
          setSelectedPaths(new Set([nextPath]));
        }
      }
    },
    [onRenameFolder, onRenameNote, onToast, remapExpandedDirs],
  );

  const handleConfirmMove = useCallback(
    async (targetDir: string) => {
      if (!moveModal) return;
      const { path, isDirectory } = moveModal;
      setMoveModal(null);
      await moveEntryToDir(path, isDirectory, targetDir);
    },
    [moveModal, moveEntryToDir],
  );

  // ── 鼠标拖拽移动（5px 阈值、目标目录高亮、悬停自动展开折叠目录） ──
  const handleTreeNodeMouseDown = useCallback(
    (e: React.MouseEvent, nodePath: string, label: string, isDirectory: boolean, readOnly: boolean) => {
      if (e.button !== 0 || readOnly || editing || !treeMode) return;
      dragStartRef.current = { x: e.clientX, y: e.clientY, path: nodePath, label, isDirectory };
      dragActiveRef.current = false;
    },
    [editing, treeMode],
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
      srcPath: string,
      isDirectory: boolean,
    ): string | null => {
      const container = treeRef.current;
      if (!container) return null;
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

      if (targetDir === parentDirOf(srcPath)) return null;
      if (isDirectory && (targetDir === srcPath || targetDir.startsWith(`${srcPath}/`))) {
        return null;
      }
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
        srcPath: start.path,
        label: start.label,
        isDirectory: start.isDirectory,
        x: e.clientX,
        y: e.clientY,
      });
      const targetDir = resolveDropDir(e.clientX, e.clientY, start.path, start.isDirectory);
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
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 80);
        if (targetDir !== null) {
          void moveEntryToDir(start.path, start.isDirectory, targetDir);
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
  }, [moveEntryToDir]);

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

      if (e.key === "F2") {
        const path =
          selectedPaths.size === 1
            ? [...selectedPaths][0]
            : activeSlug || null;
        if (!path) return;
        e.preventDefault();
        const note = noteBySlug.get(path);
        if (note) {
          startRename(note.slug, false, note.title || note.slug.split("/").pop() || note.slug, isReadOnlyNote(note));
        } else if (dirSet.has(path)) {
          const folderNotes = notes.filter((n) => n.slug.startsWith(`${path}/`));
          const folderRO = folderNotes.some((n) => isReadOnlyNote(n));
          startRename(path, true, path.split("/").pop() || path, folderRO);
        }
      }
    },
    [editing, selectedPaths, activeSlug, noteBySlug, dirSet, notes, startRename],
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
          label: "移动到...",
          icon: <FolderInput className={MENU_ICON_CLS} />,
          disabled: ctxMenu.readOnly,
          separator: true,
          onClick: () =>
            setMoveModal({ path: ctxMenu.path, label: ctxMenu.path, isDirectory: true }),
        },
        {
          label: "复制目录路径",
          icon: <Link2 className={MENU_ICON_CLS} />,
          onClick: () => copyText(ctxMenu.path, "目录路径"),
        },
        {
          label:
            ctxMenu.noteCount > 0 ? `删除文件夹（${ctxMenu.noteCount} 篇）` : "删除空文件夹",
          icon: <Trash2 className={MENU_ICON_CLS} />,
          danger: true,
          disabled: ctxMenu.readOnly,
          separator: true,
          onClick: () => onDeleteFolder(ctxMenu.path, ctxMenu.noteCount),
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
    const batchNoteSlugs = batchTargets.filter((p) => noteBySlug.has(p));
    const batchSuffix = batchTargets.length > 1 ? ` (${batchTargets.length} 项)` : "";
    const batchDeleteSuffix =
      batchNoteSlugs.length > 1 ? ` (${batchNoteSlugs.length} 篇)` : "";
    const batchDeleteDisabled = batchNoteSlugs.some((s) => isReadOnlyNote(noteBySlug.get(s)));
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
        label: "重命名",
        icon: <Pencil className={MENU_ICON_CLS} />,
        shortcut: "F2",
        disabled: readOnly,
        separator: true,
        onClick: () => startRename(note.slug, false, note.title || name, readOnly),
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
        label: "移动到...",
        icon: <FolderInput className={MENU_ICON_CLS} />,
        disabled: readOnly,
        onClick: () =>
          setMoveModal({
            path: note.slug,
            label: `${note.title || name}（${note.slug}）`,
            isDirectory: false,
          }),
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
        label: `删除${batchDeleteSuffix}`,
        icon: <Trash2 className={MENU_ICON_CLS} />,
        danger: true,
        disabled: batchDeleteDisabled,
        separator: true,
        onClick: () => onDeleteNotes(batchNoteSlugs.length > 0 ? batchNoteSlugs : [note.slug]),
      },
    ];
  }, [
    ctxMenu,
    hasExpandedDir,
    allDirPaths.length,
    expandedFoldedDirs.size,
    activeFoldedCount,
    selectedPaths,
    noteBySlug,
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
    onDeleteFolder,
    onDuplicateNote,
    onPublishNote,
    onUnpublishNote,
    onDeleteNotes,
  ]);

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
          className={`tree-node-folded-toggle${isGroupExpanded ? " expanded" : ""}`}
          style={{ paddingLeft: depth * 14 + 6 }}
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
          <div className="tree-folded-group space-y-0.5">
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
      const displayLabel = note.title || node.name;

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
          startRename(note.slug, false, displayLabel, readOnly);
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
            style={{ paddingLeft: depth * 14 + 10 }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: note.published
                  ? "var(--status-published)"
                  : "var(--status-draft)",
              }}
            />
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
        );
      }

      return (
        <button
          key={node.path}
          type="button"
          data-tree-path={note.slug}
          data-is-dir="0"
          onClick={handleNoteClick}
          onMouseDown={(e) => handleTreeNodeMouseDown(e, note.slug, displayLabel, false, readOnly)}
          onContextMenu={handleNoteContextMenu}
          title={note.slug}
          className={`tree-row w-full text-left pr-2.5 py-1.5 rounded-md flex items-center gap-2 transition-colors cursor-pointer ${
            isActive
              ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium"
              : isSelected
                ? "tree-row-selected text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }${starred ? " starred" : ""}${dragGhost?.srcPath === note.slug ? " opacity-45" : ""}`}
          style={{ paddingLeft: depth * 14 + 10 }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{
              backgroundColor: note.published
                ? "var(--status-published)"
                : "var(--status-draft)",
            }}
            title={note.published ? "已发布" : "草稿"}
          />
          <span className="tree-name text-[13px] truncate flex-1">{displayLabel}</span>
          {starred && (
            <Star
              className="tree-star w-3 h-3 shrink-0"
              style={{ fill: "currentColor", stroke: "none" }}
              aria-hidden="true"
            />
          )}
          {note.protected && (
            <Lock className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />
          )}
          <span className="text-[10px] shrink-0 text-[var(--text-tertiary)] tabular-nums">
            {formatRelativeTime(note.updated)}
          </span>
        </button>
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
          className={`group flex items-center rounded-md transition-colors ${
            isDragTarget
              ? "tree-drag-over"
              : isSelected
                ? "tree-row-selected"
                : "hover:bg-[var(--bg-hover)]"
          }${starred ? " starred" : ""}${dragGhost?.srcPath === node.path ? " opacity-45" : ""}`}
          onContextMenu={handleFolderContextMenu}
        >
          {isEditing ? (
            <div
              data-tree-path={node.path}
              data-is-dir="1"
              className="flex-1 min-w-0 pr-2 py-1 flex items-center gap-1.5 text-xs"
              style={{ paddingLeft: depth * 14 + 6 }}
            >
              {isOpen ? (
                <ChevronDown className="w-3 h-3 shrink-0 opacity-70" />
              ) : (
                <ChevronRight className="w-3 h-3 shrink-0 opacity-70" />
              )}
              {isOpen ? (
                <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[var(--accent)] opacity-85" />
              ) : (
                <Folder className="w-3.5 h-3.5 shrink-0 text-[var(--accent)] opacity-85" />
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
                className="flex-1 min-w-0 text-left pr-1 py-1.5 flex items-center gap-1.5 text-xs text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                style={{ paddingLeft: depth * 14 + 6 }}
              >
                <span
                  className={`tree-chevron${isOpen ? " expanded" : ""}`}
                  aria-hidden="true"
                >
                  <ChevronRight className="w-3 h-3 shrink-0 opacity-70" />
                </span>
                {isOpen ? (
                  <FolderOpen className="w-3.5 h-3.5 shrink-0 text-[var(--accent)] opacity-85" />
                ) : (
                  <Folder className="w-3.5 h-3.5 shrink-0 text-[var(--accent)] opacity-85" />
                )}
                <span className="tree-name truncate flex-1 font-medium">{node.name}</span>
                {starred && (
                  <Star
                    className="tree-star w-3 h-3 shrink-0"
                    style={{ fill: "currentColor", stroke: "none" }}
                    aria-hidden="true"
                  />
                )}
                <span className="text-[10px] text-[var(--text-tertiary)] tabular-nums group-hover:hidden">
                  {noteCount}
                </span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCreateNote(node.path);
                }}
                title={`在「${node.path}」下新建文章`}
                aria-label={`在 ${node.path} 下新建文章`}
                className="hidden group-hover:flex items-center justify-center w-6 h-6 mr-1 rounded text-[var(--text-tertiary)] hover:text-[var(--accent)] hover:bg-[var(--bg-surface)] transition-colors cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
        {isOpen && (
          <div
            className="tree-children space-y-0.5"
            style={{ "--tree-depth": depth } as React.CSSProperties}
          >
            {visibleChildren.length === 0 && foldedChildren.length === 0 ? (
              <div
                className="py-1 text-[11px] italic text-[var(--text-tertiary)] select-none"
                style={{ paddingLeft: (depth + 1) * 14 + 10 }}
              >
                空文件夹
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
      className={
        isMobile
          ? `side-left side-mobile fixed inset-y-0 left-0 z-40 w-[min(84vw,320px)] bg-[var(--bg-secondary)] border-r border-[var(--border)]/60 shadow-2xl flex flex-col transition-transform duration-200 ease-out overflow-hidden ${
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
              placeholder="搜索文章..."
              className="w-full bg-[var(--bg-primary)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] pl-8 pr-2.5 py-1.5 rounded-md border border-transparent focus:border-[var(--accent)]/60 focus:outline-none transition-colors"
            />
          </div>
          <button
            type="button"
            onClick={() => onCreateNote("")}
            title="新建文章"
            className={`shrink-0 h-[30px] px-2.5 rounded-md text-xs font-semibold flex items-center gap-1 transition-all cursor-pointer ${
              creating
                ? "bg-[var(--bg-surface)] text-[var(--accent)] ring-1 ring-[var(--accent)]/60"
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
              className="shrink-0 h-[30px] w-[30px] rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* 状态筛选 */}
        <div className="grid grid-cols-3 gap-0.5 p-0.5 rounded-md bg-[var(--bg-primary)]/70">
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
              className={`py-1 text-[11px] rounded font-medium transition-colors cursor-pointer ${
                filter === k
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* 文件树工具行（仅树视图显示：定位当前文章 + 折叠/展开全部） */}
        {treeMode && (
          <div className="flex items-center justify-between px-0.5 pt-0.5 text-[11px] text-[var(--text-tertiary)]">
            <span className="truncate select-none">
              {activeFoldedCount > 0 ? `已折叠 ${activeFoldedCount} 项` : "文件树"}
            </span>
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleCreateFolder(resolveToolbarFolderTarget())}
                title="新建文件夹"
                aria-label="新建文件夹"
                className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRevealActive}
                disabled={!activeSlug}
                title="定位当前文章"
                aria-label="定位当前文章"
                className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={hasExpandedDir ? handleCollapseAll : handleExpandAll}
                disabled={allDirPaths.length === 0 && expandedFoldedDirs.size === 0}
                title={hasExpandedDir ? "折叠全部" : "展开全部"}
                aria-label={hasExpandedDir ? "折叠全部" : "展开全部"}
                className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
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
      </div>

      {/* 文章列表 / 文件树 */}
      <div
        ref={treeRef}
        tabIndex={-1}
        onKeyDown={handleTreeKeyDown}
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelectedPaths(new Set());
        }}
        onContextMenu={(e) => {
          if (!treeMode) return;
          const target = e.target as HTMLElement;
          if (target.closest("[data-tree-path], [data-folded-toggle]")) return;
          e.preventDefault();
          setCtxMenu({ kind: "blank", x: e.clientX, y: e.clientY });
        }}
        className={`sidebar-tree-body flex-1 overflow-y-auto px-2 pb-3 space-y-0.5 min-h-0 outline-none select-none${
          dragGhost ? " dragging" : ""
        }${dragOverDir === "" ? " drag-over-root" : ""}`}
      >
        {treeMode ? (
          tree.length === 0 ? (
            <div className="text-center py-10 text-xs text-[var(--text-tertiary)]">
              暂无文章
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
            const starred = starredPaths.has(normalizeTreeKey(n.slug));
            return (
              <button
                key={n.slug}
                type="button"
                data-tree-path={n.slug}
                data-is-dir="0"
                onClick={() => onSelectNote(n.slug)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCtxMenu({
                    kind: "note",
                    x: e.clientX,
                    y: e.clientY,
                    note: n,
                    name: n.slug.split("/").pop() || n.slug,
                  });
                }}
                title={n.slug}
                className={`w-full text-left px-2.5 py-2 rounded-md transition-colors cursor-pointer ${
                  isActive
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }${starred ? " starred" : ""}`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: n.published
                        ? "var(--status-published)"
                        : "var(--status-draft)",
                    }}
                  />
                  <FileText className="w-3.5 h-3.5 shrink-0 opacity-50" />
                  <span className="tree-name text-[13px] font-medium truncate flex-1">
                    {n.title || "未命名文章"}
                  </span>
                  {starred && (
                    <Star
                      className="tree-star w-3 h-3 shrink-0"
                      style={{ fill: "currentColor", stroke: "none" }}
                      aria-hidden="true"
                    />
                  )}
                  {n.protected && (
                    <Lock className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />
                  )}
                </div>
                <div className="mt-1 pl-3.5 flex items-center justify-between text-[10px] text-[var(--text-tertiary)]">
                  <span className="font-mono truncate max-w-[120px]">{n.slug}</span>
                  <span className="shrink-0 tabular-nums">{formatRelativeTime(n.updated)}</span>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* 底部：文章计数 + 环境/快捷键 */}
      <div className="px-3 py-2 pb-safe bg-[var(--bg-tertiary)]/35 flex items-center justify-between gap-2 shrink-0 text-[11px] text-[var(--text-tertiary)]">
        <span className="tabular-nums truncate">共 {notes.length} 篇文章</span>
        <div className="flex items-center gap-1.5 text-[10px] shrink-0">
          {IS_DEMO && (
            <span className="font-mono font-semibold text-[var(--accent)]">DEMO</span>
          )}
          {!isMobile && (
            <kbd className="font-mono px-1.5 py-0.5 rounded bg-[var(--bg-hover)]" title="折叠侧边栏">
              ⌘\
            </kbd>
          )}
        </div>
      </div>

      {ctxMenu && (
        <TreeContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={contextMenuItems}
          onClose={() => setCtxMenu(null)}
        />
      )}

      <FolderPickerModal
        open={moveModal !== null}
        sourcePath={moveModal?.path ?? ""}
        sourceLabel={moveModal?.label ?? ""}
        isDirectory={moveModal?.isDirectory ?? false}
        existingDirs={allDirPaths}
        onConfirm={(dir) => void handleConfirmMove(dir)}
        onCancel={() => setMoveModal(null)}
      />

      {dragGhost &&
        createPortal(
          <div
            className="tree-drag-ghost"
            style={{ left: dragGhost.x + 14, top: dragGhost.y + 12 }}
          >
            {dragGhost.isDirectory ? (
              <Folder className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            ) : (
              <FileText className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            )}
            <span className="truncate max-w-[160px]">{dragGhost.label}</span>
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
