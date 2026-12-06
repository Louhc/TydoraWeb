/**
 * 强类型笔记 API 客户端（支持 AbortSignal、keepalive 与现有 prod/dev 鉴权约定）。
 */

const TOKEN_KEY = "tydora-blog-token";
const GUEST_KEY = "tydora-dev-guest";

export const IS_DEV =
  typeof location !== "undefined" && location.pathname.startsWith("/dev/");
export const API_BASE = IS_DEV ? "/dev/api" : "/api";
export const ASSETS_BASE = IS_DEV ? "/dev/assets" : "/assets";
export const BLOG_FRONTEND_URL = IS_DEV ? "/dev/" : "/";

// 图片 /assets/ 前缀显示层映射（与 WebEditor renderHTML 约定保持一致）
if (typeof window !== "undefined") {
  (window as unknown as { __blogAssetsBase?: string }).__blogAssetsBase = ASSETS_BASE;
}

export interface NoteSummary {
  slug: string;
  title: string;
  updated: number;
  published: boolean;
  protected?: boolean;
  owner?: string;
}

export interface NoteDetail {
  slug: string;
  title: string;
  md: string;
  created?: number;
  updated?: number;
}

export interface SaveNotePayload {
  title: string;
  md: string;
}

export interface PublishPayload {
  slug: string;
}

export interface PublishResponse {
  ok: boolean;
  url: string;
  bytes?: number;
}

export interface UploadAssetResponse {
  ok: boolean;
  url: string;
  name: string;
}

export function getGuestId(): string {
  let g = localStorage.getItem(GUEST_KEY) || "";
  if (!g) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      g = crypto.randomUUID();
    } else {
      const b = crypto.getRandomValues(new Uint8Array(16));
      g = [...b]
        .map((x, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + x.toString(16).padStart(2, "0"))
        .join("");
    }
    localStorage.setItem(GUEST_KEY, g);
  }
  return g;
}

export function getAuthToken(): string {
  if (IS_DEV) return "dev-no-auth";
  let t = localStorage.getItem(TOKEN_KEY) || "";
  if (!t) {
    t = (window.prompt("博客管理 token（服务器 /root/blog/token）") || "").trim();
    if (t) localStorage.setItem(TOKEN_KEY, t);
  }
  return t;
}

export function isReadOnlyNote(note: NoteSummary | undefined): boolean {
  if (!note) return false;
  return !!note.protected || (!!note.owner && note.owner !== getGuestId());
}

function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${getAuthToken()}`,
    ...extra,
  };
  if (IS_DEV) headers["x-guest-id"] = getGuestId();
  return headers;
}

function resolveApiUrl(path: string): string {
  return path.startsWith("/api") ? API_BASE + path.slice(4) : path;
}

function encodeNotePath(slug: string): string {
  return "/api/notes/" + slug.split("/").map(encodeURIComponent).join("/");
}

async function requestJson<T>(
  method: string,
  path: string,
  body?: unknown,
  options?: { signal?: AbortSignal; keepalive?: boolean },
): Promise<T> {
  const res = await fetch(resolveApiUrl(path), {
    method,
    headers: buildAuthHeaders({ "content-type": "application/json" }),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: options?.signal,
    keepalive: options?.keepalive,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${text}`.trim());
  }
  return (await res.json()) as T;
}

export const notesApi = {
  listNotes(signal?: AbortSignal): Promise<NoteSummary[]> {
    return requestJson<NoteSummary[]>("GET", "/api/notes", undefined, { signal });
  },

  getNote(slug: string, signal?: AbortSignal): Promise<NoteDetail> {
    return requestJson<NoteDetail>("GET", encodeNotePath(slug), undefined, { signal });
  },

  saveNote(
    slug: string,
    payload: SaveNotePayload,
    options?: { signal?: AbortSignal; keepalive?: boolean },
  ): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>("PUT", encodeNotePath(slug), payload, options);
  },

  deleteNote(slug: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>("DELETE", encodeNotePath(slug), undefined, { signal });
  },

  publishNote(payload: PublishPayload, signal?: AbortSignal): Promise<PublishResponse> {
    return requestJson<PublishResponse>("POST", "/api/publish", payload, { signal });
  },

  async uploadAsset(file: File, signal?: AbortSignal): Promise<UploadAssetResponse> {
    const res = await fetch(resolveApiUrl("/api/assets"), {
      method: "POST",
      headers: buildAuthHeaders({
        "content-type": file.type || "application/octet-stream",
        "x-filename": encodeURIComponent(file.name || "image.png"),
      }),
      body: file,
      signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`${res.status} ${text}`.trim());
    }
    return (await res.json()) as UploadAssetResponse;
  },
};
