import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BUILTIN_THEMES,
  DARK_DEFAULT_CODE_VARS,
  DEFAULT_SITE_THEME_CONFIG,
  DEFAULT_THEME_PAIR,
  LEGACY_BLOG_THEME_KEY,
  LEGACY_WEB_THEME_KEY,
  LIGHT_DEFAULT_CODE_VARS,
  MAX_CUSTOM_THEMES,
  THEME_BLOG_SNAPSHOT_KEY,
  THEME_DEMO_BLOG_SNAPSHOT_KEY,
  THEME_DEMO_EDIT_SNAPSHOT_KEY,
  THEME_DEMO_STORAGE_KEY,
  THEME_EDIT_SNAPSHOT_KEY,
  THEME_STORAGE_KEY,
  findThemeById,
  normalizeCustomTheme,
  normalizeSiteThemeConfig,
  resolveThemeCssVars,
  type SiteThemeConfig,
  type ThemeDefinition,
  type ThemeMode,
  type ThemePairConfig,
  type UserThemePreference,
} from "@shared/themes";
import { IS_DEMO, notesApi } from "../api/notesApi";

export { DARK_DEFAULT_CODE_VARS as DARK_CODE_VARS, LIGHT_DEFAULT_CODE_VARS as LIGHT_CODE_VARS };
export type ThemeId = string;

export interface ThemeCommitPayload {
  customThemes: ThemeDefinition[];
  workbench: ThemePairConfig;
  frontend: ThemePairConfig;
}

export const THEME_OPTIONS: ReadonlyArray<{
  id: ThemeId;
  label: string;
  isDark: boolean;
  bg: string;
  accent: string;
  desc: string;
}> = BUILTIN_THEMES.map((t) => ({
  id: t.id,
  label: t.label,
  isDark: t.mode === "dark",
  bg: t.colors.bgPrimary,
  accent: t.colors.accent,
  desc: t.desc,
}));

const APPLIED_VAR_KEYS = Object.keys(resolveThemeCssVars(BUILTIN_THEMES[0]));
const PREF_STORAGE_KEY = IS_DEMO ? THEME_DEMO_STORAGE_KEY : THEME_STORAGE_KEY;
const EDIT_SNAPSHOT_KEY = IS_DEMO ? THEME_DEMO_EDIT_SNAPSHOT_KEY : THEME_EDIT_SNAPSHOT_KEY;
const BLOG_SNAPSHOT_KEY = IS_DEMO ? THEME_DEMO_BLOG_SNAPSHOT_KEY : THEME_BLOG_SNAPSHOT_KEY;

function normalizePair(raw: unknown, fallback: ThemePairConfig): ThemePairConfig {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    lightThemeId:
      typeof obj.lightThemeId === "string" && obj.lightThemeId ? obj.lightThemeId : fallback.lightThemeId,
    darkThemeId:
      typeof obj.darkThemeId === "string" && obj.darkThemeId ? obj.darkThemeId : fallback.darkThemeId,
  };
}

