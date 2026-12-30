/**
 * TydoraWeb 站点通用配置（SSG 前台与工作台设置共用单一真相源）：
 * - 持久化于服务端数据目录 `site.json`（与 `themes.json` 同级，不入 Git）；
 * - 默认提供完全中性的开箱即用值（无个人品牌、无备案残留、零外网依赖）；
 * - 内含前后台共享的 `typography` 排版样式（字号、行高、段距、分隔线、公式间距）。
 */

export type SiteHeroSubtitleMode = "static" | "hitokoto" | "none";
export type HrStylePreset = "dashed" | "solid" | "dotted";
export type HrSpacingPreset = "compact" | "standard" | "relaxed";

export interface SiteTypographyConfig {
  fontSize: number; // 14 - 20 px
  lineHeight: number; // 1.4 - 2.1
  paragraphSpacing: number; // 0.4 - 1.4 em
  hrStyle: HrStylePreset;
  hrSpacing: HrSpacingPreset;
  inlineMathGap: number; // 0 - 8 px
  blockMathGap: number; // 8 - 28 px
  mathScale: number; // 0.95 - 1.15 em
  headingUnderline: boolean;
}

export interface SiteConfig {
  siteTitle: string;
  siteDescription: string;
  siteOrigin: string;
  heroSubtitleMode: SiteHeroSubtitleMode;
  heroSubtitle: string;
  footerText: string;
  icpText: string;
  icpUrl: string;
  showPoweredBy: boolean;
  aboutMarkdown: string;
  typography: SiteTypographyConfig;
}

export const DEFAULT_TYPOGRAPHY_CONFIG: SiteTypographyConfig = {
  fontSize: 16,
  lineHeight: 1.75,
  paragraphSpacing: 0.75,
  hrStyle: "dashed",
  hrSpacing: "standard",
  inlineMathGap: 4,
  blockMathGap: 16,
  mathScale: 1.05,
  headingUnderline: true,
};

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  siteTitle: "Tydora Blog",
  siteDescription: "Written & Rendered with Tydora",
  siteOrigin: "",
  heroSubtitleMode: "static",
  heroSubtitle: "",
  footerText: "",
  icpText: "",
  icpUrl: "https://beian.miit.gov.cn/",
  showPoweredBy: true,
  aboutMarkdown: "",
  typography: { ...DEFAULT_TYPOGRAPHY_CONFIG },
};

const HR_SPACING_VALUES: Record<HrSpacingPreset, { top: number; bottom: number }> = {
  compact: { top: 14, bottom: 10 },
  standard: { top: 22, bottom: 16 },
  relaxed: { top: 32, bottom: 24 },
};

function clampNum(raw: unknown, fallback: number, min: number, max: number, decimals = 2): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  const factor = Math.pow(10, decimals);
  return Math.round(clamped * factor) / factor;
}

export function normalizeTypographyConfig(raw: unknown): SiteTypographyConfig {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const hrStyle: HrStylePreset =
    obj.hrStyle === "solid" || obj.hrStyle === "dotted" || obj.hrStyle === "dashed"
      ? obj.hrStyle
      : DEFAULT_TYPOGRAPHY_CONFIG.hrStyle;
  const hrSpacing: HrSpacingPreset =
    obj.hrSpacing === "compact" || obj.hrSpacing === "relaxed" || obj.hrSpacing === "standard"
      ? obj.hrSpacing
      : DEFAULT_TYPOGRAPHY_CONFIG.hrSpacing;

  return {
    fontSize: clampNum(obj.fontSize, DEFAULT_TYPOGRAPHY_CONFIG.fontSize, 14, 20, 1),
    lineHeight: clampNum(obj.lineHeight, DEFAULT_TYPOGRAPHY_CONFIG.lineHeight, 1.4, 2.1, 2),
    paragraphSpacing: clampNum(obj.paragraphSpacing, DEFAULT_TYPOGRAPHY_CONFIG.paragraphSpacing, 0.4, 1.4, 2),
    hrStyle,
    hrSpacing,
    inlineMathGap: clampNum(obj.inlineMathGap, DEFAULT_TYPOGRAPHY_CONFIG.inlineMathGap, 0, 8, 1),
    blockMathGap: clampNum(obj.blockMathGap, DEFAULT_TYPOGRAPHY_CONFIG.blockMathGap, 8, 28, 0),
    mathScale: clampNum(obj.mathScale, DEFAULT_TYPOGRAPHY_CONFIG.mathScale, 0.95, 1.15, 2),
    headingUnderline:
      typeof obj.headingUnderline === "boolean"
        ? obj.headingUnderline
        : DEFAULT_TYPOGRAPHY_CONFIG.headingUnderline,
  };
}

export function resolveTypographyCssVars(raw: SiteTypographyConfig): Record<string, string> {
  const t = normalizeTypographyConfig(raw);
  const hrGap = HR_SPACING_VALUES[t.hrSpacing] || HR_SPACING_VALUES.standard;
  return {
    "--editor-font-size": `${t.fontSize}px`,
    "--editor-line-height": String(t.lineHeight),
    "--editor-paragraph-spacing": `${t.paragraphSpacing}em`,
    "--hr-gap-top": `${hrGap.top}px`,
    "--hr-gap-bottom": `${hrGap.bottom}px`,
    "--math-inline-gap": `${t.inlineMathGap}px`,
    "--math-block-gap": `${t.blockMathGap}px`,
    "--math-font-scale": `${t.mathScale}em`,
  };
}

export function generateTypographyCss(raw: SiteTypographyConfig): string {
  const vars = resolveTypographyCssVars(raw);
  const decls = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
  return `/* Shared typography overrides */\n:root, [data-theme] {\n${decls}\n}\n`;
}

function sanitizeHttpUrl(raw: unknown, fallback = ""): string {
  const s = String(raw ?? "").trim();
  if (!s) return fallback;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return fallback;
    return s.slice(0, 240);
  } catch {
    return fallback;
  }
}

function sanitizeOrigin(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin;
  } catch {
    return "";
  }
}

export function normalizeSiteConfig(raw: unknown): SiteConfig {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const title = String(obj.siteTitle ?? "").trim().slice(0, 80) || DEFAULT_SITE_CONFIG.siteTitle;
  const description = String(obj.siteDescription ?? "").trim().slice(0, 240) || DEFAULT_SITE_CONFIG.siteDescription;
  const modeRaw = obj.heroSubtitleMode;
  const heroSubtitleMode: SiteHeroSubtitleMode =
    modeRaw === "hitokoto" || modeRaw === "none" || modeRaw === "static"
      ? modeRaw
      : DEFAULT_SITE_CONFIG.heroSubtitleMode;

  return {
    siteTitle: title,
    siteDescription: description,
    siteOrigin: sanitizeOrigin(obj.siteOrigin),
    heroSubtitleMode,
    heroSubtitle: String(obj.heroSubtitle ?? "").trim().slice(0, 240),
    footerText: String(obj.footerText ?? "").trim().slice(0, 160),
    icpText: String(obj.icpText ?? "").trim().slice(0, 80),
    icpUrl: sanitizeHttpUrl(obj.icpUrl, DEFAULT_SITE_CONFIG.icpUrl),
    showPoweredBy: typeof obj.showPoweredBy === "boolean" ? obj.showPoweredBy : DEFAULT_SITE_CONFIG.showPoweredBy,
    aboutMarkdown: String(obj.aboutMarkdown ?? "").trim().slice(0, 20000),
    typography: normalizeTypographyConfig(obj.typography),
  };
}
