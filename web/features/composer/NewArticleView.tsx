import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Download,
  FilePlus2,
  FileText,
  FileUp,
  Folder,
  FolderPlus,
  Loader2,
  Plus,
  Presentation,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { validateSlug } from "@shared/tydora-format";
import { createInitialSlideDeck } from "@shared/slides-format";
import { createInitialDocumentBody } from "@shared/frontmatter-format";
import { notesApi, type NoteSummary, type ResolvedPaperMetadata } from "../../api/notesApi";
import { renderTemplateContent, type ArticleTemplate } from "../../state/useTemplates";
import TemplateEditorForm from "../settings/TemplateEditorForm";

interface NewArticleViewProps {
  notes: NoteSummary[];
  folders?: string[];
  initialDir?: string;
  initialTitle?: string;
  canCancel: boolean;
  templates: ReadonlyArray<ArticleTemplate>;
  onCreateTemplate: (input: { label: string; desc?: string; md: string }) => Promise<ArticleTemplate | null>;
  onOpenTemplateManager: () => void;
  onCancel: () => void;
  onCreate: (payload: {
    slug: string;
    title: string;
    initialMd: string;
    docType: "normal" | "paper" | "slides";
    pdfFile: File | null;
    paperImport: { source: "iacr" | "arxiv"; id: string } | null;
  }) => Promise<boolean>;
}

