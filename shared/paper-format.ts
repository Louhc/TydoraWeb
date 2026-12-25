import { splitFrontmatter } from "./tydora-format";

export const PAPER_META_SCHEMA = 1 as const;
export const PAPER_REF_SCHEME = "paperref:";

export interface PaperReadingProgress {
  pageIndex: number;
  offsetRatio: number;
  viewMode: "continuous" | "single";
  scale: number;
  scaleMode: "custom" | "width" | "page";
  rotation: number;
}

export interface PaperMeta {
  schema: typeof PAPER_META_SCHEMA;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  doi: string;
  arxivId: string;
  eprintId: string;
  pdfUrl: string;
  pdfHash: string;
  pageCount: number | null;
  readingProgress: PaperReadingProgress;
}

const IACR_EPRINT_URL_RE = /^(?:https?:\/\/)?eprint\.iacr\.org\/(\d{4}\/\d{1,6})(?:\.pdf)?(?:[/?#].*)?$/i;
const IACR_EPRINT_PREFIX_RE = /^(?:iacr(?:\s+eprint)?|eprint)[\s:]+(\d{4}\/\d{1,6})$/i;
const IACR_EPRINT_ID_RE = /^\d{4}\/\d{1,6}$/;

export function normalizeIacrEprintId(value: string): string {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return "";
  const urlMatch = trimmed.match(IACR_EPRINT_URL_RE);
  if (urlMatch) return urlMatch[1];
  const prefixMatch = trimmed.match(IACR_EPRINT_PREFIX_RE);
  if (prefixMatch) return prefixMatch[1];
  return trimmed;
}

export function iacrEprintHref(value: string): string {
  const id = normalizeIacrEprintId(value);
  if (!IACR_EPRINT_ID_RE.test(id)) return "";
  return `https://eprint.iacr.org/${id}`;
}

export type PaperRect = [number, number, number, number];
export type PaperAnchorKind = "page" | "region" | "text";

export interface PaperRefAnchor {
  anchorId: string;
  label: string;
  kind: PaperAnchorKind;
  pageIndex: number;
  pdfHash: string;
  rects: PaperRect[];
  quote?: string;
  prefix?: string;
  suffix?: string;
}

export function createPaperMeta(title = ""): PaperMeta {
  return {
    schema: PAPER_META_SCHEMA,
    title,
    authors: [],
    year: null,
    venue: "",
    doi: "",
    arxivId: "",
    eprintId: "",
    pdfUrl: "",
    pdfHash: "",
    pageCount: null,
    readingProgress: {
      pageIndex: 0,
      offsetRatio: 0,
      viewMode: "continuous",
      scale: 1,
      scaleMode: "width",
      rotation: 0,
    },
  };
}

function cleanText(value: unknown, maxLength = 4096): string {
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

function cleanPageIndex(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function cleanRotation(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? ((Math.round(value / 90) * 90) % 360 + 360) % 360
    : 0;
}

export function normalizePaperMeta(raw: unknown): PaperMeta | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.schema !== PAPER_META_SCHEMA) return null;
  const progress =
    value.readingProgress && typeof value.readingProgress === "object" && !Array.isArray(value.readingProgress)
      ? (value.readingProgress as Record<string, unknown>)
      : {};
  const year = value.year;
  const pageCount = value.pageCount;
  return {
    schema: PAPER_META_SCHEMA,
    title: cleanText(value.title, 1024),
    authors: Array.isArray(value.authors)
      ? value.authors.filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 512)).slice(0, 100)
      : [],
    year:
      typeof year === "number" && Number.isInteger(year) && year >= 0 && year <= 9999
        ? year
        : null,
    venue: cleanText(value.venue, 1024),
    doi: cleanText(value.doi, 1024),
    arxivId: cleanText(value.arxivId, 1024),
    eprintId: normalizeIacrEprintId(cleanText(value.eprintId, 1024)),
    pdfUrl: cleanText(value.pdfUrl, 4096),
    pdfHash: /^[a-f0-9]{64}$/i.test(String(value.pdfHash || ""))
      ? String(value.pdfHash).toLowerCase()
      : "",
    pageCount:
      typeof pageCount === "number" && Number.isInteger(pageCount) && pageCount > 0
        ? pageCount
        : null,
    readingProgress: {
      pageIndex: cleanPageIndex(progress.pageIndex),
      offsetRatio:
        typeof progress.offsetRatio === "number" && Number.isFinite(progress.offsetRatio)
          ? Math.max(0, Math.min(1, progress.offsetRatio))
          : 0,
      viewMode: progress.viewMode === "single" ? "single" : "continuous",
      scale:
        typeof progress.scale === "number" && Number.isFinite(progress.scale)
          ? Math.max(0.25, Math.min(5, progress.scale))
          : 1,
      scaleMode:
        progress.scaleMode === "width" || progress.scaleMode === "page"
          ? progress.scaleMode
          : "custom",
      rotation: cleanRotation(progress.rotation),
    },
  };
}

