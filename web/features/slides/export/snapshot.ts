import { BLOG_FRONTEND_URL } from "../../../api/notesApi";

export type Format = "pdf" | "html";
export interface Draft { md: string; displayTitle: string; activeSlug: string | null }
let sequence = 0;

export function snapshot(store: Draft, format: Format) {
  return Object.freeze({
    jobId: ++sequence, format, markdown: store.md, displayTitle: store.displayTitle,
    slug: store.activeSlug || "", instanceBase: BLOG_FRONTEND_URL,
    resolvedTheme: document.documentElement.dataset.theme === "white" ? "light" as const : "dark" as const,
  });
}
export type ExportSnapshot = ReturnType<typeof snapshot>;

export function fileName({ displayTitle, slug, format }: Pick<ExportSnapshot, "displayTitle" | "slug" | "format">) {
  for (const value of [displayTitle, slug.split("/").pop() || "", "Slides"]) {
    let base = value.trim().replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_").replace(/[ .]+$/, "")
      .replace(new RegExp("(?:\\." + format + ")+$", "i"), "").replace(/[ .]+$/, "");
    if (!base) continue;
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(base)) base = "_" + base;
    return base + "." + format;
  }
  return "Slides." + format;
}
