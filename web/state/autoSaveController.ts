import type { SaveNotePayload, SaveNoteResponse } from "../api/notesApi";

export type SaveStatus = "saved" | "saving" | "dirty" | "error";

export interface PendingSave {
  slug: string;
  title: string;
  md: string;
}

export interface ServerDocVersion {
  revision: number;
  docId?: string;
  updated?: number;
}

export interface AutoSaveApiErrorLike extends Error {
  status?: number;
  code?: string;
}

export interface AutoSaveControllerOptions {
  autoSave?: boolean;
  debounceMs?: number;
  saveNote: (
    slug: string,
    payload: SaveNotePayload,
    options?: { keepalive?: boolean },
  ) => Promise<SaveNoteResponse>;
  onStatusChange?: (status: SaveStatus) => void;
  onSaved?: (slug: string, title: string, md: string, updated: number, revision: number) => void;
  onError?: (err: Error, slug: string) => void;
  onConflict?: (slug: string, err: AutoSaveApiErrorLike) => void;
  onOutdated?: (err: AutoSaveApiErrorLike) => void;
}

interface SlugSlot {
  pending: PendingSave | null;
  timer: ReturnType<typeof setTimeout> | null;
  inflight: Promise<void> | null;
  draining: boolean;
  generation: number;
}

const KEEPALIVE_MAX_BYTES = 60 * 1024;

function estimateUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

/**
 * 按 slug 独立管理的自动保存状态机（零 React/DOM 依赖，便于自动化并发回归测试）：
 * - 每篇文档独立队列（A 的在途保存不阻塞 B，也不被 B 的状态覆盖）；
 * - 强乐观锁跟踪（每篇绑定 `{ revision, docId, updated }`，严格串行递增，不发无版本号覆盖请求）；
 * - `cancelAndDrain(slug)` / `cancelAndDrainPrefix(dirPath)`：清除定时器、丢弃 pending、阻断删除期间新调度、等待在途请求彻底结束（容忍失败/AbortError/卸载）；
 * - 任一 slug 存在 pending 或 inflight 时，绝不提前把状态置为 `saved`。
 */
