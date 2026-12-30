/**
 * 强类型笔记 API 客户端（支持 AbortSignal、keepalive、前端构建版本校验与乐观锁冲突解析）。
 */

import type { SiteThemeConfig } from "@shared/themes";
import type { SiteConfig } from "@shared/site-config";
const LEGACY_TOKEN_KEY = "tydora-blog-token";
const LEGACY_GUEST_KEY = "tydora-demo-guest";

export const CLIENT_BUILD_ID: string =
  typeof __TYDORA_BUILD_ID__ === "string" && __TYDORA_BUILD_ID__
    ? __TYDORA_BUILD_ID__
    : "dev";

export const IS_DEMO =
  typeof location !== "undefined" && location.pathname.startsWith("/demo/");
export const API_BASE = IS_DEMO ? "/demo/api" : "/api";
export const ASSETS_BASE = IS_DEMO ? "/demo/assets" : "/assets";
export const BLOG_FRONTEND_URL = IS_DEMO ? "/demo/" : "/";

/** 构造已发布文章的前台 URL（与服务端 postHref 逐段 encodeURIComponent 保持一致） */
export function buildPostFrontendUrl(slug: string): string {
  const clean = slug.trim();
  if (!clean) return BLOG_FRONTEND_URL;
  const prefix = BLOG_FRONTEND_URL.replace(/\/+$/, "");
  const encoded = clean
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${prefix}/${encoded}.html`;
}

// 图片 /assets/ 前缀显示层映射（与 WebEditor renderHTML 约定保持一致）
if (typeof window !== "undefined") {
  (window as unknown as { __blogAssetsBase?: string }).__blogAssetsBase = ASSETS_BASE;
}

export function resolveAssetUrl(url: string): string {
  return url.startsWith("/assets/") ? ASSETS_BASE + url.slice(7) : url;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly reason?: string;
  readonly serverUpdated?: number;
  readonly serverRevision?: number;
  readonly serverDocId?: string;
  readonly serverBuildId?: string;

  constructor(
    status: number,
    message: string,
    extra?: {
      code?: string;
      reason?: string;
      serverUpdated?: number;
      serverRevision?: number;
      serverDocId?: string;
      serverBuildId?: string;
    },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = extra?.code || "";
    this.reason = extra?.reason;
    this.serverUpdated = extra?.serverUpdated;
    this.serverRevision = extra?.serverRevision;
    this.serverDocId = extra?.serverDocId;
    this.serverBuildId = extra?.serverBuildId;
  }
}

export interface NoteSummary {
  slug: string;
  title: string;
  displayTitle?: string;
  updated: number;
  published: boolean;
  pinned?: boolean;
  pinnedAt?: number;
  protected?: boolean;
  encrypted?: boolean;
  canEdit?: boolean;
  isMine?: boolean;
  owner?: string;
}

export interface NoteDetail {
  slug: string;
  title: string;
  displayTitle?: string;
  md: string;
  created?: number;
  updated?: number;
  revision?: number;
  docId?: string;
  encrypted?: boolean;
  locked?: boolean;
  canEdit?: boolean;
}

export interface CreateNotePayload {
  slug: string;
  title: string;
  md: string;
}

export interface CreateNoteResponse {
  ok: boolean;
  slug: string;
  title: string;
  created: number;
  updated: number;
  revision: number;
  docId: string;
}

export interface SaveNotePayload {
  title: string;
  md: string;
  expectedRevision: number;
  expectedDocId: string;
}

export interface SaveNoteResponse {
  ok: boolean;
  updated?: number;
  revision?: number;
  docId?: string;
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
  revision?: number;
  docId?: string;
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
  displayTitle?: string;
  metadataTitle?: string;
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

export interface AssetSummary {
  name: string;
  filename: string;
  kind: "image" | "paper";
  url: string;
  size: number;
  updated: number;
  usedBy: string[];
}

export interface UploadPaperResponse {
  ok: boolean;
  url: string;
  name: string;
  paperId: string;
  pdfHash: string;
  size: number;
}

export type PaperImportSource = "iacr" | "arxiv" | "doi";

export interface ResolvedPaperMetadata {
  source: PaperImportSource;
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  doi: string;
  arxivId: string;
  eprintId: string;
  pdfAvailable: boolean;
}

export interface AuthStatusResponse {
  authRequired: boolean;
  authenticated: boolean;
  isAdmin?: boolean;
}

export const AUTH_EXPIRED_EVENT = "tydora-auth-expired";

function notifyAuthExpired(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  }
}

/** 清理历史版本遗留在 localStorage 中的客户端访客 ID（现由服务端 HttpOnly 签名 Cookie 托管） */
export function purgeLegacyClientKeys(): void {
  try {
    localStorage.removeItem(LEGACY_GUEST_KEY);
  } catch {
    /* ignore */
  }
}

/** 一次性读取并清除历史明文 Token（供平滑升级至 HttpOnly 会话 Cookie，避免同源 XSS 窃取） */
export function consumeLegacyAuthToken(): string {
  try {
    const raw = (localStorage.getItem(LEGACY_TOKEN_KEY) || "").trim();
    if (raw) localStorage.removeItem(LEGACY_TOKEN_KEY);
    return raw;
  } catch {
    return "";
  }
}

export function clearStoredAuthToken(): void {
  try {
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function isReadOnlyNote(note: NoteSummary | undefined): boolean {
  if (!note) return false;
  if (typeof note.canEdit === "boolean") return !note.canEdit;
  return !!note.protected;
}

export function getNoteDisplayTitle(note: {
  slug: string;
  title?: string | null;
  displayTitle?: string | null;
}): string {
  const displayTitle = note.displayTitle?.trim();
  if (displayTitle) return displayTitle;
  const metadataTitle = note.title?.trim();
  if (metadataTitle) return metadataTitle;
  return note.slug.split("/").pop()?.trim() || "未命名文章";
}

function buildAuthHeaders(
  extra?: Record<string, string>,
  tokenOverride?: string,
): Record<string, string> {
  const token = tokenOverride !== undefined ? tokenOverride.trim() : "";
  const headers: Record<string, string> = {
    "x-client-version": CLIENT_BUILD_ID,
    ...extra,
  };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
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
      reason?: string;
      message?: string;
      serverUpdated?: number;
      serverRevision?: number;
      serverDocId?: string;
      serverBuildId?: string;
    };
    const msg = parsed.message || parsed.error || `${res.status}`;
    return new ApiError(res.status, msg, {
      code: parsed.error || "",
      reason: parsed.reason,
      serverUpdated: parsed.serverUpdated,
      serverRevision: parsed.serverRevision,
      serverDocId: parsed.serverDocId,
      serverBuildId: parsed.serverBuildId,
    });
  } catch {
    return new ApiError(res.status, `${res.status} ${text}`.trim());
  }
}

const NOTE_UNLOCK_STORAGE_KEY = IS_DEMO ? "tydora-demo-note-unlocks" : "tydora-note-unlocks";
const NOTE_UNLOCK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const noteUnlockTokens = new Map<string, { token: string; exp: number }>();

function loadStoredNoteUnlocks(): void {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(NOTE_UNLOCK_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { token?: string; exp?: number }>;
    const now = Date.now();
    let pruned = false;
    for (const [slug, item] of Object.entries(parsed || {})) {
      if (typeof item?.token === "string" && item.token && typeof item?.exp === "number" && item.exp > now) {
        noteUnlockTokens.set(slug, { token: item.token, exp: item.exp });
      } else {
        pruned = true;
      }
    }
    if (pruned) persistStoredNoteUnlocks();
  } catch {
    /* ignore */
  }
}

function persistStoredNoteUnlocks(): void {
  if (typeof window === "undefined") return;
  try {
    const now = Date.now();
    const out: Record<string, { token: string; exp: number }> = {};
    for (const [slug, item] of noteUnlockTokens.entries()) {
      if (item.exp > now) out[slug] = item;
      else noteUnlockTokens.delete(slug);
    }
    if (Object.keys(out).length === 0) localStorage.removeItem(NOTE_UNLOCK_STORAGE_KEY);
    else localStorage.setItem(NOTE_UNLOCK_STORAGE_KEY, JSON.stringify(out));
  } catch {
    /* ignore */
  }
}

loadStoredNoteUnlocks();

export function setNoteUnlockToken(slug: string, token: string | null): void {
  if (!slug) return;
  if (token) {
    noteUnlockTokens.set(slug, { token, exp: Date.now() + NOTE_UNLOCK_TTL_MS });
  } else {
    noteUnlockTokens.delete(slug);
  }
  persistStoredNoteUnlocks();
}

export function getNoteUnlockToken(slug: string): string {
  const entry = noteUnlockTokens.get(slug);
  if (!entry) return "";
  if (entry.exp <= Date.now()) {
    noteUnlockTokens.delete(slug);
    persistStoredNoteUnlocks();
    return "";
  }
  return entry.token;
}

async function requestJson<T>(
  method: string,
  path: string,
  body?: unknown,
  options?: { signal?: AbortSignal; keepalive?: boolean; skipAuth?: boolean; extraHeaders?: Record<string, string> },
): Promise<T> {
  const headers = options?.skipAuth
    ? { "x-client-version": CLIENT_BUILD_ID, ...options?.extraHeaders }
    : buildAuthHeaders({ "content-type": "application/json", ...options?.extraHeaders });
  const res = await fetch(resolveApiUrl(path), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
    signal: options?.signal,
    keepalive: options?.keepalive,
    priority: "high",
  } as RequestInit & { priority?: "high" | "low" | "auto" });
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
      purgeLegacyClientKeys();
      return { authRequired: false, authenticated: true };
    }
    const headers = buildAuthHeaders(undefined, tokenOverride);
    const res = await fetch(resolveApiUrl("/api/auth/status"), {
      method: "GET",
      headers,
      credentials: "same-origin",
      signal,
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<AuthStatusResponse>;
      return {
        authRequired: data.authRequired !== false,
        authenticated: Boolean(data.authenticated),
        isAdmin: Boolean(data.isAdmin),
      };
    }
    if (res.status === 404) {
      const probe = await fetch(resolveApiUrl("/api/notes"), {
        method: "GET",
        headers,
        credentials: "same-origin",
        signal,
      });
      if (probe.ok) return { authRequired: !IS_DEMO, authenticated: true };
      if (probe.status === 401) return { authRequired: true, authenticated: false };
      throw await parseApiError(probe);
    }
    throw await parseApiError(res);
  },

  async login(token: string, signal?: AbortSignal): Promise<AuthStatusResponse> {
    const res = await fetch(resolveApiUrl("/api/auth/login"), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-client-version": CLIENT_BUILD_ID,
      },
      credentials: "same-origin",
      body: JSON.stringify({ token: token.trim() }),
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) {
        return { authRequired: true, authenticated: false };
      }
      throw await parseApiError(res);
    }
    const data = (await res.json()) as Partial<AuthStatusResponse>;
    clearStoredAuthToken();
    return {
      authRequired: data.authRequired !== false,
      authenticated: Boolean(data.authenticated),
      isAdmin: Boolean(data.isAdmin),
    };
  },

  async getAdminStatus(signal?: AbortSignal): Promise<AuthStatusResponse> {
    const res = await fetch(resolveApiUrl("/api/auth/status"), {
      method: "GET",
      headers: buildAuthHeaders(),
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) {
      return { authRequired: !IS_DEMO, authenticated: IS_DEMO, isAdmin: false };
    }
    const data = (await res.json()) as Partial<AuthStatusResponse>;
    return {
      authRequired: data.authRequired !== false,
      authenticated: Boolean(data.authenticated),
      isAdmin: Boolean(data.isAdmin),
    };
  },

  async logout(): Promise<void> {
    clearStoredAuthToken();
    await fetch(resolveApiUrl("/api/auth/logout"), {
      method: "POST",
      headers: { "x-client-version": CLIENT_BUILD_ID },
      credentials: "same-origin",
    }).catch(() => {
      // 忽略网络错误，本地仍退回登录页
    });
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
    const token = getNoteUnlockToken(slug);
    return requestJson<NoteDetail>("GET", encodeNotePath(slug), undefined, {
      signal,
      ...(token ? { extraHeaders: { "x-note-unlock": token } } : {}),
    });
  },

  createNote(payload: CreateNotePayload, signal?: AbortSignal): Promise<CreateNoteResponse> {
    return requestJson<CreateNoteResponse>("POST", "/api/notes", payload, { signal });
  },

  saveNote(
    slug: string,
    payload: SaveNotePayload,
    options?: { signal?: AbortSignal; keepalive?: boolean },
  ): Promise<SaveNoteResponse> {
    const token = getNoteUnlockToken(slug);
    return requestJson<SaveNoteResponse>("PUT", encodeNotePath(slug), payload, {
      ...options,
      ...(token ? { extraHeaders: { "x-note-unlock": token } } : {}),
    });
  },

  setNoteEncryption(
    slug: string,
    encrypted: boolean,
    password?: string,
    publicTitle?: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; slug: string; encrypted: boolean; publicTitle?: string; unlockToken?: string }> {
    return requestJson(
      "POST",
      "/api/notes/encrypt",
      {
        slug,
        encrypted,
        ...(password !== undefined ? { password } : {}),
        ...(publicTitle !== undefined ? { publicTitle } : {}),
      },
      { signal },
    );
  },

  unlockNote(
    slug: string,
    password: string,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; unlockToken: string; note: NoteDetail }> {
    return requestJson("POST", "/api/notes/unlock", { slug, password }, { signal });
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
    signal?: AbortSignal,
  ): Promise<ProtectNoteResponse> {
    return requestJson<ProtectNoteResponse>(
      "POST",
      "/api/notes/protect",
      { slug, protected: isProtected },
      { signal },
    );
  },

  async listAssets(signal?: AbortSignal): Promise<AssetSummary[]> {
    const res = await requestJson<{ assets: AssetSummary[] }>("GET", "/api/assets", undefined, { signal });
    return Array.isArray(res.assets) ? res.assets : [];
  },

  async deleteAsset(
    name: string,
    options?: { force?: boolean; signal?: AbortSignal },
  ): Promise<{ ok: true; deleted: string }> {
    const encoded = name.split("/").map((seg) => encodeURIComponent(seg)).join("/");
    const query = options?.force ? "?force=1" : "";
    return requestJson<{ ok: true; deleted: string }>("DELETE", `/api/assets/${encoded}${query}`, undefined, {
      signal: options?.signal,
    });
  },

  async uploadAsset(file: File, signal?: AbortSignal): Promise<UploadAssetResponse> {
    const res = await fetch(resolveApiUrl("/api/assets"), {
      method: "POST",
      headers: buildAuthHeaders({
        "content-type": file.type || "application/octet-stream",
        "x-filename": encodeURIComponent(file.name || "image.png"),
      }),
      credentials: "same-origin",
      body: file,
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) notifyAuthExpired();
      throw await parseApiError(res);
    }
    return (await res.json()) as UploadAssetResponse;
  },

  async uploadPaperPdf(slug: string, file: File, signal?: AbortSignal): Promise<UploadPaperResponse> {
    const res = await fetch(resolveApiUrl("/api/assets/paper"), {
      method: "POST",
      headers: buildAuthHeaders({
        "content-type": file.type || "application/pdf",
        "x-filename": encodeURIComponent(file.name || "paper.pdf"),
        "x-note-slug": encodeURIComponent(slug),
      }),
      credentials: "same-origin",
      body: file,
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) notifyAuthExpired();
      throw await parseApiError(res);
    }
    return (await res.json()) as UploadPaperResponse;
  },

  async resolvePaperMetadata(query: string, signal?: AbortSignal): Promise<ResolvedPaperMetadata> {
    const res = await fetch(resolveApiUrl("/api/papers/resolve"), {
      method: "POST",
      headers: buildAuthHeaders({ "content-type": "application/json" }),
      credentials: "same-origin",
      body: JSON.stringify({ query }),
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) notifyAuthExpired();
      throw await parseApiError(res);
    }
    const data = (await res.json()) as { ok: boolean; paper: ResolvedPaperMetadata };
    return data.paper;
  },

  async importPaperPdf(
    slug: string,
    source: "iacr" | "arxiv",
    id: string,
    signal?: AbortSignal,
  ): Promise<UploadPaperResponse> {
    const res = await fetch(resolveApiUrl("/api/assets/paper/import"), {
      method: "POST",
      headers: buildAuthHeaders({ "content-type": "application/json" }),
      credentials: "same-origin",
      body: JSON.stringify({ slug, source, id }),
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) notifyAuthExpired();
      throw await parseApiError(res);
    }
    return (await res.json()) as UploadPaperResponse;
  },

  async getThemes(signal?: AbortSignal): Promise<SiteThemeConfig> {
    const res = await fetch(resolveApiUrl("/api/themes"), {
      method: "GET",
      headers: buildAuthHeaders(),
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) notifyAuthExpired();
      throw await parseApiError(res);
    }
    return (await res.json()) as SiteThemeConfig;
  },

  async saveThemes(config: SiteThemeConfig, signal?: AbortSignal): Promise<SiteThemeConfig> {
    const res = await fetch(resolveApiUrl("/api/themes"), {
      method: "PUT",
      headers: buildAuthHeaders({ "content-type": "application/json" }),
      credentials: "same-origin",
      body: JSON.stringify(config),
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) notifyAuthExpired();
      throw await parseApiError(res);
    }
    return (await res.json()) as SiteThemeConfig;
  },

  async getSiteConfig(signal?: AbortSignal): Promise<SiteConfig> {
    const res = await fetch(resolveApiUrl("/api/site-config"), {
      method: "GET",
      headers: buildAuthHeaders(),
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) notifyAuthExpired();
      throw await parseApiError(res);
    }
    return (await res.json()) as SiteConfig;
  },

  async saveSiteConfig(config: SiteConfig, signal?: AbortSignal): Promise<SiteConfig> {
    const res = await fetch(resolveApiUrl("/api/site-config"), {
      method: "PUT",
      headers: buildAuthHeaders({ "content-type": "application/json" }),
      credentials: "same-origin",
      body: JSON.stringify(config),
      signal,
    });
    if (!res.ok) {
      if (res.status === 401) notifyAuthExpired();
      throw await parseApiError(res);
    }
    return (await res.json()) as SiteConfig;
  },
};

import { SLIDE_LAYOUTS, SLIDE_CLASS_NAMES, isValidSlideBackground, type SlideLayout, type SlideClassName } from "@shared/slides-format";

export interface RenderedSlide {
  index: number;
  id: string;
  startLine: number;
  layout: SlideLayout;
  className?: SlideClassName;
  background?: string;
  html: string;
}
interface Diagnostic {
  code: string;
  severity: "error" | "warning";
  line?: number;
  page?: number;
  reason: string;
  remedy: string;
}
export interface RenderedDeck {
  theme: "light" | "dark";
  slides: RenderedSlide[];
  warnings: Diagnostic[];
}

function validDiagnostic(d: Diagnostic) {
  return d && typeof d.code === "string" && ["error", "warning"].includes(d.severity)
    && typeof d.reason === "string" && typeof d.remedy === "string"
    && [d.line, d.page].every(n => n === undefined || (Number.isSafeInteger(n) && n > 0));
}

async function slideRequest(route: "render" | "pdf", body: unknown, signal: AbortSignal) {
  const res = await fetch(API_BASE + "/slides/" + route, {
    method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
    headers: buildAuthHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(body), signal,
  });
  if (res.ok) return res;
  const data = await res.json().catch(() => null);
  const diagnostics: Diagnostic[] = Array.isArray(data?.diagnostics) ? data.diagnostics.filter(validDiagnostic) : [];
  const messages: Record<number, string> = {
    401: "请重新登录后重试", 413: "文件过大，请压缩图片或拆分讲稿", 426: "请刷新页面后重试",
    429: "操作频繁，请稍后重试", 503: "打印服务暂不可用，请稍后重试", 504: "打印超时，请稍后重试",
  };
  const errors = diagnostics.filter(d => d.severity === "error");
  throw new ApiError(res.status, errors.map(d =>
    (d.page ? "第 " + d.page + " 页" : d.line ? "第 " + d.line + " 行" : "") + d.reason + d.remedy
  ).join("；") || messages[res.status] || "导出请求失败，请检查稿件后重试", { code: errors[0]?.code });
}

export async function renderSlides(markdown: string, resolvedTheme: RenderedDeck["theme"], signal: AbortSignal) {
  const res = await slideRequest("render", { markdown, resolvedTheme }, signal);
  const deck: RenderedDeck = await res.json();
  if (!deck || !["light", "dark"].includes(deck.theme) || !Array.isArray(deck.slides) || !deck.slides.length
    || !deck.slides.every((s, i) => s && s.index === i && s.id === "slide-" + (i + 1)
      && Number.isSafeInteger(s.startLine) && s.startLine > 0 && typeof s.html === "string"
      && SLIDE_LAYOUTS.includes(s.layout) && (s.className === undefined || SLIDE_CLASS_NAMES.includes(s.className))
      && (s.background === undefined || (typeof s.background === "string" && isValidSlideBackground(s.background))))
    || !Array.isArray(deck.warnings) || !deck.warnings.every(d => validDiagnostic(d) && d.code === "EMPTY_SLIDE" && d.severity === "warning"))
    throw new ApiError(502, "渲染响应不完整，请刷新后重试");
  return deck;
}

export async function requestSlidePdf(job: import("@shared/slides-export").PrintJob, signal: AbortSignal) {
  const res = await slideRequest("pdf", job, signal);
  const blob = await res.blob();
  if (blob.type !== "application/pdf" || await blob.slice(0, 5).text() !== "%PDF-"
    || !(await blob.slice(-64).text()).trimEnd().endsWith("%%EOF"))
    throw new ApiError(502, "PDF 响应不完整，请重试");
  return blob;
}
