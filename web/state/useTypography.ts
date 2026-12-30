import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_TYPOGRAPHY_CONFIG,
  normalizeSiteConfig,
  normalizeTypographyConfig,
  resolveTypographyCssVars,
  type SiteTypographyConfig,
} from "@shared/site-config";
import { notesApi } from "../api/notesApi";

const TYPOGRAPHY_STORAGE_KEY = "tydora-typography-v1";

function loadStoredTypography(): SiteTypographyConfig {
  try {
    const raw = localStorage.getItem(TYPOGRAPHY_STORAGE_KEY);
    if (raw) {
      return normalizeTypographyConfig(JSON.parse(raw));
    }
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_TYPOGRAPHY_CONFIG };
}

export function applyTypographyToDocument(config: SiteTypographyConfig): void {
  const clean = normalizeTypographyConfig(config);
  const root = document.documentElement;
  root.dataset.hrStyle = clean.hrStyle;
  root.dataset.headingUnderline = clean.headingUnderline ? "1" : "0";
  const vars = resolveTypographyCssVars(clean);
  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }
}

export function useTypography(options?: { canSyncServer?: boolean }) {
  const canSyncServer = options?.canSyncServer ?? true;
  const [typography, setTypography] = useState<SiteTypographyConfig>(loadStoredTypography);
  const [preview, setPreview] = useState<SiteTypographyConfig | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    notesApi
      .getSiteConfig(ac.signal)
      .then((cfg) => {
        const clean = normalizeSiteConfig(cfg).typography;
        setTypography(clean);
        try {
          localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(clean));
        } catch {
          /* ignore */
        }
      })
      .catch(() => {
        /* 离线或未登录时沿用本地缓存 */
      });
    return () => ac.abort();
  }, [canSyncServer]);

  const effective = preview || typography;
  useEffect(() => {
    applyTypographyToDocument(effective);
  }, [effective]);

  const saveTypography = useCallback(
    async (
      next: SiteTypographyConfig,
      allowServerSync = canSyncServer,
    ): Promise<{ ok: boolean; syncedServer: boolean; error?: string }> => {
      const clean = normalizeTypographyConfig(next);
      setTypography(clean);
      setPreview(null);
      try {
        localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(clean));
      } catch {
        /* ignore */
      }
      if (!allowServerSync) {
        return { ok: true, syncedServer: false };
      }
      setSaving(true);
      try {
        const curSite = normalizeSiteConfig(await notesApi.getSiteConfig());
        const saved = await notesApi.saveSiteConfig({ ...curSite, typography: clean });
        const synced = normalizeSiteConfig(saved).typography;
        setTypography(synced);
        try {
          localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(synced));
        } catch {
          /* ignore */
        }
        return { ok: true, syncedServer: true };
      } catch (err) {
        return {
          ok: false,
          syncedServer: false,
          error: err instanceof Error && err.message ? err.message : "保存排版样式失败",
        };
      } finally {
        setSaving(false);
      }
    },
    [canSyncServer],
  );

  return {
    typography,
    savingTypography: saving,
    setPreviewTypography: setPreview,
    saveTypography,
  };
}