export function createAutoSaveController(options: AutoSaveControllerOptions) {
  let autoSaveEnabled = options.autoSave ?? true;
  const debounceMs = options.debounceMs ?? 700;
  let status: SaveStatus = "saved";
  let disposed = false;

  const slots = new Map<string, SlugSlot>();
  const knownVersions = new Map<string, ServerDocVersion>();

  function getOrCreateSlot(slug: string): SlugSlot {
    let slot = slots.get(slug);
    if (!slot) {
      slot = {
        pending: null,
        timer: null,
        inflight: null,
        draining: false,
        generation: 0,
      };
      slots.set(slug, slot);
    }
    return slot;
  }

  function clearSlotTimer(slot: SlugSlot) {
    if (slot.timer !== null) {
      globalThis.clearTimeout(slot.timer);
      slot.timer = null;
    }
  }

  function setStatus(next: SaveStatus) {
    if (disposed || status === next) return;
    status = next;
    options.onStatusChange?.(next);
  }

  function hasAnyWork(): { hasInflight: boolean; hasPending: boolean } {
    let hasInflight = false;
    let hasPending = false;
    for (const slot of slots.values()) {
      if (slot.inflight) hasInflight = true;
      if (slot.pending) hasPending = true;
    }
    return { hasInflight, hasPending };
  }

  function recomputeIdleStatus() {
    if (disposed) return;
    const { hasInflight, hasPending } = hasAnyWork();
    if (hasInflight) {
      setStatus("saving");
    } else if (hasPending) {
      setStatus(autoSaveEnabled ? "saving" : "dirty");
    } else {
      setStatus("saved");
    }
  }

  function maybeCleanupSlot(slug: string) {
    const slot = slots.get(slug);
    if (!slot) return;
    if (!slot.pending && !slot.timer && !slot.inflight && !slot.draining) {
      slots.delete(slug);
    }
  }

  function syncServerVersion(slug: string, version?: Partial<ServerDocVersion> | null) {
    if (!slug) return;
    if (
      version &&
      typeof version.revision === "number" &&
      Number.isInteger(version.revision) &&
      version.revision >= 1
    ) {
      const prev = knownVersions.get(slug);
      knownVersions.set(slug, {
        revision: version.revision,
        docId: version.docId ?? prev?.docId,
        updated: version.updated ?? prev?.updated,
      });
    } else {
      knownVersions.delete(slug);
    }
  }

  function persist(payload: PendingSave): Promise<void> {
    const slug = payload.slug;
    const slot = getOrCreateSlot(slug);
    if (slot.draining || disposed) {
      return Promise.resolve();
    }

    const myGen = slot.generation;
    setStatus("saving");

    const run = async () => {
      // 若在排队等待前一个请求期间被 cancelAndDrain / 卸载，则直接放弃本次落盘
      if (slot.draining || disposed || slot.generation !== myGen) {
        return;
      }

      const ver = knownVersions.get(slug);
      if (!ver || !Number.isInteger(ver.revision) || ver.revision < 1) {
        if (!slot.draining && !disposed) {
          setStatus("error");
          options.onError?.(new Error("缺少文档版本号，请重新加载文章后再保存"), slug);
        }
        return;
      }

      try {
        const res = await options.saveNote(slug, {
          title: payload.title,
          md: payload.md,
          expectedRevision: ver.revision,
          expectedDocId: ver.docId,
        });

        const nextRevision =
          typeof res.revision === "number" && Number.isInteger(res.revision) && res.revision >= 1
            ? res.revision
            : ver.revision + 1;
        const nextUpdated =
          typeof res.updated === "number" && Number.isFinite(res.updated)
            ? res.updated
            : Date.now();
        const nextDocId = res.docId ?? ver.docId;

        // 仅当未被 cancel/drain 取代时才更新版本与通知 UI
        if (!slot.draining && !disposed && slot.generation === myGen) {
          knownVersions.set(slug, {
            revision: nextRevision,
            docId: nextDocId,
            updated: nextUpdated,
          });
          options.onSaved?.(slug, payload.title, payload.md, nextUpdated, nextRevision);
        }
      } catch (rawErr) {
        // 正在 drain / 卸载时的 AbortError 或 404 note_deleted 不视为未处理故障
        if (slot.draining || disposed || slot.generation !== myGen) {
          return;
        }
        const err = (rawErr instanceof Error ? rawErr : new Error(String(rawErr))) as AutoSaveApiErrorLike;
        if (err.name === "AbortError") {
          return;
        }
        setStatus("error");
        if (err.status === 426) {
          for (const s of slots.values()) {
            clearSlotTimer(s);
            s.pending = null;
          }
          options.onOutdated?.(err);
          return;
        }
        if (err.status === 409) {
          clearSlotTimer(slot);
          slot.pending = null;
          options.onConflict?.(slug, err);
          return;
        }
        options.onError?.(err, slug);
      }
    };

    const prev = slot.inflight;
    const chained = (prev ? prev.then(run, run) : run()).finally(() => {
      if (slot.inflight === chained) {
        slot.inflight = null;
      }
      if (!disposed && status !== "error") {
        recomputeIdleStatus();
      }
      maybeCleanupSlot(slug);
    });
    slot.inflight = chained;
    return chained;
  }

  function schedule(slug: string, title: string, md: string) {
    if (!slug || disposed) return;
    const slot = getOrCreateSlot(slug);
    if (slot.draining) {
      // 删除/排空进行中：拒绝调度新的保存任务，防止竞态复活
      return;
    }

    // 若其他 slug 仍有挂起未触发的防抖保存，立即刷盘其他文章，避免切换时丢失且不串号
    for (const [otherSlug, otherSlot] of slots) {
      if (otherSlug !== slug && otherSlot.pending && !otherSlot.draining) {
        const prevPayload = otherSlot.pending;
        otherSlot.pending = null;
        clearSlotTimer(otherSlot);
        void persist(prevPayload);
      }
    }

    slot.pending = { slug, title, md };
    clearSlotTimer(slot);
    if (!autoSaveEnabled) {
      setStatus("dirty");
      return;
    }
    setStatus("saving");
    slot.timer = globalThis.setTimeout(() => {
      slot.timer = null;
      const next = slot.pending;
      slot.pending = null;
      if (next && !slot.draining && !disposed) {
        void persist(next);
      }
    }, debounceMs);
  }

  async function flushSlug(slug: string): Promise<void> {
    const slot = slots.get(slug);
    if (!slot) return;
    clearSlotTimer(slot);
    const payload = slot.pending;
    slot.pending = null;
    if (payload && !slot.draining) {
      await persist(payload);
    }
    while (slot.inflight) {
      await slot.inflight.catch(() => {});
    }
    maybeCleanupSlot(slug);
  }

  async function flush(targetSlug?: string): Promise<void> {
    if (targetSlug) {
      await flushSlug(targetSlug);
      return;
    }
    const slugsToFlush = Array.from(slots.keys());
    await Promise.all(slugsToFlush.map((s) => flushSlug(s)));
  }

  async function flushPrefix(dirPath: string): Promise<void> {
    if (!dirPath) return;
    const prefix = `${dirPath}/`;
    const matching = Array.from(slots.keys()).filter((s) => s.startsWith(prefix));
    await Promise.all(matching.map((s) => flushSlug(s)));
  }

  function cancel(targetSlug?: string) {
    if (targetSlug) {
      const slot = slots.get(targetSlug);
      if (!slot) return;
      clearSlotTimer(slot);
      slot.pending = null;
      slot.generation++;
      recomputeIdleStatus();
      maybeCleanupSlot(targetSlug);
      return;
    }
    for (const [slug, slot] of slots) {
      clearSlotTimer(slot);
      slot.pending = null;
      slot.generation++;
      maybeCleanupSlot(slug);
    }
    recomputeIdleStatus();
  }

  /**
   * 删除/破坏性操作前的安全排空：
   * 1. 标记 `draining = true` 阻止该 slug 接受新的定时保存；
   * 2. 清除定时器并丢弃未发出的 pending payload；
   * 3. 持续等待已发出的 in-flight 保存请求全部结束（吞掉网络错误/AbortError 保证不卡死删除）；
   * 4. 确认无任何挂起或飞行中的任务后返回。
   */
  async function cancelAndDrain(slug: string): Promise<void> {
    if (!slug) return;
    const slot = getOrCreateSlot(slug);
    slot.draining = true;
    slot.generation++;
    clearSlotTimer(slot);
    slot.pending = null;

    while (slot.inflight) {
      const current = slot.inflight;
      await current.catch(() => {});
      clearSlotTimer(slot);
      slot.pending = null;
    }
    recomputeIdleStatus();
  }

  function releaseDrain(slug: string) {
    if (!slug) return;
    const slot = slots.get(slug);
    if (!slot) return;
    slot.draining = false;
    maybeCleanupSlot(slug);
    recomputeIdleStatus();
  }

  async function cancelAndDrainPrefix(dirPath: string): Promise<string[]> {
    if (!dirPath) return [];
    const prefix = `${dirPath}/`;
    const matching = Array.from(slots.keys()).filter((s) => s.startsWith(prefix));
    await Promise.all(matching.map((s) => cancelAndDrain(s)));
    return matching;
  }

  function releaseDrainPrefix(slugs: string[]) {
    for (const s of slugs) {
      releaseDrain(s);
    }
  }

  function setAutoSave(enabled: boolean) {
    const prev = autoSaveEnabled;
    autoSaveEnabled = enabled;
    if (!prev && enabled) {
      const hasPendingWithoutTimer = Array.from(slots.values()).some(
        (s) => s.pending && s.timer === null && !s.draining,
      );
      if (hasPendingWithoutTimer) {
        void flush();
      }
    }
  }

  function flushUnloadKeepalive(): boolean {
    let stillUnsaved = false;
    for (const [slug, slot] of slots) {
      if (slot.draining) continue;
      if (slot.inflight) {
        stillUnsaved = true;
        continue;
      }
      const pending = slot.pending;
      if (!pending) continue;

      const ver = knownVersions.get(slug);
      if (!ver || !Number.isInteger(ver.revision) || ver.revision < 1) {
        stillUnsaved = true;
        continue;
      }

      const body: SaveNotePayload = {
        title: pending.title,
        md: pending.md,
        expectedRevision: ver.revision,
        expectedDocId: ver.docId,
      };
      const approxBytes = estimateUtf8Bytes(JSON.stringify(body));
      clearSlotTimer(slot);
      slot.pending = null;

      if (approxBytes <= KEEPALIVE_MAX_BYTES) {
        void options.saveNote(slug, body, { keepalive: true }).catch(() => {
          // 卸载阶段忽略网络中止异常
        });
      } else {
        void persist(pending);
        stillUnsaved = true;
      }
    }
    return stillUnsaved;
  }

  function dispose() {
    disposed = true;
    for (const slot of slots.values()) {
      clearSlotTimer(slot);
      slot.pending = null;
      slot.generation++;
    }
  }

  return {
    getStatus: () => status,
    hasPendingOrInflight: (slug?: string) => {
      if (slug) {
        const slot = slots.get(slug);
        return Boolean(slot && (slot.pending || slot.inflight));
      }
      const { hasInflight, hasPending } = hasAnyWork();
      return hasInflight || hasPending;
    },
    isDraining: (slug: string) => Boolean(slots.get(slug)?.draining),
    getKnownVersion: (slug: string) => knownVersions.get(slug),
    syncServerVersion,
    schedule,
    flush,
    flushPrefix,
    cancel,
    cancelAndDrain,
    releaseDrain,
    cancelAndDrainPrefix,
    releaseDrainPrefix,
    setAutoSave,
    flushUnloadKeepalive,
    dispose,
  };
}
