import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, notesApi } from "../api/notesApi";
import { LinkIndexService } from "@/wikilink/LinkIndexService";
import { TagIndexService } from "@/tags/TagIndexService";

export type SaveStatus = "saved" | "saving" | "dirty" | "error";

interface PendingSave {
  slug: string;
  title: string;
  md: string;
}

interface UseAutoSaveOptions {
  autoSave?: boolean;
  debounceMs?: number;
  onSaved?: (slug: string, title: string, updated: number) => void;
  onError?: (err: Error, slug: string) => void;
  onConflict?: (slug: string, err: ApiError) => void;
  onOutdated?: (err: ApiError) => void;
}

const KEEPALIVE_MAX_BYTES = 60 * 1024;
const formatTime = (d: Date) => d.toTimeString().slice(0, 8);

function estimateUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

/**
 * 按 slug 绑定的防抖自动保存状态机（内置乐观锁 `expectedUpdated` 跟踪、409/426 防护与卸载竞态防护）：
 *
 * - 每个挂起的保存显式绑定目标 `slug`，绝不依赖定时器触发时的 `activeRef`；
 * - 每次写盘严格串行排队并携带该 `slug` 已知的最新服务端 `updated` 时间戳，防止多标签页静默覆盖；
 * - 切后台（`visibilitychange === hidden`）走正常串行 `flush()`，确保复用最新 `expectedUpdated`；
 * - `pagehide` / `beforeunload` 卸载时避开同 slug 飞行中请求（防旧版本号并发触发 409 丢字），并校验 64KB `keepalive` 上限。
 */
export function useAutoSave(options: UseAutoSaveOptions = {}) {
  const { autoSave = true, debounceMs = 700, onSaved, onError, onConflict, onOutdated } = options;
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [lastSaved, setLastSaved] = useState<string>("--:--:--");

  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;

  const pendingRef = useRef<PendingSave | null>(null);
  const timerRef = useRef<number | null>(null);
  const inflightRef = useRef<Promise<void> | null>(null);
  const inflightSlugRef = useRef<string | null>(null);
  const knownUpdatedRef = useRef<Map<string, number>>(new Map());
  const onSavedRef = useRef(onSaved);
  const onErrorRef = useRef(onError);
  const onConflictRef = useRef(onConflict);
  const onOutdatedRef = useRef(onOutdated);
  onSavedRef.current = onSaved;
  onErrorRef.current = onError;
  onConflictRef.current = onConflict;
  onOutdatedRef.current = onOutdated;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const syncServerUpdated = useCallback((slug: string, updated?: number) => {
    if (!slug) return;
    if (typeof updated === "number" && Number.isFinite(updated) && updated > 0) {
      knownUpdatedRef.current.set(slug, updated);
    } else {
      knownUpdatedRef.current.delete(slug);
    }
  }, []);

  const persist = useCallback(async (payload: PendingSave): Promise<void> => {
    setStatus("saving");
    const run = async () => {
      inflightSlugRef.current = payload.slug;
      try {
        const expectedUpdated = knownUpdatedRef.current.get(payload.slug);
        const res = await notesApi.saveNote(payload.slug, {
          title: payload.title,
          md: payload.md,
          expectedUpdated,
        });
        const nextUpdated =
          typeof res.updated === "number" && Number.isFinite(res.updated)
            ? res.updated
            : Date.now();
        knownUpdatedRef.current.set(payload.slug, nextUpdated);
        LinkIndexService.upsertNote(payload.slug, payload.title, payload.md);
        TagIndexService.upsertNote(payload.slug, payload.title, payload.md);
        onSavedRef.current?.(payload.slug, payload.title, nextUpdated);
        if (!pendingRef.current) {
          setStatus("saved");
          setLastSaved(formatTime(new Date(nextUpdated)));
        }
      } catch (e) {
        setStatus("error");
        if (e instanceof ApiError && e.status === 426) {
          clearTimer();
          pendingRef.current = null;
          onOutdatedRef.current?.(e);
          return;
        }
        if (e instanceof ApiError && e.status === 409) {
          if (pendingRef.current?.slug === payload.slug) {
            clearTimer();
            pendingRef.current = null;
          }
          onConflictRef.current?.(payload.slug, e);
          return;
        }
        onErrorRef.current?.(e instanceof Error ? e : new Error(String(e)), payload.slug);
      } finally {
        if (inflightSlugRef.current === payload.slug) {
          inflightSlugRef.current = null;
        }
      }
    };

    const prev = inflightRef.current;
    // 严格串行：等待前一个 PUT 完成并更新 knownUpdatedRef 后再读取 expectedUpdated 发起下一次 PUT
    const chained = prev ? prev.then(run, run) : run();
    inflightRef.current = chained;
    await chained;
    if (inflightRef.current === chained) {
      inflightRef.current = null;
    }
  }, [clearTimer]);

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
      if (pendingRef.current && pendingRef.current.slug !== slug) {
        const prev = pendingRef.current;
        pendingRef.current = null;
        clearTimer();
        void persist(prev);
      }
      pendingRef.current = { slug, title, md };
      clearTimer();
      if (!autoSaveRef.current) {
        setStatus("dirty");
        return;
      }
      setStatus("saving");
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const next = pendingRef.current;
        pendingRef.current = null;
        if (next) void persist(next);
      }, debounceMs);
    },
    [clearTimer, debounceMs, persist],
  );

  // 重新开启自动保存时，立即刷盘此前挂起的未保存更改
  useEffect(() => {
    if (autoSave && pendingRef.current && timerRef.current === null) {
      void flush();
    }
  }, [autoSave, flush]);

  // 切后台 / 页面卸载安全刷盘：
  // 1) visibilitychange === hidden：走正常串行 flush（覆盖移动端 Safari/Chrome 切 App 场景）；
  // 2) pagehide / beforeunload：仅当无同 slug 飞行中请求且体积 <= 60KB 时才发 keepalive，防止旧版本号并发撞 409 丢字。
  useEffect(() => {
    const flushUnloadKeepalive = (): boolean => {
      const pending = pendingRef.current;
      if (!pending) return inflightRef.current !== null;

      // 若同 slug 已有写盘请求在飞行，禁止携带尚未更新的 expectedUpdated 盲发并发请求
      if (inflightSlugRef.current === pending.slug) {
        return true;
      }

      const body = {
        title: pending.title,
        md: pending.md,
        expectedUpdated: knownUpdatedRef.current.get(pending.slug),
      };
      const approxBytes = estimateUtf8Bytes(JSON.stringify(body));

      clearTimer();
      pendingRef.current = null;

      if (approxBytes <= KEEPALIVE_MAX_BYTES) {
        void notesApi.saveNote(pending.slug, body, { keepalive: true }).catch(() => {
          // 卸载阶段忽略网络中止异常
        });
        return false;
      }

      // 超过 keepalive 64KB 浏览器硬上限：走普通串行 persist 并提示用户暂缓关闭
      void persist(pending);
      return true;
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden" && pendingRef.current) {
        void flush();
      }
    };

    const onPageHide = () => {
      flushUnloadKeepalive();
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const stillUnsaved = flushUnloadKeepalive();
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
      clearTimer();
    };
  }, [clearTimer, flush, persist]);

  return { status, lastSaved, schedule, flush, cancel, syncServerUpdated };
}
