import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Code2,
  ExternalLink,
  List as ListIcon,
  Pencil,
  Plus,
  Presentation,
  X,
} from "lucide-react";
import {
  addFrontmatterField,
  extractDocumentDate,
  extractLatexPreamble,
  parseFrontmatter,
  parseFrontmatterDate,
  patchDocumentMetadata,
  patchFrontmatterDate,
  patchFrontmatterLatex,
  patchFrontmatterList,
  patchFrontmatterPaper,
  patchFrontmatterScalar,
  readDocumentMetadata,
  removeFrontmatterField,
  type FrontmatterPaperPatch,
  type GenericFrontmatterField,
} from "@shared/frontmatter-format";
import { parseLatexPreamble } from "@shared/latex-preamble";
import { iacrEprintHref, normalizeIacrEprintId } from "@shared/paper-format";
import {
  patchSlideDeckMeta,
  SLIDE_ASPECT_RATIOS,
  SLIDE_THEMES,
} from "@shared/slides-format";

interface InlineEditProps {
  value: string;
  onCommit: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  display?: ReactNode;
  className?: string;
  disabled?: boolean;
  inputMode?: "numeric";
  onDraftChange?: (value: string) => string | null;
}

function InlineEdit({
  value,
  onCommit,
  ariaLabel,
  placeholder,
  display,
  className = "",
  disabled = false,
  inputMode,
  onDraftChange,
}: InlineEditProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const editingRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) setDraft(value);
  }, [value]);

  const start = () => {
    if (disabled) return;
    setDraft(value);
    editingRef.current = true;
    setEditing(true);
  };

  const finish = (commit: boolean) => {
    if (!editingRef.current) return;
    editingRef.current = false;
    setEditing(false);
    if (commit) onCommit(draft.trim());
  };

  if (editing) {
    return (
      <input
        autoFocus
        className={`fm-inline-input ${className}`}
        value={draft}
        aria-label={ariaLabel}
        placeholder={placeholder}
        inputMode={inputMode}
        onChange={(event) => {
          const next = onDraftChange ? onDraftChange(event.target.value) : event.target.value;
          if (next !== null) setDraft(next);
        }}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            finish(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            finish(false);
          }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      className={`fm-inline-value ${className}`}
      onClick={start}
      disabled={disabled}
      aria-label={`${ariaLabel}${disabled ? "" : "，点击编辑"}`}
      title={disabled ? undefined : `编辑${ariaLabel}`}
    >
      <span>{display ?? (value || placeholder || "未设置")}</span>
      {!disabled && <Pencil aria-hidden="true" />}
    </button>
  );
}

interface ChipEditorProps {
  items: string[];
  onChange: (items: string[]) => void;
  addLabel: string;
  disabled: boolean;
}

function ChipEditor({ items, onChange, addLabel, disabled }: ChipEditorProps) {
  const [draft, setDraft] = useState("");

  const addItems = (values: string[]) => {
    const next = [...items];
    for (const value of values) {
      const item = value.trim();
      if (item && !next.includes(item)) next.push(item);
    }
    if (next.length !== items.length) onChange(next);
  };

  const commitDraft = () => {
    if (!draft.trim()) return;
    addItems([draft]);
    setDraft("");
  };

  return (
    <div className="fm-chip-list">
      {items.map((item) => (
        <span className="fm-chip" key={item}>
          <span>{item}</span>
          {!disabled && (
            <button
              type="button"
              aria-label={`删除 ${item}`}
              onClick={() => onChange(items.filter((candidate) => candidate !== item))}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </span>
      ))}
      {!disabled && (
        <input
          className="fm-chip-input"
          value={draft}
          placeholder={addLabel}
          aria-label={addLabel}
          onChange={(event) => {
            const value = event.target.value;
            if (/[,，]/.test(value)) {
              const parts = value.split(/[,，]/);
              addItems(parts.slice(0, -1));
              setDraft(parts[parts.length - 1]);
            } else {
              setDraft(value);
            }
          }}
          onBlur={commitDraft}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitDraft();
            } else if (event.key === "Escape") {
              event.preventDefault();
              setDraft("");
            }
          }}
        />
      )}
    </div>
  );
}

interface ExternalIdProps {
  kind: "eprintId" | "doi" | "arxivId";
  value: string;
  disabled: boolean;
  onCommit: (value: string) => void;
}

