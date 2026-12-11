import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { AlertTriangle, ChevronDown, ChevronUp, Code2, LayoutDashboard } from "lucide-react";
import {
  isValidSlideBackground,
  parseSlidePageFrontmatter,
  patchSlidePageMeta,
  SLIDE_CLASS_NAMES,
  SLIDE_LAYOUTS,
  type SlideClassName,
  type SlideLayout,
} from "@shared/slides-format";

const LAYOUT_LABELS: Record<SlideLayout, string> = {
  default: "默认",
  center: "居中",
  cover: "封面",
  section: "章节",
};

interface BackgroundFieldProps {
  value: string;
  disabled: boolean;
  ariaLabel: string;
  onCommit: (value: string | null) => void;
}

function BackgroundField({ value, disabled, ariaLabel, onCommit }: BackgroundFieldProps) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  const editingRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) setDraft(value);
  }, [value]);

  const commit = () => {
    editingRef.current = false;
    const next = draft.trim();
    if (next && !isValidSlideBackground(next)) {
      setError("背景必须是受支持的颜色值或图片 URL");
      return;
    }
    setError("");
    onCommit(next || null);
  };

  return (
    <label className="fm-slides-meta-item fm-slide-page-background">
      <span>背景</span>
      <input
        value={draft}
        disabled={disabled}
        aria-label={ariaLabel}
        data-slide-page-background="1"
        placeholder="默认（无背景）"
        onFocus={() => { editingRef.current = true; }}
        onChange={(event) => {
          setDraft(event.target.value);
          setError("");
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            editingRef.current = false;
            setDraft(value);
            setError("");
            event.currentTarget.blur();
          }
        }}
      />
      {error && <small role="alert">{error}</small>}
    </label>
  );
}

