import { useCallback, useEffect, useRef, useState } from "react";
import { notesApi } from "../api/notesApi";
import { LinkIndexService } from "@/wikilink/LinkIndexService";
import { TagIndexService } from "@/tags/TagIndexService";

export type SaveStatus = "saved" | "saving" | "error";

interface PendingSave {
  slug: string;
  title: string;
  md: string;
}

interface UseAutoSaveOptions {
  debounceMs?: number;
  onSaved?: (slug: string, title: string, updated: number) => void;
  onError?: (err: Error, slug: string) => void;
}

const formatTime = (d: Date) => d.toTimeString().slice(0, 8);

/**
 * 按 slug 绑定的防抖自动保存状态机。
 *
 * - 每个挂起的保存都显式绑定目标 `slug`，绝不依赖定时器触发时的 `activeRef`；
 * - 切文、发布、删除、页面卸载（`beforeunload`）前可通过 `flush()` / `cancel()` 精确收敛；
 * - 保存成功后仅对单篇增量更新 LinkIndexService / TagIndexService，严禁拉取全库。
 */
export function useAutoSave(options: UseAutoSaveOptions = {}) {
  const { debounceMs = 700, onSaved, onError } = options;
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [lastSaved, setLastSaved] = useState<string>("--:--:--");

  const pendingRef = useRef<PendingSave | null>(null);
  const timerRef = useRef<number | null>(null);
  const inflightRef = useRef<Promise<void> | null>(null);
  const onSavedRef = useRef(onSaved);
  const onErrorRef = useRef(onError);
  onSavedRef.current = onSaved;
  onErrorRef.current = onError;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const persist = useCallback(async (payload: PendingSave): Promise<void> => {
    setStatus("saving");
    const task = (async () => {
      try {
        await notesApi.saveNote(payload.slug, { title: payload.title, md: payload.md });
        const now = Date.now();
        LinkIndexService.upsertNote(payload.slug, payload.title, payload.md);
        TagIndexService.upsertNote(payload.slug, payload.title, payload.md);
        onSavedRef.current?.(payload.slug, payload.title, now);
        // 仅当期间没有新的挂起改动时才置为 saved
        if (!pendingRef.current) {
          setStatus("saved");
          setLastSaved(formatTime(new Date(now)));
        }
      } catch (e) {
        setStatus("error");
        onErrorRef.current?.(e instanceof Error ? e : new Error(String(e)), payload.slug);
      }
    })();

    const prev = inflightRef.current;
    const chained = prev ? prev.finally(() => task) : task;
    inflightRef.current = chained;
    await chained;
    if (inflightRef.current === chained) {
      inflightRef.current = null;
    }
  }, []);

  const flush = useCallback(async (): Promise<void> => {
    clearTimer();
    const payload = pendingRef.current;
    pendingRef.current = null;
    if (payload) {
      await persist(payload);
    } else if (inflightRef.current) {
      await inflightRef.current;
    }
  }, [clearTimer, persist]);

  const cancel = useCallback(
    (targetSlug?: string) => {
      if (!targetSlug || pendingRef.current?.slug === targetSlug) {
        clearTimer();
        pendingRef.current = null;
        if (!inflightRef.current) setStatus("saved");
      }
    },
    [clearTimer],
  );

  const schedule = useCallback(
    (slug: string, title: string, md: string) => {
      if (!slug) return;
      // 若已有另一篇的挂起保存，立刻向原 slug 刷盘，绝不跨文章覆写
      if (pendingRef.current && pendingRef.current.slug !== slug) {
        const prev = pendingRef.current;
        pendingRef.current = null;
        clearTimer();
        void persist(prev);
      }
      pendingRef.current = { slug, title, md };
      setStatus("saving");
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const next = pendingRef.current;
        pendingRef.current = null;
        if (next) void persist(next);
      }, debounceMs);
    },
    [clearTimer, debounceMs, persist],
  );

  // 页面卸载前尽力刷盘（使用 keepalive 携带鉴权头）并清理定时器
  useEffect(() => {
    const onBeforeUnload = () => {
      clearTimer();
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending) {
        void notesApi.saveNote(
          pending.slug,
          { title: pending.title, md: pending.md },
          { keepalive: true },
        );
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      clearTimer();
    };
  }, [clearTimer]);

  return { status, lastSaved, schedule, flush, cancel };
}
