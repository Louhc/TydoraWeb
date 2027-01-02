import { ApiError, IS_DEMO, type NoteSummary } from "../api/notesApi";

export interface CachedNoteRecord {
  slug: string;
  title: string;
  md: string;
  created?: number;
  updated?: number;
  revision?: number;
  docId?: string;
  locked?: boolean;
  cachedAt: number;
}

export interface OfflineOutboxEntry {
  slug: string;
  kind: "update" | "create";
  title: string;
  md: string;
  baseRevision?: number;
  baseDocId?: string;
  baseUpdated?: number;
  updatedAt: number;
}

export interface CachedTreeRecord {
  notes: NoteSummary[];
  folders: string[];
  cachedAt: number;
}

interface AuthHintRecord {
  authenticated: boolean;
  savedAt: number;
}

const DB_NAME = IS_DEMO ? "tydora-offline-demo" : "tydora-offline-prod";
const DB_VERSION = 1;
const STORE_META = "meta";
const STORE_NOTES = "notes";
const STORE_OUTBOX = "outbox";
export const OFFLINE_ASSETS_CACHE_NAME = "tydora-assets-v1";
const AUTO_OFFLINE_CACHE_KEY = IS_DEMO
  ? "tydora-demo-auto-offline-cache"
  : "tydora-auto-offline-cache";

/** 读取本设备“联网自动离线缓存所有笔记与资源”开关（默认关闭，仅本地生效） */
export function loadAutoOfflineCacheEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_OFFLINE_CACHE_KEY) === "1";
  } catch {
    return false;
  }
}

/** 保存本设备“联网自动离线缓存”开关（仅本地生效，不同步服务端） */
export function saveAutoOfflineCacheEnabled(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(AUTO_OFFLINE_CACHE_KEY, "1");
    else localStorage.removeItem(AUTO_OFFLINE_CACHE_KEY);
  } catch {
    // 隐私模式或存储受限时静默忽略
  }
}

/** 将一批资源 URL 增量写入 Cache Storage（已缓存的跳过，不重复下载） */
export async function cacheAssetUrls(urls: string[]): Promise<number> {
  if (typeof caches === "undefined" || urls.length === 0) return 0;
  const unique = [...new Set(urls.filter(Boolean))];
  if (unique.length === 0) return 0;
  try {
    const cache = await caches.open(OFFLINE_ASSETS_CACHE_NAME);
    let newlyCached = 0;
    let cursor = 0;
    const CONCURRENCY = 4;
    const worker = async () => {
      while (cursor < unique.length) {
        const url = unique[cursor++];
        try {
          const hit = await cache.match(url);
          if (hit) continue;
          const res = await fetch(url, { credentials: "same-origin" });
          if (res.ok) {
            await cache.put(url, res);
            newlyCached++;
          }
        } catch {
          // 单个资源失败不影响其余资源缓存
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, unique.length) }, () => worker()),
    );
    return newlyCached;
  } catch {
    return 0;
  }
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META);
        }
        if (!db.objectStoreNames.contains(STORE_NOTES)) {
          db.createObjectStore(STORE_NOTES, { keyPath: "slug" });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: "slug" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
  fallback: T,
): Promise<T> {
  return openOfflineDb().then((db) => {
    if (!db) return fallback;
    return new Promise<T>((resolve) => {
      try {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result === undefined ? fallback : req.result);
        req.onerror = () => resolve(fallback);
        tx.onerror = () => resolve(fallback);
      } catch {
        resolve(fallback);
      }
    });
  });
}

function runWriteTx(
  storeName: string,
  fn: (store: IDBObjectStore) => IDBRequest<any>,
): Promise<void> {
  return openOfflineDb().then((db) => {
    if (!db) return;
    return new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        const req = fn(store);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  });
}

/**
 * 判定是否为网络不可达/断网错误（区别于服务端返回的 401/409/426/500 等 HTTP 业务错误）。
 */
export function isNetworkError(err: unknown): boolean {
  if (err instanceof ApiError && err.status > 0) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : String(err || "");
  return /failed to fetch|networkerror|load failed|network request failed|internet disconnected|offline/i.test(msg);
}

/**
 * 合并服务端/缓存文章列表与离线新建/修改队列，确保离线草稿立即可见且不重复。
 */
