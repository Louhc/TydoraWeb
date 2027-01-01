/**
 * TydoraWeb 前后台与 SSG 共用的主题单一真相源：
 * - 8 套内置主题（4 深 + 4 浅），全部通过 WCAG 2.1 AA（>= 4.5:1）对比度校验；
 * - 3 层语义 Token：L1 核心 6 色 → L2 自动派生/可选覆写 → L3 代码高亮 + 字体/圆角/正文宽度；
 * - 服务端 themes.json 与浏览器 localStorage["tydora-theme-v2"] 共享同一套校验与 CSS 生成逻辑。
 */

export type ThemeMode = "light" | "dark";
export type ThemeFontPreset = "sans" | "serif" | "mono";
export type ThemeRadiusPreset = "sharp" | "standard" | "soft";
export type ThemeWidthPreset = "compact" | "standard" | "wide";
export type ThemeStrongStyle = "solid" | "gradient" | "custom-gradient";

export interface ThemeCoreColors {
  bgPrimary: string;
  bgSecondary: string;
  bgSurface: string;
  textPrimary: string;
  textSecondary: string;
  accent: string;
}

export interface ThemeOverrides {
  bgTertiary?: string;
  bgCode?: string;
  border?: string;
  textTertiary?: string;
  textStrong?: string;
  textCode?: string;
  accentHover?: string;
  danger?: string;
  statusPublished?: string;
}

export interface ThemeDefinition {
  id: string;
  label: string;
  desc: string;
  mode: ThemeMode;
  builtin?: boolean;
  colors: ThemeCoreColors;
  overrides?: ThemeOverrides;
  codeTheme: string;
  fontPreset: ThemeFontPreset;
  radiusPreset: ThemeRadiusPreset;
  widthPreset: ThemeWidthPreset;
  strongStyle?: ThemeStrongStyle;
  strongGradientFrom?: string;
  strongGradientTo?: string;
}

export interface ThemePairConfig {
  lightThemeId: string;
  darkThemeId: string;
}

export interface SiteThemeConfig {
  customThemes: ThemeDefinition[];
  workbench: ThemePairConfig;
  frontend: ThemePairConfig;
}

export interface UserThemePreference {
  workbench: ThemePairConfig;
  frontend: ThemePairConfig;
  workbenchManualScheme: ThemeMode;
  frontendManualScheme: ThemeMode;
  localCustomThemes?: ThemeDefinition[];
}

export const THEME_STORAGE_KEY = "tydora-theme-v2";
export const THEME_SNAPSHOT_STORAGE_KEY = "tydora-theme-snapshot";
export const THEME_EDIT_SNAPSHOT_KEY = "tydora-theme-snapshot-edit";
export const THEME_BLOG_SNAPSHOT_KEY = "tydora-theme-snapshot-blog";
export const THEME_DEMO_STORAGE_KEY = "tydora-demo-theme-v2";
export const THEME_DEMO_EDIT_SNAPSHOT_KEY = "tydora-demo-theme-snapshot-edit";
export const THEME_DEMO_BLOG_SNAPSHOT_KEY = "tydora-demo-theme-snapshot-blog";
export const LEGACY_WEB_THEME_KEY = "tydora-web-theme";
export const LEGACY_BLOG_THEME_KEY = "blog-theme";

export const MAX_CUSTOM_THEMES = 32;

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const THEME_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

const FONT_STACKS: Record<ThemeFontPreset, string> = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", "NSimSun", Georgia, "Times New Roman", serif',
  mono: '"Cascadia Code", "JetBrains Mono", "Fira Code", "Consolas", monospace',
};

const BRAND_TYPOGRAPHY: Record<
  ThemeFontPreset,
  {
    font: string;
    weight: string;
    letterSpacing: string;
    heroSize: string;
    heroSizeMd: string;
    heroSizeSm: string;
    heroLineHeight: string;
    navSize: string;
    navSizeSm: string;
  }
