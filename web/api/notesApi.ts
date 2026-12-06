/**
 * 强类型笔记 API 客户端（支持 AbortSignal、keepalive、前端构建版本校验与乐观锁冲突解析）。
 */

const TOKEN_KEY = "tydora-blog-token";
const GUEST_KEY = "tydora-demo-guest";

export const CLIENT_BUILD_ID: string =
  typeof __TYDORA_BUILD_ID__ === "string" && __TYDORA_BUILD_ID__
    ? __TYDORA_BUILD_ID__
    : "dev";

export const IS_DEMO =
  typeof location !== "undefined" && location.pathname.startsWith("/demo/");
export const API_BASE = IS_DEMO ? "/demo/api" : "/api";
export const ASSETS_BASE = IS_DEMO ? "/demo/assets" : "/assets";
export const BLOG_FRONTEND_URL = IS_DEMO ? "/demo/" : "/";

// 图片 /assets/ 前缀显示层映射（与 WebEditor renderHTML 约定保持一致）
if (typeof window !== "undefined") {
  (window as unknown as { __blogAssetsBase?: string }).__blogAssetsBase = ASSETS_BASE;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly serverUpdated?: number;
  readonly serverBuildId?: string;

  constructor(
    status: number,
    message: string,
    extra?: { code?: string; serverUpdated?: number; serverBuildId?: string },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = extra?.code || "";
    this.serverUpdated = extra?.serverUpdated;
    this.serverBuildId = extra?.serverBuildId;
  }
}

export interface NoteSummary {
  slug: string;
  title: string;
  updated: number;
  published: boolean;
  pinned?: boolean;
  pinnedAt?: number;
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
  expectedUpdated?: number;
  force?: boolean;
}

export interface SaveNoteResponse {
  ok: boolean;
  updated?: number;
}

export interface PublishPayload {
  slug: string;
}

export interface PublishResponse {
  ok: boolean;
  url: string;
  bytes?: number;
}

export interface RenameNoteResponse {
  ok: boolean;
  slug: string;
  title: string;
  updated?: number;
}

export interface RenameFolderResponse {
  ok: boolean;
  moved: Array<{ from: string; to: string }>;
}

export interface DeleteFolderResponse {
  ok: boolean;
  deleted: string[];
}

export interface CreateFolderResponse {
  ok: boolean;
  dir: string;
  existed?: boolean;
}

export interface PinNoteResponse {
  ok: boolean;
  slug: string;
  pinned: boolean;
  pinnedAt?: number;
}

export interface ProtectNoteResponse {
  ok: boolean;
  slug: string;
  protected: boolean;
}

export interface GlobalSearchMatch {
  line: number;
  content: string;
}

export interface GlobalSearchResultItem {
  slug: string;
  title: string;
  published: boolean;
  matches: GlobalSearchMatch[];
}

export interface GlobalSearchResponse {
  query: string;
  tag: string | null;
  keyword: string;
  totalFiles: number;
  results: GlobalSearchResultItem[];
}

export interface TreeMarkersPayload {
  folded: string[];
  starred: string[];
  initialized?: boolean;
}

export interface StoredTemplateItem {
  id: string;
  label: string;
  desc: string;
  md: string;
}

export interface TemplatesPayload {
  templates: StoredTemplateItem[];
  defaultTemplateId: string;
  initialized?: boolean;
}

export interface UploadAssetResponse {
  ok: boolean;
  url: string;
  name: string;
}

export interface AuthStatusResponse {
  authRequired: boolean;
  authenticated: boolean;
}

export const AUTH_EXPIRED_EVENT = "tydora-auth-expired";

function notifyAuthExpired(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  }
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

