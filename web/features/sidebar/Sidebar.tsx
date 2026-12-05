import React, { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Lock,
  Moon,
  Plus,
  Search,
  Sparkles,
  Sun,
} from "lucide-react";
import { IS_DEV, type NoteSummary } from "../../api/notesApi";
import { SIDE_MIN_W, type PullState } from "../../state/useSidebarLayout";
import { THEME_OPTIONS, type ThemeId } from "../../state/useTheme";
import { formatRelativeTime } from "../../utils/markdownMeta";

const EXP_KEY = IS_DEV ? "tydora-dev-expanded" : "tydora-expanded";

interface TreeNode {
  name: string;
  path: string;
  children: TreeNode[];
  note?: NoteSummary;
}

function buildTree(notes: NoteSummary[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirs = new Map<string, TreeNode>();
  const sorted = [...notes].sort((a, b) => a.slug.localeCompare(b.slug, "zh-Hans-CN"));
  for (const n of sorted) {
    const parts = n.slug.split("/");
    let level = root;
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      let d = dirs.get(acc);
      if (!d) {
        d = { name: parts[i], path: acc, children: [] };
        dirs.set(acc, d);
        level.push(d);
      }
      level = d.children;
    }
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

function countTreeNotes(node: TreeNode): number {
  return node.note ? 1 : node.children.reduce((acc, c) => acc + countTreeNotes(c), 0);
}

interface SidebarProps {
  notes: NoteSummary[];
  activeSlug: string;
  open: boolean;
  width: number;
  pulling: PullState | null;
  pullWidth: number;
  theme: ThemeId;
  onThemeChange: (t: ThemeId) => void;
  onStartPull: (e: React.MouseEvent) => void;
  onSelectNote: (slug: string) => void;
  onCreateNote: () => void;
}

export default function Sidebar({
  notes,
  activeSlug,
  open,
  width,
  pulling,
  pullWidth,
  theme,
  onThemeChange,
  onStartPull,
  onSelectNote,
  onCreateNote,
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

  useEffect(() => {
    try {
      localStorage.setItem(EXP_KEY, JSON.stringify([...expanded]));
    } catch {
      /* ignore */
    }
  }, [expanded]);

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

  const tree = useMemo(() => buildTree(notes), [notes]);
  const treeMode = !query && filter === "all";

  const toggleDir = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const renderTree = (nodes: TreeNode[], depth: number): React.ReactNode[] =>
    nodes.map((node) => {
      if (node.note) {
        const isActive = node.note.slug === activeSlug;
        return (
          <button
            key={node.path}
            onClick={() => onSelectNote(node.note!.slug)}
            title={node.note.slug}
            className={`w-full text-left pr-2.5 py-1.5 rounded-md flex items-center gap-2 transition-colors cursor-pointer ${
              isActive
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
            style={{ paddingLeft: depth * 14 + 10 }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: node.note.published
                  ? "var(--status-published)"
                  : "var(--status-draft)",
              }}
              title={node.note.published ? "已发布" : "草稿"}
            />
            <span className="text-[13px] truncate flex-1">{node.note.title || node.name}</span>
            {node.note.protected && (
              <Lock className="w-3 h-3 shrink-0 text-[var(--text-tertiary)]" />
            )}
            <span className="text-[10px] shrink-0 text-[var(--text-tertiary)] tabular-nums">
              {formatRelativeTime(node.note.updated)}
            </span>
          </button>
        );
      }

      const isOpen = expanded.has(node.path);
      return (
        <div key={node.path}>
          <button
            onClick={() => toggleDir(node.path)}
            title={node.path}
            className="w-full text-left pr-2.5 py-1.5 rounded-md flex items-center gap-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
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
            <span className="truncate flex-1 font-medium">{node.name}</span>
            <span className="text-[10px] text-[var(--text-tertiary)] tabular-nums">
              {countTreeNotes(node)}
            </span>
          </button>
          {isOpen && <div className="space-y-0.5">{renderTree(node.children, depth + 1)}</div>}
        </div>
      );
    });

  const isResizing = pulling?.side === "left";
  const computedWidth = open ? (isResizing ? pullWidth : width) : 0;

  return (
    <aside
      style={{ width: computedWidth }}
      className={`side-left relative shrink-0 bg-[var(--bg-secondary)] flex flex-col transition-all duration-200 ease-out overflow-hidden ${
        open ? "opacity-100" : "opacity-0 pointer-events-none"
      }${isResizing ? " resizing" : ""}${open && isResizing && pullWidth < SIDE_MIN_W ? " pushing-in" : ""}`}
    >
      {open && (
        <div
          className="side-handle left"
          title="拖动调宽 · 单击收起"
          onMouseDown={onStartPull}
        />
      )}

      {/* 顶部搜索框 + 新建按钮 */}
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
            onClick={onCreateNote}
            title="新建文章"
            className="shrink-0 h-[30px] px-2.5 rounded-md bg-[var(--accent)] hover:opacity-90 text-[var(--bg-secondary)] text-xs font-semibold flex items-center gap-1 transition-opacity cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
            <span>新建</span>
          </button>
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
      </div>

      {/* 文章列表 */}
      <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-0.5 min-h-0">
        {treeMode ? (
          tree.length === 0 ? (
            <div className="text-center py-10 text-xs text-[var(--text-tertiary)]">
              暂无文章
            </div>
          ) : (
            renderTree(tree, 0)
          )
        ) : filtered.length === 0 ? (
          <div className="text-center py-10 text-xs text-[var(--text-tertiary)]">
            没有匹配的文章
          </div>
        ) : (
          filtered.map((n) => {
            const isActive = n.slug === activeSlug;
            return (
              <button
                key={n.slug}
                onClick={() => onSelectNote(n.slug)}
                title={n.slug}
                className={`w-full text-left px-2.5 py-2 rounded-md transition-colors cursor-pointer ${
                  isActive
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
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
                  <span className="text-[13px] font-medium truncate flex-1">
                    {n.title || "未命名文章"}
                  </span>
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

      {/* 底部：主题切换 + 数量/快捷键 */}
      <div className="px-3 py-2.5 bg-[var(--bg-tertiary)]/40 flex items-center justify-between gap-2 shrink-0">
        <div
          className="flex items-center gap-0.5 p-0.5 rounded-md bg-[var(--bg-primary)]/70"
          role="group"
          aria-label="主题切换"
        >
          {THEME_OPTIONS.map((opt) => {
            const active = theme === opt.id;
            const Icon = opt.id === "white" ? Sun : opt.id === "dark" ? Moon : Sparkles;
            return (
              <button
                key={opt.id}
                onClick={() => onThemeChange(opt.id)}
                title={`切换${opt.label}主题`}
                className={`px-1.5 py-1 rounded text-[11px] flex items-center gap-1 transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium"
                    : "text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="w-3 h-3" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-tertiary)] shrink-0">
          {IS_DEV && (
            <span className="font-mono font-semibold text-[var(--danger)]">DEV</span>
          )}
          <kbd className="font-mono px-1.5 py-0.5 rounded bg-[var(--bg-hover)]" title="折叠侧边栏">
            ⌘\
          </kbd>
        </div>
      </div>
    </aside>
  );
}
