import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Code2 } from "lucide-react";
import {
  isValidSlideBackground,
  parseSlidePageFrontmatter,
  SLIDE_CLASS_NAMES,
  SLIDE_LAYOUTS,
  type SlideClassName,
  type SlideLayout,
  type SlidePageMetaPatch,
} from "@shared/slides-format";

export const SLIDE_LAYOUT_LABELS: Record<SlideLayout, string> = {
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

const BACKGROUND_ERROR = "背景必须是受支持的颜色值或图片 URL";
let colorContext: CanvasRenderingContext2D | null | undefined;

function channelHex(value: number): string {
  return Math.round(value).toString(16).padStart(2, "0");
}

function opaqueAlpha(value: string | undefined): boolean {
  return value === undefined || value === "1" || value === "1.0" || value === "100%";
}

function rgbColorToHex(value: string): string | null {
  const match = value.match(/^rgba?\(\s*([^)]*)\)$/i);
  if (!match) return null;
  const parts = match[1].split(",").map((part) => part.trim());
  if ((parts.length !== 3 && parts.length !== 4) || !opaqueAlpha(parts[3])) return null;
  const channels = parts.slice(0, 3).map((part) => {
    if (/^\d+(?:\.\d+)?%$/.test(part)) return Number(part.slice(0, -1)) * 2.55;
    return Number(part);
  });
  if (channels.some((channel) => !Number.isFinite(channel) || channel < 0 || channel > 255)) return null;
  return `#${channels.map(channelHex).join("")}`;
}

function hslColorToHex(value: string): string | null {
  const match = value.match(/^hsla?\(\s*([^)]*)\)$/i);
  if (!match) return null;
  const parts = match[1].split(",").map((part) => part.trim());
  if ((parts.length !== 3 && parts.length !== 4) || !opaqueAlpha(parts[3])) return null;
  const hue = ((Number.parseFloat(parts[0]) % 360) + 360) % 360 / 360;
  const saturation = Number.parseFloat(parts[1]) / 100;
  const lightness = Number.parseFloat(parts[2]) / 100;
  if (![hue, saturation, lightness].every(Number.isFinite)) return null;
  if (saturation === 0) {
    const channel = channelHex(lightness * 255);
    return `#${channel}${channel}${channel}`;
  }
  const q = lightness < 0.5
    ? lightness * (1 + saturation)
    : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = (offset: number): string => {
    let t = hue + offset;
    if (t < 0) t++;
    if (t > 1) t--;
    const result = t < 1 / 6
      ? p + (q - p) * 6 * t
      : t < 1 / 2
        ? q
        : t < 2 / 3
          ? p + (q - p) * (2 / 3 - t) * 6
          : p;
    return channelHex(result * 255);
  };
  return `#${channel(1 / 3)}${channel(0)}${channel(-1 / 3)}`;
}

function colorInputValue(value: string): string | null {
  if (!isValidSlideBackground(value)) return null;
  const hex = value.match(/^#([\da-f]+)$/i)?.[1];
  if (hex) {
    if (hex.length === 3) return `#${hex.split("").map((part) => part.repeat(2)).join("")}`.toLowerCase();
    if (hex.length === 6) return `#${hex}`.toLowerCase();
    if (hex.length === 4 && hex[3].toLowerCase() === "f") {
      return `#${hex.slice(0, 3).split("").map((part) => part.repeat(2)).join("")}`.toLowerCase();
    }
    if (hex.length === 8 && hex.slice(6).toLowerCase() === "ff") return `#${hex.slice(0, 6)}`.toLowerCase();
    return null;
  }
  const functional = rgbColorToHex(value) || hslColorToHex(value);
  if (functional) return functional;
  if (typeof document === "undefined") return null;
  if (colorContext === undefined) colorContext = document.createElement("canvas").getContext("2d");
  if (!colorContext) return null;
  colorContext.fillStyle = "#000000";
  colorContext.fillStyle = value;
  const normalized = colorContext.fillStyle;
  return normalized === value ? null : rgbColorToHex(normalized) || (/^#[\da-f]{6}$/i.test(normalized) ? normalized : null);
}

function BackgroundField({ value, disabled, ariaLabel, onCommit }: BackgroundFieldProps) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  const editingRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) {
      setDraft(value);
      setError("");
    }
  }, [value]);

  const valid = !draft || isValidSlideBackground(draft);
  const image = valid && /^(?:\/assets\/|https?:\/\/)/i.test(draft);
  const kind = !draft ? "default" : !valid ? "invalid" : image ? "image" : "color";
  const pickerValue = useMemo(() => kind === "color" ? colorInputValue(draft) : null, [draft, kind]);
  const shownError = error || (!valid ? BACKGROUND_ERROR : "");
  const previewLabel = kind === "image"
    ? `${ariaLabel}图片预览：${draft}`
    : kind === "color"
      ? `${ariaLabel}颜色预览：${draft}`
      : kind === "invalid"
        ? `${ariaLabel}无效，无法预览`
        : `${ariaLabel}默认背景`;

  const commit = () => {
    editingRef.current = false;
    if (draft && !isValidSlideBackground(draft)) {
      setError(BACKGROUND_ERROR);
      return;
    }
    setError("");
    onCommit(draft || null);
  };

  return (
    <div className="fm-slides-meta-item fm-slide-page-background">
      <span>背景</span>
      <div className="fm-slide-background-controls">
        <span
          className="fm-slide-background-preview"
          role="img"
          aria-label={previewLabel}
          data-slide-page-background-preview={kind}
          style={kind === "image" ? { backgroundImage: `url("${draft}")` } : kind === "color" ? { backgroundColor: draft } : undefined}
        />
        <input
          value={draft}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={Boolean(shownError)}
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
        <input
          className="fm-slide-background-color"
          type="color"
          value={pickerValue || "#ffffff"}
          disabled={disabled || !pickerValue}
          aria-label={`${ariaLabel}颜色选择器`}
          title={pickerValue ? "选择背景颜色" : "当前背景不是可转换的不透明颜色"}
          data-slide-page-background-color="1"
          onChange={(event) => {
            const next = event.target.value;
            editingRef.current = false;
            setDraft(next);
            setError("");
            onCommit(next);
          }}
        />
        <button
          type="button"
          className="fm-slide-background-reset"
          disabled={disabled || (!draft && !value)}
          aria-label={`${ariaLabel}恢复默认`}
          data-slide-page-background-reset="1"
          onClick={() => {
            editingRef.current = false;
            setDraft("");
            setError("");
            onCommit(null);
          }}
        >默认</button>
      </div>
      <small className="fm-slide-background-kind">
        {kind === "image" ? "图片背景" : kind === "color" ? pickerValue ? "颜色背景，可使用颜色选择器" : "颜色背景（含透明度）" : kind === "invalid" ? "请修正背景值" : "跟随演示默认背景"}
      </small>
      {shownError && <small role="alert">{shownError}</small>}
    </div>
  );
}

