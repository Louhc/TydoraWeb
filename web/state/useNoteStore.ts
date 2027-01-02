import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, CLIENT_BUILD_ID, IS_DEMO, getNoteDisplayTitle, isReadOnlyNote, notesApi, resolveAssetUrl, setNoteUnlockToken, type NoteSummary } from "../api/notesApi";
import { resolveArticleTitle } from "@shared/article-title";
import {
  extractRawFrontmatterBlock,
  mergeLegacyTags,
  patchDocumentMetadata,
} from "@shared/frontmatter-format";
import { useAutoSave } from "./useAutoSave";
import { createTabSyncBus, type TabSyncBus } from "./tabSync";
import {
  cacheAssetUrls,
  getOutbox,
  isNetworkError,
  listCachedNoteSlugs,
  listOutbox,
  loadAutoOfflineCacheEnabled,
  loadNoteCache,
  loadTreeCache,
  mergeNotesWithOutbox,
  removeOutbox,
  saveAutoOfflineCacheEnabled,
  saveNoteCache,
  saveTreeCache,
  upsertOutbox,
} from "./offlineStore";
import { isStandalonePwa } from "./viewportLock";
import {
  hydrateTreeMarkersFromServer,
  remapFolded,
  remapStarred,
  removeFolded,
  removeStarred,
} from "../utils/treeMarkers";
import { LinkIndexService } from "@/wikilink/LinkIndexService";
import { TagIndexService } from "@/tags/TagIndexService";

interface UseNoteStoreOptions {
  enabled?: boolean;
  autoSave?: boolean;
  onToast: (text: string, type?: "success" | "info" | "danger") => void;
  onBeforeSwitch?: (closingSlug: string) => void;
}

const LAST_ACTIVE_SLUG_KEY = IS_DEMO ? "tydora-demo-last-active-slug" : "tydora-last-active-slug";

function loadLastActiveSlug(): string {
  try {
    return (localStorage.getItem(LAST_ACTIVE_SLUG_KEY) || "").trim();
  } catch {
    return "";
  }
}

function saveLastActiveSlug(slug: string): void {
  try {
    if (slug) localStorage.setItem(LAST_ACTIVE_SLUG_KEY, slug);
  } catch {
    // 隐私模式或存储受限时静默忽略
  }
}

function resolveNoteDisplayTitle(slug: string, metadataTitle: string, md: string): string {
  return resolveArticleTitle({ slug, metadataTitle, body: md }).displayTitle;
}

/**
 * 文章列表与当前文档状态管理：
 * - `open(slug)` 先 flush 旧文章挂起保存，再通过单调请求序号 + AbortController 防止慢请求回滚覆盖；
 * - 跟踪服务端 `updated` 乐观锁与 `CLIENT_BUILD_ID` 版本心跳，拦截过期标签页与多窗口覆写；
 * - 增量维护 LinkIndexService / TagIndexService，彻底消除自动保存触发的全库 N+1 拉取风暴。
 */