function ExternalIdField({ kind, value, disabled, onCommit }: ExternalIdProps) {
  const label = kind === "eprintId" ? "IACR" : kind === "doi" ? "DOI" : "arXiv";
  const ariaLabel = kind === "eprintId" ? "IACR ePrint" : label;
  const placeholder = kind === "eprintId" ? "2025/1234" : kind === "doi" ? "10.…" : "2601.…";
  const href = !value
    ? ""
    : kind === "eprintId"
      ? iacrEprintHref(value)
      : kind === "doi"
        ? `https://doi.org/${value}`
        : `https://arxiv.org/abs/${encodeURIComponent(value)}`;
  const handleCommit = (next: string) => {
    onCommit(kind === "eprintId" ? normalizeIacrEprintId(next) : next);
  };
  return (
    <span className={`fm-external-id ${value ? "has-value" : ""}`}>
      <InlineEdit
        value={value}
        onCommit={handleCommit}
        ariaLabel={ariaLabel}
        placeholder={placeholder}
        display={value ? `${label} ${value}` : `+ ${label}`}
        disabled={disabled}
      />
      {href && (
        <a href={href} target="_blank" rel="noreferrer" aria-label={`打开 ${ariaLabel}`} title={href}>
          <ExternalLink aria-hidden="true" />
        </a>
      )}
    </span>
  );
}

interface AddPropertyProps {
  fields: GenericFrontmatterField[];
  disabled: boolean;
  onAdd: (key: string, value: string) => boolean;
}

function AddProperty({ fields, disabled, onAdd }: AddPropertyProps) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");

  if (disabled) return null;

  const submit = () => {
    const normalizedKey = key.trim();
    if (!normalizedKey || /[:\r\n]/.test(normalizedKey) || normalizedKey === "title" || normalizedKey === "tags" || normalizedKey === "latex" || fields.some((field) => field.key === normalizedKey)) {
      setError(normalizedKey === "title" || normalizedKey === "tags" || normalizedKey === "latex" ? "请使用上方公共字段" : "属性名称为空、重复或包含无效字符");
      return;
    }
    if (onAdd(normalizedKey, value.trim())) {
      setKey("");
      setValue("");
      setError("");
      setOpen(false);
    } else {
      setError("无法添加该属性");
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      setError("");
    }
  };

  if (!open) {
    return (
      <button type="button" className="fm-add-property" onClick={() => setOpen(true)}>
        <Plus aria-hidden="true" />添加属性
      </button>
    );
  }

  return (
    <div className="fm-add-property-form">
      <input autoFocus value={key} placeholder="属性名称" aria-label="新属性名称" onChange={(event) => setKey(event.target.value)} onKeyDown={onKeyDown} />
      <input value={value} placeholder="属性值" aria-label="新属性值" onChange={(event) => setValue(event.target.value)} onKeyDown={onKeyDown} />
      <button type="button" onClick={submit}>添加</button>
      <button type="button" aria-label="取消添加属性" onClick={() => { setOpen(false); setError(""); }}><X aria-hidden="true" /></button>
      {error && <span className="fm-field-error" role="alert">{error}</span>}
    </div>
  );
}

interface GenericFieldsProps {
  fields: GenericFrontmatterField[];
  raw: string;
  disabled: boolean;
  compact?: boolean;
  onRawChange: (raw: string) => void;
}

