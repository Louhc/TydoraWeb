import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  FileUp,
  Folder,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  Presentation,
  RotateCcw,
  Sigma,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { validateSlug } from "@shared/tydora-format";
import { createInitialSlideDeck, SLIDE_THEMES, type SlideTheme } from "@shared/slides-format";
import {
  createInitialDocumentBody,
  isValidCustomFrontmatterKey,
  PUBLIC_FRONTMATTER_KEYS,
  type InitialCustomField,
  type InitialDocumentProperties,
} from "@shared/frontmatter-format";
import { normalizeIacrEprintId } from "@shared/paper-format";
import { parseLatexPreamble } from "@shared/latex-preamble";
import { notesApi, type NoteSummary, type ResolvedPaperMetadata } from "../../api/notesApi";
import { renderTemplateContent, type ArticleTemplate } from "../../state/useTemplates";
import ChipEditor from "../frontmatter/ChipEditor";
import LatexPreambleDialog from "../frontmatter/LatexPreambleDialog";
import TemplateEditorForm from "../settings/TemplateEditorForm";

interface NewArticleViewProps {
  notes: NoteSummary[];
  folders?: string[];
  existingTags?: ReadonlyArray<string>;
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

/** 获取本机当前日期（YYYY-MM-DD） */
function getLocalTodayDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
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
  existingTags = [],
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
  const [paperTitle, setPaperTitle] = useState("");
  const [paperAuthors, setPaperAuthors] = useState<string[]>([]);
  const [paperYear, setPaperYear] = useState("");
  const [paperVenue, setPaperVenue] = useState("");
  const [paperEprintId, setPaperEprintId] = useState("");
  const [paperDoi, setPaperDoi] = useState("");
  const [paperArxivId, setPaperArxivId] = useState("");
  const [paperMetaOpen, setPaperMetaOpen] = useState(false);
  const [slideTheme, setSlideTheme] = useState<SlideTheme>("auto");
  const [tags, setTags] = useState<string[]>([]);
  const [docDate, setDocDate] = useState(() => getLocalTodayDate());
  const [latexPreamble, setLatexPreamble] = useState("");
  const [latexDialogOpen, setLatexDialogOpen] = useState(false);
  const [customFields, setCustomFields] = useState<InitialCustomField[]>([]);
  const [customKeyDraft, setCustomKeyDraft] = useState("");
  const [customValueDraft, setCustomValueDraft] = useState("");
  const [customFieldError, setCustomFieldError] = useState("");
  const [morePropsOpen, setMorePropsOpen] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [inlineCreateOpen, setInlineCreateOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState("");

  const titleInputRef = useRef<HTMLInputElement>(null);
  const customDirInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const resetPaperFields = () => {
    setPaperTitle("");
    setPaperAuthors([]);
    setPaperYear("");
    setPaperVenue("");
    setPaperEprintId("");
    setPaperDoi("");
    setPaperArxivId("");
    setPaperMetaOpen(false);
  };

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
    resetPaperFields();
    setSlideTheme("auto");
    setTags([]);
    setDocDate(getLocalTodayDate());
    setLatexPreamble("");
    setLatexDialogOpen(false);
    setCustomFields([]);
    setCustomKeyDraft("");
    setCustomValueDraft("");
    setCustomFieldError("");
    setMorePropsOpen(false);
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
      if (latexDialogOpen) return;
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
  }, [canCancel, customDirOpen, inlineCreateOpen, latexDialogOpen, onCancel]);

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
  const todayDate = getLocalTodayDate();
  const isTodayDate = docDate === todayDate;

  const parsedLatex = useMemo(() => parseLatexPreamble(latexPreamble), [latexPreamble]);
  const latexSummary = useMemo(() => {
    if (!latexPreamble.trim()) return "";
    const parts: string[] = [];
    if (parsedLatex.macroCount > 0) parts.push(`${parsedLatex.macroCount} 个宏`);
    if (parsedLatex.enabledPackages.length > 0) parts.push(`${parsedLatex.enabledPackages.length} 个兼容包`);
    return parts.length > 0 ? parts.join(" · ") : "已配置导言区";
  }, [latexPreamble, parsedLatex]);
  const latexHasWarning =
    parsedLatex.unsupportedPackages.length > 0 || parsedLatex.warnings.length > 0;

  const initialProperties = useMemo<InitialDocumentProperties>(
    () => ({
      date: docDate,
      tags,
      latex: latexPreamble,
      customFields,
    }),
    [docDate, tags, latexPreamble, customFields],
  );

  const paperMetaPayload = useMemo(() => {
    if (docType !== "paper") return undefined;
    const trimmedYear = paperYear.trim();
    const yearNum = /^\d{1,4}$/.test(trimmedYear) ? Number(trimmedYear) : null;
    const eprint = normalizeIacrEprintId(paperEprintId);
    const hasAny =
      Boolean(paperTitle.trim()) ||
      paperAuthors.length > 0 ||
      yearNum !== null ||
      Boolean(paperVenue.trim()) ||
      Boolean(paperDoi.trim()) ||
      Boolean(paperArxivId.trim()) ||
      Boolean(eprint);
    if (!hasAny) return undefined;
    return {
      title: paperTitle.trim(),
      authors: paperAuthors,
      year: yearNum,
      venue: paperVenue.trim(),
      doi: paperDoi.trim(),
      arxivId: paperArxivId.trim(),
      eprintId: eprint,
    };
  }, [docType, paperTitle, paperAuthors, paperYear, paperVenue, paperDoi, paperArxivId, paperEprintId]);

  const initialMd = useMemo(
    () => docType === "slides"
      ? createInitialSlideDeck(documentTitle, {
        theme: slideTheme,
        aspectRatio: "16:9",
        ...initialProperties,
      })
      : createInitialDocumentBody({
        docType,
        title: documentTitle,
        templateMd: previewMd,
        paperMeta: paperMetaPayload,
        properties: initialProperties,
      }),
    [docType, documentTitle, slideTheme, initialProperties, previewMd, paperMetaPayload],
  );

  const handleAddCustomField = () => {
    const key = customKeyDraft.trim();
    if (PUBLIC_FRONTMATTER_KEYS.has(key)) {
      setCustomFieldError("请使用上方公共字段");
      return;
    }
    if (docType === "slides" && (key === "type" || key === "theme" || key === "aspectRatio")) {
      setCustomFieldError("请使用上方 Slides 专属配置");
      return;
    }
    if (
      !isValidCustomFrontmatterKey(key, { isSlides: docType === "slides" }) ||
      customFields.some((item) => item.key === key)
    ) {
      setCustomFieldError("属性名称为空、重复或包含无效字符");
      return;
    }
    setCustomFields((prev) => [...prev, { key, value: customValueDraft.trim() }]);
    setCustomKeyDraft("");
    setCustomValueDraft("");
    setCustomFieldError("");
  };

  const handleResolvePaper = async () => {
    const q = paperQuery.trim();
    if (!q || resolvingPaper || submitting) return;
    setResolvingPaper(true);
    setPaperImportError("");
    try {
      const paper = await notesApi.resolvePaperMetadata(q);
      setImportedPaper(paper);
      setAutoDownloadPdf(paper.pdfAvailable);
      setPaperTitle(paper.title || "");
      setPaperAuthors(paper.authors || []);
      setPaperYear(paper.year != null ? String(paper.year) : "");
      setPaperVenue(paper.venue || "");
      setPaperEprintId(paper.eprintId || "");
      setPaperDoi(paper.doi || "");
      setPaperArxivId(paper.arxivId || "");
      setPaperMetaOpen(true);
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
          {/* 1. 保存路径：目录面包屑与文章文件名一体化路径栏 */}
          <div className="space-y-2" data-save-path-section="1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="tydora-new-slug"
                className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider"
              >
                保存路径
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
              className={`flex flex-wrap items-center gap-x-1 gap-y-1.5 min-h-10 px-2 py-1.5 rounded-lg bg-[var(--bg-secondary)] border transition-colors min-w-0 ${
                validation.kind === "invalid" || validation.kind === "duplicate"
                  ? "border-t-danger/70"
                  : "border-t-border/45 focus-within:border-[var(--accent)]"
              }`}
            >
              {/* 目录面包屑 + 子目录切换 + 内联新建目录 */}
              <div
                data-slug-dir={dir || undefined}
                className="flex flex-wrap items-center gap-1 max-w-full min-w-0"
              >
                <div className="flex items-center gap-0.5 max-w-full overflow-x-auto whitespace-nowrap scrollbar-thin">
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
                        <ChevronRight className="w-3 h-3 text-[var(--text-tertiary)]" />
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
                  className="h-7 max-w-[7.5rem] shrink-0 rounded-md bg-[var(--bg-surface)] border border-t-border/45 px-1.5 text-[11px] text-[var(--text-secondary)] outline-none hover:text-[var(--text-primary)] focus:border-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <option value="">{childDirs.length ? "子目录…" : "无子目录"}</option>
                  {childDirs.map((child) => (
                    <option key={child} value={child}>
                      {child.slice(dir ? dir.length + 1 : 0)}
                    </option>
                  ))}
                </select>

                {customDirOpen ? (
                  <div className="inline-flex items-center gap-1 px-1.5 py-0.5 h-7 rounded-md bg-[var(--bg-surface)] border border-t-accent/60 shrink-0">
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
                      className="w-24 sm:w-28 bg-transparent border-0 outline-none text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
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

              <span className="font-mono text-xs text-[var(--text-tertiary)] select-none px-0.5 shrink-0">
                /
              </span>

              {/* 文件名（Slug）输入 + .tydora 后缀 */}
              <div className="flex items-center flex-1 min-w-[160px] h-7 px-1">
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
                  placeholder={dir ? "文章文件名（支持中文）" : "文件名（可含中文或 子目录/名称）"}
                  className="flex-1 min-w-0 bg-transparent border-0 outline-none font-mono text-xs text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)] disabled:opacity-60"
                />
                <span className="font-mono text-[11px] text-[var(--text-tertiary)] shrink-0 pl-1.5 select-none">
                  .tydora
                </span>
              </div>
            </div>

            {customDirError && (
              <div role="alert" data-custom-dir-error="1" className="flex items-center gap-1.5 text-[11px] text-[var(--danger)]">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{customDirError}</span>
              </div>
            )}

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
                          resetPaperFields();
                        }
                        if (item.id === "slides") {
                          setTemplateId("");
                          setCustomFields((prev) =>
                            prev.filter((f) => !["type", "theme", "aspectRatio"].includes(f.key)),
                          );
                        }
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
                            resetPaperFields();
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

                {/* 可选手动填写或微调论文元数据 */}
                <div className="border-t border-t-border/35 pt-2.5 space-y-2.5" data-paper-meta-section="1">
                  <button
                    type="button"
                    data-paper-meta-toggle="1"
                    aria-expanded={paperMetaOpen}
                    onClick={() => setPaperMetaOpen((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 text-left text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {paperMetaOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                      )}
                      <span>论文元数据（标题 / 作者 / 年份 / 会议 / 编号）</span>
                    </span>
                    <span className="text-[10.5px] font-normal text-[var(--text-tertiary)]">
                      {paperMetaPayload ? "已填写" : "可选"}
                    </span>
                  </button>

                  {paperMetaOpen && (
                    <div className="space-y-2.5 pt-1" data-paper-meta-fields="1">
                      <div className="space-y-1">
                        <label htmlFor="tydora-new-paper-title" className="block text-[11px] text-[var(--text-tertiary)]">
                          原论文标题
                        </label>
                        <input
                          id="tydora-new-paper-title"
                          type="text"
                          value={paperTitle}
                          onChange={(e) => setPaperTitle(e.target.value)}
                          disabled={submitting}
                          placeholder="留空则稍后在属性面板填写"
                          className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <label htmlFor="tydora-new-paper-year" className="block text-[11px] text-[var(--text-tertiary)]">
                            年份
                          </label>
                          <input
                            id="tydora-new-paper-year"
                            type="text"
                            inputMode="numeric"
                            value={paperYear}
                            onChange={(e) => {
                              if (/^\d{0,4}$/.test(e.target.value)) setPaperYear(e.target.value);
                            }}
                            disabled={submitting}
                            placeholder="例如 2026"
                            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="tydora-new-paper-venue" className="block text-[11px] text-[var(--text-tertiary)]">
                            会议 / 期刊
                          </label>
                          <input
                            id="tydora-new-paper-venue"
                            type="text"
                            value={paperVenue}
                            onChange={(e) => setPaperVenue(e.target.value)}
                            disabled={submitting}
                            placeholder="例如 CRYPTO / Eurocrypt / IEEE S&P"
                            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <span className="block text-[11px] text-[var(--text-tertiary)]">作者</span>
                        <ChipEditor
                          items={paperAuthors}
                          onChange={setPaperAuthors}
                          addLabel="+ 输入作者后回车或逗号分隔"
                          disabled={submitting}
                          inputTestId="new-paper-authors"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div className="space-y-1">
                          <label htmlFor="tydora-new-paper-eprint" className="block text-[11px] text-[var(--text-tertiary)]">
                            IACR ePrint
                          </label>
                          <input
                            id="tydora-new-paper-eprint"
                            type="text"
                            value={paperEprintId}
                            onChange={(e) => setPaperEprintId(e.target.value)}
                            disabled={submitting}
                            spellCheck={false}
                            placeholder="2025/1234"
                            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="tydora-new-paper-doi" className="block text-[11px] text-[var(--text-tertiary)]">
                            DOI
                          </label>
                          <input
                            id="tydora-new-paper-doi"
                            type="text"
                            value={paperDoi}
                            onChange={(e) => setPaperDoi(e.target.value)}
                            disabled={submitting}
                            spellCheck={false}
                            placeholder="10.1007/..."
                            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                          />
                        </div>
                        <div className="space-y-1">
                          <label htmlFor="tydora-new-paper-arxiv" className="block text-[11px] text-[var(--text-tertiary)]">
                            arXiv
                          </label>
                          <input
                            id="tydora-new-paper-arxiv"
                            type="text"
                            value={paperArxivId}
                            onChange={(e) => setPaperArxivId(e.target.value)}
                            disabled={submitting}
                            spellCheck={false}
                            placeholder="2601.12345"
                            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {docType === "slides" && (
              <div
                data-slides-config="1"
                className="rounded-lg border border-t-border/40 px-3 py-3 grid grid-cols-1 sm:grid-cols-2 gap-3"
              >
                <label className="space-y-1">
                  <span className="block text-[11px] text-[var(--text-tertiary)]">Slides 主题</span>
                  <select
                    aria-label="Slides 主题"
                    data-new-slide-theme="1"
                    value={slideTheme}
                    disabled={submitting}
                    onChange={(e) => {
                      const next = e.target.value;
                      if ((SLIDE_THEMES as readonly string[]).includes(next)) {
                        setSlideTheme(next as SlideTheme);
                      }
                    }}
                    className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                  >
                    <option value="auto">自动（跟随网站）</option>
                    <option value="light">浅色</option>
                    <option value="dark">深色</option>
                  </select>
                </label>
                <div className="space-y-1">
                  <span className="block text-[11px] text-[var(--text-tertiary)]">页面比例</span>
                  <div className="h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs text-[var(--text-secondary)] flex items-center">
                    16:9（标准宽屏）
                  </div>
                </div>
              </div>
            )}
          </fieldset>

          {/* 4. 文档属性（常显标签与发布日期；高级属性按需展开） */}
          <div className="space-y-3" data-new-doc-properties="1">
            <div className="text-[11px] font-medium text-[var(--text-tertiary)] uppercase tracking-wider">
              文档属性
            </div>

            <div className="rounded-lg border border-t-border/45 bg-t-panel/40 px-3.5 py-3.5 space-y-3.5">
              {/* 发布日期：默认今天，按钮随是否为今天在「清空日期」/「设为今天」间切换 */}
              <div className="space-y-1.5" data-new-prop="date">
                <label
                  htmlFor="tydora-new-date"
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  <Calendar className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                  <span>发布日期</span>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="tydora-new-date"
                    type="date"
                    data-new-date-input="1"
                    value={docDate}
                    disabled={submitting}
                    onChange={(e) => setDocDate(e.target.value)}
                    className="h-9 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                  />
                  <button
                    type="button"
                    data-new-date-toggle="1"
                    disabled={submitting}
                    onClick={() => setDocDate(isTodayDate ? "" : todayDate)}
                    className="h-9 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-t-accent/50 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {isTodayDate ? "清空日期" : "设为今天"}
                  </button>
                  {!docDate && (
                    <span className="text-[11px] text-[var(--text-tertiary)]">
                      留空则发布时使用更新时间
                    </span>
                  )}
                </div>
              </div>

              {/* 标签 */}
              <div className="space-y-1.5" data-new-prop="tags">
                <span className="block text-[11px] font-medium text-[var(--text-secondary)]">
                  标签
                </span>
                <ChipEditor
                  items={tags}
                  onChange={setTags}
                  addLabel="+ 输入标签后回车或逗号分隔"
                  disabled={submitting}
                  suggestions={existingTags}
                  inputTestId="new-doc-tags"
                />
              </div>

              {/* 更多属性（LaTeX 导言区 + 自定义属性），默认折叠 */}
              <div className="border-t border-t-border/35 pt-2.5">
                <button
                  type="button"
                  data-more-props-toggle="1"
                  aria-expanded={morePropsOpen}
                  onClick={() => setMorePropsOpen((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-left text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {morePropsOpen ? (
                      <ChevronDown className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-[var(--text-tertiary)]" />
                    )}
                    <span>更多属性（LaTeX 导言区 / 自定义属性）</span>
                  </span>
                  {(latexPreamble.trim() || customFields.length > 0) && (
                    <span className="text-[10.5px] font-normal text-[var(--accent)]">
                      {[
                        latexPreamble.trim() ? "已设导言区" : "",
                        customFields.length > 0 ? `${customFields.length} 项自定义` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </button>

                {morePropsOpen && (
                  <div className="mt-3 space-y-3.5" data-more-props-body="1">
                    {/* LaTeX 导言区 */}
                    <div className="space-y-1.5" data-new-prop="latex">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-[var(--text-tertiary)]">LaTeX 导言区</span>
                        {latexPreamble.trim() && !submitting && (
                          <button
                            type="button"
                            onClick={() => setLatexPreamble("")}
                            className="text-[11px] text-[var(--text-tertiary)] hover:text-[var(--danger)] transition-colors cursor-pointer"
                          >
                            清空
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        data-new-latex-trigger="1"
                        disabled={submitting}
                        onClick={() => setLatexDialogOpen(true)}
                        className={`fm-latex-trigger ${latexPreamble.trim() ? "has-value" : ""}`}
                      >
                        <Sigma size={13} aria-hidden="true" />
                        <span className="fm-latex-trigger-text">
                          {latexSummary || "编辑 LaTeX 导言区…"}
                        </span>
                        {latexHasWarning && (
                          <AlertTriangle size={12} className="fm-latex-trigger-warn" aria-label="存在导言区警告" />
                        )}
                        <Pencil size={11} className="fm-latex-trigger-edit" aria-hidden="true" />
                      </button>
                      <LatexPreambleDialog
                        open={latexDialogOpen}
                        value={latexPreamble}
                        disabled={submitting}
                        onSave={(nextVal) => setLatexPreamble(nextVal)}
                        onClose={() => setLatexDialogOpen(false)}
                      />
                    </div>

                    {/* 自定义属性 */}
                    <div className="space-y-2" data-new-prop="custom">
                      <span className="block text-[11px] text-[var(--text-tertiary)]">自定义属性</span>
                      {customFields.length > 0 && (
                        <div className="space-y-1.5">
                          {customFields.map((field) => (
                            <div
                              key={field.key}
                              data-new-custom-field={field.key}
                              className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/40 text-xs"
                            >
                              <span className="font-mono text-[11px] text-[var(--text-secondary)] shrink-0">
                                {field.key}
                              </span>
                              <span className="text-[var(--text-tertiary)]">:</span>
                              <span className="flex-1 min-w-0 truncate text-[var(--text-primary)]">
                                {field.value || "（空）"}
                              </span>
                              <button
                                type="button"
                                aria-label={`删除自定义属性 ${field.key}`}
                                disabled={submitting}
                                onClick={() =>
                                  setCustomFields((prev) => prev.filter((item) => item.key !== field.key))
                                }
                                className="p-0.5 rounded text-[var(--text-tertiary)] hover:text-[var(--danger)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <input
                          type="text"
                          data-new-custom-key="1"
                          aria-label="自定义属性名称"
                          value={customKeyDraft}
                          onChange={(e) => {
                            setCustomKeyDraft(e.target.value);
                            setCustomFieldError("");
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              e.stopPropagation();
                              handleAddCustomField();
                            }
                          }}
                          disabled={submitting}
                          placeholder="属性名（如 author）"
                          className="sm:w-36 h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs font-mono text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                        />
                        <input
                          type="text"
                          data-new-custom-value="1"
                          aria-label="自定义属性值"
                          value={customValueDraft}
                          onChange={(e) => {
                            setCustomValueDraft(e.target.value);
                            setCustomFieldError("");
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              e.stopPropagation();
                              handleAddCustomField();
                            }
                          }}
                          disabled={submitting}
                          placeholder="属性值"
                          className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-t-border/45 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none focus:border-[var(--accent)] disabled:opacity-60"
                        />
                        <button
                          type="button"
                          data-new-custom-add="1"
                          disabled={submitting || !customKeyDraft.trim()}
                          onClick={handleAddCustomField}
                          className="h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-t-border/50 text-xs text-[var(--text-primary)] hover:border-t-accent/55 hover:text-[var(--accent)] inline-flex items-center justify-center gap-1 transition-colors cursor-pointer shrink-0 disabled:opacity-45 disabled:pointer-events-none"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>添加</span>
                        </button>
                      </div>
                      {customFieldError && (
                        <div role="alert" data-new-custom-error="1" className="flex items-center gap-1.5 text-[11px] text-[var(--danger)]">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>{customFieldError}</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 5. 可选自定义模板；Slides 使用无歧义的内置初始页 */}
          {docType === "slides" ? (
            <div data-slides-template-hint="1" className="rounded-lg bg-t-panel/50 border border-t-border/40 px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              将创建带有一页标题的空白演示文稿，并自动写入上述 Slides 主题与 16:9 页面比例；无需 PDF。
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
