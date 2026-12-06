import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  FilePlus2,
  Folder,
  FolderPlus,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { isValidSlug } from "@shared/tydora-format";
import type { NoteSummary } from "../../api/notesApi";

interface NewArticleViewProps {
  notes: NoteSummary[];
  folders?: string[];
  initialDir?: string;
  canCancel: boolean;
  onCancel: () => void;
  onCreate: (payload: { slug: string; title: string; initialMd: string }) => Promise<boolean>;
}

type TemplateId = "blank" | "outline" | "frontmatter";

const TEMPLATES: ReadonlyArray<{
  id: TemplateId;
  label: string;
  desc: string;
  md: string;
}> = [
  { id: "blank", label: "空白文档", desc: "直接开始自由书写", md: "" },
  {
    id: "outline",
    label: "结构大纲",
    desc: "含背景 / 正文 / 小结章节",
    md: "## 背景\n\n\n## 正文\n\n\n## 小结\n\n",
  },
  {
    id: "frontmatter",
    label: "带标签头",
    desc: "预置 YAML tags 属性块",
    md: "---\ntags: []\n---\n\n",
  },
];

/** 从标题生成默认 slug 片段（保留中文与空格，剔除非法路径字符） */
function slugSegmentFromTitle(raw: string): string {
  return raw
    .trim()
    .replace(/[\\]/g, "-")
    .replace(/\.\.+/g, ".")
    .replace(/[\x00-\x1f]/g, "")
    .replace(/\/+/g, "-")
    .replace(/^\/+|\/+$/g, "")
    .trim();
}

/** 规范化用户输入的目录路径 */
function normalizeDirPath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/** 从全库文章列表中提取所有已有目录（含中间父目录） */
function extractExistingDirs(notes: NoteSummary[]): string[] {
  const dirs = new Set<string>();
  for (const n of notes) {
    const parts = n.slug.split("/");
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      if (acc) dirs.add(acc);
    }
  }
  return Array.from(dirs).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

/**
 * 主画布内联新建文章视图：
 * - 无弹窗遮罩，直接占据写作画布中轴（与正文 760px 栏宽严格对齐）；
 * - 输入标题实时联动 slug，支持点选已有目录或内联新建目录，回车直接创建并无缝进入正文写作。
 */