function GenericFields({ fields, raw, disabled, compact = false, onRawChange }: GenericFieldsProps) {
  return (
    <div className={`fm-generic-fields ${compact ? "is-compact" : ""}`}>
      {fields.map((field) => (
        <div className={`fm-property-row is-${field.kind}`} key={`${field.key}-${field.line}`}>
          <span className="fm-property-key">{field.key}</span>
          <div className="fm-property-value">
            {field.kind === "scalar" && (
              <InlineEdit
                value={field.value}
                onCommit={(value) => onRawChange(patchFrontmatterScalar(raw, field.key, value))}
                ariaLabel={field.key}
                disabled={disabled}
              />
            )}
            {field.kind === "list" && (
              <ChipEditor
                items={field.items}
                onChange={(items) => onRawChange(patchFrontmatterList(raw, field.key, items))}
                addLabel={field.key === "tags" ? "+ 标签" : `+ ${field.key}`}
                disabled={disabled}
              />
            )}
            {field.kind === "readonly" && (
              <code className="fm-readonly-value" title="复杂结构请在源码模式编辑">
                {field.value.split(/\r?\n/)[0] || "复杂结构"} · 源码模式编辑
              </code>
            )}
          </div>
          {!disabled && field.kind !== "readonly" && (
            <button
              type="button"
              className="fm-remove-property"
              aria-label={`删除属性 ${field.key}`}
              title={`删除属性 ${field.key}`}
              onClick={() => onRawChange(removeFrontmatterField(raw, field.key))}
            >
              <X aria-hidden="true" />
            </button>
          )}
        </div>
      ))}
      {!compact && (
        <AddProperty
          fields={fields}
          disabled={disabled}
          onAdd={(key, value) => {
            const next = addFrontmatterField(raw, key, value);
            if (next === raw) return false;
            onRawChange(next);
            return true;
          }}
        />
      )}
    </div>
  );
}

const PUBLIC_FIELD_KEYS = new Set(["title", "date", "tags", "latex"]);