> = {
  sans: {
    font: `"Outfit", ${FONT_STACKS.sans}`,
    weight: "700",
    letterSpacing: "0.03em",
    heroSize: "46px",
    heroSizeMd: "36px",
    heroSizeSm: "32px",
    heroLineHeight: "1.14",
    navSize: "16px",
    navSizeSm: "14.5px",
  },
  serif: {
    font: `"Cormorant Garamond", ${FONT_STACKS.serif}`,
    weight: "600",
    letterSpacing: "-0.02em",
    heroSize: "64px",
    heroSizeMd: "48px",
    heroSizeSm: "40px",
    heroLineHeight: "1.08",
    navSize: "19px",
    navSizeSm: "17px",
  },
  mono: {
    font: `"JetBrains Mono", ${FONT_STACKS.mono}`,
    weight: "700",
    letterSpacing: "-0.01em",
    heroSize: "42px",
    heroSizeMd: "32px",
    heroSizeSm: "28px",
    heroLineHeight: "1.16",
    navSize: "15px",
    navSizeSm: "14px",
  },
};

const RADIUS_VALUES: Record<ThemeRadiusPreset, { block: string; inline: string; tag: string }> = {
  sharp: { block: "4px", inline: "2px", tag: "4px" },
  standard: { block: "8px", inline: "4px", tag: "10px" },
  soft: { block: "12px", inline: "6px", tag: "999px" },
};

const WIDTH_VALUES: Record<ThemeWidthPreset, string> = {
  compact: "680px",
  standard: "760px",
  wide: "880px",
};

export const THEME_FONT_PRESETS: ReadonlyArray<{ id: ThemeFontPreset; label: string; desc: string }> = [
  { id: "sans", label: "无衬线", desc: "现代清晰，适合技术与日常写作" },
  { id: "serif", label: "学术衬线", desc: "纸质书卷感，适合论文与长文阅读" },
  { id: "mono", label: "等宽字体", desc: "极客终端风，对齐清晰" },
];

export const THEME_RADIUS_PRESETS: ReadonlyArray<{ id: ThemeRadiusPreset; label: string }> = [
  { id: "sharp", label: "锐利" },
  { id: "standard", label: "标准" },
  { id: "soft", label: "柔和" },
];

export const THEME_WIDTH_PRESETS: ReadonlyArray<{ id: ThemeWidthPreset; label: string; px: string }> = [
  { id: "compact", label: "紧凑", px: "680px" },
  { id: "standard", label: "标准", px: "760px" },
  { id: "wide", label: "宽幅", px: "880px" },
];

export const DARK_DEFAULT_CODE_VARS: Record<string, string> = {
  "--hljs-keyword": "#ff7b72",
  "--hljs-string": "#a5d6ff",
  "--hljs-comment": "#8b949e",
  "--hljs-number": "#79c0ff",
  "--hljs-built_in": "#ffa657",
};

export const LIGHT_DEFAULT_CODE_VARS: Record<string, string> = {
  "--hljs-keyword": "#cf222e",
  "--hljs-string": "#0a3069",
  "--hljs-comment": "#6e7781",
  "--hljs-number": "#0550ae",
  "--hljs-built_in": "#953800",
};

