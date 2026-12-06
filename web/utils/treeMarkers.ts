import { IS_DEMO } from "../api/notesApi";

/**
 * 文件树本地标记（迁移自桌面端 Tydora `folded-paths.ts` 与 `starred-paths.ts`）：
 * - 折叠（folded）：把文件或文件夹藏进同级 `...` 折叠组占位行，不改变磁盘文件；
 * - 星标（starred）：在文件树中以主题强调色与实心星高亮标记，不改变磁盘文件；
 * - 均带内存缓存、localStorage 持久化、prod/demo 隔离与跨组件同步事件。
 */

const FOLDED_KEY = IS_DEMO ? "tydora-demo-folded-paths" : "tydora-folded-paths";
const STARRED_KEY = IS_DEMO ? "tydora-demo-starred-paths" : "tydora-starred-paths";
const FOLDED_EVENT = "tydora-folded-changed";
const STARRED_EVENT = "tydora-starred-changed";

let foldedCache: Set<string> | null = null;
let starredCache: Set<string> | null = null;

/** 规范化文件树路径键（统一斜杠并去除首尾斜杠） */
export function normalizeTreeKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}

function readStoredList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeStoredSet(key: string, eventName: string, paths: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...paths]));
  } catch {
    /* localStorage 不可用时仅保持本次会话内存状态 */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(eventName));
  }
}

// ── 折叠路径（Folded Paths） ─────────────────────────────────────────

export function loadFolded(): Set<string> {
  if (foldedCache) return foldedCache;
  foldedCache = new Set(readStoredList(FOLDED_KEY).map(normalizeTreeKey).filter(Boolean));
  return foldedCache;
}

export function isFolded(path: string): boolean {
  return loadFolded().has(normalizeTreeKey(path));
}

export function setFolded(paths: string[], folded: boolean): void {
  const set = loadFolded();
  let changed = false;
  for (const p of paths) {
    const key = normalizeTreeKey(p);
    if (!key) continue;
    if (folded) {
      if (!set.has(key)) {
        set.add(key);
        changed = true;
      }
    } else if (set.delete(key)) {
      changed = true;
    }
  }
  if (changed) writeStoredSet(FOLDED_KEY, FOLDED_EVENT, set);
}

export function clearAllFolded(): void {
  const set = loadFolded();
  if (set.size === 0) return;
  set.clear();
  writeStoredSet(FOLDED_KEY, FOLDED_EVENT, set);
}

/** 重命名或移动后同步折叠记录（目录改名连带后代路径一起迁移） */
export function remapFolded(oldPath: string, newPath: string): void {
  const oldKey = normalizeTreeKey(oldPath);
  const newKey = normalizeTreeKey(newPath);
  if (!oldKey || !newKey || oldKey === newKey) return;
  const set = loadFolded();
  const doomed: string[] = [];
  const added: string[] = [];
  for (const p of set) {
    if (p === oldKey) {
      doomed.push(p);
      added.push(newKey);
    } else if (p.startsWith(`${oldKey}/`)) {
      doomed.push(p);
      added.push(newKey + p.slice(oldKey.length));
    }
  }
  if (doomed.length === 0) return;
  for (const p of doomed) set.delete(p);
  for (const p of added) set.add(p);
  writeStoredSet(FOLDED_KEY, FOLDED_EVENT, set);
}

export function removeFolded(paths: string[]): void {
  const set = loadFolded();
  let changed = false;
  for (const raw of paths) {
    const key = normalizeTreeKey(raw);
    if (!key) continue;
    for (const p of [...set]) {
      if (p === key || p.startsWith(`${key}/`)) {
        set.delete(p);
        changed = true;
      }
    }
  }
  if (changed) writeStoredSet(FOLDED_KEY, FOLDED_EVENT, set);
}

export function subscribeFolded(handler: () => void): () => void {
  window.addEventListener(FOLDED_EVENT, handler);
  return () => window.removeEventListener(FOLDED_EVENT, handler);
}

// ── 星标路径（Starred Paths） ────────────────────────────────────────

export function loadStarred(): Set<string> {
  if (starredCache) return starredCache;
  starredCache = new Set(readStoredList(STARRED_KEY).map(normalizeTreeKey).filter(Boolean));
  return starredCache;
}

export function isStarred(path: string): boolean {
  return loadStarred().has(normalizeTreeKey(path));
}

export function setStarred(paths: string[], starred: boolean): void {
  const set = loadStarred();
  let changed = false;
  for (const p of paths) {
    const key = normalizeTreeKey(p);
    if (!key) continue;
    if (starred) {
      if (!set.has(key)) {
        set.add(key);
        changed = true;
      }
    } else if (set.delete(key)) {
      changed = true;
    }
  }
  if (changed) writeStoredSet(STARRED_KEY, STARRED_EVENT, set);
}

export function toggleStarred(path: string): boolean {
  const next = !isStarred(path);
  setStarred([path], next);
  return next;
}

/** 重命名或移动后同步星标记录（目录改名连带后代路径一起迁移） */
export function remapStarred(oldPath: string, newPath: string): void {
  const oldKey = normalizeTreeKey(oldPath);
  const newKey = normalizeTreeKey(newPath);
  if (!oldKey || !newKey || oldKey === newKey) return;
  const set = loadStarred();
  const doomed: string[] = [];
  const added: string[] = [];
  for (const p of set) {
    if (p === oldKey) {
      doomed.push(p);
      added.push(newKey);
    } else if (p.startsWith(`${oldKey}/`)) {
      doomed.push(p);
      added.push(newKey + p.slice(oldKey.length));
    }
  }
  if (doomed.length === 0) return;
  for (const p of doomed) set.delete(p);
  for (const p of added) set.add(p);
  writeStoredSet(STARRED_KEY, STARRED_EVENT, set);
}

export function removeStarred(paths: string[]): void {
  const set = loadStarred();
  let changed = false;
  for (const raw of paths) {
    const key = normalizeTreeKey(raw);
    if (!key) continue;
    for (const p of [...set]) {
      if (p === key || p.startsWith(`${key}/`)) {
        set.delete(p);
        changed = true;
      }
    }
  }
  if (changed) writeStoredSet(STARRED_KEY, STARRED_EVENT, set);
}

export function subscribeStarred(handler: () => void): () => void {
  window.addEventListener(STARRED_EVENT, handler);
  return () => window.removeEventListener(STARRED_EVENT, handler);
}