export default function NewArticleView({
  notes,
  folders = [],
  initialDir = "",
  canCancel,
  onCancel,
  onCreate,
}: NewArticleViewProps) {
  const [title, setTitle] = useState("");
  const [dir, setDir] = useState(() => normalizeDirPath(initialDir));
  const [customDirOpen, setCustomDirOpen] = useState(false);
  const [customDirDraft, setCustomDirDraft] = useState("");
  const [customDirs, setCustomDirs] = useState<string[]>([]);
  const [slugPart, setSlugPart] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [template, setTemplate] = useState<TemplateId>("blank");
  const [submitting, setSubmitting] = useState(false);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const customDirInputRef = useRef<HTMLInputElement>(null);

  // 当用户从侧栏不同文件夹点击 "+" 时同步初始目录
  useEffect(() => {
    const normalized = normalizeDirPath(initialDir);
    setDir(normalized);
    titleInputRef.current?.focus();
  }, [initialDir]);

  useEffect(() => {
    if (customDirOpen) {
      customDirInputRef.current?.focus();
    }
  }, [customDirOpen]);

  // Esc 快捷键取消并返回当前文章
  useEffect(() => {
    if (!canCancel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (customDirOpen) {
          setCustomDirOpen(false);
          setCustomDirDraft("");
          return;
        }
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canCancel, customDirOpen, onCancel]);

  const existingDirs = useMemo(() => {
    const base = extractExistingDirs(notes);
    const merged = new Set([...base, ...folders, ...customDirs]);
    if (dir) merged.add(dir);
    return Array.from(merged).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }, [notes, folders, customDirs, dir]);

  const effectiveSlugPart = slugTouched ? slugPart.trim() : slugSegmentFromTitle(title);

  const finalSlug = useMemo(() => {
    const cleanPart = effectiveSlugPart.replace(/^\/+/, "");
    if (!cleanPart) return "";
    return dir ? `${dir}/${cleanPart}` : cleanPart;
  }, [dir, effectiveSlugPart]);

  const existingSlugSet = useMemo(() => new Set(notes.map((n) => n.slug)), [notes]);

  const validation = useMemo<{ ok: boolean; kind: "empty" | "invalid" | "duplicate" | "valid"; message: string }>(() => {
    if (!finalSlug) {
      return { ok: false, kind: "empty", message: "输入标题或文章路径即可创建" };
    }
    if (finalSlug.length > 200) {
      return { ok: false, kind: "invalid", message: "路径长度不能超过 200 个字符" };
    }
    if (!isValidSlug(finalSlug)) {
      return {
        ok: false,
        kind: "invalid",
        message: "路径不能包含 ..、反斜杠、连续斜杠或首尾斜杠",
      };
    }
    if (existingSlugSet.has(finalSlug)) {
      return {
        ok: false,
        kind: "duplicate",
        message: `已存在同名路径「${finalSlug}」，请修改路径或切换目录`,
      };
    }
    return { ok: true, kind: "valid", message: `${finalSlug}.tydora` };
  }, [finalSlug, existingSlugSet]);

  const confirmCustomDir = () => {
    const clean = normalizeDirPath(customDirDraft);
    if (clean && !clean.includes("..") && !/[\x00-\x1f]/.test(clean)) {
      setCustomDirs((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
      setDir(clean);
    }
    setCustomDirOpen(false);
    setCustomDirDraft("");
  };

  const handleSubmit = async () => {
    if (customDirOpen) {
      confirmCustomDir();
      return;
    }
    if (!validation.ok || submitting) return;
    setSubmitting(true);
    const tpl = TEMPLATES.find((t) => t.id === template) ?? TEMPLATES[0];
    const resolvedTitle = title.trim() || finalSlug.split("/").pop() || finalSlug;
    try {
      await onCreate({
        slug: finalSlug,
        title: resolvedTitle,
        initialMd: tpl.md,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="w-full max-w-[760px] mx-auto px-8 pt-7 pb-16 space-y-7">
        {/* 顶部轻量上下文行 */}
        <div className="flex items-center justify-between gap-4">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-[var(--accent)]">
            <FilePlus2 className="w-3.5 h-3.5" />
            <span>新建文章</span>
            {dir && (
              <span className="text-[var(--text-tertiary)] font-normal font-mono">
                / {dir}
              </span>
            )}
          </div>
          {canCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回</span>
              <kbd className="font-mono text-[10px] px-1 py-0.5 rounded bg-[var(--bg-secondary)] text-[var(--text-tertiary)]">
                Esc
              </kbd>
            </button>
          )}
        </div>

        {/* 主标题输入：与编辑器正文标题完全同尺幅、零跳动 */}
        <div className="border-b border-[var(--border)]/35 pb-4">
          <input
            ref={titleInputRef}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            disabled={submitting}
            placeholder="输入文章标题..."
            className="w-full bg-transparent border-0 outline-none text-[28px] sm:text-[32px] font-bold tracking-tight text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] leading-tight disabled:opacity-60"
          />
        </div>

        {/* 元数据与路径行内配置区（贴合画布，无外框弹窗感） */}
        <div className="space-y-5">
          {/* 1. 存放目录 */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
              存放目录
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDir("")}
                className={`px-2.5 py-1 rounded-md text-xs transition-colors cursor-pointer border ${
                  dir === ""
                    ? "bg-[var(--bg-surface)] text-[var(--accent)] border-[var(--accent)]/40 font-medium"
                    : "bg-[var(--bg-secondary)] text-[var(--text-secondary)] border-transparent hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                根目录
              </button>

              {existingDirs.map((d) => {
                const active = dir === d;
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDir(d)}
                    className={`px-2.5 py-1 rounded-md text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer border ${
                      active
                        ? "bg-[var(--bg-surface)] text-[var(--accent)] border-[var(--accent)]/40 font-medium"
                        : "bg-[var(--bg-secondary)] text-[var(--text-secondary)] border-transparent hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Folder className="w-3 h-3 opacity-75" />
                    <span>{d}</span>
                  </button>
                );
              })}

              {customDirOpen ? (
                <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--accent)]/60">
                  <FolderPlus className="w-3 h-3 text-[var(--accent)] shrink-0" />
                  <input
                    ref={customDirInputRef}
                    type="text"
                    value={customDirDraft}
                    onChange={(e) => setCustomDirDraft(e.target.value)}
                    onBlur={confirmCustomDir}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        confirmCustomDir();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setCustomDirOpen(false);
                        setCustomDirDraft("");
                      }
                    }}
                    placeholder="如 技术/前端"
                    className="w-28 bg-transparent border-0 outline-none text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
                  />
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      confirmCustomDir();
                    }}
                    title="确认目录"
                    aria-label="确认目录"
                    className="p-0.5 rounded text-[var(--accent)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setCustomDirOpen(true)}
                  className="px-2.5 py-1 rounded-md text-xs inline-flex items-center gap-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border border-dashed border-[var(--border)]/60 transition-colors cursor-pointer"
                >
                  <FolderPlus className="w-3 h-3" />
                  <span>新目录</span>
                </button>
              )}
            </div>
          </div>

          {/* 2. 文章路径（Slug） */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="tydora-new-slug"
                className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider"
              >
                文章路径（Slug）
              </label>
              {slugTouched ? (
                <button
                  type="button"
                  onClick={() => {
                    setSlugTouched(false);
                    setSlugPart("");
                  }}
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>恢复跟随标题</span>
                </button>
              ) : (
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  自动跟随标题，可随时自定义
                </span>
              )}
            </div>

            <div
              className={`flex items-center h-10 px-3 rounded-lg bg-[var(--bg-secondary)] border transition-colors ${
                validation.kind === "invalid" || validation.kind === "duplicate"
                  ? "border-[var(--danger)]/70"
                  : "border-[var(--border)]/45 focus-within:border-[var(--accent)]"
              }`}
            >
              {dir && (
                <span className="font-mono text-xs text-[var(--text-tertiary)] shrink-0 select-none">
                  {dir}/
                </span>
              )}
              <input
                id="tydora-new-slug"
                type="text"
                value={slugTouched ? slugPart : slugSegmentFromTitle(title)}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlugPart(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                disabled={submitting}
                spellCheck={false}
                placeholder={dir ? "文章文件名（支持中文）" : "文章路径（可含中文或 子目录/名称）"}
                className="flex-1 min-w-0 bg-transparent border-0 outline-none font-mono text-xs text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)] disabled:opacity-60"
              />
              <span className="font-mono text-[11px] text-[var(--text-tertiary)] shrink-0 pl-2 select-none">
                .tydora
              </span>
            </div>

            {/* 实时内联校验提示 */}
            <div className="min-h-[18px] flex items-center gap-1.5 text-xs">
              {validation.kind === "valid" ? (
                <>
                  <Check
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--status-published)" }}
                  />
                  <span className="text-[var(--text-secondary)]">
                    将保存为{" "}
                    <span className="font-mono text-[var(--text-primary)]">
                      {validation.message}
                    </span>
                  </span>
                </>
              ) : validation.kind === "empty" ? (
                <span className="text-[var(--text-tertiary)]">{validation.message}</span>
              ) : (
                <>
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--danger)]" />
                  <span className="text-[var(--danger)]">{validation.message}</span>
                </>
              )}
            </div>
          </div>

          {/* 3. 起稿方式 */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
              初始内容
            </div>
            <div className="flex flex-wrap gap-2">
              {TEMPLATES.map((t) => {
                const active = template === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTemplate(t.id)}
                    className={`px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer border flex items-center gap-2 ${
                      active
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--accent)]/45 font-medium"
                        : "bg-[var(--bg-secondary)]/70 text-[var(--text-secondary)] border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span>{t.label}</span>
                    <span className="text-[10px] text-[var(--text-tertiary)] hidden sm:inline">
                      {t.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 底部操作行：回车即可提交 */}
        <div className="pt-3 flex items-center gap-3">
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={!validation.ok || submitting}
            className="px-5 h-10 rounded-lg bg-[var(--accent)] text-[var(--bg-secondary)] text-xs font-semibold inline-flex items-center gap-2 hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-40 disabled:pointer-events-none"
          >
            {submitting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>创建中...</span>
              </>
            ) : (
              <>
                <span>创建并开始写作</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            )}
          </button>

          <span className="text-[11px] text-[var(--text-tertiary)]">
            按{" "}
            <kbd className="font-mono px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] text-[var(--text-secondary)]">
              Enter
            </kbd>{" "}
            立即创建
          </span>
        </div>
      </div>
    </div>
  );
}