export function readSlidePageMeta(raw: string, defaultLayout: SlideLayout) {
  const parsed = parseSlidePageFrontmatter(raw);
  let structuralError = parsed.kind === "invalid"
    ? `${parsed.reason}${parsed.line ? `（第 ${parsed.line} 行）` : ""}`
    : "";
  if (parsed.kind !== "invalid") {
    const seen = new Set<string>();
    for (const field of parsed.fields) {
      if (!["layout", "background", "class"].includes(field.key)) continue;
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
  if (structuralError) {
    return {
      structuralError,
      layoutValue: defaultLayout,
      backgroundValue: "",
      classValue: "",
      layoutValid: true,
      classValid: true,
      backgroundValid: true,
      valueErrors: [] as string[],
    };
  }
  if (parsed.kind === "invalid") throw new Error("Unreachable slide frontmatter state");
  const layoutField = parsed.fields.find((field) => field.key === "layout");
  const backgroundField = parsed.fields.find((field) => field.key === "background");
  const classField = parsed.fields.find((field) => field.key === "class");
  const layoutValue = !layoutField ? defaultLayout : layoutField.kind === "scalar" ? layoutField.value : "";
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
  return { structuralError, layoutValue, backgroundValue, classValue, layoutValid, classValid, backgroundValid, valueErrors };
}

interface SlidePageControlsProps {
  raw: string;
  pageIndex: number;
  defaultLayout: SlideLayout;
  disabled: boolean;
  onPatch: (patch: SlidePageMetaPatch) => void;
  onSwitchToSource?: () => void;
}

export default function SlidePageControls({
  raw,
  pageIndex,
  defaultLayout,
  disabled,
  onPatch,
  onSwitchToSource,
}: SlidePageControlsProps) {
  const state = useMemo(() => readSlidePageMeta(raw, defaultLayout), [raw, defaultLayout]);
  const pageNumber = pageIndex + 1;

  if (state.structuralError) {
    return (
      <div className="slide-inspector-error" role="alert" data-slide-page-meta-error="1">
        <AlertTriangle aria-hidden="true" />
        <span>{state.structuralError}，已保护原文未做修改。</span>
        {onSwitchToSource && (
          <button type="button" onClick={onSwitchToSource}>
            <Code2 aria-hidden="true" />切至源码修复
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="slide-page-controls" data-slide-inspector-controls={pageNumber}>
      <div className="fm-slides-meta-grid fm-slide-page-grid">
        <label className="fm-slides-meta-item">
          <span>布局</span>
          <select
            aria-label={`第 ${pageNumber} 页布局`}
            data-slide-page-layout="1"
            value={state.layoutValid ? state.layoutValue : "__invalid__"}
            disabled={disabled}
            onChange={(event) => onPatch({ layout: event.target.value as SlideLayout })}
          >
            {!state.layoutValid && <option value="__invalid__" disabled>无效值：{state.layoutValue}</option>}
            {SLIDE_LAYOUTS.map((layout) => <option key={layout} value={layout}>{SLIDE_LAYOUT_LABELS[layout]}</option>)}
          </select>
        </label>
        <BackgroundField
          value={state.backgroundValue}
          disabled={disabled}
          ariaLabel={`第 ${pageNumber} 页背景`}
          onCommit={(background) => onPatch({ background })}
        />
        <label className="fm-slides-meta-item">
          <span>样式</span>
          <select
            aria-label={`第 ${pageNumber} 页样式`}
            data-slide-page-class="1"
            value={state.classValid ? state.classValue || "__default__" : "__invalid__"}
            disabled={disabled}
            onChange={(event) => onPatch({
              className: event.target.value === "__default__" ? null : event.target.value as SlideClassName,
            })}
          >
            {!state.classValid && <option value="__invalid__" disabled>无效值：{state.classValue}</option>}
            <option value="__default__">默认</option>
            <option value="lead">强调</option>
            <option value="compact">紧凑</option>
          </select>
        </label>
      </div>
      {state.valueErrors.length > 0 && (
        <div className="fm-slides-meta-error" role="alert" data-slide-page-meta-error="1">
          <AlertTriangle aria-hidden="true" />
          <span>{state.valueErrors.join("；")}。</span>
        </div>
      )}
    </div>
  );
}
