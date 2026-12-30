import { useCallback, useEffect, useMemo, useState } from "react";
import { findThemeById, resolveThemeCssVars, type ThemeDefinition } from "@shared/themes";
import { CODE_THEMES, getDefaultCodeTheme, type CodeTheme } from "@/themes/codeThemes";
import type { ThemeId } from "./useTheme";

export type MenuDensity = "compact" | "normal" | "comfortable";
export type CodeBlockToolbarStyle = "minimal" | "classic";
export type DefaultEditorMode = "wysiwym" | "source";

export interface AppSettings {
  // 通用
  autoSave: boolean;
  defaultMode: DefaultEditorMode;
  menuDensity: MenuDensity;
  hideScrollbars: boolean;
  showFileIcons: boolean;
  // 编辑器排版与行为
  editorMaxWidth: number;
  editorFont: string;
  codeFont: string;
  fontSize: number;
  codeFontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  codeLineHeight: number;
  typewriterMode: boolean;
  irLineNumbers: boolean;
  sourceLineNumbers: boolean;
  codeBlockToolbarStyle: CodeBlockToolbarStyle;
  // 外观代码高亮主题（"auto" 表示跟随界面明暗主题）
  codeTheme: string;
}

export interface FontPreset {
  id: string;
  label: string;
  stack: string;
}

export const EDITOR_FONT_PRESETS: ReadonlyArray<FontPreset> = [
  {
    id: "system",
    label: "系统默认",
    stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  },
  {
    id: "sans-cn",
    label: "无衬线（思源/苹方/雅黑）",
    stack: '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif',
  },
  {
    id: "serif-cn",
    label: "衬线体（思源宋体/宋体）",
    stack: '"Source Han Serif SC", "Noto Serif SC", "Songti SC", "STSong", Georgia, serif',
  },
  {
    id: "kai-cn",
    label: "楷体（霞鹜文楷/楷体）",
    stack: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", serif',
  },
  {
    id: "mono",
    label: "等宽字体",
    stack: '"Cascadia Code", "JetBrains Mono", "Fira Code", Consolas, monospace',
  },
];

export const CODE_FONT_PRESETS: ReadonlyArray<FontPreset> = [
  {
    id: "system",
    label: "系统默认等宽",
    stack: '"Cascadia Code", "JetBrains Mono", "Fira Code", "Consolas", monospace',
  },
  {
    id: "jetbrains",
    label: "JetBrains Mono",
    stack: '"JetBrains Mono", "Fira Code", Consolas, monospace',
  },
  {
    id: "fira",
    label: "Fira Code",
    stack: '"Fira Code", "Cascadia Code", Consolas, monospace',
  },
  {
    id: "cascadia",
    label: "Cascadia Code",
    stack: '"Cascadia Code", Consolas, monospace',
  },
  {
    id: "consolas",
    label: "Consolas / Menlo",
    stack: 'Consolas, Menlo, Monaco, "Courier New", monospace',
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  autoSave: true,
  defaultMode: "wysiwym",
  menuDensity: "normal",
  hideScrollbars: false,
  showFileIcons: false,
  editorMaxWidth: 760,
  editorFont: "system",
  codeFont: "system",
  fontSize: 16,
  codeFontSize: 14,
  lineHeight: 1.6,
  paragraphSpacing: 0.55,
  codeLineHeight: 1.55,
  typewriterMode: false,
  irLineNumbers: false,
  sourceLineNumbers: true,
  codeBlockToolbarStyle: "minimal",
  codeTheme: "auto",
};

const SETTINGS_STORAGE_KEY = "tydora-web-settings";

function clampNumber(val: unknown, fallback: number, min: number, max: number, precision = 0): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  if (precision <= 0) return Math.round(clamped);
  const factor = Math.pow(10, precision);
  return Math.round(clamped * factor) / factor;
}

