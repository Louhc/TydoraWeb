import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  ImageUp,
  LayoutPanelLeft,
  Loader2,
  Palette,
  Pipette,
  Plus,
  Upload,
} from "lucide-react";
import {
  isSlideGradientBackground,
  isValidSlideBackground,
  parseSlidePageFrontmatter,
  SLIDE_CLASS_NAMES,
  SLIDE_LAYOUTS,
  type SlideClassName,
  type SlideLayout,
  type SlidePageMetaPatch,
} from "@shared/slides-format";
import { API_BASE, notesApi, resolveAssetUrl } from "../../api/notesApi";

export const SLIDE_LAYOUT_LABELS: Record<SlideLayout, string> = {
  default: "默认",
  center: "居中",
  cover: "封面",
  section: "章节",
};

type BgMode = "none" | "color" | "gradient" | "image";

const SOLID_PRESETS = [
  { label: "深海蓝", value: "#172554" },
  { label: "午夜灰", value: "#0f172a" },
  { label: "深墨绿", value: "#064e3b" },
  { label: "暗酒红", value: "#4c1d24" },
  { label: "石墨黑", value: "#18181b" },
  { label: "暖纸白", value: "#faf8f5" },
  { label: "浅云灰", value: "#f1f5f9" },
  { label: "纯白", value: "#ffffff" },
];

const GRADIENT_PRESETS = [
  { label: "晨雾紫蓝", value: "linear-gradient(135deg, #5d647d 0%, #c6b6c0 48%, #8ea4d2 100%)" },
  { label: "深海极光", value: "linear-gradient(135deg, #0f172a 0%, #1e3a8a 52%, #0f766e 100%)" },
  { label: "暮光暖金", value: "linear-gradient(135deg, #27272a 0%, #78350f 55%, #b45309 100%)" },
  { label: "星夜靛紫", value: "linear-gradient(135deg, #111827 0%, #312e81 55%, #581c87 100%)" },
  { label: "森林青黛", value: "linear-gradient(135deg, #052e16 0%, #065f46 55%, #0f766e 100%)" },
  { label: "柔雾浅蓝", value: "linear-gradient(135deg, #f8fafc 0%, #e0f2fe 55%, #ede9fe 100%)" },
  { label: "暖沙晨曦", value: "linear-gradient(135deg, #fffbeb 0%, #fef3c7 50%, #fde68a 100%)" },
  { label: "石板柔灰", value: "linear-gradient(135deg, #1f2937 0%, #374151 50%, #111827 100%)" },
];

const DEFAULT_GRADIENT_PREVIEW = GRADIENT_PRESETS[0].value;
const BACKGROUND_ERROR = "背景必须是受支持的颜色、渐变或图片 URL";

interface BackgroundFieldProps {
  imageKey: string;
  value: string;
  disabled: boolean;
  ariaLabel: string;
  onCommit: (value: string | null) => void;
}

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
  const hue = (((Number.parseFloat(parts[0]) % 360) + 360) % 360) / 360;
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
  if (!value || !isValidSlideBackground(value) || isSlideGradientBackground(value) || /^(?:\/assets\/|https?:\/\/)/i.test(value)) {
    return null;
  }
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

function detectMode(value: string): BgMode {
  const trimmed = value.trim();
  if (!trimmed) return "none";
  if (/^(?:\/assets\/|https?:\/\/)/i.test(trimmed)) return "image";
  if (isSlideGradientBackground(trimmed)) return "gradient";
  return "color";
}

function readPreviousImage(key: string) {
  try {
    const image = localStorage.getItem(key);
    if (image && detectMode(image) === "image" && isValidSlideBackground(image)) return image;
  } catch {
    // 禁用本地存储时仍可在当前面板内切换。
  }
  return "";
}