export function parsePaperMeta(md: string): PaperMeta | null {
  const { frontmatter } = splitFrontmatter(md);
  if (!frontmatter) return null;
  const line = frontmatter.split("\n").find((item) => /^paper\s*:/.test(item.trim()));
  if (!line) return null;
  const raw = line.slice(line.indexOf(":") + 1).trim();
  if (!raw.startsWith("{")) return null;
  try {
    return normalizePaperMeta(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function setPaperMeta(md: string, rawMeta: PaperMeta): string {
  const meta = normalizePaperMeta(rawMeta);
  if (!meta) throw new Error("invalid paper metadata");
  const serialized = `paper: ${JSON.stringify(meta)}`;
  const lines = md.split("\n");
  if (lines[0]?.trim() === "---") {
    for (let index = 1; index < lines.length; index++) {
      const trimmed = lines[index].trim();
      if (/^paper\s*:/.test(trimmed)) {
        lines[index] = serialized;
        return lines.join("\n");
      }
      if (trimmed === "---" || trimmed === "...") {
        lines.splice(index, 0, serialized);
        return lines.join("\n");
      }
    }
  }
  return `---\n${serialized}\n---\n\n${md}`;
}

export function updatePaperMeta(
  md: string,
  patch: Partial<Omit<PaperMeta, "schema" | "readingProgress">> & {
    readingProgress?: Partial<PaperReadingProgress>;
  },
): string {
  const current = parsePaperMeta(md) ?? createPaperMeta();
  return setPaperMeta(md, {
    ...current,
    ...patch,
    readingProgress: { ...current.readingProgress, ...patch.readingProgress },
  });
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid base64url");
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function normalizePaperRects(raw: unknown): PaperRect[] {
  if (!Array.isArray(raw)) return [];
  const rects: PaperRect[] = [];
  for (const item of raw.slice(0, 256)) {
    if (!Array.isArray(item) || item.length !== 4) continue;
    if (!item.every((value) => typeof value === "number" && Number.isFinite(value))) continue;
    const [a, b, c, d] = item as number[];
    const rect: PaperRect = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
    if (rect[2] - rect[0] <= 0 || rect[3] - rect[1] <= 0) continue;
    rects.push(rect);
  }
  return rects;
}

export function normalizePaperRef(raw: unknown): PaperRefAnchor | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const anchorId = cleanText(value.anchorId, 128).trim();
  const pdfHash = String(value.pdfHash || "").toLowerCase();
  const pageIndex = value.pageIndex;
  if (
    !anchorId ||
    !/^[a-f0-9]{64}$/.test(pdfHash) ||
    typeof pageIndex !== "number" ||
    !Number.isInteger(pageIndex) ||
    pageIndex < 0
  ) {
    return null;
  }
  const kind: PaperAnchorKind =
    value.kind === "page" || value.kind === "region" ? value.kind : "text";
  const rects = normalizePaperRects(value.rects);
  if (kind !== "page" && rects.length === 0) return null;
  const label = cleanText(value.label, 512).trim() || `第 ${pageIndex + 1} 页`;
  return {
    anchorId,
    label,
    kind,
    pageIndex,
    pdfHash,
    rects,
    ...(typeof value.quote === "string" ? { quote: value.quote.slice(0, 16384) } : {}),
    ...(typeof value.prefix === "string" ? { prefix: value.prefix.slice(0, 1024) } : {}),
    ...(typeof value.suffix === "string" ? { suffix: value.suffix.slice(0, 1024) } : {}),
  };
}

export function encodePaperRef(anchor: PaperRefAnchor): string {
  const normalized = normalizePaperRef(anchor);
  if (!normalized) throw new Error("invalid paper reference");
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(normalized)));
}

export function decodePaperRef(payload: string): PaperRefAnchor | null {
  try {
    return normalizePaperRef(JSON.parse(new TextDecoder().decode(base64UrlToBytes(payload))));
  } catch {
    return null;
  }
}

function escapePaperRefLabel(label: string): string {
  return label.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

export function serializePaperRef(anchor: PaperRefAnchor): string {
  const normalized = normalizePaperRef(anchor);
  if (!normalized) throw new Error("invalid paper reference");
  return `[${escapePaperRefLabel(normalized.label)}](${PAPER_REF_SCHEME}${encodePaperRef(normalized)})`;
}