export function useNoteStore({
  enabled = true,
  autoSave = true,
  onToast,
  onBeforeSwitch,
}: UseNoteStoreOptions) {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [activeSlug, setActiveSlug] = useState("");
  const [title, setTitle] = useState("");
  const [md, setMd] = useState("");
  const [created, setCreated] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [locked, setLocked] = useState(false);
  const [clientOutdated, setClientOutdated] = useState(false);
  const [conflictSlug, setConflictSlug] = useState<string | null>(null);
  const [offline, setOffline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine === false : false,
  );
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncingOffline, setSyncingOffline] = useState(false);
  const [cachingAll, setCachingAll] = useState(false);
  const [cachedNoteCount, setCachedNoteCount] = useState(0);
  const [autoOfflineCache, setAutoOfflineCacheState] = useState<boolean>(() =>
    isStandalonePwa() && loadAutoOfflineCacheEnabled(),
  );

  const offlineRef = useRef(offline);
  offlineRef.current = offline;
  const syncingOfflineRef = useRef(false);
  const cachingAllRef = useRef(false);
  const autoOfflineCacheRef = useRef(autoOfflineCache);
  autoOfflineCacheRef.current = autoOfflineCache;

  const activeSlugRef = useRef(activeSlug);
  activeSlugRef.current = activeSlug;
  const titleRef = useRef(title);
  titleRef.current = title;
  const mdRef = useRef(md);
  mdRef.current = md;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const foldersRef = useRef(folders);
  foldersRef.current = folders;

  const refreshTreeData = useCallback(async (signal?: AbortSignal) => {
    const [list, dirs] = await Promise.all([
      notesApi.listNotes(signal),
      notesApi.listFolders(signal).catch(() => [] as string[]),
    ]);
    return { list, dirs };
  }, []);
  const clientOutdatedRef = useRef(clientOutdated);
  clientOutdatedRef.current = clientOutdated;
  const conflictSlugRef = useRef(conflictSlug);
  conflictSlugRef.current = conflictSlug;

  const openSeqRef = useRef(0);
  const openAbortRef = useRef<AbortController | null>(null);
  const hydratingRef = useRef(false);
  const deletingSlugsRef = useRef<Set<string>>(new Set());
  const deletingDirsRef = useRef<Set<string>>(new Set());
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onBeforeSwitchRef = useRef(onBeforeSwitch);
  onBeforeSwitchRef.current = onBeforeSwitch;

  const isSlugDeleting = useCallback((slug: string) => {
    if (!slug) return false;
    if (deletingSlugsRef.current.has(slug)) return true;
    for (const dir of deletingDirsRef.current) {
      if (slug.startsWith(`${dir}/`)) return true;
    }
    return false;
  }, []);

  const tabSyncRef = useRef<TabSyncBus | null>(null);
  if (!tabSyncRef.current) {
    tabSyncRef.current = createTabSyncBus();
  }
  const editBroadcastTimerRef = useRef<number | null>(null);

  const scheduleEditBroadcast = useCallback((slug: string, nextTitle: string, nextMd: string) => {
    if (typeof window === "undefined" || !slug) return;
    if (editBroadcastTimerRef.current !== null) {
      window.clearTimeout(editBroadcastTimerRef.current);
    }
    editBroadcastTimerRef.current = window.setTimeout(() => {
      editBroadcastTimerRef.current = null;
      tabSyncRef.current?.post({
        type: "doc-edit",
        slug,
        title: nextTitle,
        md: nextMd,
        sentAt: Date.now(),
      });
    }, 80);
  }, []);

  const handleSavedMeta = useCallback(
    (
      slug: string,
      savedTitle: string,
      savedMd: string,
      updated: number,
      revision: number,
      docId?: string,
    ) => {
      setNotes((prev) =>
        prev.map((n) =>
          n.slug === slug
            ? {
                ...n,
                title: savedTitle,
                displayTitle: resolveNoteDisplayTitle(slug, savedTitle, savedMd),
                updated,
              }
            : n,
        ),
      );
      if (editBroadcastTimerRef.current !== null) {
        window.clearTimeout(editBroadcastTimerRef.current);
        editBroadcastTimerRef.current = null;
      }
      setOffline(false);
      void saveNoteCache({
        slug,
        title: savedTitle,
        md: savedMd,
        updated,
        revision,
        docId,
      });
      void removeOutbox(slug).then(() =>
        listOutbox().then((items) => setPendingSyncCount(items.length)),
      );
      tabSyncRef.current?.post({
        type: "doc-saved",
        slug,
        title: savedTitle,
        md: savedMd,
        updated,
        revision,
        docId,
      });
    },
    [],
  );

  const handleConflict = useCallback((slug: string, err: ApiError) => {
    setConflictSlug(slug);
    onToastRef.current(err.message || "文档已在其他位置更新，已阻止覆写", "danger");
  }, []);

  const handleOutdated = useCallback((err: ApiError) => {
    setClientOutdated(true);
    onToastRef.current(err.message || "后台已更新，请刷新页面后再编辑", "danger");
  }, []);

  const {
    status: saveStatus,
    getKnownVersion,
    lastSaved,
    schedule: scheduleSave,
    flush: flushSave,
    flushPrefix: flushSavePrefix,
    cancel: cancelSave,
    releaseDrain,
    releaseDrainPrefix,
    flushAndDrainForDelete,
    flushAndDrainPrefixForDelete,
    syncServerVersion,
    hasPendingOrInflight,
    markExternalSaved,
  } = useAutoSave({
    autoSave,
    onSaved: handleSavedMeta,
    onConflict: handleConflict,
    onOutdated: handleOutdated,
    onError: (err, slug) => {
      if (isNetworkError(err)) {
        setOffline(true);
        if (slug && slug === activeSlugRef.current) {
          const known = getKnownVersion(slug);
          void upsertOutbox({
            slug,
            kind: "update",
            title: titleRef.current,
            md: mdRef.current,
            baseRevision: known?.revision,
            baseDocId: known?.docId,
            baseUpdated: known?.updated,
          }).then(() => listOutbox().then((items) => setPendingSyncCount(items.length)));
        }
        return;
      }
      onToastRef.current(`保存失败：${err.message}`, "danger");
    },
  });

  const refreshOutboxCount = useCallback(async () => {
    const items = await listOutbox();
    setPendingSyncCount(items.length);
    return items;
  }, []);

  const syncOfflineOutbox = useCallback(async () => {
    if (!enabled || syncingOfflineRef.current || clientOutdatedRef.current) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const entries = await listOutbox();
    setPendingSyncCount(entries.length);
    if (entries.length === 0) return;

    syncingOfflineRef.current = true;
    setSyncingOffline(true);
    let synced = 0;
    try {
      for (const entry of entries) {
        try {
          if (entry.kind === "create") {
            const res = await notesApi.createNote({
              slug: entry.slug,
              title: entry.title,
              md: entry.md,
            });
            syncServerVersion(entry.slug, {
              revision: res.revision,
              docId: res.docId,
              updated: res.updated,
            });
            await saveNoteCache({
              slug: entry.slug,
              title: entry.title,
              md: entry.md,
              updated: res.updated,
              revision: res.revision,
              docId: res.docId,
            });
            await removeOutbox(entry.slug);
            synced++;
          } else {
            const cachedMeta = !entry.baseDocId || entry.baseRevision === undefined
              ? await loadNoteCache(entry.slug)
              : null;
            const expectedRevision = entry.baseRevision ?? cachedMeta?.revision ?? 1;
            const expectedDocId = entry.baseDocId ?? cachedMeta?.docId ?? "";
            const res = await notesApi.saveNote(entry.slug, {
              title: entry.title,
              md: entry.md,
              expectedRevision,
              expectedDocId,
            });
            syncServerVersion(entry.slug, {
              revision: res.revision,
              docId: res.docId,
              updated: res.updated,
            });
            await saveNoteCache({
              slug: entry.slug,
              title: entry.title,
              md: entry.md,
              updated: res.updated,
              revision: res.revision,
              docId: res.docId,
            });
            await removeOutbox(entry.slug);
            synced++;
          }
        } catch (err) {
          if (isNetworkError(err)) {
            setOffline(true);
            break;
          }
          if (err instanceof ApiError && err.status === 409) {
            setConflictSlug(entry.slug);
            onToastRef.current(
              `《${entry.title || entry.slug}》在离线期间与其他设备产生冲突，已保留本地改动`,
              "danger",
            );
            continue;
          }
          if (err instanceof ApiError && err.status === 426) {
            setClientOutdated(true);
            break;
          }
          if (err instanceof ApiError && err.status === 401) {
            break;
          }
          onToastRef.current(`同步《${entry.title || entry.slug}》失败：${(err as Error).message}`, "danger");
        }
      }

      const remaining = await refreshOutboxCount();
      if (synced > 0) {
        setOffline(false);
        try {
          const { list, dirs } = await refreshTreeData();
          const merged = mergeNotesWithOutbox(list, remaining);
          setNotes(merged);
          setFolders(dirs);
          await saveTreeCache(list, dirs);
        } catch {
          // 列表刷新失败不影响已同步正文
        }
        onToastRef.current(`已同步 ${synced} 篇离线修改`, "success");
      }
    } finally {
      syncingOfflineRef.current = false;
      setSyncingOffline(false);
    }
  }, [enabled, refreshOutboxCount, refreshTreeData, syncServerVersion]);

  const cacheAllNotesForOffline = useCallback(async (opts?: { silent?: boolean; includeAssets?: boolean }) => {
    const silent = Boolean(opts?.silent);
    const includeAssets = opts?.includeAssets ?? true;
    if (!enabled || cachingAllRef.current) return;
    if (offlineRef.current || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      if (!silent) onToastRef.current("当前处于离线状态，联网后可缓存全部笔记", "info");
      return;
    }
    const list = notesRef.current.filter((n) => !n.encrypted);
    if (list.length === 0) {
      if (!silent) onToastRef.current("暂无可缓存的文章", "info");
      return;
    }
    cachingAllRef.current = true;
    setCachingAll(true);
    try {
      await saveTreeCache(notesRef.current, foldersRef.current);
      let cachedNotes = 0;
      let cursor = 0;
      const CONCURRENCY = 4;
      const worker = async () => {
        while (cursor < list.length) {
          const item = list[cursor++];
          try {
            if (silent) {
              const existing = await loadNoteCache(item.slug);
              if (existing && (existing.updated ?? 0) >= (item.updated ?? 0)) {
                continue;
              }
            }
            const detail = await notesApi.getNote(item.slug);
            if (!detail.locked) {
              await saveNoteCache({
                slug: item.slug,
                title: detail.title,
                md: detail.md,
                created: detail.created,
                updated: detail.updated,
                revision: detail.revision ?? 1,
                docId: detail.docId,
              });
              cachedNotes++;
            }
          } catch {
            // 单篇失败不影响其余缓存
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, list.length) }, () => worker()),
      );

      let cachedAssets = 0;
      if (includeAssets) {
        try {
          const assets = await notesApi.listAssets();
          const assetUrls = assets.map((a) => resolveAssetUrl(a.url));
          cachedAssets = await cacheAssetUrls(assetUrls);
        } catch {
          // 资源列表拉取失败不影响笔记缓存
        }
      }

      if (!silent) {
        const assetSuffix = includeAssets && cachedAssets > 0 ? `、${cachedAssets} 个新资源` : "";
        onToastRef.current(
          `已缓存 ${cachedNotes} 篇笔记${assetSuffix}到本地，离线可随时阅读与编辑`,
          "success",
        );
      }
      const allCached = await listCachedNoteSlugs();
      setCachedNoteCount(allCached.length);
    } finally {
      cachingAllRef.current = false;
      setCachingAll(false);
    }
  }, [enabled]);

  const setAutoOfflineCache = useCallback(
    (next: boolean) => {
      saveAutoOfflineCacheEnabled(next);
      setAutoOfflineCacheState(next);
      if (next && isStandalonePwa() && !offlineRef.current) {
        void cacheAllNotesForOffline({ silent: false, includeAssets: true });
      }
    },
    [cacheAllNotesForOffline],
  );

  // 监听网络通断：恢复联网自动回传离线队列，若开启了主屏幕自动离线缓存则顺便增量补齐笔记与资源
  useEffect(() => {
    const onOffline = () => setOffline(true);
    const onOnline = () => {
      setOffline(false);
      void syncOfflineOutbox().then(() => {
        if (autoOfflineCacheRef.current && isStandalonePwa()) {
          void cacheAllNotesForOffline({ silent: true, includeAssets: true });
        }
      });
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [cacheAllNotesForOffline, syncOfflineOutbox]);

  const currentNote = useMemo(
    () => notes.find((n) => n.slug === activeSlug),
    [notes, activeSlug],
  );
  const displayTitle = useMemo(
    () => resolveNoteDisplayTitle(activeSlug, title, md),
    [activeSlug, title, md],
  );
  const readOnly = useMemo(() => isReadOnlyNote(currentNote), [currentNote]);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  // 记忆当前实例最近打开的文章 slug，供下次从前台点击「写作」进入后台时恢复
  useEffect(() => {
    if (enabled && activeSlug) {
      saveLastActiveSlug(activeSlug);
    }
  }, [enabled, activeSlug]);

  // 切回标签页时检测服务端版本，并同步跨设备折叠/星标状态
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (enabled) {
        notesApi
          .getTreeMarkers()
          .then(hydrateTreeMarkersFromServer)
          .catch(() => {
            // 网络抖动忽略
          });
      }
      if (CLIENT_BUILD_ID === "dev") return;
      notesApi
        .getVersion()
        .then(({ buildId }) => {
          if (buildId && buildId !== "dev" && buildId !== CLIENT_BUILD_ID) {
            setClientOutdated(true);
          }
        })
        .catch(() => {
          // 网络抖动忽略
        });
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled]);

  const open = useCallback(
    async (slug: string, options?: { skipFlush?: boolean }) => {
      if (!slug) return;
      const prevSlug = activeSlugRef.current;
      if (prevSlug && prevSlug !== slug) {
        onBeforeSwitchRef.current?.(prevSlug);
      }
      const isOfflineNow =
        offlineRef.current || (typeof navigator !== "undefined" && navigator.onLine === false);
      if (isOfflineNow && !offlineRef.current) {
        setOffline(true);
      }
      if (!options?.skipFlush && !isOfflineNow) {
        await flushSave();
      } else {
        cancelSave(prevSlug);
      }

      openAbortRef.current?.abort();
      const ac = new AbortController();
      openAbortRef.current = ac;
      const seq = ++openSeqRef.current;

      const applyLocalNote = (local: {
        title: string;
        md: string;
        created?: number;
        updated?: number;
        revision?: number;
        docId?: string;
        locked?: boolean;
      }) => {
        if (local.revision !== undefined || local.docId || local.updated !== undefined) {
          syncServerVersion(slug, {
            revision: local.revision ?? 1,
            docId: local.docId,
            updated: local.updated,
          });
        }
        setConflictSlug(null);
        setActiveSlug(slug);
        setTitle(local.title);
        setMd(local.locked ? "" : local.md);
        setCreated(local.created);
        setLocked(Boolean(local.locked));
        if (!local.locked) {
          LinkIndexService.upsertNote(slug, resolveNoteDisplayTitle(slug, local.title, local.md), local.md);
          TagIndexService.upsertNote(slug, local.title, local.md);
        }
      };

      // 优先展示未同步的本地离线改动，避免切换文章时被旧的服务端内容覆盖
      const pendingLocal = await getOutbox(slug);
      if (seq !== openSeqRef.current) return;
      if (pendingLocal) {
        applyLocalNote({
          title: pendingLocal.title,
          md: pendingLocal.md,
          updated: pendingLocal.updatedAt,
          revision: pendingLocal.baseRevision,
          docId: pendingLocal.baseDocId,
        });
        return;
      }

      if (isOfflineNow) {
        const cached = await loadNoteCache(slug);
        if (seq !== openSeqRef.current) return;
        if (cached) {
          applyLocalNote(cached);
        } else {
          onToastRef.current("该文章尚未缓存到本地，联网后即可打开", "info");
        }
        return;
      }

      try {
        const detail = await notesApi.getNote(slug, ac.signal);
        if (seq !== openSeqRef.current) return;
        setOffline(false);
        syncServerVersion(slug, {
          revision: detail.revision ?? 1,
          docId: detail.docId,
          updated: detail.updated,
        });
        setConflictSlug(null);
        setActiveSlug(slug);
        setTitle(detail.title);
        setMd(detail.locked ? "" : detail.md);
        setCreated(detail.created);
        setLocked(Boolean(detail.locked));
        if (detail.locked) {
          setNoteUnlockToken(slug, null);
        } else {
          void saveNoteCache({
            slug,
            title: detail.title,
            md: detail.md,
            created: detail.created,
            updated: detail.updated,
            revision: detail.revision ?? 1,
            docId: detail.docId,
          }).then(() => listCachedNoteSlugs().then((keys) => setCachedNoteCount(keys.length)));
          LinkIndexService.upsertNote(slug, resolveNoteDisplayTitle(slug, detail.title, detail.md), detail.md);
          TagIndexService.upsertNote(slug, detail.title, detail.md);
        }
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        if (seq !== openSeqRef.current) return;
        if (isNetworkError(e)) {
          setOffline(true);
          const cached = await loadNoteCache(slug);
          if (seq !== openSeqRef.current) return;
          if (cached) {
            applyLocalNote(cached);
            return;
          }
          onToastRef.current("当前离线，该文章尚未缓存到本地", "info");
          return;
        }
        onToastRef.current(`打开文章失败：${(e as Error).message}`, "danger");
      }
    },
    [cancelSave, flushSave, syncServerVersion],
  );

  const reloadActiveNote = useCallback(async () => {
    const slug = activeSlugRef.current;
    if (!slug) return;
    await open(slug, { skipFlush: true });
    onToastRef.current("已重新加载服务端最新版本", "info");
  }, [open]);

  // 多标签页同文档实时同步：接收其他标签页的编辑、保存、元信息与目录树变更
  useEffect(() => {
    if (!enabled) return;
    const bus = tabSyncRef.current;
    if (!bus) return;
    const unsub = bus.subscribe((msg) => {
      if (msg.type === "doc-edit") {
        setNotes((prev) =>
          prev.map((n) =>
            n.slug === msg.slug
              ? {
                  ...n,
                  title: msg.title,
                  displayTitle: resolveNoteDisplayTitle(msg.slug, msg.title, msg.md),
                }
              : n,
          ),
        );
        if (msg.slug === activeSlugRef.current && !hasPendingOrInflight(msg.slug)) {
          if (msg.title !== titleRef.current) setTitle(msg.title);
          if (msg.md !== mdRef.current) setMd(msg.md);
          if (conflictSlugRef.current === msg.slug) setConflictSlug(null);
          LinkIndexService.upsertNote(msg.slug, resolveNoteDisplayTitle(msg.slug, msg.title, msg.md), msg.md);
          TagIndexService.upsertNote(msg.slug, msg.title, msg.md);
        }
        return;
      }

      if (msg.type === "doc-saved") {
        setNotes((prev) =>
          prev.map((n) =>
            n.slug === msg.slug
              ? {
                  ...n,
                  title: msg.title,
                  displayTitle: resolveNoteDisplayTitle(msg.slug, msg.title, msg.md),
                  updated: msg.updated,
                }
              : n,
          ),
        );
        LinkIndexService.upsertNote(msg.slug, resolveNoteDisplayTitle(msg.slug, msg.title, msg.md), msg.md);
        TagIndexService.upsertNote(msg.slug, msg.title, msg.md);
        if (!hasPendingOrInflight(msg.slug)) {
          syncServerVersion(msg.slug, {
            revision: msg.revision,
            docId: msg.docId,
            updated: msg.updated,
          });
          if (msg.slug === activeSlugRef.current) {
            if (msg.title !== titleRef.current) setTitle(msg.title);
            if (msg.md !== mdRef.current) setMd(msg.md);
            if (conflictSlugRef.current === msg.slug) setConflictSlug(null);
            markExternalSaved(msg.updated);
          }
        }
        return;
      }

      if (msg.type === "note-meta") {
        setNotes((prev) =>
          prev.map((n) => (n.slug === msg.slug ? { ...n, ...msg.patch } : n)),
        );
        return;
      }

      if (msg.type === "tree-changed") {
        if (msg.renamed && msg.renamed.from === activeSlugRef.current) {
          setActiveSlug(msg.renamed.to);
          if (msg.renamed.title !== undefined) setTitle(msg.renamed.title);
        }
        refreshTreeData()
          .then(({ list, dirs }) => {
            setNotes(list);
            setFolders(dirs);
            if (msg.deletedSlugs?.includes(activeSlugRef.current)) {
              if (list[0]) {
                void open(list[0].slug, { skipFlush: true });
              } else {
                setActiveSlug("");
                setTitle("");
                setMd("");
                setCreated(undefined);
              }
            }
          })
          .catch(() => {
            // 忽略网络抖动
          });
      }
    });
    return () => {
      unsub();
    };
  }, [enabled, hasPendingOrInflight, markExternalSaved, open, refreshTreeData, syncServerVersion]);

  useEffect(() => {
    return () => {
      if (editBroadcastTimerRef.current !== null) {
        window.clearTimeout(editBroadcastTimerRef.current);
        editBroadcastTimerRef.current = null;
      }
      tabSyncRef.current?.dispose();
      tabSyncRef.current = null;
    };
  }, []);

  // 首次加载列表（仅注册文件名，不拉全库正文）；未鉴权时不发请求
  useEffect(() => {
    if (!enabled) {
      openAbortRef.current?.abort();
      cancelSave();
      setNotes([]);
      setFolders([]);
      setActiveSlug("");
      setTitle("");
      setMd("");
      setCreated(undefined);
      setConflictSlug(null);
      setLoading(false);
      return;
    }

    const ac = new AbortController();
    let mounted = true;
    setLoading(true);
    notesApi
      .getTreeMarkers(ac.signal)
      .then((markers) => {
        if (mounted) hydrateTreeMarkersFromServer(markers);
      })
      .catch(() => {
        // 兼容旧后端或短暂抖动
      });
    refreshTreeData(ac.signal)
      .then(async ({ list, dirs }) => {
        if (!mounted) return;
        setOffline(false);
        await saveTreeCache(list, dirs);
        const [outbox, cachedSlugs] = await Promise.all([
          refreshOutboxCount(),
          listCachedNoteSlugs(),
        ]);
        if (!mounted) return;
        setCachedNoteCount(cachedSlugs.length);
        const mergedList = mergeNotesWithOutbox(list, outbox);
        setNotes(mergedList);
        setFolders(dirs);
        for (const n of mergedList) {
          LinkIndexService.ensureFileByName(getNoteDisplayTitle(n), n.slug);
        }
        const want = new URLSearchParams(location.search).get("file") || "";
        const remembered = loadLastActiveSlug();
        const target =
          want && mergedList.some((n) => n.slug === want)
            ? want
            : remembered && mergedList.some((n) => n.slug === remembered)
              ? remembered
              : mergedList[0]?.slug ?? "";
        if (target) await open(target);
        if (outbox.length > 0) {
          void syncOfflineOutbox();
        }
        if (autoOfflineCacheRef.current && isStandalonePwa()) {
          void cacheAllNotesForOffline({ silent: true, includeAssets: true });
        }
      })
      .catch(async (e) => {
        if ((e as Error).name === "AbortError" || !mounted) return;
        if (e instanceof ApiError && e.status === 401) return;
        if (isNetworkError(e)) {
          setOffline(true);
          const [treeCache, outbox, cachedSlugs] = await Promise.all([
            loadTreeCache(),
            refreshOutboxCount(),
            listCachedNoteSlugs(),
          ]);
          if (!mounted) return;
          setCachedNoteCount(cachedSlugs.length);
          const baseNotes = treeCache?.notes ?? [];
          const baseFolders = treeCache?.folders ?? [];
          const mergedList = mergeNotesWithOutbox(baseNotes, outbox);
          setNotes(mergedList);
          setFolders(baseFolders);
          for (const n of mergedList) {
            LinkIndexService.ensureFileByName(getNoteDisplayTitle(n), n.slug);
          }
          const remembered = loadLastActiveSlug();
          const cachedSet = new Set([...cachedSlugs, ...outbox.map((o) => o.slug)]);
          const target =
            remembered && cachedSet.has(remembered)
              ? remembered
              : mergedList.find((n) => cachedSet.has(n.slug))?.slug ?? "";
          if (target) await open(target, { skipFlush: true });
          return;
        }
        onToastRef.current(`加载失败：${(e as Error).message}`, "danger");
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
      ac.abort();
      openAbortRef.current?.abort();
    };
  }, [enabled, open, cancelSave, refreshTreeData]);

  const editMd = useCallback(
    (nextMd: string) => {
      if (nextMd === mdRef.current) return;
      const slug = activeSlugRef.current;
      if (isSlugDeleting(slug)) return;
      setMd(nextMd);
      if (slug) {
        const displayTitle = resolveNoteDisplayTitle(slug, titleRef.current, nextMd);
        setNotes((prev) =>
          prev.map((n) => n.slug === slug ? { ...n, displayTitle } : n),
        );
        LinkIndexService.upsertNote(slug, displayTitle, nextMd);
        TagIndexService.upsertNote(slug, titleRef.current, nextMd);
      }
      if (readOnlyRef.current || !slug || clientOutdatedRef.current || conflictSlugRef.current === slug) {
        return;
      }
      if (offlineRef.current) {
        const known = getKnownVersion(slug);
        void saveNoteCache({
          slug,
          title: titleRef.current,
          md: nextMd,
          updated: Date.now(),
          revision: known?.revision,
          docId: known?.docId,
        });
        void upsertOutbox({
          slug,
          kind: "update",
          title: titleRef.current,
          md: nextMd,
          baseRevision: known?.revision,
          baseDocId: known?.docId,
          baseUpdated: known?.updated,
        }).then(() => refreshOutboxCount());
        scheduleEditBroadcast(slug, titleRef.current, nextMd);
        return;
      }
      scheduleSave(slug, titleRef.current, nextMd);
      scheduleEditBroadcast(slug, titleRef.current, nextMd);
    },
    [getKnownVersion, isSlugDeleting, refreshOutboxCount, scheduleEditBroadcast, scheduleSave],
  );

  const updateDocumentTitle = useCallback((title?: string) => {
    const slug = activeSlugRef.current;
    const currentMd = mdRef.current;
    if (!slug || readOnlyRef.current || clientOutdatedRef.current || conflictSlugRef.current === slug) return;
    const existing = extractRawFrontmatterBlock(currentMd);
    if (existing && title === undefined) return;
    const nextMd = patchDocumentMetadata(currentMd, {
      title: title ?? resolveNoteDisplayTitle(slug, titleRef.current, currentMd),
      tags: existing ? undefined : mergeLegacyTags(currentMd),
    });
    if (nextMd !== currentMd) editMd(nextMd);
    else onToastRef.current("无法更新文档，请检查源码中的 YAML 头部", "danger");
  }, [editMd]);

  const createNote = useCallback(
    async (
      slug: string,
      options?: { title?: string; initialMd?: string },
    ): Promise<boolean> => {
      const clean = slug.trim();
      if (!clean) return false;
      await flushSave();
      const fallbackTitle = clean.split("/").pop() || clean;
      const resolvedTitle = (options?.title || "").trim() || fallbackTitle;
      const initialMd = options?.initialMd ?? "";

      const createOfflineDraft = async () => {
        const now = Date.now();
        await upsertOutbox({
          slug: clean,
          kind: "create",
          title: resolvedTitle,
          md: initialMd,
        });
        await saveNoteCache({
          slug: clean,
          title: resolvedTitle,
          md: initialMd,
          created: now,
          updated: now,
        });
        const outbox = await refreshOutboxCount();
        const nextNotes = mergeNotesWithOutbox(notesRef.current, outbox);
        setNotes(nextNotes);
        await saveTreeCache(nextNotes, foldersRef.current);
        LinkIndexService.upsertNote(clean, resolveNoteDisplayTitle(clean, resolvedTitle, initialMd), initialMd);
        TagIndexService.upsertNote(clean, resolvedTitle, initialMd);
        await open(clean, { skipFlush: true });
        onToastRef.current(
          `离线已新建《${resolveNoteDisplayTitle(clean, resolvedTitle, initialMd)}》，联网后自动同步`,
          "info",
        );
        return true;
      };

      if (offlineRef.current) {
        return createOfflineDraft();
      }

      try {
        const res = await notesApi.createNote({ slug: clean, title: resolvedTitle, md: initialMd });
        syncServerVersion(clean, {
          revision: res.revision,
          docId: res.docId,
          updated: res.updated,
        });
        void saveNoteCache({
          slug: clean,
          title: resolvedTitle,
          md: initialMd,
          created: res.updated,
          updated: res.updated,
          revision: res.revision,
          docId: res.docId,
        });
        LinkIndexService.upsertNote(clean, resolveNoteDisplayTitle(clean, resolvedTitle, initialMd), initialMd);
        TagIndexService.upsertNote(clean, resolvedTitle, initialMd);
        const { list, dirs } = await refreshTreeData();
        setNotes(list);
        setFolders(dirs);
        void saveTreeCache(list, dirs);
        tabSyncRef.current?.post({ type: "tree-changed", reason: "create" });
        await open(clean, { skipFlush: true });
        onToastRef.current(
          `已创建《${resolveNoteDisplayTitle(clean, resolvedTitle, initialMd)}》`,
          "info",
        );
        return true;
      } catch (e) {
        if (isNetworkError(e)) {
          setOffline(true);
          return createOfflineDraft();
        }
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        onToastRef.current(`创建失败：${(e as Error).message}`, "danger");
        return false;
      }
    },
    [flushSave, open, refreshTreeData, syncServerVersion],
  );

  const createFolder = useCallback(
    async (dirPath: string): Promise<boolean> => {
      const clean = dirPath.trim();
      if (!clean) return false;
      try {
        await notesApi.createFolder(clean);
        const dirs = await notesApi.listFolders().catch(() => {
          const next = new Set(foldersRef.current);
          next.add(clean);
          return Array.from(next).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
        });
        setFolders(dirs);
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        onToastRef.current(`创建文件夹失败：${(e as Error).message}`, "danger");
        return false;
      }
    },
    [],
  );

  const deleteNotes = useCallback(
    async (slugs: string[]) => {
      const targets = [...new Set(slugs.filter(Boolean))];
      if (targets.length === 0) return;

      for (const s of targets) deletingSlugsRef.current.add(s);
      const deleted: string[] = [];
      let lastError: string | null = null;
      let drained = false;
      try {
        // 先刷盘并等待在途保存完成；保存失败则立即中止删除，绝不丢失未保存内容
        const prep = await flushAndDrainForDelete(targets);
        if (!prep.ok) {
          onToastRef.current("保存未完成，已取消删除以防丢失内容", "danger");
          return;
        }
        drained = true;

        for (const s of targets) {
          try {
            await notesApi.deleteNote(s);
            deleted.push(s);
            // 仅在 DELETE 真正成功后清除版本号与本地索引
            syncServerVersion(s, undefined);
            LinkIndexService.removeNote(s);
            TagIndexService.removeNote(s);
          } catch (e) {
            if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
            lastError = (e as Error).message;
          }
        }
      } finally {
        for (const s of targets) {
          deletingSlugsRef.current.delete(s);
          if (drained) releaseDrain(s);
        }
      }

      if (deleted.length > 0) {
        removeFolded(deleted);
        removeStarred(deleted);
        const deletedSet = new Set(deleted);
        const remaining = notesRef.current.filter((n) => !deletedSet.has(n.slug));
        setNotes(remaining);
        notesApi.listFolders().then(setFolders).catch(() => {});
        tabSyncRef.current?.post({ type: "tree-changed", reason: "delete", deletedSlugs: deleted });
        if (deletedSet.has(activeSlugRef.current)) {
          if (remaining[0]) {
            await open(remaining[0].slug, { skipFlush: true });
          } else {
            setActiveSlug("");
            setTitle("");
            setMd("");
            setCreated(undefined);
          }
        }
        onToastRef.current(
          deleted.length === 1 ? "已删除文章" : `已删除 ${deleted.length} 篇文章`,
          "danger",
        );
      }

      if (lastError) {
        onToastRef.current(`删除失败：${lastError}`, "danger");
      }
    },
    [flushAndDrainForDelete, open, releaseDrain, syncServerVersion],
  );

  const deleteActiveNote = useCallback(async () => {
    const target = activeSlugRef.current;
    if (!target) return;
    await deleteNotes([target]);
  }, [deleteNotes]);

  const deleteFolder = useCallback(
    async (dirPath: string) => {
      if (!dirPath) return;
      deletingDirsRef.current.add(dirPath);
      let drainedSlugs: string[] = [];
      let drained = false;
      try {
        // 先刷盘目录内所有挂起/在途保存，任一失败立即中止删除
        const prep = await flushAndDrainPrefixForDelete(dirPath);
        if (!prep.ok) {
          onToastRef.current("目录内存在未完成保存的文章，已取消删除以防丢失内容", "danger");
          return;
        }
        drained = true;
        drainedSlugs = prep.drainedSlugs;

        const res = await notesApi.deleteFolder(dirPath);
        const deletedSet = new Set(res.deleted);
        for (const s of res.deleted) {
          syncServerVersion(s, undefined);
          LinkIndexService.removeNote(s);
          TagIndexService.removeNote(s);
        }
        removeFolded([dirPath, ...res.deleted]);
        removeStarred([dirPath, ...res.deleted]);
        const remaining = notesRef.current.filter((n) => !deletedSet.has(n.slug));
        setNotes(remaining);
        const dirs = await notesApi.listFolders().catch(() =>
          foldersRef.current.filter((d) => d !== dirPath && !d.startsWith(`${dirPath}/`)),
        );
        setFolders(dirs);
        if (deletedSet.has(activeSlugRef.current)) {
          if (remaining[0]) {
            await open(remaining[0].slug, { skipFlush: true });
          } else {
            setActiveSlug("");
            setTitle("");
            setMd("");
            setCreated(undefined);
          }
        }
        onToastRef.current(
          res.deleted.length > 0
            ? `已删除文件夹及 ${res.deleted.length} 篇文章`
            : `已删除空文件夹「${dirPath}」`,
          "danger",
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        onToastRef.current(`删除文件夹失败：${(e as Error).message}`, "danger");
      } finally {
        deletingDirsRef.current.delete(dirPath);
        if (drained) {
          releaseDrainPrefix(drainedSlugs, dirPath);
        }
      }
    },
    [flushAndDrainPrefixForDelete, open, releaseDrainPrefix, syncServerVersion],
  );

  const renameNote = useCallback(
    async (
      fromSlug: string,
      toSlug: string,
      newTitle?: string,
      options?: { silent?: boolean },
    ): Promise<boolean> => {
      if (!fromSlug || !toSlug) return false;
      const isActive = activeSlugRef.current === fromSlug;
      await flushSave(fromSlug);
      try {
        const res = await notesApi.renameNote(fromSlug, toSlug, newTitle);
        remapFolded(fromSlug, res.slug);
        remapStarred(fromSlug, res.slug);
        syncServerVersion(fromSlug, undefined);
        syncServerVersion(res.slug, {
          revision: res.revision ?? 1,
          docId: res.docId,
          updated: res.updated,
        });
        LinkIndexService.removeNote(fromSlug);
        TagIndexService.removeNote(fromSlug);
        if (isActive) {
          LinkIndexService.upsertNote(res.slug, resolveNoteDisplayTitle(res.slug, res.title, mdRef.current), mdRef.current);
          TagIndexService.upsertNote(res.slug, res.title, mdRef.current);
        }
        const { list, dirs } = await refreshTreeData();
        setNotes(list);
        setFolders(dirs);
        for (const n of list) {
          LinkIndexService.ensureFileByName(getNoteDisplayTitle(n), n.slug);
        }
        tabSyncRef.current?.post({
          type: "tree-changed",
          reason: "rename",
          renamed: { from: fromSlug, to: res.slug, title: res.title },
        });
        if (isActive) {
          setActiveSlug(res.slug);
          setTitle(res.title);
        }
        if (!options?.silent) {
          onToastRef.current(
            fromSlug === res.slug ? `已重命名为《${res.title}》` : `已移动至「${res.slug}」`,
            "success",
          );
        }
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        onToastRef.current(`操作失败：${(e as Error).message}`, "danger");
        return false;
      }
    },
    [flushSave, refreshTreeData, syncServerVersion],
  );

  const renameFolder = useCallback(
    async (
      fromDir: string,
      toDir: string,
      options?: { silent?: boolean },
    ): Promise<boolean> => {
      if (!fromDir || !toDir || fromDir === toDir) return false;
      const activeInFolder = activeSlugRef.current.startsWith(`${fromDir}/`);
      await flushSavePrefix(fromDir);
      try {
        const res = await notesApi.renameFolder(fromDir, toDir);
        remapFolded(fromDir, toDir);
        remapStarred(fromDir, toDir);
        for (const item of res.moved) {
          syncServerVersion(item.from, undefined);
          LinkIndexService.removeNote(item.from);
          TagIndexService.removeNote(item.from);
        }
        const { list, dirs } = await refreshTreeData();
        setNotes(list);
        setFolders(dirs);
        for (const n of list) {
          LinkIndexService.ensureFileByName(getNoteDisplayTitle(n), n.slug);
        }
        if (activeInFolder) {
          const nextActive = `${toDir}${activeSlugRef.current.slice(fromDir.length)}`;
          await open(nextActive, { skipFlush: true });
        }
        if (!options?.silent) {
          onToastRef.current(
            res.moved.length > 0
              ? `已更新文件夹「${toDir}」（${res.moved.length} 篇）`
              : `已更新文件夹「${toDir}」`,
            "success",
          );
        }
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        onToastRef.current(`操作失败：${(e as Error).message}`, "danger");
        return false;
      }
    },
    [flushSavePrefix, open, refreshTreeData, syncServerVersion],
  );

  const duplicateNote = useCallback(
    async (slug: string) => {
      if (!slug) return;
      await flushSave(slug);
      try {
        const detail = await notesApi.getNote(slug);
        const existingSet = new Set(notesRef.current.map((n) => n.slug));
        let suffix = 1;
        const baseTitle = detail.title || slug.split("/").pop() || slug;
        let createdRes: Awaited<ReturnType<typeof notesApi.createNote>> | null = null;
        let finalCopySlug = "";
        let finalCopyTitle = "";

        for (let attempt = 0; attempt < 20; attempt++) {
          let copySlug = suffix === 1 ? `${slug} 副本` : `${slug} 副本 ${suffix}`;
          while (existingSet.has(copySlug)) {
            suffix++;
            copySlug = `${slug} 副本 ${suffix}`;
          }
          const copyTitle = suffix === 1 ? `${baseTitle} 副本` : `${baseTitle} 副本 ${suffix}`;
          try {
            createdRes = await notesApi.createNote({
              slug: copySlug,
              title: copyTitle,
              md: detail.md,
            });
            finalCopySlug = copySlug;
            finalCopyTitle = copyTitle;
            break;
          } catch (err) {
            if (err instanceof ApiError && err.status === 409) {
              existingSet.add(copySlug);
              suffix++;
              continue;
            }
            throw err;
          }
        }
        if (!createdRes) {
          throw new Error("无法分配不冲突的副本名称，请手动新建后复制内容");
        }

        syncServerVersion(finalCopySlug, {
          revision: createdRes.revision,
          docId: createdRes.docId,
          updated: createdRes.updated,
        });
        LinkIndexService.upsertNote(finalCopySlug, resolveNoteDisplayTitle(finalCopySlug, finalCopyTitle, detail.md), detail.md);
        TagIndexService.upsertNote(finalCopySlug, finalCopyTitle, detail.md);
        const list = await notesApi.listNotes();
        setNotes(list);
        await open(finalCopySlug, { skipFlush: true });
        onToastRef.current(
          `已创建副本《${resolveNoteDisplayTitle(finalCopySlug, finalCopyTitle, detail.md)}》`,
          "success",
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        onToastRef.current(`创建副本失败：${(e as Error).message}`, "danger");
      }
    },
    [flushSave, open, syncServerVersion],
  );

  const markPublished = useCallback((slug: string, published = true) => {
    const now = Date.now();
    setNotes((prev) =>
      prev.map((n) => (n.slug === slug ? { ...n, published, updated: now } : n)),
    );
    tabSyncRef.current?.post({
      type: "note-meta",
      slug,
      patch: { published, updated: now },
    });
  }, []);

  const publishNoteBySlug = useCallback(
    async (slug: string) => {
      if (!slug) return;
      if (activeSlugRef.current === slug) {
        await flushSave();
      }
      try {
        await notesApi.publishNote({ slug });
        markPublished(slug, true);
        const target = notesRef.current.find((n) => n.slug === slug);
        onToastRef.current(`《${target ? getNoteDisplayTitle(target) : slug}》已发布`, "success");
        // 侧栏/右侧栏发布只更新状态，不离开当前编辑页；前台按钮负责导航。
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        onToastRef.current(`发布失败：${(e as Error).message}`, "danger");
      }
    },
    [flushSave, markPublished],
  );

  const unpublishNoteBySlug = useCallback(
    async (slug: string) => {
      if (!slug) return;
      try {
        await notesApi.unpublishNote(slug);
        markPublished(slug, false);
        const target = notesRef.current.find((n) => n.slug === slug);
        onToastRef.current(`《${target ? getNoteDisplayTitle(target) : slug}》已取消发布`, "info");
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        onToastRef.current(`取消发布失败：${(e as Error).message}`, "danger");
      }
    },
    [markPublished],
  );

  const setNotePinned = useCallback(async (slug: string, pinned: boolean): Promise<boolean> => {
    if (!slug) return false;
    try {
      const res = await notesApi.setPinned(slug, pinned);
      setNotes((prev) =>
        prev.map((n) =>
          n.slug === slug ? { ...n, pinned: res.pinned, pinnedAt: res.pinnedAt || 0 } : n,
        ),
      );
      tabSyncRef.current?.post({
        type: "note-meta",
        slug,
        patch: { pinned: res.pinned, pinnedAt: res.pinnedAt || 0 },
      });
      const target = notesRef.current.find((n) => n.slug === slug);
      if (res.pinned) {
        onToastRef.current(
          target?.published
            ? `《${getNoteDisplayTitle(target)}》已置顶到博客首页`
            : `《${target ? getNoteDisplayTitle(target) : slug}》已标记置顶（发布后生效）`,
          "success",
        );
      } else {
        onToastRef.current(`《${target ? getNoteDisplayTitle(target) : slug}》已取消博客置顶`, "info");
      }
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
      onToastRef.current(`置顶操作失败：${(e as Error).message}`, "danger");
      return false;
    }
  }, []);

  const setNoteProtection = useCallback(
    async (slug: string, locked: boolean) => {
      if (!slug) return { ok: false, error: "未指定文章" };
      const action = locked ? "开启" : "解除";
      try {
        if (locked && activeSlugRef.current === slug && !readOnlyRef.current) await flushSave();
        await notesApi.setProtected(slug, locked);
        const patch = { protected: locked, canEdit: !locked, owner: "" };
        setNotes((prev) => prev.map((n) => n.slug === slug ? { ...n, ...patch } : n));
        tabSyncRef.current?.post({ type: "note-meta", slug, patch });
        const target = notesRef.current.find((n) => n.slug === slug);
        onToastRef.current(`《${target ? getNoteDisplayTitle(target) : slug}》已${action}只读保护`, locked ? "info" : "success");
        return { ok: true };
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        const error = (e as Error).message || "请求失败";
        onToastRef.current(`${action}只读保护失败：${error}`, "danger");
        return { ok: false, error };
      }
    },
    [flushSave],
  );
  const enableNoteProtection = useCallback((slug: string) => setNoteProtection(slug, true), [setNoteProtection]);
  const unlockNoteProtection = useCallback((slug: string) => setNoteProtection(slug, false), [setNoteProtection]);

  const enableNoteEncryption = useCallback(
    async (slug: string, password: string, publicTitle?: string): Promise<{ ok: boolean; error?: string }> => {
      if (!slug || !password) return { ok: false, error: "请输入密码" };
      if (slug === activeSlugRef.current) await flushSave();
      try {
        const res = await notesApi.setNoteEncryption(slug, true, password, publicTitle);
        if (res.unlockToken) setNoteUnlockToken(slug, res.unlockToken);
        const masked = typeof res.publicTitle === "string" && res.publicTitle.trim() ? res.publicTitle.trim() : "";
        setNotes((prev) =>
          prev.map((n) =>
            n.slug === slug
              ? { ...n, encrypted: true, ...(masked ? { displayTitle: masked } : {}) }
              : n,
          ),
        );
        if (slug === activeSlugRef.current) setLocked(false);
        const target = notesRef.current.find((n) => n.slug === slug);
        onToastRef.current(`《${masked || (target ? getNoteDisplayTitle(target) : slug)}》已开启密码加密`, "success");
        return { ok: true };
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        const error = (e as Error).message || "开启加密失败";
        onToastRef.current(`开启加密失败：${error}`, "danger");
        return { ok: false, error };
      }
    },
    [flushSave],
  );

  const disableNoteEncryption = useCallback(
    async (slug: string): Promise<{ ok: boolean; error?: string }> => {
      if (!slug) return { ok: false };
      if (slug === activeSlugRef.current && !locked) await flushSave();
      try {
        await notesApi.setNoteEncryption(slug, false);
        setNoteUnlockToken(slug, null);
        const restoredTitle = slug === activeSlugRef.current && !locked
          ? resolveNoteDisplayTitle(slug, titleRef.current, mdRef.current)
          : undefined;
        setNotes((prev) =>
          prev.map((n) =>
            n.slug === slug
              ? { ...n, encrypted: false, ...(restoredTitle ? { displayTitle: restoredTitle } : {}) }
              : n,
          ),
        );
        const target = notesRef.current.find((n) => n.slug === slug);
        onToastRef.current(`《${restoredTitle || (target ? getNoteDisplayTitle(target) : slug)}》已取消文章加密`, "info");
        if (slug === activeSlugRef.current && locked) {
          await open(slug, { skipFlush: true });
        }
        return { ok: true };
      } catch (e) {
        if (e instanceof ApiError && e.status === 426) setClientOutdated(true);
        const error = (e as Error).message || "取消加密失败";
        onToastRef.current(`取消加密失败：${error}`, "danger");
        return { ok: false, error };
      }
    },
    [flushSave, locked, open],
  );

  const unlockActiveNote = useCallback(
    async (password: string): Promise<{ ok: boolean; error?: string }> => {
      const slug = activeSlugRef.current;
      if (!slug || !password) return { ok: false, error: "请输入密码" };
      try {
        const res = await notesApi.unlockNote(slug, password);
        if (res.unlockToken) setNoteUnlockToken(slug, res.unlockToken);
        const detail = res.note;
        syncServerVersion(slug, {
          revision: detail.revision ?? 1,
          docId: detail.docId,
          updated: detail.updated,
        });
        setTitle(detail.title);
        setMd(detail.md);
        setCreated(detail.created);
        setLocked(false);
        LinkIndexService.upsertNote(slug, resolveNoteDisplayTitle(slug, detail.title, detail.md), detail.md);
        TagIndexService.upsertNote(slug, detail.title, detail.md);
        return { ok: true };
      } catch (e) {
        return { ok: false, error: (e as Error).message || "密码错误，请重试" };
      }
    },
    [syncServerVersion],
  );

  const hydrateUnindexedNotes = useCallback(async () => {
    if (hydratingRef.current) return;
    const missing = notesRef.current.filter((n) => !n.encrypted && !LinkIndexService.isIndexed(n.slug));
    if (missing.length === 0) return;
    hydratingRef.current = true;
    try {
      const CONCURRENCY = 4;
      let cursor = 0;
      const worker = async () => {
        while (cursor < missing.length) {
          const item = missing[cursor++];
          try {
            const detail = await notesApi.getNote(item.slug);
            LinkIndexService.upsertNote(item.slug, resolveNoteDisplayTitle(item.slug, detail.title, detail.md), detail.md);
            TagIndexService.upsertNote(item.slug, detail.title, detail.md);
          } catch {
            // 单篇失败不影响其余索引
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, missing.length) }, () => worker()),
      );
    } finally {
      hydratingRef.current = false;
    }
  }, []);

  return {
    notes,
    folders,
    activeSlug,
    activeDocId: getKnownVersion(activeSlug)?.docId,
    currentNote,
    title,
    displayTitle,
    md,
    created,
    loading,
    locked,
    readOnly,
    saveStatus,
    lastSaved,
    clientOutdated,
    conflictSlug,
    offline,
    pendingSyncCount,
    syncingOffline,
    cachingAll,
    cachedNoteCount,
    autoOfflineCache,
    setAutoOfflineCache,
    syncOfflineOutbox,
    cacheAllNotesForOffline,
    open,
    reloadActiveNote,
    editMd,
    addFrontmatter: () => updateDocumentTitle(),
    editDocumentTitle: updateDocumentTitle,
    flushSave,
    createNote,
    createFolder,
    deleteActiveNote,
    deleteNotes,
    deleteFolder,
    renameNote,
    renameFolder,
    duplicateNote,
    markPublished,
    publishNoteBySlug,
    unpublishNoteBySlug,
    setNotePinned,
    enableNoteProtection,
    unlockNoteProtection,
    enableNoteEncryption,
    disableNoteEncryption,
    unlockActiveNote,
    hydrateUnindexedNotes,
  };
}