export const BUILTIN_THEMES: ReadonlyArray<ThemeDefinition> = [
  // ── 深色系（4 套） ──
  {
    id: "black-yellow",
    label: "黑黄",
    desc: "暖炭灰底 · 琥珀金强调",
    mode: "dark",
    builtin: true,
    colors: {
      bgPrimary: "#1c1b1a",
      bgSecondary: "#161514",
      bgSurface: "#21201e",
      textPrimary: "#eae6df",
      textSecondary: "#aba59d",
      accent: "#f4cb69",
    },
    overrides: {
      bgTertiary: "#21201e",
      bgCode: "#21201e",
      border: "#2b2927",
      textTertiary: "#a39d94",
      textStrong: "#f4cb69",
      textCode: "#f4cb69",
      accentHover: "#f8d784",
      danger: "#e56b6f",
      statusPublished: "#4cc38a",
    },
    codeTheme: "auto",
    fontPreset: "serif",
    radiusPreset: "standard",
    widthPreset: "standard",
    strongStyle: "gradient",
  },
  {
    id: "dark",
    label: "暗夜",
    desc: "夜色深蓝 · 蔚蓝强调",
    mode: "dark",
    builtin: true,
    colors: {
      bgPrimary: "#1e1e2e",
      bgSecondary: "#181825",
      bgSurface: "#313244",
      textPrimary: "#cdd6f4",
      textSecondary: "#b4befe",
      accent: "#89b4fa",
    },
    overrides: {
      bgTertiary: "#252536",
      bgCode: "#1b1b29",
      border: "#45475a",
      textTertiary: "#a6adc8",
      textStrong: "#f5c2e7",
      textCode: "#f5c2e7",
      accentHover: "#74c7ec",
      danger: "#f38ba8",
      statusPublished: "#a6e3a1",
    },
    codeTheme: "auto",
    fontPreset: "sans",
    radiusPreset: "standard",
    widthPreset: "standard",
  },
  {
    id: "nord-dark",
    label: "极光",
    desc: "Nord 冷灰蓝 · 低饱和护眼",
    mode: "dark",
    builtin: true,
    colors: {
      bgPrimary: "#242933",
      bgSecondary: "#1e222a",
      bgSurface: "#2e3440",
      textPrimary: "#e5e9f0",
      textSecondary: "#c8d0df",
      accent: "#88c0d0",
    },
    overrides: {
      bgTertiary: "#292f3b",
      bgCode: "#20252e",
      border: "#3b4252",
      textTertiary: "#aeb7c8",
      textStrong: "#8fbcbb",
      textCode: "#b48ead",
      accentHover: "#8fbcbb",
      danger: "#bf616a",
      statusPublished: "#a3be8c",
    },
    codeTheme: "auto",
    fontPreset: "sans",
    radiusPreset: "standard",
    widthPreset: "standard",
  },
  {
    id: "forest-dark",
    label: "松烟",
    desc: "深墨绿底 · 翡翠清新",
    mode: "dark",
    builtin: true,
    colors: {
      bgPrimary: "#1b2320",
      bgSecondary: "#151c19",
      bgSurface: "#25302c",
      textPrimary: "#dce5df",
      textSecondary: "#b2c2b8",
      accent: "#6ee7b7",
    },
    overrides: {
      bgTertiary: "#202a26",
      bgCode: "#18201d",
      border: "#32413b",
      textTertiary: "#9eb3a6",
      textStrong: "#a7f3d0",
      textCode: "#fcd34d",
      accentHover: "#a7f3d0",
      danger: "#f87171",
      statusPublished: "#6ee7b7",
    },
    codeTheme: "auto",
    fontPreset: "sans",
    radiusPreset: "standard",
    widthPreset: "standard",
  },

  // ── 浅色系（4 套） ──
  {
    id: "white",
    label: "浅白",
    desc: "纯白纸面 · 钴蓝强调",
    mode: "light",
    builtin: true,
    colors: {
      bgPrimary: "#ffffff",
      bgSecondary: "#f5f7fa",
      bgSurface: "#eef2f7",
      textPrimary: "#1e293b",
      textSecondary: "#475569",
      accent: "#1d4ed8",
    },
    overrides: {
      bgTertiary: "#e8ecf1",
      bgCode: "#f6f8fa",
      border: "#d1d9e6",
      textTertiary: "#526075",
      textStrong: "#bd387d",
      textCode: "#c02669",
      accentHover: "#1e40af",
      danger: "#dc2626",
      statusPublished: "#15803d",
    },
    codeTheme: "auto",
    fontPreset: "sans",
    radiusPreset: "standard",
    widthPreset: "standard",
  },
  {
    id: "paper-warm",
    label: "素笺",
    desc: "暖米纸感 · 琥珀学术风",
    mode: "light",
    builtin: true,
    colors: {
      bgPrimary: "#f9f6f0",
      bgSecondary: "#f1ece2",
      bgSurface: "#e7e0d2",
      textPrimary: "#231f1a",
      textSecondary: "#4d453b",
      accent: "#8f3f06",
    },
    overrides: {
      bgTertiary: "#e2d9c8",
      bgCode: "#f2ede3",
      border: "#d6ccb9",
      textTertiary: "#5c5246",
      textStrong: "#231f1a",
      textCode: "#9a3412",
      accentHover: "#753204",
      danger: "#b91c1c",
      statusPublished: "#15803d",
    },
    codeTheme: "auto",
    fontPreset: "serif",
    radiusPreset: "standard",
    widthPreset: "standard",
  },
  {
    id: "latte",
    label: "拿铁",
    desc: "柔灰浅底 · 靛蓝低眩光",
    mode: "light",
    builtin: true,
    colors: {
      bgPrimary: "#f3f5fa",
      bgSecondary: "#e9edf5",
      bgSurface: "#dfe5f0",
      textPrimary: "#252b3b",
      textSecondary: "#464f66",
      accent: "#3b49df",
    },
    overrides: {
      bgTertiary: "#d8dfec",
      bgCode: "#eceff7",
      border: "#c8d1e3",
      textTertiary: "#525c75",
      textStrong: "#6d28d9",
      textCode: "#be185d",
      accentHover: "#2f3bc2",
      danger: "#dc2626",
      statusPublished: "#15803d",
    },
    codeTheme: "auto",
    fontPreset: "sans",
    radiusPreset: "soft",
    widthPreset: "standard",
  },
  {
    id: "sage-light",
    label: "青瓷",
    desc: "淡青纸面 · 黛绿自然",
    mode: "light",
    builtin: true,
    colors: {
      bgPrimary: "#f4f8f5",
      bgSecondary: "#eaf1ec",
      bgSurface: "#dfe9e2",
      textPrimary: "#1d2a23",
      textSecondary: "#3f5348",
      accent: "#0f6a4b",
    },
    overrides: {
      bgTertiary: "#d5e2d9",
      bgCode: "#ebf2ed",
      border: "#c5d6cb",
      textTertiary: "#4c6155",
      textStrong: "#0f5132",
      textCode: "#9a3412",
      accentHover: "#0b543b",
      danger: "#b91c1c",
      statusPublished: "#0f6a4b",
    },
    codeTheme: "auto",
    fontPreset: "sans",
    radiusPreset: "standard",
    widthPreset: "standard",
  },
];

