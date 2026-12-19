import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, notesApi } from "../api/notesApi";
import { LinkIndexService } from "@/wikilink/LinkIndexService";
import { TagIndexService } from "@/tags/TagIndexService";
import {
  createAutoSaveController,
  type SaveStatus,
  type ServerDocVersion,
} from "./autoSaveController";

export type { SaveStatus, ServerDocVersion };

interface UseAutoSaveOptions {
  autoSave?: boolean;
  debounceMs?: number;
  onSaved?: (
    slug: string,
    title: string,
    md: string,
    updated: number,
    revision: number,
    docId?: string,
  ) => void;
  onError?: (err: Error, slug: string) => void;
  onConflict?: (slug: string, err: ApiError) => void;
  onOutdated?: (err: ApiError) => void;
}

const formatTime = (d: Date) => d.toTimeString().slice(0, 8);

/**
 * 按 slug 绑定的防抖自动保存 Hook（封装 `createAutoSaveController`）：
 * - 每篇文档独立队列、强乐观锁（`expectedRevision` + `expectedDocId`）；
 * - 提供 `cancelAndDrain(slug)` 与 `cancelAndDrainPrefix(dirPath)`，确保删除/重命名前在途保存彻底排空；
 * - 切后台与卸载时安全刷盘，不向同 slug 在途请求并发发旧版本号。
 */
export function useAutoSave(options: UseAutoSaveOptions = {}) {
  const { autoSave = true, debounceMs = 700, onSaved, onError, onConflict, onOutdated } = options;
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [lastSaved, setLastSaved] = useState<string>("--:--:--");

  const onSavedRef = useRef(onSaved);
  const onErrorRef = useRef(onError);
  const onConflictRef = useRef(onConflict);
  const onOutdatedRef = useRef(onOutdated);
  onSavedRef.current = onSaved;
  onErrorRef.current = onError;
  onConflictRef.current = onConflict;
  onOutdatedRef.current = onOutdated;

  const controllerRef = useRef<ReturnType<typeof createAutoSaveController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createAutoSaveController({
      autoSave,
      debounceMs,
      saveNote: (slug, payload, opts) => notesApi.saveNote(slug, payload, opts),
      onStatusChange: (next) => setStatus(next),
      onSaved: (slug, title, md, updated, revision, docId) => {
        LinkIndexService.upsertNote(slug, title, md);
        TagIndexService.upsertNote(slug, title, md);
        onSavedRef.current?.(slug, title, md, updated, revision, docId);
        setLastSaved(formatTime(new Date(updated)));
      },
      onError: (err, slug) => {
        onErrorRef.current?.(err, slug);
      },
      onConflict: (slug, err) => {
        onConflictRef.current?.(slug, err as ApiError);
      },
      onOutdated: (err) => {
        onOutdatedRef.current?.(err as ApiError);
      },
    });
  }

  useEffect(() => {
    controllerRef.current?.setAutoSave(autoSave);
  }, [autoSave]);

  const syncServerVersion = useCallback(
    (slug: string, version?: Partial<ServerDocVersion> | null) => {
      controllerRef.current?.syncServerVersion(slug, version);
    },
    [],
  );

  const schedule = useCallback((slug: string, title: string, md: string) => {
    controllerRef.current?.schedule(slug, title, md);
  }, []);

  const flush = useCallback((slug?: string) => {
    return controllerRef.current ? controllerRef.current.flush(slug) : Promise.resolve(true);
  }, []);

  const flushPrefix = useCallback((dirPath: string) => {
    return controllerRef.current ? controllerRef.current.flushPrefix(dirPath) : Promise.resolve(true);
  }, []);

  const cancel = useCallback((targetSlug?: string) => {
    controllerRef.current?.cancel(targetSlug);
  }, []);

  const cancelAndDrain = useCallback((slug: string) => {
    return controllerRef.current ? controllerRef.current.cancelAndDrain(slug) : Promise.resolve();
  }, []);

  const releaseDrain = useCallback((slug: string) => {
    controllerRef.current?.releaseDrain(slug);
  }, []);

  const cancelAndDrainPrefix = useCallback((dirPath: string) => {
    return controllerRef.current
      ? controllerRef.current.cancelAndDrainPrefix(dirPath)
      : Promise.resolve([] as string[]);
  }, []);

  const releaseDrainPrefix = useCallback((slugs: string[], dirPath?: string) => {
    controllerRef.current?.releaseDrainPrefix(slugs, dirPath);
  }, []);

  const flushAndDrainForDelete = useCallback((slugs: string[]) => {
    return controllerRef.current
      ? controllerRef.current.flushAndDrainForDelete(slugs)
      : Promise.resolve({ ok: true, failedSlugs: [] as string[] });
  }, []);

  const flushAndDrainPrefixForDelete = useCallback((dirPath: string) => {
    return controllerRef.current
      ? controllerRef.current.flushAndDrainPrefixForDelete(dirPath)
      : Promise.resolve({ ok: true, drainedSlugs: [] as string[], failedSlugs: [] as string[] });
  }, []);

  const hasPendingOrInflight = useCallback((slug?: string) => {
    return controllerRef.current ? controllerRef.current.hasPendingOrInflight(slug) : false;
  }, []);

  const markExternalSaved = useCallback((updated?: number) => {
    if (typeof updated === "number" && Number.isFinite(updated)) {
      setLastSaved(formatTime(new Date(updated)));
    }
  }, []);

  useEffect(() => {
    const controller = controllerRef.current!;

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden" && controller.hasPendingOrInflight()) {
        void controller.flush();
      }
    };

    const onPageHide = () => {
      controller.flushUnloadKeepalive();
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const stillUnsaved = controller.flushUnloadKeepalive();
      if (stillUnsaved) {
        e.preventDefault();
        e.returnValue = "";
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      controller.dispose();
    };
  }, []);

  return {
    status,
    getKnownVersion: controllerRef.current.getKnownVersion,
    lastSaved,
    schedule,
    flush,
    flushPrefix,
    cancel,
    cancelAndDrain,
    releaseDrain,
    cancelAndDrainPrefix,
    releaseDrainPrefix,
    flushAndDrainForDelete,
    flushAndDrainPrefixForDelete,
    syncServerVersion,
    hasPendingOrInflight,
    markExternalSaved,
  };
}
