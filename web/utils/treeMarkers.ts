import { IS_DEMO, notesApi, type TreeMarkersPayload } from "../api/notesApi";

/**
 * 文件树标记（折叠 / 星标）：
 * - 以服务端 `/api/tree-markers`（`tree-markers.json`）作为跨设备单一真相源；
 * - 同时使用 `localStorage` 作为本地首帧缓存，保证刷新瞬间零闪烁；
 * - 任何本地修改立即更新内存与缓存，并防抖同步至服务端。
 */

const FOLDED_KEY = IS_DEMO ? "tydora-demo-folded-paths" : "tydora-folded-paths";
const STARRED_KEY = IS_DEMO ? "tydora-demo-starred-paths" : "tydora-starred-paths";
const FOLDED_EVENT = "tydora-folded-changed";
const STARRED_EVENT = "tydora-starred-changed";

let foldedCache: Set<string> | null = null;
let starredCache: Set<string> | null = null;
let syncTimer: number | null = null;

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

function writeLocalOnly(key: string, eventName: string, paths: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...paths]));
  } catch {
    /* localStorage 不可用时仅保持本次会话内存状态 */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(eventName));
  }
}

function scheduleServerSync(): void {
  if (typeof window === "undefined" || IS_DEMO) return;
  if (syncTimer !== null) window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = null;
    const payload = {
      folded: [...loadFolded()],
      starred: [...loadStarred()],
    };
    void notesApi.saveTreeMarkers(payload).catch(() => {
      // 网络抖动或未鉴权时保留本地状态，下次操作继续同步
    });
  }, 150);
}

function commitStoredSet(key: string, eventName: string, paths: Set<string>): void {
  writeLocalOnly(key, eventName, paths);
  scheduleServerSync();
}

/**
 * 从服务端拉取折叠/星标状态并同步到本地：
 * - 若服务端已初始化（`initialized === true`），以服务端为准覆盖本地缓存（跨设备一致）；
 * - 若服务端尚未初始化且本地已有旧缓存，则将本地数据迁移推送到服务端。
 */
export function hydrateTreeMarkersFromServer(server: TreeMarkersPayload): void {
  if (IS_DEMO) return;
  const serverFolded = new Set((server.folded || []).map(normalizeTreeKey).filter(Boolean));
  const serverStarred = new Set((server.starred || []).map(normalizeTreeKey).filter(Boolean));

  const localFolded = loadFolded();
  const localStarred = loadStarred();

  if (!server.initialized && (localFolded.size > 0 || localStarred.size > 0)) {
    scheduleServerSync();
    return;
  }

  foldedCache = serverFolded;
  starredCache = serverStarred;
  writeLocalOnly(FOLDED_KEY, FOLDED_EVENT, serverFolded);
  writeLocalOnly(STARRED_KEY, STARRED_EVENT, serverStarred);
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
  if (changed) commitStoredSet(FOLDED_KEY, FOLDED_EVENT, set);
}

export function clearAllFolded(): void {
  const set = loadFolded();
  if (set.size === 0) return;
  set.clear();
  commitStoredSet(FOLDED_KEY, FOLDED_EVENT, set);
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
  commitStoredSet(FOLDED_KEY, FOLDED_EVENT, set);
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
  if (changed) commitStoredSet(FOLDED_KEY, FOLDED_EVENT, set);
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
  if (changed) commitStoredSet(STARRED_KEY, STARRED_EVENT, set);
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
  commitStoredSet(STARRED_KEY, STARRED_EVENT, set);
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
  if (changed) commitStoredSet(STARRED_KEY, STARRED_EVENT, set);
}

export function subscribeStarred(handler: () => void): () => void {
  window.addEventListener(STARRED_EVENT, handler);
  return () => window.removeEventListener(STARRED_EVENT, handler);
}