export function normalizeSettings(raw: unknown): AppSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS };
  const src = raw as Partial<Record<keyof AppSettings, unknown>>;

  const menuDensity: MenuDensity =
    src.menuDensity === "compact" || src.menuDensity === "comfortable" ? src.menuDensity : "normal";
  const defaultMode: DefaultEditorMode = src.defaultMode === "source" ? "source" : "wysiwym";
  const codeBlockToolbarStyle: CodeBlockToolbarStyle =
    src.codeBlockToolbarStyle === "classic" ? "classic" : "minimal";
  const rawCodeTheme = typeof src.codeTheme === "string" ? src.codeTheme : "auto";
  const codeTheme =
    rawCodeTheme === "auto" || CODE_THEMES.some((t) => t.id === rawCodeTheme)
      ? rawCodeTheme
      : "auto";

  return {
    autoSave: typeof src.autoSave === "boolean" ? src.autoSave : DEFAULT_SETTINGS.autoSave,
    defaultMode,
    menuDensity,
    hideScrollbars:
      typeof src.hideScrollbars === "boolean" ? src.hideScrollbars : DEFAULT_SETTINGS.hideScrollbars,
    showFileIcons:
      typeof src.showFileIcons === "boolean" ? src.showFileIcons : DEFAULT_SETTINGS.showFileIcons,
    editorMaxWidth: clampNumber(src.editorMaxWidth, DEFAULT_SETTINGS.editorMaxWidth, 600, 1200, 0),
    editorFont:
      typeof src.editorFont === "string" && src.editorFont.trim()
        ? src.editorFont.trim()
        : DEFAULT_SETTINGS.editorFont,
    codeFont:
      typeof src.codeFont === "string" && src.codeFont.trim()
        ? src.codeFont.trim()
        : DEFAULT_SETTINGS.codeFont,
    fontSize: clampNumber(src.fontSize, DEFAULT_SETTINGS.fontSize, 12, 28, 0),
    codeFontSize: clampNumber(src.codeFontSize, DEFAULT_SETTINGS.codeFontSize, 11, 24, 0),
    lineHeight: clampNumber(src.lineHeight, DEFAULT_SETTINGS.lineHeight, 1.4, 2.4, 1),
    paragraphSpacing: clampNumber(src.paragraphSpacing, DEFAULT_SETTINGS.paragraphSpacing, 0, 2, 2),
    codeLineHeight: clampNumber(src.codeLineHeight, DEFAULT_SETTINGS.codeLineHeight, 1.2, 2.2, 2),
    typewriterMode:
      typeof src.typewriterMode === "boolean" ? src.typewriterMode : DEFAULT_SETTINGS.typewriterMode,
    irLineNumbers:
      typeof src.irLineNumbers === "boolean" ? src.irLineNumbers : DEFAULT_SETTINGS.irLineNumbers,
    sourceLineNumbers:
      typeof src.sourceLineNumbers === "boolean"
        ? src.sourceLineNumbers
        : DEFAULT_SETTINGS.sourceLineNumbers,
    codeBlockToolbarStyle,
    codeTheme,
  };
}

export function loadStoredSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function resolveFontStack(
  value: string,
  presets: ReadonlyArray<FontPreset>,
  fallbackStack: string,
): string {
  const preset = presets.find((p) => p.id === value);
  if (preset) return preset.stack;
  const trimmed = value.trim();
  if (!trimmed) return fallbackStack;
  // 若用户输入了单个字体族名（不含逗号），自动拼接回退栈，确保缺字可降级
  return trimmed.includes(",") ? trimmed : `"${trimmed.replace(/"/g, "")}", ${fallbackStack}`;
}

export function resolveCodeTheme(
  codeThemeSetting: string,
  uiTheme: ThemeId,
  activeTheme?: ThemeDefinition,
): CodeTheme {
  const resolvedUi = activeTheme ?? findThemeById(uiTheme);
  const isDarkUi = resolvedUi ? resolvedUi.mode === "dark" : uiTheme !== "white";
  const themePreferred = resolvedUi?.codeTheme && resolvedUi.codeTheme !== "auto" ? resolvedUi.codeTheme : null;
  const targetId =
    codeThemeSetting === "auto"
      ? themePreferred ?? getDefaultCodeTheme(isDarkUi)
      : codeThemeSetting;
  return (
    CODE_THEMES.find((t) => t.id === targetId) ??
    CODE_THEMES.find((t) => t.id === getDefaultCodeTheme(isDarkUi)) ??
    CODE_THEMES[0]
  );
}