export function getStoredAuthToken(): string {
  try {
    return (localStorage.getItem(TOKEN_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function setStoredAuthToken(token: string): void {
  const clean = token.trim();
  try {
    if (clean) localStorage.setItem(TOKEN_KEY, clean);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function clearStoredAuthToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function getAuthToken(): string {
  if (IS_DEMO) return "demo-no-auth";
  return getStoredAuthToken();
}

export function isReadOnlyNote(note: NoteSummary | undefined): boolean {
  if (!note) return false;
  return !!note.protected || (!!note.owner && note.owner !== getGuestId());
}

function buildAuthHeaders(
  extra?: Record<string, string>,
  tokenOverride?: string,
): Record<string, string> {
  const token = tokenOverride !== undefined ? tokenOverride.trim() : getAuthToken();
  const headers: Record<string, string> = {
    "x-client-version": CLIENT_BUILD_ID,
    ...extra,
  };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  if (IS_DEMO) headers["x-guest-id"] = getGuestId();
  return headers;
}

function resolveApiUrl(path: string): string {
  return path.startsWith("/api") ? API_BASE + path.slice(4) : path;
}

function encodeNotePath(slug: string): string {
  return "/api/notes/" + slug.split("/").map(encodeURIComponent).join("/");
}

async function parseApiError(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as {
      error?: string;
      message?: string;
      serverUpdated?: number;
      serverBuildId?: string;
    };
    const msg = parsed.message || parsed.error || `${res.status}`;
    return new ApiError(res.status, msg, {
      code: parsed.error || "",
      serverUpdated: parsed.serverUpdated,
      serverBuildId: parsed.serverBuildId,
    });
  } catch {
    return new ApiError(res.status, `${res.status} ${text}`.trim());
  }
}

async function requestJson<T>(
  method: string,
  path: string,
  body?: unknown,
  options?: { signal?: AbortSignal; keepalive?: boolean; skipAuth?: boolean },
): Promise<T> {
  const headers = options?.skipAuth
    ? { "x-client-version": CLIENT_BUILD_ID }
    : buildAuthHeaders({ "content-type": "application/json" });
  const res = await fetch(resolveApiUrl(path), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: options?.signal,
    keepalive: options?.keepalive,
  });
  if (!res.ok) {
    if (res.status === 401 && !options?.skipAuth) {
      notifyAuthExpired();
    }
    throw await parseApiError(res);
  }
  return (await res.json()) as T;
}

export const notesApi = {
  async checkAuthStatus(tokenOverride?: string, signal?: AbortSignal): Promise<AuthStatusResponse> {
    if (IS_DEMO) {
      return { authRequired: false, authenticated: true };
    }
    const headers = buildAuthHeaders(undefined, tokenOverride);
    const res = await fetch(resolveApiUrl("/api/auth/status"), {
      method: "GET",
      headers,
      signal,
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<AuthStatusResponse>;
      return {
        authRequired: data.authRequired !== false,
        authenticated: Boolean(data.authenticated),
      };
    }
    // 兼容尚未升级 /api/auth/status 路由的旧版后端：降级探测 /api/notes
    if (res.status === 404) {
      const probe = await fetch(resolveApiUrl("/api/notes"), {
        method: "GET",
        headers,
        signal,
      });
      if (probe.ok) return { authRequired: !IS_DEMO, authenticated: true };
      if (probe.status === 401) return { authRequired: true, authenticated: false };
      throw await parseApiError(probe);
    }
    throw await parseApiError(res);
  },

  getVersion(signal?: AbortSignal): Promise<{ buildId: string }> {
    return requestJson<{ buildId: string }>("GET", "/api/version", undefined, {
      signal,
      skipAuth: true,
    });
  },

  listNotes(signal?: AbortSignal): Promise<NoteSummary[]> {
    return requestJson<NoteSummary[]>("GET", "/api/notes", undefined, { signal });
  },

  listFolders(signal?: AbortSignal): Promise<string[]> {
    return requestJson<string[]>("GET", "/api/folders", undefined, { signal });
  },

  createFolder(dir: string, signal?: AbortSignal): Promise<CreateFolderResponse> {
    return requestJson<CreateFolderResponse>("POST", "/api/folders", { dir }, { signal });
  },

  searchNotes(query: string, signal?: AbortSignal): Promise<GlobalSearchResponse> {
    return requestJson<GlobalSearchResponse>(
      "GET",
      `/api/search?q=${encodeURIComponent(query)}`,
      undefined,
      { signal },
    );
  },

  getTreeMarkers(signal?: AbortSignal): Promise<TreeMarkersPayload> {
    return requestJson<TreeMarkersPayload>("GET", "/api/tree-markers", undefined, { signal });
  },

  saveTreeMarkers(
    payload: { folded: string[]; starred: string[] },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; folded: string[]; starred: string[]; initialized: boolean }> {
    return requestJson("PUT", "/api/tree-markers", payload, { signal });
  },

  getTemplates(signal?: AbortSignal): Promise<TemplatesPayload> {
    return requestJson<TemplatesPayload>("GET", "/api/templates", undefined, { signal });
  },

  saveTemplates(
    payload: { templates: StoredTemplateItem[]; defaultTemplateId: string },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean } & TemplatesPayload> {
    return requestJson("PUT", "/api/templates", payload, { signal });
  },

  getNote(slug: string, signal?: AbortSignal): Promise<NoteDetail> {
    return requestJson<NoteDetail>("GET", encodeNotePath(slug), undefined, { signal });
  },

  saveNote(
    slug: string,
    payload: SaveNotePayload,
    options?: { signal?: AbortSignal; keepalive?: boolean },
  ): Promise<SaveNoteResponse> {
    return requestJson<SaveNoteResponse>("PUT", encodeNotePath(slug), payload, options);
  },

  deleteNote(slug: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>("DELETE", encodeNotePath(slug), undefined, { signal });
  },

  renameNote(
    from: string,
    to: string,
    title?: string,
    signal?: AbortSignal,
  ): Promise<RenameNoteResponse> {
    return requestJson<RenameNoteResponse>(
      "POST",
      "/api/notes/rename",
      { from, to, title },
      { signal },
    );
  },

  renameFolder(
    from: string,
    to: string,
    signal?: AbortSignal,
  ): Promise<RenameFolderResponse> {
    return requestJson<RenameFolderResponse>(
      "POST",
      "/api/folders/rename",
      { from, to },
      { signal },
    );
  },

  deleteFolder(dir: string, signal?: AbortSignal): Promise<DeleteFolderResponse> {
    return requestJson<DeleteFolderResponse>(
      "POST",
      "/api/folders/delete",
      { dir },
      { signal },
    );
  },

  publishNote(payload: PublishPayload, signal?: AbortSignal): Promise<PublishResponse> {
    return requestJson<PublishResponse>("POST", "/api/publish", payload, { signal });
  },

  unpublishNote(slug: string, signal?: AbortSignal): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(
      "POST",
      "/api/unpublish/" + slug.split("/").map(encodeURIComponent).join("/"),
      undefined,
      { signal },
    );
  },

  setPinned(slug: string, pinned: boolean, signal?: AbortSignal): Promise<PinNoteResponse> {
    return requestJson<PinNoteResponse>("POST", "/api/notes/pin", { slug, pinned }, { signal });
  },

  setProtected(
    slug: string,
    isProtected: boolean,
    token?: string,
    signal?: AbortSignal,
  ): Promise<ProtectNoteResponse> {
    return requestJson<ProtectNoteResponse>(
      "POST",
      "/api/notes/protect",
      { slug, protected: isProtected, token },
      { signal },
    );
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
      if (res.status === 401) {
        notifyAuthExpired();
      }
      throw await parseApiError(res);
    }
    return (await res.json()) as UploadAssetResponse;
  },
};