function LatexPreambleField({
  raw,
  disabled,
  onRawChange,
}: {
  raw: string;
  disabled: boolean;
  onRawChange: (raw: string) => void;
}) {
  const saved = useMemo(() => extractLatexPreamble(raw), [raw]);
  const [open, setOpen] = useState(Boolean(saved));
  const [draft, setDraft] = useState(saved);

  useEffect(() => {
    setDraft(saved);
    if (saved) setOpen(true);
  }, [saved]);

  const parsedPreamble = useMemo(() => parseLatexPreamble(draft), [draft]);

  const commit = useCallback(
    (nextValue: string) => {
      if (disabled) return;
      const nextRaw = patchFrontmatterLatex(raw, nextValue);
      if (nextRaw !== raw) onRawChange(nextRaw);
      if (!nextValue.trim()) setOpen(false);
    },
    [disabled, onRawChange, raw],
  );

  if (disabled && !saved) return null;

  const statusParts: string[] = [];
  if (parsedPreamble.macroCount > 0) statusParts.push(`已加载 ${parsedPreamble.macroCount} 个自定义宏`);
  if (parsedPreamble.enabledPackages.length > 0) {
    statusParts.push(`兼容包：${parsedPreamble.enabledPackages.join(", ")}`);
  }

  return (
    <div className="fm-property-row fm-latex-row" data-public-field="latex">
      <span className="fm-property-key">LaTeX</span>
      <div className="fm-property-value fm-latex-value">
        {!open ? (
          <button
            type="button"
            className="fm-latex-add"
            data-latex-preamble-add="1"
            onClick={() => setOpen(true)}
          >
            <Plus aria-hidden="true" />
            添加 LaTeX 导言区（\newcommand / \usepackage）
          </button>
        ) : (
          <div className="fm-latex-editor">
            <textarea
              className="fm-latex-textarea"
              data-latex-preamble="1"
              aria-label="LaTeX 导言区"
              rows={Math.max(3, Math.min(10, draft.split("\n").length + 1))}
              value={draft}
              disabled={disabled}
              spellCheck={false}
              placeholder={"\\usepackage{bm}\n\\DeclareMathOperator{\\negl}{negl}\n\\newcommand{\\Rq}{\\mathcal{R}_q}"}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => commit(draft)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  commit(draft);
                }
              }}
            />
            <div className="fm-latex-meta">
              <span className="fm-latex-status">
                {statusParts.length > 0
                  ? statusParts.join(" · ")
                  : "失焦或 Ctrl/⌘+Enter 保存生效（支持 \\newcommand / \\DeclareMathOperator / 常见数学包）"}
              </span>
              {!disabled && (draft.trim() || saved) && (
                <button
                  type="button"
                  className="fm-latex-clear"
                  onClick={() => {
                    setDraft("");
                    commit("");
                  }}
                >
                  清空
                </button>
              )}
            </div>
            {parsedPreamble.unsupportedPackages.length > 0 && (
              <div className="fm-latex-warning" role="status" data-latex-unsupported="1">
                <AlertTriangle aria-hidden="true" />
                <span>
                  KaTeX 不支持宏包：{parsedPreamble.unsupportedPackages.join(", ")}（仅支持自定义宏与常见数学包）
                </span>
              </div>
            )}
            {parsedPreamble.warnings.length > 0 && (
              <div className="fm-latex-warning" role="status">
                <AlertTriangle aria-hidden="true" />
                <span>{parsedPreamble.warnings[0]}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface CommonMetadataProps {
  fields: GenericFrontmatterField[];
  raw: string;
  disabled: boolean;
  onRawChange: (raw: string) => void;
}

function CommonMetadata({ fields, raw, disabled, onRawChange }: CommonMetadataProps) {
  const titleFields = fields.filter((field) => field.key === "title");
  const dateFields = fields.filter((field) => field.key === "date");
  const tagFields = fields.filter((field) => field.key === "tags");
  const titleField = titleFields[0];
  const dateField = dateFields[0];
  const tagsField = tagFields[0];
  const titleSupported = titleFields.length <= 1 && (!titleField || (titleField.kind === "scalar" && !titleField.hasNonString));
  const dateSupported = dateFields.length <= 1 && (!dateField || (dateField.kind === "scalar" && !dateField.hasNonString));
  const tagsSupported = tagFields.length <= 1 && (!tagsField || (tagsField.kind === "list" && !tagsField.hasNonString));
  const title = titleSupported && titleField?.kind === "scalar" ? titleField.value : "";
  const rawDate = dateSupported && dateField?.kind === "scalar" ? dateField.value.trim() : "";
  const parsedDate = rawDate ? parseFrontmatterDate(rawDate) : null;
  const dateInvalid = Boolean(rawDate && !parsedDate);
  const tags = tagsSupported && tagsField?.kind === "list" ? tagsField.items : [];

  return (
    <div className="fm-public-fields" data-public-metadata="1">
      <div className="fm-property-row" data-public-field="title">
        <span className="fm-property-key">文档标题</span>
        <div className="fm-property-value">
          {titleSupported ? (
            <InlineEdit
              value={title}
              onCommit={(value) => onRawChange(patchDocumentMetadata(raw, { title: value }))}
              ariaLabel="文档标题"
              placeholder="未命名文档"
              disabled={disabled}
            />
          ) : (
            <span className="fm-field-error" role="alert">title 结构不受支持，请在源码模式修复</span>
          )}
        </div>
      </div>
      <div className="fm-property-row" data-public-field="date">
        <span className="fm-property-key">发布日期</span>
        <div className="fm-property-value fm-date-value">
          {dateSupported ? (
            <>
              <input
                type="date"
                className="fm-date-input"
                data-frontmatter-date="1"
                aria-label="发布日期"
                value={parsedDate?.date ?? ""}
                disabled={disabled}
                onChange={(event) => onRawChange(patchFrontmatterDate(raw, event.target.value))}
              />
              {!disabled && rawDate && (
                <button
                  type="button"
                  className="fm-latex-clear"
                  data-frontmatter-date-clear="1"
                  onClick={() => onRawChange(patchFrontmatterDate(raw, ""))}
                >
                  清空
                </button>
              )}
              {dateInvalid ? (
                <span className="fm-field-error" role="alert">
                  格式无效（{rawDate}），发布时将回退为更新时间
                </span>
              ) : !rawDate && !disabled ? (
                <span className="fm-date-hint">留空则使用更新时间</span>
              ) : null}
            </>
          ) : (
            <span className="fm-field-error" role="alert">date 结构不受支持，请在源码模式修复</span>
          )}
        </div>
      </div>
      <div className="fm-property-row" data-public-field="tags">
        <span className="fm-property-key">标签</span>
        <div className="fm-property-value">
          {tagsSupported ? (
            <ChipEditor
              items={tags}
              onChange={(items) => onRawChange(patchDocumentMetadata(raw, { tags: items }))}
              addLabel="+ 标签"
              disabled={disabled}
            />
          ) : (
            <span className="fm-field-error" role="alert">tags 结构不受支持，请在源码模式修复</span>
          )}
        </div>
      </div>
      <LatexPreambleField raw={raw} disabled={disabled} onRawChange={onRawChange} />
    </div>
  );
}

export const YAML_DASHBOARD_COLLAPSED_STORAGE_KEY = "tydora-yaml-dashboard-collapsed";

type DashboardKind = "normal" | "paper" | "slides";

function readCollapsedMap(): Partial<Record<DashboardKind, boolean>> {
  try {
    const raw = window.localStorage.getItem(YAML_DASHBOARD_COLLAPSED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Partial<Record<DashboardKind, boolean>> = {};
    for (const key of ["normal", "paper", "slides"] as const) {
      if (typeof (parsed as Record<string, unknown>)[key] === "boolean") {
        out[key] = (parsed as Record<string, unknown>)[key] as boolean;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function readYamlDashboardCollapsed(kind: DashboardKind): boolean {
  const stored = readCollapsedMap()[kind];
  return typeof stored === "boolean" ? stored : kind === "normal";
}

export function writeYamlDashboardCollapsed(kind: DashboardKind, collapsed: boolean): void {
  try {
    const next = { ...readCollapsedMap(), [kind]: collapsed };
    window.localStorage.setItem(YAML_DASHBOARD_COLLAPSED_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式或存储受限时静默忽略 */
  }
}

function CollapseButton({ collapsed, onClick }: { collapsed: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="fm-collapse-button"
      aria-expanded={!collapsed}
      aria-label={collapsed ? "展开文档属性" : "收起文档属性"}
      title={collapsed ? "展开" : "收起"}
      onClick={onClick}
    >
      {collapsed ? <ChevronDown aria-hidden="true" /> : <ChevronUp aria-hidden="true" />}
    </button>
  );
}

export default function YamlDashboardView({ node, editor, extension, updateAttributes }: ReactNodeViewProps) {
  const raw = String(node.attrs.raw || "");
  const parsed = useMemo(() => parseFrontmatter(raw), [raw]);
  const dashboardKind: DashboardKind | null = parsed.kind === "invalid" ? null : parsed.kind;
  const [collapsed, setCollapsed] = useState(() =>
    dashboardKind ? readYamlDashboardCollapsed(dashboardKind) : false,
  );
  const [editable, setEditable] = useState(editor.isEditable);

  useEffect(() => {
    if (dashboardKind) {
      setCollapsed(readYamlDashboardCollapsed(dashboardKind));
    }
  }, [dashboardKind]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      if (dashboardKind) writeYamlDashboardCollapsed(dashboardKind, next);
      return next;
    });
  }, [dashboardKind]);

  useEffect(() => {
    const syncEditable = () => setEditable(editor.isEditable);
    editor.on("transaction", syncEditable);
    editor.on("update", syncEditable);
    syncEditable();
    return () => {
      editor.off("transaction", syncEditable);
      editor.off("update", syncEditable);
    };
  }, [editor]);

  const onRawChange = useCallback((nextRaw: string) => {
    if (editor.isEditable && nextRaw !== raw) updateAttributes({ raw: nextRaw });
  }, [editor, raw, updateAttributes]);

  const patchPaper = useCallback((patch: FrontmatterPaperPatch) => {
    onRawChange(patchFrontmatterPaper(raw, patch));
  }, [onRawChange, raw]);

  if (parsed.kind === "invalid") {
    return (
      <NodeViewWrapper as="div" className="fm-dashboard-wrapper is-invalid" data-type="frontmatter" data-frontmatter="1" contentEditable={false}>
        <div className="fm-invalid-heading">
          <AlertTriangle aria-hidden="true" />
          <div>
            <strong>YAML 语法解析失败{parsed.line ? `（第 ${parsed.line} 行）` : ""}</strong>
            <span>{parsed.reason}，已保护原文未做修改</span>
          </div>
          <button type="button" onClick={() => extension.options.onSwitchToSource?.()}>
            <Code2 aria-hidden="true" />切至源码修复
          </button>
        </div>
        <pre className="fm-invalid-source"><code>{raw}</code></pre>
      </NodeViewWrapper>
    );
  }

  if (parsed.kind === "slides") {
    const themeField = parsed.fields.find((field) => field.key === "theme");
    const aspectRatioField = parsed.fields.find((field) => field.key === "aspectRatio");
    const themeValue = !themeField ? "auto" : themeField.kind === "scalar" ? themeField.value : "";
    const aspectRatioValue = !aspectRatioField ? "16:9" : aspectRatioField.kind === "scalar" ? aspectRatioField.value : "";
    const themeValid = (SLIDE_THEMES as readonly string[]).includes(themeValue);
    const aspectRatioValid = (SLIDE_ASPECT_RATIOS as readonly string[]).includes(aspectRatioValue);
    const invalidField = !themeValid ? themeField : !aspectRatioValid ? aspectRatioField : undefined;
    const unknownFields = parsed.fields.filter((field) => !["type", "theme", "aspectRatio"].includes(field.key) && !PUBLIC_FIELD_KEYS.has(field.key));
    const themeLabels = { auto: "自动", light: "浅色", dark: "深色" } as const;
    return (
      <NodeViewWrapper as="div" className="fm-dashboard-wrapper is-slides" data-type="frontmatter" data-frontmatter="1" data-dashboard-kind="slides" contentEditable={false}>
        <div className="fm-dashboard-heading">
          <Presentation aria-hidden="true" />
          <span className="fm-heading-title">Slides 演示</span>
          <span className="fm-heading-summary">{themeValid ? themeLabels[themeValue as keyof typeof themeLabels] : "主题无效"} · {aspectRatioValid ? aspectRatioValue : "比例无效"}</span>
          <CollapseButton collapsed={collapsed} onClick={toggleCollapsed} />
        </div>
        <div className="fm-dashboard-body" hidden={collapsed}>
          <CommonMetadata fields={parsed.fields} raw={raw} disabled={!editable} onRawChange={onRawChange} />
          <div className="fm-slides-meta-grid">
            <div className="fm-slides-meta-item">
              <span>文档类型</span>
              <strong>Slides</strong>
            </div>
            <label className="fm-slides-meta-item">
              <span>主题</span>
              <select
                aria-label="Slides 主题"
                data-slide-theme="1"
                value={themeValid ? themeValue : "__invalid__"}
                disabled={!editable}
                onChange={(event) => onRawChange(patchSlideDeckMeta(raw, { theme: event.target.value as (typeof SLIDE_THEMES)[number] }))}
              >
                {!themeValid && <option value="__invalid__" disabled>无效值，请重新选择</option>}
                <option value="auto">自动（跟随网站）</option>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
            </label>
            <label className="fm-slides-meta-item">
              <span>页面比例</span>
              <select
                aria-label="Slides 页面比例"
                data-slide-aspect-ratio="1"
                value={aspectRatioValid ? aspectRatioValue : "__invalid__"}
                disabled={!editable}
                onChange={(event) => onRawChange(patchSlideDeckMeta(raw, { aspectRatio: event.target.value as (typeof SLIDE_ASPECT_RATIOS)[number] }))}
              >
                {!aspectRatioValid && <option value="__invalid__" disabled>无效值，请重新选择</option>}
                <option value="16:9">16:9</option>
              </select>
            </label>
          </div>
          {invalidField && (
            <div className="fm-slides-meta-error" role="alert" data-slide-meta-error="1">
              <AlertTriangle aria-hidden="true" />
              <span>
                {invalidField.key} 的当前值或结构不受支持{invalidField.kind === "scalar" ? `：${invalidField.value}` : "，请在源码模式修复"}。
              </span>
              {invalidField.kind !== "scalar" && (
                <button type="button" onClick={() => extension.options.onSwitchToSource?.()}>
                  <Code2 aria-hidden="true" />切至源码修复
                </button>
              )}
            </div>
          )}
          {unknownFields.length > 0 && (
            <GenericFields fields={unknownFields} raw={raw} disabled compact onRawChange={onRawChange} />
          )}
        </div>
      </NodeViewWrapper>
    );
  }

  if (parsed.kind === "paper") {
    const { paper } = parsed;
    const metadata = readDocumentMetadata(raw);
    const customFields = parsed.fields.filter((field) => field.key !== "paper" && !PUBLIC_FIELD_KEYS.has(field.key));
    const pageCount = paper.pageCount;
    const hasPages = pageCount !== null && pageCount > 0;
    const currentPage = paper.readingProgress.pageIndex + 1;
    const progress = hasPages ? Math.max(0, Math.min(100, currentPage / pageCount * 100)) : 0;
    const progressText = hasPages ? `第 ${currentPage} / ${pageCount} 页 · ${Math.round(progress)}%` : "尚未加载 PDF";
    return (
      <NodeViewWrapper as="div" className="fm-dashboard-wrapper is-paper" data-type="frontmatter" data-frontmatter="1" data-dashboard-kind="paper" contentEditable={false}>
        <div className="fm-dashboard-heading">
          <BookOpen aria-hidden="true" />
          <span className="fm-heading-title">{metadata.title || "未命名笔记"}</span>
          <span className="fm-heading-summary">{hasPages ? `${currentPage}/${pageCount} 页` : "未关联 PDF"}</span>
          <CollapseButton collapsed={collapsed} onClick={toggleCollapsed} />
        </div>
        <div className="fm-dashboard-body" hidden={collapsed}>
          <CommonMetadata fields={parsed.fields} raw={raw} disabled={!editable} onRawChange={onRawChange} />
          <div className="fm-paper-title-row">
            <span>原论文标题</span>
            <InlineEdit
              value={paper.title}
              onCommit={(title) => patchPaper({ title })}
              ariaLabel="原论文标题"
              placeholder="未命名论文"
              disabled={!editable}
              className="fm-paper-title-input"
            />
          </div>
          <div className="fm-paper-meta-grid">
            <div className="fm-paper-meta-item">
              <span>年份</span>
              <InlineEdit
                value={paper.year?.toString() || ""}
                onCommit={(value) => patchPaper({ year: value ? Number(value) : null })}
                ariaLabel="年份"
                placeholder="未设置"
                disabled={!editable}
                inputMode="numeric"
                onDraftChange={(value) => /^\d{0,4}$/.test(value) ? value : null}
              />
            </div>
            <div className="fm-paper-meta-item">
              <span>会议 / 期刊</span>
              <InlineEdit
                value={paper.venue}
                onCommit={(venue) => patchPaper({ venue })}
                ariaLabel="会议或期刊"
                placeholder="未设置"
                disabled={!editable}
              />
            </div>
            <div className="fm-paper-external-ids">
              <ExternalIdField kind="eprintId" value={paper.eprintId} disabled={!editable} onCommit={(eprintId) => patchPaper({ eprintId })} />
              <ExternalIdField kind="doi" value={paper.doi} disabled={!editable} onCommit={(doi) => patchPaper({ doi })} />
              <ExternalIdField kind="arxivId" value={paper.arxivId} disabled={!editable} onCommit={(arxivId) => patchPaper({ arxivId })} />
            </div>
          </div>
          <div className="fm-paper-authors">
            <span>作者</span>
            <ChipEditor
              items={paper.authors}
              onChange={(authors) => patchPaper({ authors })}
              addLabel="+ 作者"
              disabled={!editable}
            />
          </div>
          <div className="fm-reading-progress" aria-label={progressText}>
            <div className="fm-progress-copy">
              <span>阅读进度</span>
              <span>{progressText}</span>
            </div>
            {hasPages ? (
              <div className="fm-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
                <span style={{ width: `${progress}%` }} />
              </div>
            ) : (
              <div className="fm-progress-placeholder" />
            )}
          </div>
          {customFields.length > 0 && (
            <GenericFields fields={customFields} raw={raw} disabled={!editable} compact onRawChange={onRawChange} />
          )}
        </div>
      </NodeViewWrapper>
    );
  }

  const metadata = readDocumentMetadata(raw);
  const dateInfo = extractDocumentDate(raw);
  const customFields = parsed.fields.filter((field) => !PUBLIC_FIELD_KEYS.has(field.key));
  const summary = [
    metadata.title,
    dateInfo?.date,
    ...metadata.tags.slice(0, 3),
  ].filter(Boolean).join(" · ") || `${customFields.length + 2} 项属性`;
  return (
    <NodeViewWrapper as="div" className="fm-dashboard-wrapper is-normal" data-type="frontmatter" data-frontmatter="1" data-dashboard-kind="normal" contentEditable={false}>
      <div className="fm-dashboard-heading">
        <ListIcon aria-hidden="true" />
        <span className="fm-heading-title">文档属性</span>
        <span className="fm-heading-summary">{summary}</span>
        <CollapseButton collapsed={collapsed} onClick={() => setCollapsed((value) => !value)} />
      </div>
      <div className="fm-dashboard-body" hidden={collapsed}>
        <CommonMetadata fields={parsed.fields} raw={raw} disabled={!editable} onRawChange={onRawChange} />
        <GenericFields fields={customFields} raw={raw} disabled={!editable} onRawChange={onRawChange} />
      </div>
    </NodeViewWrapper>
  );
}
