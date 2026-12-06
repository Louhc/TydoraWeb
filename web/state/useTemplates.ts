import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IS_DEMO, notesApi, type StoredTemplateItem } from "../api/notesApi";

export interface ArticleTemplate extends StoredTemplateItem {
  builtin?: boolean;
}

export const BUILTIN_TEMPLATES: ReadonlyArray<ArticleTemplate> = [
  { id: "blank", label: "空白文档", desc: "直接开始自由书写", md: "", builtin: true },
  {
    id: "outline",
    label: "结构大纲",
    desc: "含背景 / 正文 / 小结章节",
    md: "## 背景\n\n\n## 正文\n\n\n## 小结\n\n",
    builtin: true,
  },
  {
    id: "frontmatter",
    label: "带标签头",
    desc: "预置 YAML tags 属性块",
    md: "---\ntags: []\n---\n\n",
    builtin: true,
  },
];

export const TEMPLATE_PLACEHOLDERS: ReadonlyArray<{ token: string; desc: string }> = [
  { token: "{{title}}", desc: "文章标题" },
  { token: "{{date}}", desc: "当天日期 (YYYY-MM-DD)" },
  { token: "{{datetime}}", desc: "当前日期时间" },
  { token: "{{slug}}", desc: "完整路径" },
  { token: "{{dir}}", desc: "所在目录" },
];

