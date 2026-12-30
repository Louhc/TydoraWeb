/**
 * TydoraWeb 站点通用配置（SSG 前台与工作台设置共用单一真相源）：
 * - 持久化于服务端数据目录 `site.json`（与 `themes.json` 同级，不入 Git）；
 * - 默认提供完全中性的开箱即用值（无个人品牌、无备案残留、零外网依赖）。
 */

export type SiteHeroSubtitleMode = "static" | "hitokoto" | "none";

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
}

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
};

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
  };
}