export default function SlideFrontmatterDashboardView({ node, editor, extension, getPos, updateAttributes }: ReactNodeViewProps) {
  const raw = String(node.attrs.raw || "");
  const parsed = useMemo(() => parseSlidePageFrontmatter(raw), [raw]);
  const [collapsed, setCollapsed] = useState(false);
  const [editable, setEditable] = useState(editor.isEditable);
  const [pageIndex, setPageIndex] = useState(1);

  useEffect(() => {
    const sync = () => {
      setEditable(editor.isEditable);
      try {
        const position = getPos();
        if (typeof position !== "number") return;
        let index = 1;
        editor.state.doc.forEach((child, offset) => {
          if (offset < position && child.type.name === "horizontalRule" && child.attrs.marker === "---") index++;
        });
        setPageIndex(index);
      } catch {
        return;
      }
    };
    editor.on("transaction", sync);
    editor.on("update", sync);
    sync();
    return () => {
      editor.off("transaction", sync);
      editor.off("update", sync);
    };
  }, [editor, getPos]);

  const onRawChange = useCallback((nextRaw: string) => {
    if (editor.isEditable && nextRaw !== raw) updateAttributes({ raw: nextRaw });
  }, [editor, raw, updateAttributes]);

  let structuralError = parsed.kind === "invalid"
    ? `${parsed.reason}${parsed.line ? `（第 ${parsed.line} 行）` : ""}`
    : "";
  if (parsed.kind !== "invalid") {
    const seen = new Set<string>();
    for (const field of parsed.fields) {
      if (!["layout", "background", "class"].includes(field.key)) {
        structuralError = `不支持的单页字段 ${field.key}`;
        break;
      }
      if (seen.has(field.key)) {
        structuralError = `单页字段 ${field.key} 不能重复`;
        break;
      }
      seen.add(field.key);
      if (field.kind !== "scalar") {
        structuralError = `单页字段 ${field.key} 必须是标量`;
        break;
      }
    }
  }

  if (parsed.kind === "invalid" || structuralError) {
    return (
      <NodeViewWrapper as="div" className="fm-dashboard-wrapper is-invalid is-slide-page" data-slide-frontmatter="1" data-dashboard-kind="slide-page" contentEditable={false}>
        <div className="fm-invalid-heading">
          <AlertTriangle aria-hidden="true" />
          <div>
            <strong>第 {pageIndex} 页设置解析失败</strong>
            <span>{structuralError}，已保护原文未做修改</span>
          </div>
          <button type="button" onClick={() => extension.options.onSwitchToSource?.()}>
            <Code2 aria-hidden="true" />切至源码修复
          </button>
        </div>
        <pre className="fm-invalid-source"><code>{raw}</code></pre>
      </NodeViewWrapper>
    );
  }

  const layoutField = parsed.fields.find((field) => field.key === "layout");
  const backgroundField = parsed.fields.find((field) => field.key === "background");
  const classField = parsed.fields.find((field) => field.key === "class");
  const layoutValue = !layoutField ? "default" : layoutField.kind === "scalar" ? layoutField.value : "";
  const backgroundValue = backgroundField?.kind === "scalar" ? backgroundField.value : "";
  const classValue = classField?.kind === "scalar" ? classField.value : "";
  const layoutValid = (SLIDE_LAYOUTS as readonly string[]).includes(layoutValue);
  const classValid = !classField || (SLIDE_CLASS_NAMES as readonly string[]).includes(classValue);
  const backgroundValid = !backgroundField || isValidSlideBackground(backgroundValue);
  const valueErrors = [
    !layoutValid ? `layout 仅支持 ${SLIDE_LAYOUTS.join("、")}` : "",
    !backgroundValid ? "background 必须是受支持的颜色值或图片 URL" : "",
    !classValid ? `class 仅支持 ${SLIDE_CLASS_NAMES.join("、")}` : "",
  ].filter(Boolean);
  const summary = `${layoutValid ? LAYOUT_LABELS[layoutValue as SlideLayout] : "布局无效"}${classValue ? ` · ${classValue}` : ""}`;

  return (
    <NodeViewWrapper as="div" className="fm-dashboard-wrapper is-slide-page" data-slide-frontmatter="1" data-dashboard-kind="slide-page" data-slide-page={pageIndex} contentEditable={false}>
      <div className="fm-dashboard-heading">
        <LayoutDashboard aria-hidden="true" />
        <span className="fm-heading-title">第 {pageIndex} 页设置</span>
        <span className="fm-heading-summary">{summary}</span>
        <button
          type="button"
          className="fm-collapse-button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? `展开第 ${pageIndex} 页设置` : `收起第 ${pageIndex} 页设置`}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? <ChevronDown aria-hidden="true" /> : <ChevronUp aria-hidden="true" />}
        </button>
      </div>
      <div className="fm-dashboard-body" hidden={collapsed}>
        <div className="fm-slides-meta-grid fm-slide-page-grid">
          <label className="fm-slides-meta-item">
            <span>布局</span>
            <select
              aria-label={`第 ${pageIndex} 页布局`}
              data-slide-page-layout="1"
              value={layoutValid ? layoutValue : "__invalid__"}
              disabled={!editable}
              onChange={(event) => onRawChange(patchSlidePageMeta(raw, { layout: event.target.value as SlideLayout }))}
            >
              {!layoutValid && <option value="__invalid__" disabled>无效值：{layoutValue}</option>}
              {SLIDE_LAYOUTS.map((layout) => <option key={layout} value={layout}>{LAYOUT_LABELS[layout]}（{layout}）</option>)}
            </select>
          </label>
          <BackgroundField
            value={backgroundValue}
            disabled={!editable}
            ariaLabel={`第 ${pageIndex} 页背景`}
            onCommit={(background) => onRawChange(patchSlidePageMeta(raw, { background }))}
          />
          <label className="fm-slides-meta-item">
            <span>样式</span>
            <select
              aria-label={`第 ${pageIndex} 页样式`}
              data-slide-page-class="1"
              value={classValid ? classValue || "__default__" : "__invalid__"}
              disabled={!editable}
              onChange={(event) => onRawChange(patchSlidePageMeta(raw, {
                className: event.target.value === "__default__" ? null : event.target.value as SlideClassName,
              }))}
            >
              {!classValid && <option value="__invalid__" disabled>无效值：{classValue}</option>}
              <option value="__default__">默认</option>
              <option value="lead">强调（lead）</option>
              <option value="compact">紧凑（compact）</option>
            </select>
          </label>
        </div>
        {valueErrors.length > 0 && (
          <div className="fm-slides-meta-error" role="alert" data-slide-page-meta-error="1">
            <AlertTriangle aria-hidden="true" />
            <span>{valueErrors.join("；")}。</span>
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}