function hasStoredPreference(): boolean {
  try {
    return Boolean(localStorage.getItem(PREF_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function loadStoredThemePreference(): UserThemePreference {
  try {
    const raw = localStorage.getItem(PREF_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const localCustomThemes = Array.isArray(parsed.localCustomThemes)
        ? parsed.localCustomThemes
            .map((item) => normalizeCustomTheme(item))
            .filter((item): item is ThemeDefinition => Boolean(item))
            .slice(0, MAX_CUSTOM_THEMES)
        : [];

      // 新结构：workbench + frontend 分别配置浅色/深色/跟随系统
      if (parsed.workbench && typeof parsed.workbench === "object") {
        const wb = normalizePair(parsed.workbench, DEFAULT_THEME_PAIR);
        const fe = parsed.frontend ? normalizePair(parsed.frontend, wb) : { ...wb };
        const wbScheme: ThemeMode = parsed.workbenchManualScheme === "light" ? "light" : "dark";
        const feScheme: ThemeMode = parsed.frontendManualScheme === "light" ? "light" : "dark";
        return {
          workbench: wb,
          frontend: fe,
          workbenchManualScheme: wbScheme,
          frontendManualScheme: feScheme,
          localCustomThemes,
        };
      }

      // 迁移旧版 v2（selection + lightThemeId + darkThemeId）
      const selection = typeof parsed.selection === "string" ? parsed.selection : "black-yellow";
      const lightId = typeof parsed.lightThemeId === "string" && parsed.lightThemeId ? parsed.lightThemeId : "white";
      const darkId = typeof parsed.darkThemeId === "string" && parsed.darkThemeId ? parsed.darkThemeId : "black-yellow";
      const selectedTheme = findThemeById(selection, localCustomThemes);
      const scheme: ThemeMode = selectedTheme?.mode === "light" ? "light" : "dark";
      const pair: ThemePairConfig = {
        lightThemeId: selectedTheme?.mode === "light" ? selectedTheme.id : lightId,
        darkThemeId: selectedTheme?.mode === "dark" ? selectedTheme.id : darkId,
      };
      return {
        workbench: { ...pair },
        frontend: { ...pair },
        workbenchManualScheme: scheme,
        frontendManualScheme: scheme,
        localCustomThemes,
      };
    }

    const legacy = IS_DEMO ? "" : (localStorage.getItem(LEGACY_WEB_THEME_KEY) || localStorage.getItem(LEGACY_BLOG_THEME_KEY));
    if (legacy) {
      const found = findThemeById(legacy);
      const isLight = found?.mode === "light" || legacy === "white";
      const pair: ThemePairConfig = {
        lightThemeId: isLight && found ? found.id : "white",
        darkThemeId: !isLight && found ? found.id : "black-yellow",
      };
      return {
        workbench: { ...pair },
        frontend: { ...pair },
        workbenchManualScheme: isLight ? "light" : "dark",
        frontendManualScheme: isLight ? "light" : "dark",
        localCustomThemes: [],
      };
    }
  } catch {
    /* ignore */
  }
  return {
    workbench: { ...DEFAULT_THEME_PAIR },
    frontend: { ...DEFAULT_THEME_PAIR },
    workbenchManualScheme: "dark",
    frontendManualScheme: "dark",
    localCustomThemes: [],
  };
}

export function loadStoredTheme(): ThemeId {
  const pref = loadStoredThemePreference();
  return pref.workbenchManualScheme === "light"
    ? pref.workbench.lightThemeId
    : pref.workbench.darkThemeId;
}

export function applyThemeDefinitionToDocument(
  theme: ThemeDefinition,
  snapshotKey: string | null = EDIT_SNAPSHOT_KEY,
): void {
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  root.style.colorScheme = theme.mode === "light" ? "light" : "dark";
  const vars = resolveThemeCssVars(theme);
  for (const key of APPLIED_VAR_KEYS) {
    if (vars[key] !== undefined) {
      root.style.setProperty(key, vars[key]);
    }
  }
  if (snapshotKey) {
    try {
      localStorage.setItem(
        snapshotKey,
        JSON.stringify({ id: theme.id, mode: theme.mode, vars }),
      );
    } catch {
      /* ignore */
    }
  }
}

export function applyThemeToDocument(themeId: ThemeId, customThemes: ReadonlyArray<ThemeDefinition> = []): void {
  const resolved = findThemeById(themeId, customThemes) || BUILTIN_THEMES[0];
  applyThemeDefinitionToDocument(resolved);
}

export function useTheme(options?: { canSyncServer?: boolean; onError?: (msg: string) => void }) {
  const canSyncServer = options?.canSyncServer ?? true;
  const onErrorRef = useRef(options?.onError);
  onErrorRef.current = options?.onError;

  const [pref, setPref] = useState<UserThemePreference>(loadStoredThemePreference);
  const [siteConfig, setSiteConfig] = useState<SiteThemeConfig>(DEFAULT_SITE_THEME_CONFIG);
  const [previewTheme, setPreviewTheme] = useState<ThemeDefinition | null>(null);
  const [savingSiteThemes, setSavingSiteThemes] = useState(false);

  // 启动时加载服务端主题库（自定义主题 + 前后台默认配置）
  useEffect(() => {
    const ac = new AbortController();
    notesApi
      .getThemes(ac.signal)
      .then((cfg) => {
        const clean = normalizeSiteThemeConfig(cfg);
        setSiteConfig(clean);
        if (IS_DEMO) {
          // Demo 前台主题始终以服务端为准；工作台配对保留本地偏好
          setPref((cur) => ({ ...cur, frontend: clean.frontend }));
        } else if (canSyncServer || !hasStoredPreference()) {
          // 管理员环境或本地尚无配置时，同步服务端保存的前后台主题配对
          setPref((cur) => ({
            ...cur,
            workbench: clean.workbench,
            frontend: clean.frontend,
            localCustomThemes: clean.customThemes,
          }));
        }
      })
      .catch(() => {
        /* 未登录或离线时静默回退内置 + 本地主题 */
      });
    return () => ac.abort();
  }, [canSyncServer]);

  // 合并服务端与本地自定义主题（同 ID 以服务端为准）
  const customThemes = useMemo(() => {
    const map = new Map<string, ThemeDefinition>();
    for (const t of pref.localCustomThemes || []) map.set(t.id, t);
    for (const t of siteConfig.customThemes) map.set(t.id, t);
    return Array.from(map.values());
  }, [pref.localCustomThemes, siteConfig.customThemes]);

  const allThemes = useMemo(() => [...BUILTIN_THEMES, ...customThemes], [customThemes]);

  const workbenchScheme: ThemeMode = pref.workbenchManualScheme;

  const activeTheme = useMemo<ThemeDefinition>(() => {
    const targetId =
      workbenchScheme === "light" ? pref.workbench.lightThemeId : pref.workbench.darkThemeId;
    return findThemeById(targetId, customThemes) || BUILTIN_THEMES[0];
  }, [workbenchScheme, pref.workbench.lightThemeId, pref.workbench.darkThemeId, customThemes]);

  const displayedTheme = previewTheme || activeTheme;

  // 应用当前主题（预览态不写 localStorage；常态写入快照与配置）
  useEffect(() => {
    if (previewTheme) {
      applyThemeDefinitionToDocument(previewTheme, null);
      return;
    }
    applyThemeDefinitionToDocument(activeTheme, EDIT_SNAPSHOT_KEY);
    try {
      localStorage.setItem(PREF_STORAGE_KEY, JSON.stringify(pref));
    } catch {
      /* ignore */
    }
  }, [activeTheme, previewTheme, pref]);

  // 白天/黑夜切换（仅在后台未开启「跟随系统」时由顶部栏触发）
  const toggleDayNight = useCallback(() => {
    setPref((cur) => ({
      ...cur,
      workbenchManualScheme: cur.workbenchManualScheme === "light" ? "dark" : "light",
    }));
  }, []);

  // 兼容登录页或旧入口的简单切换（按目标主题的明暗切到白天/黑夜）
  const setTheme = useCallback(
    (next: ThemeId) => {
      const found = findThemeById(next, customThemes);
      if (!found) return;
      setPref((cur) => ({
        ...cur,
        workbenchManualScheme: found.mode,
      }));
    },
    [customThemes],
  );

  // 点击设置页底部「保存」时统一提交自定义主题 + 后台主题 + 前台主题
  const commitThemeSettings = useCallback(
    async (payload: ThemeCommitPayload): Promise<{ ok: boolean; syncedServer: boolean; error?: string }> => {
      const cleanConfig = normalizeSiteThemeConfig({
        customThemes: payload.customThemes,
        workbench: payload.workbench,
        frontend: payload.frontend,
      });

      const nextPref: UserThemePreference = {
        ...pref,
        workbench: cleanConfig.workbench,
        frontend: cleanConfig.frontend,
        localCustomThemes: cleanConfig.customThemes,
      };
      setPref(nextPref);
      setSiteConfig(cleanConfig);
      setPreviewTheme(null);

      try {
        localStorage.setItem(PREF_STORAGE_KEY, JSON.stringify(nextPref));
        // 同步更新前台快照，减少切到前台时的首帧闪烁
        const feScheme: ThemeMode = nextPref.frontendManualScheme;
        const feTheme =
          findThemeById(
            feScheme === "light" ? cleanConfig.frontend.lightThemeId : cleanConfig.frontend.darkThemeId,
            cleanConfig.customThemes,
          ) || BUILTIN_THEMES[0];
        localStorage.setItem(
          BLOG_SNAPSHOT_KEY,
          JSON.stringify({ id: feTheme.id, mode: feTheme.mode, vars: resolveThemeCssVars(feTheme) }),
        );
      } catch {
        /* ignore */
      }

      if (!canSyncServer) {
        return { ok: true, syncedServer: false };
      }

      setSavingSiteThemes(true);
      try {
        const saved = await notesApi.saveThemes(cleanConfig);
        const normalized = normalizeSiteThemeConfig(saved);
        const frontendOnlySync = Boolean(
          (saved as SiteThemeConfig & { frontendOnlySync?: boolean }).frontendOnlySync,
        );
        setSiteConfig(normalized);
        if (frontendOnlySync) {
          setPref((cur) => ({ ...cur, frontend: normalized.frontend }));
        } else {
          setPref((cur) => ({
            ...cur,
            workbench: normalized.workbench,
            frontend: normalized.frontend,
            localCustomThemes: normalized.customThemes,
          }));
        }
        return { ok: true, syncedServer: true };
      } catch (err) {
        const message = (err as Error).message || "保存全站主题失败";
        onErrorRef.current?.(`保存全站主题失败：${message}`);
        return { ok: false, syncedServer: false, error: message };
      } finally {
        setSavingSiteThemes(false);
      }
    },
    [canSyncServer, pref],
  );

  return {
    theme: displayedTheme.id,
    activeTheme: displayedTheme,
    savedTheme: activeTheme,
    workbench: pref.workbench,
    frontend: pref.frontend,
    workbenchScheme,
    allThemes,
    customThemes,
    siteConfig,
    previewTheme,
    savingSiteThemes,
    setPreviewTheme,
    setTheme,
    toggleDayNight,
    commitThemeSettings,
  };
}