/** 从标题生成默认 slug 片段（保留中文与空格，剔除非法路径字符） */
function slugSegmentFromTitle(raw: string): string {
  return raw
    .trim()
    .replace(/\s*:\s*/g, " - ")
    .replace(/[\\/*?"<>|]+/g, "-")
    .replace(/\.\.+/g, ".")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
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
  initialTitle = "",
  canCancel,
  templates,
  onCreateTemplate,
  onOpenTemplateManager,
  onCancel,
  onCreate,
}: NewArticleViewProps) {
  const [title, setTitle] = useState(initialTitle);
  const [dir, setDir] = useState(() => normalizeDirPath(initialDir));
  const [customDirOpen, setCustomDirOpen] = useState(false);
  const [customDirDraft, setCustomDirDraft] = useState("");
  const [customDirError, setCustomDirError] = useState("");
  const [customDirs, setCustomDirs] = useState<string[]>([]);
  const [slugPart, setSlugPart] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [docType, setDocType] = useState<"normal" | "paper" | "slides">("normal");
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfError, setPdfError] = useState("");
  const [paperQuery, setPaperQuery] = useState("");
  const [resolvingPaper, setResolvingPaper] = useState(false);
  const [paperImportError, setPaperImportError] = useState("");
  const [importedPaper, setImportedPaper] = useState<ResolvedPaperMetadata | null>(null);
  const [autoDownloadPdf, setAutoDownloadPdf] = useState(true);
  const lastImportedTitleRef = useRef("");
  const [templateId, setTemplateId] = useState("");
  const [inlineCreateOpen, setInlineCreateOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState("");

  const titleInputRef = useRef<HTMLInputElement>(null);
  const customDirInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  // 新建页始终以空白为默认；已选模板被删除时回到空白。
  useEffect(() => {
    if (templateId && !templates.some((t) => t.id === templateId)) setTemplateId("");
  }, [templates, templateId]);

  // 当用户从侧栏不同文件夹点击 "+" 或点击缺失双链时同步初始目录与预填标题
  useEffect(() => {
    const normalized = normalizeDirPath(initialDir);
    setDir(normalized);
    setTitle(initialTitle);
    setSlugTouched(false);
    setSlugPart("");
    setDocType("normal");
    setPdfFile(null);
    setPdfError("");
    setPaperQuery("");
    setResolvingPaper(false);
    setPaperImportError("");
    setImportedPaper(null);
    setAutoDownloadPdf(true);
    lastImportedTitleRef.current = "";
    setTemplateId("");
    setSubmitting(false);
    setCreateError("");
    setCustomDirError("");
    titleInputRef.current?.focus();
  }, [initialDir, initialTitle]);

  useEffect(() => {
    if (customDirOpen) {
      customDirInputRef.current?.focus();
    }
  }, [customDirOpen]);

  // Esc 快捷键：优先收起内联面板，其次取消并返回当前文章
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (inlineCreateOpen) {
        e.preventDefault();
        setInlineCreateOpen(false);
        return;
      }
      if (customDirOpen) {
        e.preventDefault();
        setCustomDirOpen(false);
        setCustomDirDraft("");
        return;
      }
      if (canCancel) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canCancel, customDirOpen, inlineCreateOpen, onCancel]);

  const existingDirs = useMemo(() => {
    const base = extractExistingDirs(notes);
    const merged = new Set([...base, ...folders, ...customDirs]);
    if (dir) merged.add(dir);
    return Array.from(merged).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  }, [notes, folders, customDirs, dir]);

  // 当前目录下可继续进入的一级子目录，配合单行路径栏模拟文件资源管理器浏览。
  const childDirs = useMemo(() => {
    const prefix = dir ? `${dir}/` : "";
    return existingDirs
      .filter((candidate) => candidate.startsWith(prefix))
      .filter((candidate) => {
        const rest = candidate.slice(prefix.length);
        return rest.length > 0 && !rest.includes("/");
      });
  }, [dir, existingDirs]);

  const effectiveSlugPart = slugTouched ? slugPart.trim() : slugSegmentFromTitle(title);

  const finalSlug = useMemo(() => {
    const cleanPart = effectiveSlugPart.replace(/^\/+/, "");
    if (!cleanPart) return "";
    return dir ? `${dir}/${cleanPart}` : cleanPart;
  }, [dir, effectiveSlugPart]);

  const existingSlugSet = useMemo(() => new Set(notes.map((n) => n.slug)), [notes]);

  const validation = useMemo<{ ok: boolean; kind: "empty" | "invalid" | "duplicate" | "valid"; message: string }>(() => {
    if (!finalSlug) {
      return { ok: false, kind: "empty", message: "" };
    }
    const slugCheck = validateSlug(finalSlug, { kind: "doc" });
    if (!slugCheck.valid) {
      return {
        ok: false,
        kind: "invalid",
        message: slugCheck.message || "路径不合法",
      };
    }
    if (!submitting && existingSlugSet.has(finalSlug)) {
      return {
        ok: false,
        kind: "duplicate",
        message: `已存在同名路径「${finalSlug}」，请修改路径或切换目录`,
      };
    }
    return { ok: true, kind: "valid", message: `${finalSlug}.tydora` };
  }, [finalSlug, existingSlugSet, submitting]);

  const confirmCustomDir = () => {
    const clean = normalizeDirPath(customDirDraft);
    if (!clean) {
      setCustomDirOpen(false);
      setCustomDirDraft("");
      setCustomDirError("");
      return;
    }
    const check = validateSlug(clean, { kind: "folder" });
    if (!check.valid) {
      setCustomDirError(check.message || "目录路径不合法");
      return;
    }
    setCustomDirs((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setDir(clean);
    setCustomDirOpen(false);
    setCustomDirDraft("");
    setCustomDirError("");
  };

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === templateId),
    [templates, templateId],
  );

  const resolvedTitle = title.trim() || finalSlug.split("/").pop() || finalSlug;

  const previewMd = useMemo(() => {
    if (docType === "slides" || !selectedTemplate?.md) return "";
    const templateTitle = resolvedTitle || "未命名文章";
    const previewSlug = finalSlug || (dir ? `${dir}/${templateTitle}` : templateTitle);
    return renderTemplateContent(selectedTemplate.md, {
      title: templateTitle,
      slug: previewSlug,
      dir,
    });
  }, [docType, selectedTemplate, resolvedTitle, finalSlug, dir]);

  const documentTitle = resolvedTitle || (docType === "slides" ? "未命名演示" : "未命名文章");
  const initialMd = useMemo(
    () => docType === "slides"
      ? createInitialSlideDeck(documentTitle)
      : createInitialDocumentBody({
        docType,
        title: documentTitle,
        templateMd: previewMd,
        paperMeta: docType === "paper" && importedPaper
          ? {
            title: importedPaper.title,
            authors: importedPaper.authors,
            year: importedPaper.year,
            venue: importedPaper.venue,
            doi: importedPaper.doi,
            arxivId: importedPaper.arxivId,
            eprintId: importedPaper.eprintId,
          }
          : undefined,
      }),
    [docType, documentTitle, previewMd, importedPaper],
  );

  const handleResolvePaper = async () => {
    const q = paperQuery.trim();
    if (!q || resolvingPaper || submitting) return;
    setResolvingPaper(true);
    setPaperImportError("");
    try {
      const paper = await notesApi.resolvePaperMetadata(q);
      setImportedPaper(paper);
      setAutoDownloadPdf(paper.pdfAvailable);
      if (paper.title && (!title.trim() || title.trim() === lastImportedTitleRef.current)) {
        setTitle(paper.title);
      }
      lastImportedTitleRef.current = paper.title;
      setCreateError("");
    } catch (error) {
      setPaperImportError((error as Error).message || "获取论文信息失败，请检查编号后重试");
    } finally {
      setResolvingPaper(false);
    }
  };

  const selectPdf = (file: File | undefined) => {
    if (!file) return;
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
      setPdfFile(null);
      setPdfError("请选择 PDF 文件");
      return;
    }
    setPdfFile(file);
    setPdfError("");
  };

  const handleSubmit = async () => {
    if (inlineCreateOpen) return;
    if (customDirOpen) {
      confirmCustomDir();
      return;
    }
    if (!validation.ok || submitting) return;
    setSubmitting(true);
    setCreateError("");
    let ok = false;
    try {
      ok = await onCreate({
        slug: finalSlug,
        title: resolvedTitle,
        initialMd,
        docType,
        pdfFile: docType === "paper" ? pdfFile : null,
        paperImport:
          docType === "paper" &&
          !pdfFile &&
          importedPaper &&
          autoDownloadPdf &&
          importedPaper.pdfAvailable &&
          (importedPaper.source === "iacr" || importedPaper.source === "arxiv")
            ? { source: importedPaper.source, id: importedPaper.id }
            : null,
      });
      if (!ok) setCreateError("创建失败，请检查路径与网络连接后重试。详细原因见页面提示。");
    } catch (error) {
      setCreateError(`创建失败：${(error as Error).message || "请稍后重试"}`);
    } finally {
      // 创建成功时保持 submitting 直到父组件卸载新建视图，避免列表刷新瞬间误报“同名路径已存在”红字
      if (!ok) setSubmitting(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="w-full max-w-[760px] mx-auto px-4 sm:px-8 pt-5 sm:pt-7 pb-16 space-y-6 sm:space-y-7">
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
              disabled={submitting}
              className="inline-flex items-center gap-1.5 min-h-10 px-2 py-1 rounded-md text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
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
        <div className="border-b border-t-border/35 pb-4">
          <label htmlFor="tydora-new-title" className="block mb-2 text-xs font-medium text-[var(--text-secondary)]">
            文档标题
          </label>
          <input
            ref={titleInputRef}
            id="tydora-new-title"
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setCreateError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            disabled={submitting}
            aria-label="文档标题（新建文章）"
            placeholder="输入文档标题..."
            className="w-full bg-transparent border-0 outline-none text-[28px] sm:text-[32px] font-bold tracking-tight text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] leading-tight disabled:opacity-60"
          />
        </div>

        {/* 元数据与路径行内配置区（贴合画布，无外框弹窗感） */}
        <div className="space-y-5">
          {/* 1. 存放目录：单行路径栏，按资源管理器方式逐级浏览 */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
              存放目录
            </div>
            <div className="flex flex-wrap items-center gap-1 min-h-10 px-2 py-1 rounded-lg bg-[var(--bg-secondary)] border border-t-border/45 min-w-0">
              <div className="flex items-center gap-0.5 min-w-0 flex-1 overflow-x-auto whitespace-nowrap scrollbar-thin">
                <button
                  type="button"
                  onClick={() => setDir("")}
                  className={`shrink-0 px-2 py-1 rounded-md text-xs inline-flex items-center gap-1 transition-colors cursor-pointer ${
                    dir === ""
                      ? "bg-[var(--bg-surface)] text-[var(--accent)] font-medium"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Folder className="w-3 h-3" />
                  根目录
                </button>
                {dir.split("/").filter(Boolean).map((part, index, parts) => {
                  const path = parts.slice(0, index + 1).join("/");
                  return (
                    <span key={path} className="inline-flex items-center shrink-0">
                      <ArrowRight className="w-3 h-3 text-[var(--text-tertiary)]" />
                      <button
                        type="button"
                        onClick={() => setDir(path)}
                        className={`px-2 py-1 rounded-md text-xs inline-flex items-center gap-1 transition-colors cursor-pointer ${
                          path === dir
                            ? "bg-[var(--bg-surface)] text-[var(--accent)] font-medium"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                        title={path}
                      >
                        <Folder className="w-3 h-3" />
                        {part}
                      </button>
                    </span>
                  );
                })}
              </div>

              <select
                aria-label="浏览子目录"
                value=""
                onChange={(e) => {
                  if (e.target.value) setDir(e.target.value);
                }}
                disabled={childDirs.length === 0}
                className="h-7 max-w-[8rem] shrink-0 rounded-md bg-[var(--bg-surface)] border border-t-border/45 px-1.5 text-[11px] text-[var(--text-secondary)] outline-none hover:text-[var(--text-primary)] focus:border-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <option value="">{childDirs.length ? "进入子目录…" : "无子目录"}</option>
                {childDirs.map((child) => (
                  <option key={child} value={child}>
                    {child.slice(dir ? dir.length + 1 : 0)}
                  </option>
                ))}
              </select>

              {customDirOpen ? (
                <div className="inline-flex w-full sm:w-auto items-center justify-between gap-1 px-1.5 py-1 rounded-md bg-[var(--bg-surface)] border border-t-accent/60 shrink-0">
                  <FolderPlus className="w-3 h-3 text-[var(--accent)] shrink-0" />
                  <input
                    ref={customDirInputRef}
                    type="text"
                    value={customDirDraft}
                    aria-label="新目录路径"
                    aria-invalid={Boolean(customDirError)}
                    onChange={(e) => {
                      setCustomDirDraft(e.target.value);
                      setCustomDirError("");
                    }}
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
                    placeholder="新目录"
                    className="w-28 sm:w-32 bg-transparent border-0 outline-none text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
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
                  title="新建目录"
                  aria-label="新建目录"
                  className="p-1.5 rounded-md text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer shrink-0"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {customDirError && (
              <div role="alert" data-custom-dir-error="1" className="flex items-center gap-1.5 text-[11px] text-[var(--danger)]">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{customDirError}</span>
              </div>
            )}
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
              {slugTouched && (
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
              )}
            </div>

            <div
              className={`flex items-center h-10 px-3 rounded-lg bg-[var(--bg-secondary)] border transition-colors ${
                validation.kind === "invalid" || validation.kind === "duplicate"
                  ? "border-t-danger/70"
                  : "border-t-border/45 focus-within:border-[var(--accent)]"
              }`}
            >
              {dir && (
                <span data-slug-dir={dir} className="font-mono text-xs text-[var(--text-tertiary)] shrink-0 select-none">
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
                  setCreateError("");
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
            {validation.kind !== "empty" && (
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
                ) : (
                  <>
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 text-[var(--danger)]" />
                    <span className="text-[var(--danger)]">{validation.message}</span>
                  </>
                )}
              </div>
            )}
          </div>

          {/* 3. 文档类型：决定编辑器工作区，而不是内容主题 */}
          <fieldset className="space-y-2.5">
            <legend className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
              文档类型
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {([
                { id: "normal", label: "普通文档", desc: "文章、日语笔记、技术笔记与随笔", icon: FileText },
                { id: "paper", label: "论文笔记", desc: "笔记与 PDF 并排阅读、定位和引用", icon: BookOpen },
                { id: "slides", label: "Slides", desc: "以 Markdown 分隔页编写幻灯片演示", icon: Presentation },
              ] as const).map((item) => {
                const Icon = item.icon;
                const active = docType === item.id;
                return (
                  <label
                    key={item.id}
                    data-doc-type={item.id}
                    data-active={active ? "1" : "0"}
                    className={`flex items-start gap-3 rounded-lg border px-3 py-3 cursor-pointer transition-colors ${
                      active
                        ? "border-t-accent/55 bg-t-accent/10"
                        : "border-t-border/45 bg-t-panel/50 hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <input
                      type="radio"
                      name="document-type"
                      value={item.id}
                      checked={active}
                      onChange={() => {
                        setDocType(item.id);
                        if (item.id !== "paper") {
                          setPdfFile(null);
                          setPdfError("");
                          setPaperQuery("");
                          setPaperImportError("");
                          setImportedPaper(null);
                        }
                        if (item.id === "slides") setTemplateId("");
                      }}
                      disabled={submitting}
                      className="sr-only"
                    />
                    <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${active ? "text-[var(--accent)]" : "text-[var(--text-tertiary)]"}`} />
                    <span>
                      <span className="block text-xs font-medium text-[var(--text-primary)]">{item.label}</span>
                      <span className="block mt-1 text-[10.5px] leading-relaxed text-[var(--text-tertiary)]">{item.desc}</span>
                    </span>
                  </label>
                );
              })}
            </div>
            {docType === "paper" && (
              <div className="rounded-lg border border-t-border/40 px-3 py-3 space-y-3">
                {/* 通过 IACR / arXiv / DOI 编号导入元数据与 PDF */}
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    通过编号导入（IACR ePrint / arXiv / DOI）
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={paperQuery}
                      data-paper-import-input="1"
                      aria-label="论文编号或链接（IACR / arXiv / DOI）"
                      onChange={(e) => {
                        setPaperQuery(e.target.value);
                        setPaperImportError("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleResolvePaper();
                        }
                      }}
                      disabled={submitting || resolvingPaper}
                      spellCheck={false}
                      placeholder="例如 2024/1234、2401.12345、10.1007/... 或论文链接"
                      className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                    />
                    <button
                      type="button"
                      data-paper-import-btn="1"
                      onClick={() => void handleResolvePaper()}
                      disabled={!paperQuery.trim() || resolvingPaper || submitting}
                      className="h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-t-border/50 text-xs font-medium text-[var(--text-primary)] hover:border-t-accent/55 hover:text-[var(--accent)] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none shrink-0"
                    >
                      {resolvingPaper ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>获取中</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span>导入信息</span>
                        </>
                      )}
                    </button>
                  </div>

                  {paperImportError && (
                    <div role="alert" data-paper-import-error="1" className="flex items-center gap-1.5 text-[11px] text-[var(--danger)]">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{paperImportError}</span>
                    </div>
                  )}

                  {importedPaper && (
                    <div
                      data-paper-import-card="1"
                      className="rounded-md bg-[var(--bg-secondary)] border border-t-accent/35 px-3 py-2 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                            <span className="px-1.5 py-0.5 rounded bg-t-accent/15 text-[var(--accent)] font-medium">
                              {importedPaper.source === "iacr"
                                ? "IACR ePrint"
                                : importedPaper.source === "arxiv"
                                  ? "arXiv"
                                  : "DOI"}
                            </span>
                            <span className="font-mono text-[var(--text-secondary)]">
                              {importedPaper.id}
                            </span>
                            {importedPaper.year && (
                              <span className="text-[var(--text-tertiary)]">· {importedPaper.year}</span>
                            )}
                            {importedPaper.venue && (
                              <span className="text-[var(--text-tertiary)] truncate">· {importedPaper.venue}</span>
                            )}
                          </div>
                          <div className="text-xs font-medium text-[var(--text-primary)] leading-snug">
                            {importedPaper.title}
                          </div>
                          {importedPaper.authors.length > 0 && (
                            <div className="text-[11px] text-[var(--text-secondary)] truncate">
                              {importedPaper.authors.slice(0, 4).join(", ")}
                              {importedPaper.authors.length > 4 ? ` 等 ${importedPaper.authors.length} 位作者` : ""}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          data-paper-import-clear="1"
                          aria-label="清除导入的论文信息"
                          title="清除导入的论文信息"
                          onClick={() => {
                            setImportedPaper(null);
                            setPaperImportError("");
                          }}
                          disabled={submitting}
                          className="p-1 rounded text-[var(--text-tertiary)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {importedPaper.pdfAvailable && !pdfFile && (
                        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            data-paper-auto-pdf="1"
                            checked={autoDownloadPdf}
                            onChange={(e) => setAutoDownloadPdf(e.target.checked)}
                            disabled={submitting}
                            className="accent-[var(--accent)]"
                          />
                          <span>创建时自动下载并关联 PDF</span>
                        </label>
                      )}
                      {!importedPaper.pdfAvailable && !pdfFile && (
                        <div className="text-[11px] text-[var(--text-tertiary)]">
                          该来源未提供直接 PDF 链接，可在下方手动选择本地 PDF 或稍后上传。
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="border-t border-t-border/35 pt-2.5 space-y-2">
                  <input
                    ref={pdfInputRef}
                    type="file"
                    accept="application/pdf,.pdf"
                    data-pdf-input="1"
                    className="hidden"
                    disabled={submitting}
                    onChange={(event) => {
                      selectPdf(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => pdfInputRef.current?.click()}
                      disabled={submitting}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/50 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-t-accent/50 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <FileUp className="w-3.5 h-3.5 text-[var(--accent)]" />
                      {pdfFile ? "更换本地 PDF" : "选择本地 PDF"}
                    </button>
                    <span className="text-[11px] text-[var(--text-tertiary)]">
                      可选，选择本地文件时将优先使用本地 PDF；也可以稍后在阅读器中上传。
                    </span>
                  </div>
                  {pdfFile && (
                    <div data-pdf-selected="1" className="flex items-center gap-2 min-w-0 text-[11px]">
                      <FileText className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />
                      <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]" title={pdfFile.name}>{pdfFile.name}</span>
                      <span className="shrink-0 text-[var(--text-tertiary)]">
                        {pdfFile.size >= 1024 * 1024 ? `${(pdfFile.size / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.ceil(pdfFile.size / 1024))} KB`}
                      </span>
                      <button
                        type="button"
                        data-pdf-remove="1"
                        aria-label="移除所选 PDF"
                        title="移除所选 PDF"
                        onClick={() => setPdfFile(null)}
                        disabled={submitting}
                        className="w-10 h-10 inline-flex items-center justify-center rounded text-[var(--text-tertiary)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  {pdfError && (
                    <div role="alert" data-pdf-error="1" className="flex items-center gap-1.5 text-[11px] text-[var(--danger)]">
                      <AlertCircle className="w-3.5 h-3.5" />
                      {pdfError}
                    </div>
                  )}
                </div>
              </div>
            )}
          </fieldset>

          {/* 4. 可选自定义模板；Slides 使用无歧义的内置初始页 */}
          {docType === "slides" ? (
            <div data-slides-template-hint="1" className="rounded-lg bg-t-panel/50 border border-t-border/40 px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              将创建带有一页标题的空白演示文稿，并自动写入 Slides 类型、自动主题和 16:9 页面比例；无需 PDF。
            </div>
          ) : (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
                初始模板（可选）
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-inline-new-tpl="1"
                  onClick={() => setInlineCreateOpen((v) => !v)}
                  className={`px-2 py-0.5 rounded-md text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer border ${
                    inlineCreateOpen
                      ? "bg-t-accent/15 text-[var(--accent)] border-t-accent/40 font-medium"
                      : "text-[var(--text-secondary)] border-transparent hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Plus className="w-3 h-3" />
                  <span>新建模板</span>
                </button>
                <button
                  type="button"
                  data-manage-templates="1"
                  onClick={onOpenTemplateManager}
                  className="px-2 py-0.5 rounded-md text-[11px] inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  <span>管理模板</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-blank-template="1"
                aria-pressed={!selectedTemplate}
                disabled={submitting}
                onClick={() => setTemplateId("")}
                className={`min-h-10 px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer border ${
                  !selectedTemplate
                    ? "bg-[var(--bg-surface)] text-[var(--accent)] border-t-accent/45 font-medium"
                    : "bg-t-panel/70 text-[var(--text-secondary)] border-transparent hover:bg-[var(--bg-hover)]"
                }`}
              >
                空白（默认）
              </button>
              {templates.length === 0 && (
                <span className="text-[11px] text-[var(--text-tertiary)]">
                  暂无自定义模板，将创建空白文档。
                </span>
              )}
              {templates.map((t) => {
                const active = selectedTemplate?.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    data-template-option={t.id}
                    data-active={active ? "1" : "0"}
                    aria-pressed={active}
                    disabled={submitting}
                    onClick={() => {
                      setTemplateId(active ? "" : t.id);
                    }}
                    className={`px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer border flex items-center gap-2 ${
                      active
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] border-t-accent/45 font-medium"
                        : "bg-t-panel/70 text-[var(--text-secondary)] border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span>{t.label}</span>
                    {!t.builtin && (
                      <span className="px-1 py-0.5 leading-none rounded bg-t-accent/12 text-[var(--accent)] text-[9.5px] font-medium">
                        自定义
                      </span>
                    )}

                    {t.desc && (
                      <span className="text-[10px] text-[var(--text-tertiary)] hidden sm:inline">
                        {t.desc}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {inlineCreateOpen ? (
              <TemplateEditorForm
                heading="新建自定义模板"
                submitText="创建并选用"
                onSubmit={async (values) => {
                  const created = await onCreateTemplate(values);
                  if (created) {
                    setTemplateId(created.id);
                    setInlineCreateOpen(false);
                  }
                }}
                onCancel={() => setInlineCreateOpen(false)}
              />
            ) : selectedTemplate ? (
              <div
                data-template-preview="1"
                className="rounded-lg bg-t-panel/60 border border-t-border/45 px-3 py-2.5 space-y-1"
              >
                <div className="flex items-center justify-between text-[10.5px] text-[var(--text-tertiary)]">
                  <span>模板内容预览</span>
                  {selectedTemplate.md.includes("{{") && (
                    <span>占位符已按当前标题与日期实时替换</span>
                  )}
                </div>
                <pre className="m-0 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                  {previewMd || "（空模板）"}
                </pre>
              </div>
            ) : (
              <div data-blank-document-hint="1" className="text-[11px] text-[var(--text-tertiary)]">
                未选择模板，正文将从空白开始。
              </div>
            )}
          </div>
          )}
        </div>

        {createError && (
          <div role="alert" data-create-error="1" className="rounded-lg border border-t-danger/45 bg-t-danger/10 px-3 py-2.5 flex items-start gap-2 text-xs text-[var(--danger)]">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{createError}</span>
          </div>
        )}

        {/* 底部操作行：回车即可提交 */}
        <div className="pt-3 flex flex-wrap items-center gap-3">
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