export const BUILTIN_THEME_IDS = new Set(BUILTIN_THEMES.map((t) => t.id));

export const DEFAULT_THEME_PAIR: ThemePairConfig = {
  lightThemeId: "white",
  darkThemeId: "black-yellow",
};

export const DEFAULT_SITE_THEME_CONFIG: SiteThemeConfig = {
  customThemes: [],
  workbench: { ...DEFAULT_THEME_PAIR },
  frontend: { ...DEFAULT_THEME_PAIR },
};

export function normalizeHexColor(value: unknown, fallback: string): string {
  const raw = String(value ?? "").trim();
  if (!HEX_COLOR_RE.test(raw)) return fallback;
  if (raw.length === 4) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toLowerCase();
  }
  return raw.toLowerCase();
}

export function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex, "#000000").slice(1);
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((c) => c.toString(16).padStart(2, "0"))
      .join("")
  );
}

export function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const [r1, g1, b1] = hexToRgbTuple(hexA);
  const [r2, g2, b2] = hexToRgbTuple(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgbTuple(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export interface ThemeContrastReport {
  ok: boolean;
  minRatio: number;
  textOnPrimary: number;
  secondaryOnPrimary: number;
  accentOnPrimary: number;
  issues: string[];
}

export function evaluateThemeContrast(theme: ThemeDefinition): ThemeContrastReport {
  const vars = resolveThemeCssVars(theme);
  const bgs = [
    ["主底色", vars["--bg-primary"]],
    ["次底色", vars["--bg-secondary"]],
    ["表面色", vars["--bg-surface"]],
  ] as const;
  const fgs = [
    ["正文", vars["--text-primary"]],
    ["次要文字", vars["--text-secondary"]],
    ["弱化文字", vars["--text-tertiary"]],
    ["强调色", vars["--accent"]],
  ] as const;

  let minRatio = Infinity;
  const issues: string[] = [];
  for (const [bgLabel, bg] of bgs) {
    for (const [fgLabel, fg] of fgs) {
      const ratio = contrastRatio(fg, bg);
      if (ratio < minRatio) minRatio = ratio;
      if (ratio < 4.5) {
        issues.push(`${fgLabel}在${bgLabel}上对比度仅 ${ratio.toFixed(2)}:1（建议 ≥ 4.5:1）`);
      }
    }
  }

  return {
    ok: issues.length === 0,
    minRatio,
    textOnPrimary: contrastRatio(vars["--text-primary"], vars["--bg-primary"]),
    secondaryOnPrimary: contrastRatio(vars["--text-secondary"], vars["--bg-primary"]),
    accentOnPrimary: contrastRatio(vars["--accent"], vars["--bg-primary"]),
    issues,
  };
}

/** 将 ThemeDefinition 派生为完整的 CSS 变量表（前后台与 SSG 共用）。 */
export function resolveThemeCssVars(theme: ThemeDefinition): Record<string, string> {
  const isLight = theme.mode === "light";
  const c = theme.colors;
  const o = theme.overrides || {};

  const bgPrimary = normalizeHexColor(c.bgPrimary, isLight ? "#ffffff" : "#1e1e2e");
  const bgSecondary = normalizeHexColor(c.bgSecondary, isLight ? "#f5f7fa" : "#181825");
  const bgSurface = normalizeHexColor(c.bgSurface, isLight ? "#eef2f7" : "#313244");
  const textPrimary = normalizeHexColor(c.textPrimary, isLight ? "#1e293b" : "#cdd6f4");
  const textSecondary = normalizeHexColor(c.textSecondary, isLight ? "#475569" : "#a6adc8");
  const accent = normalizeHexColor(c.accent, isLight ? "#1d4ed8" : "#89b4fa");

  const bgTertiary = normalizeHexColor(
    o.bgTertiary,
    mixHex(bgSurface, isLight ? "#000000" : "#ffffff", 0.04),
  );
  const bgCode = normalizeHexColor(
    o.bgCode,
    mixHex(bgPrimary, bgSecondary, 0.5),
  );
  const border = normalizeHexColor(
    o.border,
    mixHex(bgSurface, textPrimary, isLight ? 0.16 : 0.18),
  );
  const textTertiary = normalizeHexColor(
    o.textTertiary,
    mixHex(textSecondary, bgPrimary, 0.1),
  );
  const textStrong = normalizeHexColor(o.textStrong, isLight ? textPrimary : accent);
  const textCode = normalizeHexColor(o.textCode, isLight ? "#c02669" : "#f5c2e7");
  const accentHover = normalizeHexColor(
    o.accentHover,
    mixHex(accent, isLight ? "#000000" : "#ffffff", 0.14),
  );
  const danger = normalizeHexColor(o.danger, isLight ? "#dc2626" : "#f38ba8");
  const statusPublished = normalizeHexColor(o.statusPublished, isLight ? "#15803d" : "#a6e3a1");

  const [ar, ag, ab] = hexToRgbTuple(accent);
  const radius = RADIUS_VALUES[theme.radiusPreset] ?? RADIUS_VALUES.standard;
  const editorFont = FONT_STACKS[theme.fontPreset] ?? FONT_STACKS.sans;
  const brandTypo = BRAND_TYPOGRAPHY[theme.fontPreset] ?? BRAND_TYPOGRAPHY.sans;
  const contentWidth = WIDTH_VALUES[theme.widthPreset] ?? WIDTH_VALUES.standard;
  const codeVars = isLight ? LIGHT_DEFAULT_CODE_VARS : DARK_DEFAULT_CODE_VARS;

  const strongStyle: ThemeStrongStyle =
    theme.strongStyle === "gradient" || theme.strongStyle === "custom-gradient"
      ? theme.strongStyle
      : "solid";
  let strongBgImage = "none";
  let strongColor = textStrong;
  let strongFilter = "none";
  if (strongStyle === "gradient") {
    strongBgImage = `linear-gradient(to top, ${accent} 0%, ${accentHover} 35%, ${textPrimary} 60%)`;
    strongColor = "transparent";
    strongFilter = `drop-shadow(0 2px 6px rgba(${ar}, ${ag}, ${ab}, 0.15))`;
  } else if (strongStyle === "custom-gradient") {
    const gFrom = normalizeHexColor(theme.strongGradientFrom, accent);
    const gTo = normalizeHexColor(theme.strongGradientTo, textPrimary);
    strongBgImage = `linear-gradient(to top, ${gFrom} 0%, ${gTo} 75%)`;
    strongColor = "transparent";
    strongFilter = `drop-shadow(0 2px 6px rgba(${ar}, ${ag}, ${ab}, 0.15))`;
  }

  return {
    "--bg-primary": bgPrimary,
    "--bg-secondary": bgSecondary,
    "--bg-surface": bgSurface,
    "--bg-hover": isLight ? "rgba(15, 23, 42, 0.055)" : "rgba(255, 255, 255, 0.075)",
    "--bg-tertiary": bgTertiary,
    "--bg-code": bgCode,
    "--bg-code-inline": isLight ? `rgba(${ar}, ${ag}, ${ab}, 0.09)` : `rgba(${ar}, ${ag}, ${ab}, 0.14)`,
    "--bg-input": bgPrimary,
    "--text-primary": textPrimary,
    "--text-secondary": textSecondary,
    "--text-tertiary": textTertiary,
    "--text-strong": textStrong,
    "--strong-bg-image": strongBgImage,
    "--strong-color": strongColor,
    "--strong-filter": strongFilter,
    "--text-code": textCode,
    "--accent": accent,
    "--accent-rgb": `${ar}, ${ag}, ${ab}`,
    "--accent-hover": accentHover,
    "--border": border,
    "--danger": danger,
    "--status-published": statusPublished,
    "--status-draft": textTertiary,
    "--blockquote-border": border,
    "--blockquote-bg": "transparent",
    "--blockquote-text": textSecondary,
    "--metadata-bg": bgSecondary,
    "--metadata-border": border,
    "--table-header-bg": bgSecondary,
    "--table-cell-bg": "transparent",
    "--tag-bg": `rgba(${ar}, ${ag}, ${ab}, ${isLight ? 0.12 : 0.16})`,
    "--tag-text": accent,
    "--tag-border": `rgba(${ar}, ${ag}, ${ab}, ${isLight ? 0.24 : 0.28})`,
    "--scrollbar-thumb": border,
    "--scrollbar-thumb-hover": textTertiary,
    "--scrollbar-track": "transparent",
    "--font-mono": FONT_STACKS.mono,
    "--font-ui": FONT_STACKS.sans,
    "--editor-font": editorFont,
    "--brand-font": brandTypo.font,
    "--brand-weight": brandTypo.weight,
    "--brand-letter-spacing": brandTypo.letterSpacing,
    "--brand-hero-size": brandTypo.heroSize,
    "--brand-hero-size-md": brandTypo.heroSizeMd,
    "--brand-hero-size-sm": brandTypo.heroSizeSm,
    "--brand-hero-line-height": brandTypo.heroLineHeight,
    "--brand-nav-size": brandTypo.navSize,
    "--brand-nav-size-sm": brandTypo.navSizeSm,
    "--editor-font-size": "16px",
    "--font-mono-size": "14px",
    "--sidebar-chrome-opacity": "1",
    "--sidebar-tab-active-opacity-delta": "0.18",
    "--radius-code-block": radius.block,
    "--radius-code-inline": radius.inline,
    "--radius-metadata": radius.block,
    "--radius-tag": radius.tag,
    "--content-max-width": contentWidth,
    "--blockquote-border-width": "3px",
    "--padding-blockquote-y": "4px",
    "--padding-blockquote-x": "16px",
    "--padding-code-inline-y": "3px",
    "--padding-code-inline-x": "6px",
    "--padding-tag-y": "1px",
    "--padding-tag-x": "8px",
    "--radius-table": "0px",
    "--radius-scrollbar": "4px",
    "--scrollbar-size": "8px",
    ...codeVars,
  };
}

/** 生成完整 CSS 字符串（用于 tokens.css 或运行时 <style> 注入）。 */
export function generateThemesCss(themes: ReadonlyArray<ThemeDefinition>): string {
  const blocks: string[] = [
    "/* Auto-generated from shared/themes.ts (Single Source of Truth) */",
  ];
  const fallbackTheme = themes.find((t) => t.id === "dark") || themes[0] || BUILTIN_THEMES[1];
  const formatDecls = (vars: Record<string, string>) =>
    Object.entries(vars)
      .map(([k, v]) => `  ${k}: ${v};`)
      .join("\n");

  if (fallbackTheme) {
    blocks.push(`:root {\n${formatDecls(resolveThemeCssVars(fallbackTheme))}\n}`);
  }
  for (const theme of themes) {
    if (!THEME_ID_RE.test(theme.id)) continue;
    blocks.push(`[data-theme="${theme.id}"] {\n${formatDecls(resolveThemeCssVars(theme))}\n}`);
  }
  return blocks.join("\n\n") + "\n";
}

function cleanPreset<T extends string>(val: unknown, allowed: readonly T[], fallback: T): T {
  return typeof val === "string" && (allowed as readonly string[]).includes(val) ? (val as T) : fallback;
}

export function sanitizeThemeId(raw: unknown): string {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return THEME_ID_RE.test(s) ? s : "";
}

export function normalizeCustomTheme(raw: unknown): ThemeDefinition | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeThemeId(obj.id);
  if (!id || BUILTIN_THEME_IDS.has(id)) return null;
  const label = String(obj.label ?? "").trim().slice(0, 40);
  if (!label) return null;
  const mode: ThemeMode = obj.mode === "light" ? "light" : "dark";
  const baseDefaults = mode === "light" ? BUILTIN_THEMES[4].colors : BUILTIN_THEMES[0].colors;
  const rawColors = (obj.colors && typeof obj.colors === "object" ? obj.colors : {}) as Record<string, unknown>;

  const colors: ThemeCoreColors = {
    bgPrimary: normalizeHexColor(rawColors.bgPrimary, baseDefaults.bgPrimary),
    bgSecondary: normalizeHexColor(rawColors.bgSecondary, baseDefaults.bgSecondary),
    bgSurface: normalizeHexColor(rawColors.bgSurface, baseDefaults.bgSurface),
    textPrimary: normalizeHexColor(rawColors.textPrimary, baseDefaults.textPrimary),
    textSecondary: normalizeHexColor(rawColors.textSecondary, baseDefaults.textSecondary),
    accent: normalizeHexColor(rawColors.accent, baseDefaults.accent),
  };

  const overrides: ThemeOverrides = {};
  if (obj.overrides && typeof obj.overrides === "object" && !Array.isArray(obj.overrides)) {
    const rawOv = obj.overrides as Record<string, unknown>;
    const ovKeys: Array<keyof ThemeOverrides> = [
      "bgTertiary",
      "bgCode",
      "border",
      "textTertiary",
      "textStrong",
      "textCode",
      "accentHover",
      "danger",
      "statusPublished",
    ];
    for (const k of ovKeys) {
      if (typeof rawOv[k] === "string" && HEX_COLOR_RE.test(rawOv[k] as string)) {
        overrides[k] = normalizeHexColor(rawOv[k], "#000000");
      }
    }
  }

  const strongStyle = cleanPreset(
    obj.strongStyle,
    ["solid", "gradient", "custom-gradient"] as const,
    "solid",
  );
  const strongGradientFrom =
    typeof obj.strongGradientFrom === "string" && HEX_COLOR_RE.test(obj.strongGradientFrom)
      ? normalizeHexColor(obj.strongGradientFrom, colors.accent)
      : undefined;
  const strongGradientTo =
    typeof obj.strongGradientTo === "string" && HEX_COLOR_RE.test(obj.strongGradientTo)
      ? normalizeHexColor(obj.strongGradientTo, colors.textPrimary)
      : undefined;

  return {
    id,
    label,
    desc: String(obj.desc ?? "").trim().slice(0, 80),
    mode,
    builtin: false,
    colors,
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
    codeTheme: typeof obj.codeTheme === "string" && obj.codeTheme.trim() ? obj.codeTheme.trim().slice(0, 48) : "auto",
    fontPreset: cleanPreset(obj.fontPreset, ["sans", "serif", "mono"] as const, "sans"),
    radiusPreset: cleanPreset(obj.radiusPreset, ["sharp", "standard", "soft"] as const, "standard"),
    widthPreset: cleanPreset(obj.widthPreset, ["compact", "standard", "wide"] as const, "standard"),
    ...(strongStyle !== "solid" ? { strongStyle } : {}),
    ...(strongGradientFrom ? { strongGradientFrom } : {}),
    ...(strongGradientTo ? { strongGradientTo } : {}),
  };
}

export function normalizeSiteThemeConfig(raw: unknown): SiteThemeConfig {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const seen = new Set<string>(BUILTIN_THEME_IDS);
  const customThemes: ThemeDefinition[] = [];
  if (Array.isArray(obj.customThemes)) {
    for (const item of obj.customThemes) {
      if (customThemes.length >= MAX_CUSTOM_THEMES) break;
      const normalized = normalizeCustomTheme(item);
      if (normalized && !seen.has(normalized.id)) {
        seen.add(normalized.id);
        customThemes.push(normalized);
      }
    }
  }
  const allThemes = [...BUILTIN_THEMES, ...customThemes];
  const lightIds = new Set(allThemes.filter((t) => t.mode === "light").map((t) => t.id));
  const darkIds = new Set(allThemes.filter((t) => t.mode === "dark").map((t) => t.id));
  const pickLightId = (val: unknown, fallback: string) =>
    typeof val === "string" && lightIds.has(val) ? val : fallback;
  const pickDarkId = (val: unknown, fallback: string) =>
    typeof val === "string" && darkIds.has(val) ? val : fallback;

  const normalizePair = (rawPair: unknown, fallback: ThemePairConfig): ThemePairConfig => {
    const p = rawPair && typeof rawPair === "object" && !Array.isArray(rawPair) ? (rawPair as Record<string, unknown>) : {};
    return {
      lightThemeId: pickLightId(p.lightThemeId, fallback.lightThemeId),
      darkThemeId: pickDarkId(p.darkThemeId, fallback.darkThemeId),
    };
  };

  // 兼容旧版 defaultLightThemeId / defaultDarkThemeId 字段
  const legacyFallback: ThemePairConfig = {
    lightThemeId: pickLightId(obj.defaultLightThemeId, DEFAULT_THEME_PAIR.lightThemeId),
    darkThemeId: pickDarkId(obj.defaultDarkThemeId, DEFAULT_THEME_PAIR.darkThemeId),
  };

  return {
    customThemes,
    workbench: obj.workbench ? normalizePair(obj.workbench, DEFAULT_THEME_PAIR) : { ...legacyFallback },
    frontend: obj.frontend ? normalizePair(obj.frontend, DEFAULT_THEME_PAIR) : { ...legacyFallback },
  };
}

export function mergeGuestFrontendThemeConfig(currentRaw: unknown, incomingRaw: unknown): SiteThemeConfig {
  const current = normalizeSiteThemeConfig(currentRaw);
  const incoming = incomingRaw && typeof incomingRaw === "object" && !Array.isArray(incomingRaw)
    ? (incomingRaw as Record<string, unknown>)
    : {};
  const seenIds = new Set(current.customThemes.map((t) => t.id));
  const addedCustomThemes: ThemeDefinition[] = [];
  if (Array.isArray(incoming.customThemes)) {
    for (const item of incoming.customThemes) {
      const normalized = normalizeCustomTheme(item);
      if (normalized && !seenIds.has(normalized.id)) {
        seenIds.add(normalized.id);
        addedCustomThemes.push(normalized);
      }
    }
  }
  return normalizeSiteThemeConfig({
    customThemes: [...current.customThemes, ...addedCustomThemes],
    workbench: current.workbench,
    frontend: incoming.frontend,
  });
}

export function parseThemeImportJson(rawText: string): ThemeDefinition[] {
  const parsed = JSON.parse(rawText);
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>).customThemes)
      ? ((parsed as Record<string, unknown>).customThemes as unknown[])
      : [parsed];
  const out: ThemeDefinition[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const candidate = { ...(item as Record<string, unknown>) };
    const rawId = sanitizeThemeId(candidate.id);
    if (!rawId || BUILTIN_THEME_IDS.has(rawId)) {
      const slugBase = sanitizeThemeId(candidate.label) || "theme";
      candidate.id = `custom-${slugBase}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const normalized = normalizeCustomTheme(candidate);
    if (normalized && !seen.has(normalized.id)) {
      seen.add(normalized.id);
      out.push(normalized);
    }
  }
  return out;
}

export function findThemeById(
  id: string,
  customThemes: ReadonlyArray<ThemeDefinition> = [],
): ThemeDefinition | undefined {
  return BUILTIN_THEMES.find((t) => t.id === id) || customThemes.find((t) => t.id === id);
}