const CACHE_KEY = IS_DEMO ? "tydora-demo-templates" : "tydora-web-templates";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 渲染新建模板中的轻量占位符（仅替换精确变量名，不触碰 {{Ruby|...}} 等行内语法） */
export function renderTemplateContent(
  rawMd: string,
  ctx: { title: string; slug: string; dir: string },
): string {
  if (!rawMd || !rawMd.includes("{{")) return rawMd;
  const now = new Date();
  const year = String(now.getFullYear());
  const month = pad2(now.getMonth() + 1);
  const day = pad2(now.getDate());
  const date = `${year}-${month}-${day}`;
  const datetime = `${date} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  const map: Record<string, string> = {
    "{{title}}": ctx.title,
    "{{date}}": date,
    "{{datetime}}": datetime,
    "{{year}}": year,
    "{{month}}": month,
    "{{day}}": day,
    "{{slug}}": ctx.slug,
    "{{dir}}": ctx.dir,
  };
  return rawMd.replace(
    /\{\{(title|date|datetime|year|month|day|slug|dir)\}\}/g,
    (match) => map[match] ?? match,
  );
}

interface CachedTemplates {
  templates: StoredTemplateItem[];
  defaultTemplateId: string;
}

function normalizeCustomList(raw: unknown): StoredTemplateItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(BUILTIN_TEMPLATES.map((t) => t.id));
  const out: StoredTemplateItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const src = item as Partial<StoredTemplateItem>;
    const id = String(src.id || "").trim().slice(0, 80);
    const label = String(src.label || "").trim().slice(0, 60);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label,
      desc: String(src.desc || "").trim().slice(0, 120),
      md: String(src.md ?? "").slice(0, 65536),
    });
    if (out.length >= 50) break;
  }
  return out;
}

function loadCached(): CachedTemplates {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return { templates: [], defaultTemplateId: "blank" };
    const parsed = JSON.parse(raw) as Partial<CachedTemplates>;
    const templates = normalizeCustomList(parsed.templates);
    const rawDef = typeof parsed.defaultTemplateId === "string" ? parsed.defaultTemplateId : "blank";
    const validDef =
      BUILTIN_TEMPLATES.some((t) => t.id === rawDef) || templates.some((t) => t.id === rawDef)
        ? rawDef
        : "blank";
    return { templates, defaultTemplateId: validDef };
  } catch {
    return { templates: [], defaultTemplateId: "blank" };
  }
}

function writeCache(data: CachedTemplates): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

function generateTemplateId(): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `tpl-${Date.now().toString(36)}-${rand}`;
}

export function useTemplates(options: {
  onToast?: (text: string, type?: "success" | "info" | "danger") => void;
} = {}) {
  const initial = useMemo(() => loadCached(), []);
  const [customTemplates, setCustomTemplates] = useState<StoredTemplateItem[]>(initial.templates);
  const [defaultTemplateId, setDefaultTemplateIdState] = useState<string>(initial.defaultTemplateId);

  const customRef = useRef(customTemplates);
  customRef.current = customTemplates;
  const defaultIdRef = useRef(defaultTemplateId);
  defaultIdRef.current = defaultTemplateId;
  const onToastRef = useRef(options.onToast);
  onToastRef.current = options.onToast;

  const resolveValidDefault = useCallback((candidate: string, list: StoredTemplateItem[]): string => {
    if (BUILTIN_TEMPLATES.some((t) => t.id === candidate)) return candidate;
    if (list.some((t) => t.id === candidate)) return candidate;
    return "blank";
  }, []);

  const persist = useCallback(
    async (nextList: StoredTemplateItem[], nextDefaultId: string): Promise<boolean> => {
      const normalized = normalizeCustomList(nextList);
      const validDef = resolveValidDefault(nextDefaultId, normalized);
      setCustomTemplates(normalized);
      setDefaultTemplateIdState(validDef);
      writeCache({ templates: normalized, defaultTemplateId: validDef });
      if (IS_DEMO) return true;
      try {
        await notesApi.saveTemplates({ templates: normalized, defaultTemplateId: validDef });
        return true;
      } catch (e) {
        onToastRef.current?.(`模板同步失败：${(e as Error).message}`, "danger");
        return false;
      }
    },
    [resolveValidDefault],
  );

  // 挂载及切回标签页时与服务端同步模板（Demo 仅使用访客浏览器本地存储，不共享覆盖）
  useEffect(() => {
    if (IS_DEMO) return;
    let mounted = true;
    const ac = new AbortController();

    const syncFromServer = async () => {
      try {
        const res = await notesApi.getTemplates(ac.signal);
        if (!mounted) return;
        const serverList = normalizeCustomList(res.templates);
        if (!res.initialized && customRef.current.length > 0) {
          // 服务端尚未初始化且本地已有模板：向上迁移一次
          await notesApi.saveTemplates({
            templates: customRef.current,
            defaultTemplateId: defaultIdRef.current,
          });
          return;
        }
        const validDef = resolveValidDefault(res.defaultTemplateId || "blank", serverList);
        setCustomTemplates(serverList);
        setDefaultTemplateIdState(validDef);
        writeCache({ templates: serverList, defaultTemplateId: validDef });
      } catch {
        // 网络抖动或兼容旧后端时保留本地缓存
      }
    };

    void syncFromServer();

    const onVisible = () => {
      if (document.visibilityState === "visible") void syncFromServer();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted = false;
      ac.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [resolveValidDefault]);

  const createTemplate = useCallback(
    async (input: { label: string; desc?: string; md: string }): Promise<ArticleTemplate | null> => {
      const label = input.label.trim().slice(0, 60);
      if (!label) {
        onToastRef.current?.("模板名称不能为空", "danger");
        return null;
      }
      if (customRef.current.length >= 50) {
        onToastRef.current?.("自定义模板数量已达上限（50 个）", "danger");
        return null;
      }
      const created: StoredTemplateItem = {
        id: generateTemplateId(),
        label,
        desc: (input.desc || "").trim().slice(0, 120),
        md: String(input.md ?? "").slice(0, 65536),
      };
      const nextList = [...customRef.current, created];
      const ok = await persist(nextList, defaultIdRef.current);
      if (ok) onToastRef.current?.(`已保存模板「${created.label}」`, "success");
      return created;
    },
    [persist],
  );

  const updateTemplate = useCallback(
    async (
      id: string,
      patch: { label: string; desc?: string; md: string },
    ): Promise<boolean> => {
      const label = patch.label.trim().slice(0, 60);
      if (!label) {
        onToastRef.current?.("模板名称不能为空", "danger");
        return false;
      }
      const exists = customRef.current.some((t) => t.id === id);
      if (!exists) return false;
      const nextList = customRef.current.map((t) =>
        t.id === id
          ? {
              ...t,
              label,
              desc: (patch.desc || "").trim().slice(0, 120),
              md: String(patch.md ?? "").slice(0, 65536),
            }
          : t,
      );
      const ok = await persist(nextList, defaultIdRef.current);
      if (ok) onToastRef.current?.(`已更新模板「${label}」`, "success");
      return ok;
    },
    [persist],
  );

  const deleteTemplate = useCallback(
    async (id: string): Promise<boolean> => {
      const target = customRef.current.find((t) => t.id === id);
      if (!target) return false;
      const nextList = customRef.current.filter((t) => t.id !== id);
      const nextDef = defaultIdRef.current === id ? "blank" : defaultIdRef.current;
      const ok = await persist(nextList, nextDef);
      if (ok) onToastRef.current?.(`已删除模板「${target.label}」`, "info");
      return ok;
    },
    [persist],
  );

  const setDefaultTemplateId = useCallback(
    async (id: string) => {
      const valid = resolveValidDefault(id, customRef.current);
      if (valid === defaultIdRef.current) return;
      await persist(customRef.current, valid);
    },
    [persist, resolveValidDefault],
  );

  const allTemplates = useMemo<ArticleTemplate[]>(
    () => [...BUILTIN_TEMPLATES, ...customTemplates],
    [customTemplates],
  );

  return {
    builtinTemplates: BUILTIN_TEMPLATES,
    customTemplates,
    allTemplates,
    defaultTemplateId,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    setDefaultTemplateId,
  };
}