export function applySettingsToDocument(
  settings: AppSettings,
  uiTheme: ThemeId,
  activeTheme?: ThemeDefinition,
): void {
  const root = document.documentElement;
  const s = root.style;

  const editorFontStack =
    settings.editorFont === "system" && activeTheme
      ? resolveThemeCssVars(activeTheme)["--editor-font"] || EDITOR_FONT_PRESETS[0].stack
      : resolveFontStack(
          settings.editorFont,
          EDITOR_FONT_PRESETS,
          EDITOR_FONT_PRESETS[0].stack,
        );
  const codeFontStack = resolveFontStack(
    settings.codeFont,
    CODE_FONT_PRESETS,
    CODE_FONT_PRESETS[0].stack,
  );

  s.setProperty("--editor-max-width", `${settings.editorMaxWidth}px`);
  s.setProperty("--editor-font", editorFontStack);
  s.setProperty("--font-mono", codeFontStack);
  s.setProperty("--editor-font-size", `${settings.fontSize}px`);
  s.setProperty("--font-mono-size", `${settings.codeFontSize}px`);
  s.setProperty("--editor-line-height", String(settings.lineHeight));
  s.setProperty("--editor-paragraph-spacing", `${settings.paragraphSpacing}em`);
  s.setProperty("--code-line-height", String(settings.codeLineHeight));
  s.setProperty("--editor-end-scroll-space", settings.typewriterMode ? "45vh" : "0px");

  root.dataset.menuDensity = settings.menuDensity;
  root.dataset.hideScrollbars = settings.hideScrollbars ? "1" : "0";
  root.dataset.codeBlockToolbar = settings.codeBlockToolbarStyle;

  const resolvedCode = resolveCodeTheme(settings.codeTheme, uiTheme, activeTheme);
  root.dataset.codeTheme = resolvedCode.id;
  for (const [k, v] of Object.entries(resolvedCode.variables)) {
    s.setProperty(k, v);
  }
  window.dispatchEvent(new CustomEvent("code-theme-changed"));
}

export function useSettings(uiTheme: ThemeId, activeTheme?: ThemeDefinition) {
  const [settings, setSettingsState] = useState<AppSettings>(loadStoredSettings);

  useEffect(() => {
    applySettingsToDocument(settings, uiTheme, activeTheme);
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [settings, uiTheme, activeTheme]);

  // 响应代码块工具栏内直接切换代码主题的事件（由 CodeBlockToolbar 发出）
  useEffect(() => {
    const onRequestCodeTheme = (e: Event) => {
      const themeId = (e as CustomEvent<{ themeId?: string }>).detail?.themeId;
      if (!themeId) return;
      if (themeId === "auto" || CODE_THEMES.some((t) => t.id === themeId)) {
        setSettingsState((prev) =>
          prev.codeTheme === themeId ? prev : { ...prev, codeTheme: themeId },
        );
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === SETTINGS_STORAGE_KEY && e.newValue) {
        try {
          setSettingsState(normalizeSettings(JSON.parse(e.newValue)));
        } catch {
          /* ignore */
        }
      }
    };
    window.addEventListener("request-code-theme-change", onRequestCodeTheme);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("request-code-theme-change", onRequestCodeTheme);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettingsState((prev) => normalizeSettings({ ...prev, ...patch }));
  }, []);

  const resetSettings = useCallback(() => {
    setSettingsState({ ...DEFAULT_SETTINGS });
  }, []);

  const resolvedCodeTheme = useMemo(
    () => resolveCodeTheme(settings.codeTheme, uiTheme, activeTheme),
    [settings.codeTheme, uiTheme, activeTheme],
  );

  return { settings, updateSettings, resetSettings, resolvedCodeTheme };
}