export function mergeNotesWithOutbox(
  baseNotes: NoteSummary[],
  outbox: OfflineOutboxEntry[],
): NoteSummary[] {
  if (outbox.length === 0) return baseNotes;
  const outboxMap = new Map(outbox.map((e) => [e.slug, e]));
  const seen = new Set<string>();
  const merged = baseNotes.map((n) => {
    seen.add(n.slug);
    const pending = outboxMap.get(n.slug);
    if (!pending) return n;
    return {
      ...n,
      title: pending.title || n.title,
      updated: Math.max(n.updated || 0, pending.updatedAt),
    };
  });
  for (const entry of outbox) {
    if (seen.has(entry.slug)) continue;
    merged.unshift({
      slug: entry.slug,
      title: entry.title || entry.slug.split("/").pop() || entry.slug,
      displayTitle: entry.title || entry.slug.split("/").pop() || entry.slug,
      updated: entry.updatedAt,
      published: false,
    });
  }
  return merged;
}

export async function saveTreeCache(notes: NoteSummary[], folders: string[]): Promise<void> {
  const record: CachedTreeRecord = { notes, folders, cachedAt: Date.now() };
  await runWriteTx(STORE_META, (s) => s.put(record, "tree"));
}

export async function loadTreeCache(): Promise<CachedTreeRecord | null> {
  return runTx<CachedTreeRecord | null>(STORE_META, "readonly", (s) => s.get("tree"), null);
}

export async function saveAuthHint(authenticated: boolean): Promise<void> {
  const record: AuthHintRecord = { authenticated, savedAt: Date.now() };
  await runWriteTx(STORE_META, (s) => s.put(record, "authHint"));
}

export async function loadAuthHint(): Promise<boolean> {
  const rec = await runTx<AuthHintRecord | null>(STORE_META, "readonly", (s) => s.get("authHint"), null);
  return Boolean(rec?.authenticated);
}

export async function saveNoteCache(note: Omit<CachedNoteRecord, "cachedAt">): Promise<void> {
  const record: CachedNoteRecord = { ...note, cachedAt: Date.now() };
  await runWriteTx(STORE_NOTES, (s) => s.put(record));
}

export async function loadNoteCache(slug: string): Promise<CachedNoteRecord | null> {
  if (!slug) return null;
  return runTx<CachedNoteRecord | null>(STORE_NOTES, "readonly", (s) => s.get(slug), null);
}

export async function deleteNoteCache(slug: string): Promise<void> {
  if (!slug) return;
  await runWriteTx(STORE_NOTES, (s) => s.delete(slug));
}

export async function listCachedNoteSlugs(): Promise<string[]> {
  const keys = await runTx<IDBValidKey[]>(STORE_NOTES, "readonly", (s) => s.getAllKeys(), []);
  return keys.map((k) => String(k));
}

export async function upsertOutbox(entry: Omit<OfflineOutboxEntry, "updatedAt">): Promise<void> {
  const existing = await getOutbox(entry.slug);
  const merged: OfflineOutboxEntry = {
    slug: entry.slug,
    // 离线新建后又继续编辑：始终保持 kind = "create"，联网后走 POST 创建
    kind: existing?.kind === "create" ? "create" : entry.kind,
    title: entry.title,
    md: entry.md,
    // 保留首次离线编辑时对应的服务端基准版本号，确保联网同步仍受强乐观锁保护
    baseRevision: existing?.baseRevision ?? entry.baseRevision,
    baseDocId: existing?.baseDocId ?? entry.baseDocId,
    baseUpdated: existing?.baseUpdated ?? entry.baseUpdated,
    updatedAt: Date.now(),
  };
  await runWriteTx(STORE_OUTBOX, (s) => s.put(merged));
}

export async function getOutbox(slug: string): Promise<OfflineOutboxEntry | null> {
  if (!slug) return null;
  return runTx<OfflineOutboxEntry | null>(STORE_OUTBOX, "readonly", (s) => s.get(slug), null);
}

export async function removeOutbox(slug: string): Promise<void> {
  if (!slug) return;
  await runWriteTx(STORE_OUTBOX, (s) => s.delete(slug));
}

export async function listOutbox(): Promise<OfflineOutboxEntry[]> {
  const list = await runTx<OfflineOutboxEntry[]>(STORE_OUTBOX, "readonly", (s) => s.getAll(), []);
  return list.sort((a, b) => a.updatedAt - b.updatedAt);
}
