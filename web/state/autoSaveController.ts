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
  onSaved?: (
    slug: string,
    title: string,
    md: string,
    updated: number,
    revision: number,
    docId?: string,
  ) => void;
  onError?: (err: Error, slug: string) => void;
  onConflict?: (slug: string, err: AutoSaveApiErrorLike) => void;
  onOutdated?: (err: AutoSaveApiErrorLike) => void;
}

interface SlugSlot {
  pending: PendingSave | null;
  failedPayload: PendingSave | null;
  failed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  inflight: Promise<void> | null;
  frozen: boolean;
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
 * - 删除前采用 `flushAndDrainForDelete` / `flushAndDrainPrefixForDelete`：
 *   1) 冻结目标 slug/目录阻止新编辑与新调度；
 *   2) 先刷盘已有 pending 与在途保存；
 *   3) 任一保存失败则立即中止删除，保留 failedPayload 与 `error` 状态（绝不静默丢字或误显 `saved`）；
 *   4) 全部保存成功后才执行 `cancelAndDrain` 并放行 DELETE；
 * - 任一 slug 存在 pending、inflight 或 failed 时，绝不把状态置为 `saved`。
 */
export function createAutoSaveController(options: AutoSaveControllerOptions) {
  let autoSaveEnabled = options.autoSave ?? true;
  const debounceMs = options.debounceMs ?? 700;
  let status: SaveStatus = "saved";
  let disposed = false;

  const slots = new Map<string, SlugSlot>();
  const frozenPrefixes = new Set<string>();
  const knownVersions = new Map<string, ServerDocVersion>();

  function isPrefixFrozen(slug: string): boolean {
    for (const dir of frozenPrefixes) {
      if (slug.startsWith(`${dir}/`)) return true;
    }
    return false;
  }

  function getOrCreateSlot(slug: string): SlugSlot {
    let slot = slots.get(slug);
    if (!slot) {
      slot = {
        pending: null,
        failedPayload: null,
        failed: false,
        timer: null,
        inflight: null,
        frozen: false,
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

  function hasAnyWork(): { hasInflight: boolean; hasPending: boolean; hasFailed: boolean } {
    let hasInflight = false;
    let hasPending = false;
    let hasFailed = false;
    for (const slot of slots.values()) {
      if (slot.inflight) hasInflight = true;
      if (slot.pending) hasPending = true;
      if (slot.failed) hasFailed = true;
    }
    return { hasInflight, hasPending, hasFailed };
  }

  function recomputeIdleStatus() {
    if (disposed) return;
    const { hasInflight, hasPending, hasFailed } = hasAnyWork();
    if (hasInflight) {
      setStatus("saving");
    } else if (hasFailed) {
      setStatus("error");
    } else if (hasPending) {
      setStatus(autoSaveEnabled ? "saving" : "dirty");
    } else {
      setStatus("saved");
    }
  }

  function maybeCleanupSlot(slug: string) {
    const slot = slots.get(slug);
    if (!slot) return;
    if (
      !slot.pending &&
      !slot.failedPayload &&
      !slot.failed &&
      !slot.timer &&
      !slot.inflight &&
      !slot.frozen &&
      !slot.draining
    ) {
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
      if (!ver || !Number.isInteger(ver.revision) || ver.revision < 1 || !ver.docId) {
        if (!slot.draining && !disposed) {
          slot.failed = true;
          slot.failedPayload = payload;
          setStatus("error");
          options.onError?.(new Error("缺少文档版本号或标识，请重新加载文章后再保存"), slug);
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

        if (!slot.draining && !disposed && slot.generation === myGen) {
          slot.failed = false;
          slot.failedPayload = null;
          knownVersions.set(slug, {
            revision: nextRevision,
            docId: nextDocId,
            updated: nextUpdated,
          });
          options.onSaved?.(slug, payload.title, payload.md, nextUpdated, nextRevision, nextDocId);
        }
      } catch (rawErr) {
        // 正在 drain / 卸载时的异常不视为未处理故障
        if (slot.draining || disposed || slot.generation !== myGen) {
          return;
        }
        const err = (rawErr instanceof Error ? rawErr : new Error(String(rawErr))) as AutoSaveApiErrorLike;
        if (err.name === "AbortError") {
          return;
        }
        // 保留未成功落盘的 payload 与失败标记，确保绝不静默丢字或误显 saved
        slot.failed = true;
        slot.failedPayload = payload;
        setStatus("error");
        if (err.status === 426) {
          for (const s of slots.values()) {
            clearSlotTimer(s);
          }
          options.onOutdated?.(err);
          return;
        }
        if (err.status === 409) {
          clearSlotTimer(slot);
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
      if (!disposed) {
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
    if (slot.draining || slot.frozen || isPrefixFrozen(slug)) {
      // 删除/冻结/排空进行中：拒绝调度新的保存任务，防止竞态复活
      return;
    }

    // 若其他 slug 仍有挂起未触发的防抖保存，立即刷盘其他文章，避免切换时丢失且不串号
    for (const [otherSlug, otherSlot] of slots) {
      if (
        otherSlug !== slug &&
        otherSlot.pending &&
        !otherSlot.draining &&
        !otherSlot.frozen &&
        !isPrefixFrozen(otherSlug)
      ) {
        const prevPayload = otherSlot.pending;
        otherSlot.pending = null;
        clearSlotTimer(otherSlot);
        void persist(prevPayload);
      }
    }

    slot.pending = { slug, title, md };
    slot.failed = false;
    slot.failedPayload = null;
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

  /**
   * 刷盘指定 slug 的挂起/失败/在途保存，返回是否全部成功落盘（true=成功，false=保存失败）。
   */
  async function flushSlug(slug: string): Promise<boolean> {
    const slot = slots.get(slug);
    if (!slot) return true;
    clearSlotTimer(slot);
    const payload = slot.pending ?? (slot.failed ? slot.failedPayload : null);
    slot.pending = null;
    if (payload && !slot.draining) {
      await persist(payload);
    }
    while (slot.inflight) {
      await slot.inflight.catch(() => {});
    }
    const ok = !slot.failed && !slot.pending;
    maybeCleanupSlot(slug);
    return ok;
  }

  async function flush(targetSlug?: string): Promise<boolean> {
    if (targetSlug) {
      return flushSlug(targetSlug);
    }
    const slugsToFlush = Array.from(slots.keys());
    const results = await Promise.all(slugsToFlush.map((s) => flushSlug(s)));
    return results.every(Boolean);
  }

  async function flushPrefix(dirPath: string): Promise<boolean> {
    if (!dirPath) return true;
    const prefix = `${dirPath}/`;
    const matching = Array.from(slots.keys()).filter((s) => s.startsWith(prefix));
    const results = await Promise.all(matching.map((s) => flushSlug(s)));
    return results.every(Boolean);
  }

  function cancel(targetSlug?: string) {
    if (targetSlug) {
      const slot = slots.get(targetSlug);
      if (!slot) return;
      clearSlotTimer(slot);
      slot.pending = null;
      slot.failed = false;
      slot.failedPayload = null;
      slot.generation++;
      recomputeIdleStatus();
      maybeCleanupSlot(targetSlug);
      return;
    }
    for (const [slug, slot] of slots) {
      clearSlotTimer(slot);
      slot.pending = null;
      slot.failed = false;
      slot.failedPayload = null;
      slot.generation++;
      maybeCleanupSlot(slug);
    }
    recomputeIdleStatus();
  }

  /**
   * 纯排空（用于明确放弃待保存内容、或已在 flush 成功后确保零残留）：
   * 1. 标记 `draining = true` 阻止该 slug 接受新的定时保存；
   * 2. 清除定时器并清空 pending；
   * 3. 持续等待已发出的 in-flight 保存请求全部结束；
   * 4. 确认无任何挂起或飞行中的任务后返回。
   */
  async function cancelAndDrain(slug: string): Promise<void> {
    if (!slug) return;
    const slot = getOrCreateSlot(slug);
    slot.draining = true;
    slot.generation++;
    clearSlotTimer(slot);
    slot.pending = null;
    slot.failed = false;
    slot.failedPayload = null;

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
    slot.frozen = false;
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

  function releaseDrainPrefix(slugs: string[], dirPath?: string) {
    if (dirPath) {
      frozenPrefixes.delete(dirPath);
    }
    for (const s of slugs) {
      releaseDrain(s);
    }
  }

  /**
   * 删除前的无损安全准备协议（A2）：
   * 1. 冻结目标文章，阻止产生新的编辑/自动保存任务；
   * 2. 先执行 flush，等待所有 pending 与在途保存完成；
   * 3. 若任意保存失败，立即解冻并中止删除，保留 failedPayload 与 error 状态，不清除文档版本；
   * 4. 全部保存成功后才执行 cancelAndDrain，保证 DELETE 发出时零挂起、零在途请求，且即便后续 DELETE 失败也不会丢失用户编辑。
   */
  async function flushAndDrainForDelete(
    slugs: string[],
  ): Promise<{ ok: boolean; failedSlugs: string[] }> {
    const unique = [...new Set(slugs.filter(Boolean))];
    if (unique.length === 0) return { ok: true, failedSlugs: [] };

    for (const s of unique) {
      const slot = getOrCreateSlot(s);
      slot.frozen = true;
    }

    const failedSlugs: string[] = [];
    await Promise.all(
      unique.map(async (s) => {
        const flushed = await flushSlug(s);
        if (!flushed) {
          failedSlugs.push(s);
        }
      }),
    );

    if (failedSlugs.length > 0) {
      for (const s of unique) {
        const slot = slots.get(s);
        if (slot) slot.frozen = false;
        maybeCleanupSlot(s);
      }
      recomputeIdleStatus();
      return { ok: false, failedSlugs };
    }

    await Promise.all(unique.map((s) => cancelAndDrain(s)));
    return { ok: true, failedSlugs: [] };
  }

  async function flushAndDrainPrefixForDelete(
    dirPath: string,
  ): Promise<{ ok: boolean; drainedSlugs: string[]; failedSlugs: string[] }> {
    if (!dirPath) return { ok: true, drainedSlugs: [], failedSlugs: [] };
    frozenPrefixes.add(dirPath);
    const prefix = `${dirPath}/`;
    const matching = Array.from(slots.keys()).filter((s) => s.startsWith(prefix));
    const res = await flushAndDrainForDelete(matching);
    if (!res.ok) {
      frozenPrefixes.delete(dirPath);
      return { ok: false, drainedSlugs: [], failedSlugs: res.failedSlugs };
    }
    return { ok: true, drainedSlugs: matching, failedSlugs: [] };
  }

  function setAutoSave(enabled: boolean) {
    const prev = autoSaveEnabled;
    autoSaveEnabled = enabled;
    if (!prev && enabled) {
      const hasPendingWithoutTimer = Array.from(slots.values()).some(
        (s) => s.pending && s.timer === null && !s.draining && !s.frozen,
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
      if (slot.inflight || slot.failed) {
        stillUnsaved = true;
        continue;
      }
      const pending = slot.pending;
      if (!pending) continue;

      const ver = knownVersions.get(slug);
      if (!ver || !Number.isInteger(ver.revision) || ver.revision < 1 || !ver.docId) {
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
    frozenPrefixes.clear();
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
        return Boolean(slot && (slot.pending || slot.inflight || slot.failed));
      }
      const { hasInflight, hasPending, hasFailed } = hasAnyWork();
      return hasInflight || hasPending || hasFailed;
    },
    getUnsavedPayload: (slug: string): PendingSave | null => {
      const slot = slots.get(slug);
      if (!slot) return null;
      return slot.pending ?? slot.failedPayload;
    },
    isDraining: (slug: string) => Boolean(slots.get(slug)?.draining),
    isFrozen: (slug: string) => Boolean(slots.get(slug)?.frozen || isPrefixFrozen(slug)),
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
    flushAndDrainForDelete,
    flushAndDrainPrefixForDelete,
    setAutoSave,
    flushUnloadKeepalive,
    dispose,
  };
}