function BackgroundField({ imageKey, value, disabled, ariaLabel, onCommit }: BackgroundFieldProps) {
  const [draft, setDraft] = useState(value);
  const [mode, setMode] = useState<BgMode>(() => detectMode(value));
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [previousImage, setPreviousImage] = useState(() => readPreviousImage(imageKey));
  const uploadRef = useRef<AbortController | null>(null);
  useEffect(() => () => uploadRef.current?.abort(), []);
  const editingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!editingRef.current) {
      setDraft(value);
      setMode(detectMode(value));
      setError("");
    }
  }, [value]);

  const currentImage = detectMode(value) === "image" ? value : "";
  const valid = !draft || isValidSlideBackground(draft);
  const actualKind = !draft ? "default" : !valid ? "invalid" : detectMode(draft);
  const pickerValue = useMemo(() => colorInputValue(draft) || "#172554", [draft]);
  const shownError = error || (!valid ? BACKGROUND_ERROR : "");

  const rememberImage = (image: string) => {
    if (image === previousImage) return;
    setPreviousImage(image);
    try {
      if (image) localStorage.setItem(imageKey, image);
      else localStorage.removeItem(imageKey);
    } catch {
      // 存储不可用时保留内存中的选择。
    }
  };

  const commitValue = (next: string | null) => {
    editingRef.current = false;
    const clean = (next || "").trim();
    if (clean && !isValidSlideBackground(clean)) {
      setError(BACKGROUND_ERROR);
      return;
    }
    if (detectMode(clean) === "image") rememberImage(clean);
    // 选择无背景传入 null，只有主动清空图片输入框才移除记忆。
    if (mode === "image" && next !== null && !clean) rememberImage("");
    setDraft(clean);
    setError("");
    onCommit(clean || null);
  };

  const handleSelectMode = (nextMode: BgMode) => {
    if (disabled) return;
    if (nextMode !== "image") {
      uploadRef.current?.abort();
      if (detectMode(value) === "image" && isValidSlideBackground(value)) {
        rememberImage(value);
      }
    }
    setMode(nextMode);
    setError("");
    if (nextMode === "none") {
      commitValue(null);
      return;
    }
    if (nextMode === "image") {
      if (!currentImage && previousImage) commitValue(previousImage);
      else setDraft(currentImage);
    } else if (detectMode(value) === nextMode) {
      setDraft(value);
    } else if (nextMode === "color" && detectMode(draft) !== "color") {
      commitValue(SOLID_PRESETS[0].value);
    } else if (nextMode === "gradient" && detectMode(draft) !== "gradient") {
      commitValue(GRADIENT_PRESETS[0].value);
    }
  };

  const handleUploadFile = async (file: File | undefined) => {
    if (!file || disabled) return;
    const request = new AbortController();
    uploadRef.current = request;
    setUploading(true);
    setError("");
    try {
      const res = await notesApi.uploadAsset(file, request.signal);
      if (request.signal.aborted) return;
      if (res?.url) {
        setMode("image");
        commitValue(res.url);
      } else {
        setError("图片上传失败，请重试");
      }
    } catch (err) {
      if (request.signal.aborted) return;
      setError(err instanceof Error && err.message ? err.message : "图片上传失败，请重试");
    } finally {
      uploadRef.current = null;
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const colorThumbStyle = actualKind === "color" ? { backgroundColor: draft } : undefined;
  const gradientThumbStyle = {
    backgroundImage: actualKind === "gradient" ? draft : DEFAULT_GRADIENT_PREVIEW,
  };
  const imagePreview = actualKind === "image" ? draft : previousImage;
  const imageThumbStyle = imagePreview
    ? { backgroundImage: `url("${resolveAssetUrl(imagePreview)}")` }
    : undefined;

  return (
    <div className="fm-slides-meta-item fm-slide-page-background">
      <span>背景</span>

      {/* 4 格视觉背景类型卡片 */}
      <div
        className="slide-bg-grid"
        role="radiogroup"
        aria-label={`${ariaLabel}类型`}
        data-slide-page-background-preview={actualKind}
      >
        <button
          type="button"
          role="radio"
          aria-checked={mode === "none"}
          aria-label={`${ariaLabel}设为无背景`}
          data-slide-page-background-reset="1"
          className={`slide-bg-card${mode === "none" ? " is-active" : ""}`}
          disabled={disabled}
          onClick={() => handleSelectMode("none")}
        >
          <span className="slide-bg-thumb slide-bg-thumb-none">
            {mode === "none" && (
              <span className="slide-bg-check" aria-hidden="true">
                <Check size={12} strokeWidth={3} />
              </span>
            )}
          </span>
          <span className="slide-bg-label">无背景</span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={mode === "color"}
          className={`slide-bg-card${mode === "color" ? " is-active" : ""}`}
          disabled={disabled}
          onClick={() => handleSelectMode("color")}
        >
          <span className="slide-bg-thumb slide-bg-thumb-color" style={colorThumbStyle}>
            {actualKind !== "color" && (
              <>
                <span className="slide-bg-plus" aria-hidden="true"><Plus size={10} /></span>
                <span className="slide-bg-wheel" aria-hidden="true">
                  <Pipette size={11} />
                </span>
              </>
            )}
            {mode === "color" && actualKind === "color" && (
              <span className="slide-bg-check" aria-hidden="true">
                <Check size={12} strokeWidth={3} />
              </span>
            )}
          </span>
          <span className="slide-bg-label">纯色</span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={mode === "gradient"}
          className={`slide-bg-card${mode === "gradient" ? " is-active" : ""}`}
          disabled={disabled}
          onClick={() => handleSelectMode("gradient")}
        >
          <span className="slide-bg-thumb slide-bg-thumb-gradient" style={gradientThumbStyle}>
            {mode === "gradient" && (
              <span className="slide-bg-check" aria-hidden="true">
                <Check size={12} strokeWidth={3} />
              </span>
            )}
          </span>
          <span className="slide-bg-label">渐变</span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={mode === "image"}
          className={`slide-bg-card${mode === "image" ? " is-active" : ""}`}
          disabled={disabled}
          onClick={() => handleSelectMode("image")}
        >
          <span className={`slide-bg-thumb slide-bg-thumb-image${imagePreview ? " has-photo" : ""}`} style={imageThumbStyle}>
            {!imagePreview && (
              <span className="slide-bg-image-icon" aria-hidden="true">
                <ImageUp size={16} />
              </span>
            )}
            {mode === "image" && actualKind === "image" && (
              <span className="slide-bg-check" aria-hidden="true">
                <Check size={12} strokeWidth={3} />
              </span>
            )}
          </span>
          <span className="slide-bg-label">图片</span>
        </button>
      </div>

      {/* 展开的子配置面板 */}
      {mode === "color" && (
        <div className="slide-bg-panel">
          <div className="slide-bg-swatches">
            {SOLID_PRESETS.map((preset) => (
              <button
                key={preset.value}
                type="button"
                className={`slide-bg-swatch${draft.toLowerCase() === preset.value ? " is-selected" : ""}`}
                style={{ backgroundColor: preset.value }}
                title={`${preset.label} (${preset.value})`}
                aria-label={preset.label}
                disabled={disabled}
                onClick={() => commitValue(preset.value)}
              />
            ))}
          </div>
          <div className="slide-bg-input-row">
            <input
              className="fm-slide-background-color"
              type="color"
              value={pickerValue}
              disabled={disabled}
              aria-label={`${ariaLabel}颜色选择器`}
              title="自定义背景颜色"
              data-slide-page-background-color="1"
              onChange={(event) => commitValue(event.target.value)}
            />
            <input
              className="slide-bg-text-input"
              value={draft}
              disabled={disabled}
              aria-label={ariaLabel}
              aria-invalid={Boolean(shownError)}
              data-slide-page-background="1"
              placeholder="#172554 或 rgb(...)"
              onFocus={() => { editingRef.current = true; }}
              onChange={(event) => {
                setDraft(event.target.value);
                setError("");
              }}
              onBlur={() => commitValue(draft)}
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
          </div>
        </div>
      )}

      {mode === "gradient" && (
        <div className="slide-bg-panel">
          <div className="slide-bg-gradient-list">
            {GRADIENT_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className={`slide-bg-gradient-swatch${draft === preset.value ? " is-selected" : ""}`}
                style={{ backgroundImage: preset.value }}
                title={preset.label}
                aria-label={preset.label}
                disabled={disabled}
                onClick={() => commitValue(preset.value)}
              />
            ))}
          </div>
          <input
            className="slide-bg-text-input"
            value={draft}
            disabled={disabled}
            aria-label={ariaLabel}
            aria-invalid={Boolean(shownError)}
            data-slide-page-background="1"
            placeholder="linear-gradient(135deg, #0f172a, #1e3a8a)"
            onFocus={() => { editingRef.current = true; }}
            onChange={(event) => {
              setDraft(event.target.value);
              setError("");
            }}
            onBlur={() => commitValue(draft)}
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
        </div>
      )}

      {mode === "image" && (
        <div className="slide-bg-panel">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
            hidden
            onChange={(event) => void handleUploadFile(event.target.files?.[0])}
          />
          <button
            type="button"
            className="slide-bg-upload-btn"
            disabled={disabled || uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
            <span>{uploading ? "上传中…" : "上传背景图片"}</span>
          </button>
          <input
            className="slide-bg-text-input"
            value={draft}
            disabled={disabled}
            aria-label={ariaLabel}
            aria-invalid={Boolean(shownError)}
            data-slide-page-background="1"
            placeholder="/assets/... 或 https://..."
            onFocus={() => { editingRef.current = true; }}
            onChange={(event) => {
              setDraft(event.target.value);
              setError("");
            }}
            onBlur={() => {
              if (!editingRef.current) return;
              editingRef.current = false;
              if (draft !== currentImage) commitValue(draft);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                editingRef.current = false;
                setDraft(currentImage);
                setError("");
                event.currentTarget.blur();
              }
            }}
          />
        </div>
      )}

      {shownError && <small className="slide-bg-error" role="alert">{shownError}</small>}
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
    !backgroundValid ? "background 必须是受支持的颜色、渐变或图片 URL" : "",
    !classValid ? `class 仅支持 ${SLIDE_CLASS_NAMES.join("、")}` : "",
  ].filter(Boolean);
  return { structuralError, layoutValue, backgroundValue, classValue, layoutValid, classValid, backgroundValid, valueErrors };
}

interface SlidePageControlsProps {
  documentKey: string;
  raw: string;
  pageIndex: number;
  defaultLayout: SlideLayout;
  disabled: boolean;
  onPatch: (patch: SlidePageMetaPatch) => void;
  onSwitchToSource?: () => void;
}

export default function SlidePageControls({
  documentKey,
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
          <div className="slide-select-wrap">
            <LayoutPanelLeft size={14} className="slide-select-icon" aria-hidden="true" />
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
          </div>
        </label>

        <BackgroundField
          imageKey={`tydora-slide-image:${API_BASE}:${documentKey}:${pageIndex}`}
          value={state.backgroundValue}
          disabled={disabled}
          ariaLabel={`第 ${pageNumber} 页背景`}
          onCommit={(background) => onPatch({ background })}
        />

        <label className="fm-slides-meta-item">
          <span>样式</span>
          <div className="slide-select-wrap">
            <Palette size={14} className="slide-select-icon" aria-hidden="true" />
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
          </div>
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
