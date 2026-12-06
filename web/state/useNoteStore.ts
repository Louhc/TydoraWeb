import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isReadOnlyNote, notesApi, type NoteSummary } from "../api/notesApi";
import { useAutoSave } from "./useAutoSave";
import { LinkIndexService } from "@/wikilink/LinkIndexService";
import { TagIndexService } from "@/tags/TagIndexService";

interface UseNoteStoreOptions {
  onToast: (text: string, type?: "success" | "info" | "danger") => void;
  onBeforeSwitch?: (closingSlug: string) => void;
}

/**
 * 文章列表与当前文档状态管理：
 * - `open(slug)` 先 flush 旧文章挂起保存，再通过单调请求序号 + AbortController 防止慢请求回滚覆盖；
 * - 增量维护 LinkIndexService / TagIndexService，彻底消除自动保存触发的全库 N+1 拉取风暴。
 */
export function useNoteStore({ onToast, onBeforeSwitch }: UseNoteStoreOptions) {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [activeSlug, setActiveSlug] = useState("");
  const [title, setTitle] = useState("");
  const [md, setMd] = useState("");
  const [created, setCreated] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(true);

  const activeSlugRef = useRef(activeSlug);
  activeSlugRef.current = activeSlug;
  const titleRef = useRef(title);
  titleRef.current = title;
  const mdRef = useRef(md);
  mdRef.current = md;
  const notesRef = useRef(notes);
  notesRef.current = notes;

  const openSeqRef = useRef(0);
  const openAbortRef = useRef<AbortController | null>(null);
  const hydratingRef = useRef(false);
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onBeforeSwitchRef = useRef(onBeforeSwitch);
  onBeforeSwitchRef.current = onBeforeSwitch;

  const handleSavedMeta = useCallback((slug: string, savedTitle: string, updated: number) => {
    setNotes((prev) =>
      prev.map((n) => (n.slug === slug ? { ...n, title: savedTitle || slug, updated } : n)),
    );
  }, []);

  const {
    status: saveStatus,
    lastSaved,
    schedule: scheduleSave,
    flush: flushSave,
    cancel: cancelSave,
  } = useAutoSave({
    onSaved: handleSavedMeta,
    onError: (err) => onToastRef.current(`保存失败：${err.message}`, "danger"),
  });

  const currentNote = useMemo(
    () => notes.find((n) => n.slug === activeSlug),
    [notes, activeSlug],
  );
  const readOnly = useMemo(() => isReadOnlyNote(currentNote), [currentNote]);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  const open = useCallback(
    async (slug: string) => {
      if (!slug) return;
      const prevSlug = activeSlugRef.current;
      if (prevSlug && prevSlug !== slug) {
        onBeforeSwitchRef.current?.(prevSlug);
      }
      // 切文前先将旧文章挂起的自动保存刷盘到原 slug，彻底杜绝跨文章覆写
      await flushSave();

      openAbortRef.current?.abort();
      const ac = new AbortController();
      openAbortRef.current = ac;
      const seq = ++openSeqRef.current;

      try {
        const detail = await notesApi.getNote(slug, ac.signal);
        if (seq !== openSeqRef.current) return;
        setActiveSlug(slug);
        setTitle(detail.title);
        setMd(detail.md);
        setCreated(detail.created);
        LinkIndexService.upsertNote(slug, detail.title, detail.md);
        TagIndexService.upsertNote(slug, detail.title, detail.md);
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
        if (seq !== openSeqRef.current) return;
        onToastRef.current(`打开文章失败：${(e as Error).message}`, "danger");
      }
    },
    [flushSave],
  );

  // 首次加载列表（仅注册文件名，不拉全库正文）
  useEffect(() => {
    const ac = new AbortController();
    let mounted = true;
    setLoading(true);
    notesApi
      .listNotes(ac.signal)
      .then(async (list) => {
        if (!mounted) return;
        setNotes(list);
        for (const n of list) {
          LinkIndexService.ensureFileByName(n.title || n.slug, n.slug);
        }
        const want = new URLSearchParams(location.search).get("file") || "";
        const target =
          want && list.some((n) => n.slug === want) ? want : list[0]?.slug ?? "";
        if (target) await open(target);
      })
      .catch((e) => {
        if ((e as Error).name === "AbortError" || !mounted) return;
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
  }, [open]);

  const editMd = useCallback(
    (nextMd: string) => {
      setMd(nextMd);
      if (readOnlyRef.current || !activeSlugRef.current) return;
      scheduleSave(activeSlugRef.current, titleRef.current, nextMd);
    },
    [scheduleSave],
  );

  const editTitle = useCallback(
    (nextTitle: string) => {
      setTitle(nextTitle);
      if (readOnlyRef.current || !activeSlugRef.current) return;
      scheduleSave(activeSlugRef.current, nextTitle, mdRef.current);
    },
    [scheduleSave],
  );

  const createNote = useCallback(
    async (slug: string) => {
      const clean = slug.trim();
      if (!clean) return;
      await flushSave();
      const initialMd = `# ${clean}\n\n`;
      try {
        await notesApi.saveNote(clean, { title: clean, md: initialMd });
        LinkIndexService.upsertNote(clean, clean, initialMd);
        TagIndexService.upsertNote(clean, clean, initialMd);
        const list = await notesApi.listNotes();
        setNotes(list);
        await open(clean);
        onToastRef.current("已创建新草稿", "info");
      } catch (e) {
        onToastRef.current(`创建失败：${(e as Error).message}`, "danger");
      }
    },
    [flushSave, open],
  );

  const deleteActiveNote = useCallback(async () => {
    const target = activeSlugRef.current;
    if (!target) return;
    // 删除前取消该文章挂起的自动保存，避免删除后被定时器复活
    cancelSave(target);
    try {
      await notesApi.deleteNote(target);
      LinkIndexService.removeNote(target);
      TagIndexService.removeNote(target);
      const remaining = notesRef.current.filter((n) => n.slug !== target);
      setNotes(remaining);
      if (remaining[0]) {
        await open(remaining[0].slug);
      } else {
        setActiveSlug("");
        setTitle("");
        setMd("");
        setCreated(undefined);
      }
      onToastRef.current("已删除文章", "danger");
    } catch (e) {
      onToastRef.current(`删除失败：${(e as Error).message}`, "danger");
    }
  }, [cancelSave, open]);

  const markPublished = useCallback((slug: string) => {
    const now = Date.now();
    setNotes((prev) =>
      prev.map((n) => (n.slug === slug ? { ...n, published: true, updated: now } : n)),
    );
  }, []);

  /**
   * 按需补齐尚未入索引的其他笔记（仅在用户展开右侧「属性/反链/标签」面板时触发一次，
   * 仅拉取未索引过的 slug，并发上限 4，绝不在自动保存时运行）。
   */
  const hydrateUnindexedNotes = useCallback(async () => {
    if (hydratingRef.current) return;
    const missing = notesRef.current.filter((n) => !LinkIndexService.isIndexed(n.slug));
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
            LinkIndexService.upsertNote(item.slug, detail.title, detail.md);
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
    activeSlug,
    currentNote,
    title,
    md,
    created,
    loading,
    readOnly,
    saveStatus,
    lastSaved,
    open,
    editMd,
    editTitle,
    flushSave,
    createNote,
    deleteActiveNote,
    markPublished,
    hydrateUnindexedNotes,
  };
}
