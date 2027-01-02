import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  Code2,
  ExternalLink,
  List as ListIcon,
  Loader2,
  Pencil,
  Plus,
  Presentation,
  Sigma,
  Upload,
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
import LatexPreambleDialog from "./LatexPreambleDialog";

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
  return typeof stored === "boolean" ? stored : false;
}

export function writeYamlDashboardCollapsed(kind: DashboardKind, collapsed: boolean): void {
  try {
    const next = { ...readCollapsedMap(), [kind]: collapsed };
    window.localStorage.setItem(YAML_DASHBOARD_COLLAPSED_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式或存储受限时静默忽略 */
  }
}

interface InlineEditProps {
  value: string;
  onCommit: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  display?: ReactNode;
  className?: string;
  disabled?: boolean;
  multiline?: boolean;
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
  multiline = false,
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
    if (multiline) {
      return (
        <textarea
          autoFocus
          rows={Math.max(2, Math.min(4, Math.ceil(draft.length / 24)))}
          className={`fm-inline-input fm-inline-textarea ${className}`}
          value={draft}
          aria-label={ariaLabel}
          placeholder={placeholder}
          onChange={(event) => {
            const cleaned = event.target.value.replace(/[\r\n]+/g, " ");
            const next = onDraftChange ? onDraftChange(cleaned) : cleaned;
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
      className={`fm-inline-value ${multiline ? "is-multiline" : ""} ${!value ? "is-placeholder" : ""} ${className}`}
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
    if (
      !normalizedKey ||
      /[:\r\n]/.test(normalizedKey) ||
      normalizedKey === "title" ||
      normalizedKey === "date" ||
      normalizedKey === "tags" ||
      normalizedKey === "latex" ||
      fields.some((field) => field.key === normalizedKey)
    ) {
      setError(
        normalizedKey === "title" || normalizedKey === "date" || normalizedKey === "tags" || normalizedKey === "latex"
          ? "请使用上方公共字段"
          : "属性名称为空、重复或包含无效字符",
      );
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
        <Plus aria-hidden="true" />添加自定义属性
      </button>
    );
  }

  return (
    <div className="fm-add-property-form">
      <input
        autoFocus
        value={key}
        placeholder="属性名称"
        aria-label="新属性名称"
        onChange={(event) => setKey(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <input
        value={value}
        placeholder="属性值"
        aria-label="新属性值"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="fm-add-property-actions">
        <button type="button" className="fm-add-confirm" onClick={submit}>添加</button>
        <button
          type="button"
          className="fm-add-cancel"
          aria-label="取消添加属性"
          onClick={() => {
            setOpen(false);
            setError("");
          }}
        >
          取消
        </button>
      </div>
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
  if (fields.length === 0 && (compact || disabled)) return null;
  return (
    <div className={`fm-generic-fields ${compact ? "is-compact" : ""}`}>
      {fields.map((field) => (
        <div className={`fm-field-block fm-property-row is-${field.kind}`} key={`${field.key}-${field.line}`}>
          <div className="fm-field-header">
            <span className="fm-property-key">{field.key}</span>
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
  const parsedPreamble = useMemo(() => parseLatexPreamble(saved), [saved]);
  const [dialogOpen, setDialogOpen] = useState(false);

  const handleSave = useCallback(
    (nextValue: string) => {
      if (disabled) return;
      const nextRaw = patchFrontmatterLatex(raw, nextValue);
      if (nextRaw !== raw) onRawChange(nextRaw);
    },
    [disabled, onRawChange, raw],
  );

  if (disabled && !saved) return null;

  const summaryParts: string[] = [];
  if (parsedPreamble.macroCount > 0) summaryParts.push(`${parsedPreamble.macroCount} 个宏`);
  if (parsedPreamble.enabledPackages.length > 0) {
    summaryParts.push(`${parsedPreamble.enabledPackages.length} 个兼容包`);
  }
  const hasWarning = parsedPreamble.unsupportedPackages.length > 0 || parsedPreamble.warnings.length > 0;

  return (
    <div className="fm-field-block fm-latex-row" data-public-field="latex">
      <div className="fm-field-header">
        <span className="fm-property-key">LaTeX 导言区</span>
        {saved && !disabled && (
          <button
            type="button"
            className="fm-latex-clear"
            onClick={() => handleSave("")}
          >
            清空
          </button>
        )}
      </div>
      <button
        type="button"
        className={`fm-latex-trigger ${saved ? "has-value" : ""}`}
        data-latex-preamble-add="1"
        onClick={() => setDialogOpen(true)}
      >
        <Sigma size={13} aria-hidden="true" />
        <span className="fm-latex-trigger-text">
          {saved
            ? summaryParts.length > 0
              ? summaryParts.join(" · ")
              : "已配置导言区"
            : "编辑 LaTeX 导言区…"}
        </span>
        {hasWarning && <AlertTriangle size={12} className="fm-latex-trigger-warn" aria-label="存在导言区警告" />}
        <Pencil size={11} className="fm-latex-trigger-edit" aria-hidden="true" />
      </button>
      <LatexPreambleDialog
        open={dialogOpen}
        value={saved}
        disabled={disabled}
        onSave={handleSave}
        onClose={() => setDialogOpen(false)}
      />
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
      <div className="fm-field-block" data-public-field="title">
        <span className="fm-property-key">文档标题</span>
        <div className="fm-property-value">
          {titleSupported ? (
            <InlineEdit
              value={title}
              onCommit={(value) => onRawChange(patchDocumentMetadata(raw, { title: value }))}
              ariaLabel="文档标题"
              placeholder="未命名文档"
              disabled={disabled}
              multiline
            />
          ) : (
            <span className="fm-field-error" role="alert">title 结构不受支持，请在源码模式修复</span>
          )}
        </div>
      </div>

      <div className="fm-field-block" data-public-field="date">
        <div className="fm-field-header">
          <span className="fm-property-key">发布日期</span>
          {dateSupported && !disabled && rawDate && (
            <button
              type="button"
              className="fm-latex-clear"
              data-frontmatter-date-clear="1"
              onClick={() => onRawChange(patchFrontmatterDate(raw, ""))}
            >
              清空
            </button>
          )}
        </div>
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

      <div className="fm-field-block" data-public-field="tags">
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

export interface FrontmatterInspectorProps {
  raw: string;
  disabled: boolean;
  onChangeRaw: (nextRaw: string) => void;
  onSwitchToSource?: () => void;
  hasPaperPdf?: boolean;
  paperPdfBusy?: boolean;
  onPickPaperPdf?: () => void;
}

export default function FrontmatterInspector({
  raw,
  disabled,
  onChangeRaw,
  onSwitchToSource,
  hasPaperPdf = false,
  paperPdfBusy = false,
  onPickPaperPdf,
}: FrontmatterInspectorProps) {
  const parsed = useMemo(() => parseFrontmatter(raw), [raw]);
  const dashboardKind: DashboardKind | null = parsed.kind === "invalid" ? null : parsed.kind;
  const [collapsed, setCollapsed] = useState(() =>
    dashboardKind ? readYamlDashboardCollapsed(dashboardKind) : false,
  );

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

  const patchPaper = useCallback(
    (patch: FrontmatterPaperPatch) => {
      onChangeRaw(patchFrontmatterPaper(raw, patch));
    },
    [onChangeRaw, raw],
  );

  if (parsed.kind === "invalid") {
    return (
      <section className="fm-inspector-card is-invalid" data-type="frontmatter" data-frontmatter="1">
        <div className="fm-invalid-heading">
          <AlertTriangle aria-hidden="true" />
          <div className="fm-invalid-copy">
            <strong>YAML 语法解析失败{parsed.line ? `（第 ${parsed.line} 行）` : ""}</strong>
            <span>{parsed.reason}，已保护原文未做修改</span>
          </div>
        </div>
        {onSwitchToSource && (
          <button type="button" className="fm-invalid-action" onClick={onSwitchToSource}>
            <Code2 aria-hidden="true" />切至源码修复
          </button>
        )}
        <pre className="fm-invalid-source"><code>{raw}</code></pre>
      </section>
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
    const unknownFields = parsed.fields.filter(
      (field) => !["type", "theme", "aspectRatio"].includes(field.key) && !PUBLIC_FIELD_KEYS.has(field.key),
    );
    const themeLabels = { auto: "自动", light: "浅色", dark: "深色" } as const;

    return (
      <section className="fm-inspector-card is-slides" data-type="frontmatter" data-frontmatter="1" data-dashboard-kind="slides">
        <div className="page-card-heading fm-inspector-heading">
          <button type="button" aria-expanded={!collapsed} onClick={toggleCollapsed}>
            <Presentation size={15} aria-hidden="true" />
            <span>Slides 演示</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          <span className="fm-heading-summary">
            {themeValid ? themeLabels[themeValue as keyof typeof themeLabels] : "主题无效"} · {aspectRatioValid ? aspectRatioValue : "比例无效"}
          </span>
        </div>
        <div className="fm-inspector-body" hidden={collapsed}>
          <CommonMetadata fields={parsed.fields} raw={raw} disabled={disabled} onRawChange={onChangeRaw} />
          <div className="fm-slides-meta-grid">
            <label className="fm-slides-meta-item">
              <span>主题</span>
              <select
                aria-label="Slides 主题"
                data-slide-theme="1"
                value={themeValid ? themeValue : "__invalid__"}
                disabled={disabled}
                onChange={(event) =>
                  onChangeRaw(patchSlideDeckMeta(raw, { theme: event.target.value as (typeof SLIDE_THEMES)[number] }))
                }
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
                disabled={disabled}
                onChange={(event) =>
                  onChangeRaw(
                    patchSlideDeckMeta(raw, { aspectRatio: event.target.value as (typeof SLIDE_ASPECT_RATIOS)[number] }),
                  )
                }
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
                {invalidField.key} 的当前值或结构不受支持
                {invalidField.kind === "scalar" ? `：${invalidField.value}` : "，请在源码模式修复"}。
              </span>
              {invalidField.kind !== "scalar" && onSwitchToSource && (
                <button type="button" onClick={onSwitchToSource}>
                  <Code2 aria-hidden="true" />切至源码修复
                </button>
              )}
            </div>
          )}
          {unknownFields.length > 0 && (
            <GenericFields fields={unknownFields} raw={raw} disabled compact onRawChange={onChangeRaw} />
          )}
        </div>
      </section>
    );
  }

  if (parsed.kind === "paper") {
    const { paper } = parsed;
    const customFields = parsed.fields.filter((field) => field.key !== "paper" && !PUBLIC_FIELD_KEYS.has(field.key));
    const pageCount = paper.pageCount;
    const hasPages = pageCount !== null && pageCount > 0;
    const currentPage = paper.readingProgress.pageIndex + 1;
    const progress = hasPages ? Math.max(0, Math.min(100, (currentPage / pageCount) * 100)) : 0;
    const progressText = hasPages ? `第 ${currentPage} / ${pageCount} 页 · ${Math.round(progress)}%` : "尚未加载 PDF";

    return (
      <section className="fm-inspector-card is-paper" data-type="frontmatter" data-frontmatter="1" data-dashboard-kind="paper">
        <div className="page-card-heading fm-inspector-heading">
          <button type="button" aria-expanded={!collapsed} onClick={toggleCollapsed}>
            <BookOpen size={15} aria-hidden="true" />
            <span>论文属性</span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          <span className="fm-heading-summary">{hasPages ? `${currentPage}/${pageCount} 页` : "未关联 PDF"}</span>
        </div>
        <div className="fm-inspector-body" hidden={collapsed}>
          <CommonMetadata fields={parsed.fields} raw={raw} disabled={disabled} onRawChange={onChangeRaw} />

          <div className="fm-section-divider" />

          <div className="fm-field-block">
            <span className="fm-property-key">原论文标题</span>
            <div className="fm-property-value">
              <InlineEdit
                value={paper.title}
                onCommit={(title) => patchPaper({ title })}
                ariaLabel="原论文标题"
                placeholder="未命名论文"
                disabled={disabled}
                multiline
                className="fm-paper-title-input"
              />
            </div>
          </div>

          <div className="fm-paper-meta-grid">
            <div className="fm-field-block">
              <span className="fm-property-key">年份</span>
              <InlineEdit
                value={paper.year?.toString() || ""}
                onCommit={(value) => patchPaper({ year: value ? Number(value) : null })}
                ariaLabel="年份"
                placeholder="未设置"
                disabled={disabled}
                inputMode="numeric"
                onDraftChange={(value) => (/^\d{0,4}$/.test(value) ? value : null)}
              />
            </div>
            <div className="fm-field-block">
              <span className="fm-property-key">会议 / 期刊</span>
              <InlineEdit
                value={paper.venue}
                onCommit={(venue) => patchPaper({ venue })}
                ariaLabel="会议或期刊"
                placeholder="未设置"
                disabled={disabled}
              />
            </div>
          </div>

          <div className="fm-field-block">
            <span className="fm-property-key">外部编号</span>
            <div className="fm-paper-external-ids">
              <ExternalIdField kind="eprintId" value={paper.eprintId} disabled={disabled} onCommit={(eprintId) => patchPaper({ eprintId })} />
              <ExternalIdField kind="doi" value={paper.doi} disabled={disabled} onCommit={(doi) => patchPaper({ doi })} />
              <ExternalIdField kind="arxivId" value={paper.arxivId} disabled={disabled} onCommit={(arxivId) => patchPaper({ arxivId })} />
            </div>
          </div>

          <div className="fm-field-block">
            <span className="fm-property-key">作者</span>
            <ChipEditor
              items={paper.authors}
              onChange={(authors) => patchPaper({ authors })}
              addLabel="+ 作者"
              disabled={disabled}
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

          {onPickPaperPdf && (
            <div className="fm-paper-pdf-action" data-paper-pdf-section="1">
              <button
                type="button"
                data-replace-paper-pdf="1"
                disabled={disabled || paperPdfBusy}
                onClick={onPickPaperPdf}
                title={disabled ? "只读文档不可替换 PDF" : "上传新的 PDF 替换当前论文"}
                className="fm-paper-pdf-btn"
              >
                {paperPdfBusy
                  ? <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  : <Upload size={14} aria-hidden="true" />}
                <span>{paperPdfBusy ? "正在上传 PDF…" : hasPaperPdf ? "替换论文 PDF" : "上传论文 PDF"}</span>
              </button>
            </div>
          )}

          {customFields.length > 0 && (
            <GenericFields fields={customFields} raw={raw} disabled={disabled} compact onRawChange={onChangeRaw} />
          )}
        </div>
      </section>
    );
  }

  const metadata = readDocumentMetadata(raw);
  const dateInfo = extractDocumentDate(raw);
  const customFields = parsed.fields.filter((field) => !PUBLIC_FIELD_KEYS.has(field.key));
  const summary =
    [dateInfo?.date, ...metadata.tags.slice(0, 2)].filter(Boolean).join(" · ") ||
    (metadata.title ? "已配置" : `${customFields.length} 项`);

  return (
    <section className="fm-inspector-card is-normal" data-type="frontmatter" data-frontmatter="1" data-dashboard-kind="normal">
      <div className="page-card-heading fm-inspector-heading">
        <button type="button" aria-expanded={!collapsed} onClick={toggleCollapsed}>
          <ListIcon size={15} aria-hidden="true" />
          <span>文档属性</span>
          <ChevronDown size={13} aria-hidden="true" />
        </button>
        {collapsed && <span className="fm-heading-summary">{summary}</span>}
      </div>
      <div className="fm-inspector-body" hidden={collapsed}>
        <CommonMetadata fields={parsed.fields} raw={raw} disabled={disabled} onRawChange={onChangeRaw} />
        <GenericFields fields={customFields} raw={raw} disabled={disabled} onRawChange={onChangeRaw} />
      </div>
    </section>
  );
}
