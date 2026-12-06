import { useCallback, useEffect, useState } from "react";

export type ThemeId = "black-yellow" | "dark" | "white";

export const THEME_OPTIONS: ReadonlyArray<{
  id: ThemeId;
  label: string;
  isDark: boolean;
  bg: string;
  accent: string;
  desc: string;
}> = [
  { id: "black-yellow", label: "黑黄", isDark: true, bg: "#272729", accent: "#f6d679", desc: "深灰底 · 暖金强调" },
  { id: "dark", label: "暗夜", isDark: true, bg: "#1e1e2e", accent: "#89b4fa", desc: "夜色底 · 蔚蓝强调" },
  { id: "white", label: "浅白", isDark: false, bg: "#ffffff", accent: "#2563eb", desc: "纯白纸面 · 清爽蓝" },
];

const THEME_STORAGE_KEY = "tydora-web-theme";

export const DARK_CODE_VARS: Record<string, string> = {
  "--hljs-keyword": "#ff7b72",
  "--hljs-string": "#a5d6ff",
  "--hljs-comment": "#8b949e",
  "--hljs-number": "#79c0ff",
  "--hljs-built_in": "#ffa657",
};

export const LIGHT_CODE_VARS: Record<string, string> = {
  "--hljs-keyword": "#cf222e",
  "--hljs-string": "#0a3069",
  "--hljs-comment": "#6e7781",
  "--hljs-number": "#0550ae",
  "--hljs-built_in": "#953800",
};

export function loadStoredTheme(): ThemeId {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === "black-yellow" || raw === "dark" || raw === "white") return raw;
  } catch {
    /* ignore */
  }
  return "black-yellow";
}

export function applyThemeToDocument(theme: ThemeId): void {
  const root = document.documentElement;
  if (theme === "dark") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = theme;
  }
  const isLight = theme === "white";
  root.style.colorScheme = isLight ? "light" : "dark";
  const vars = isLight ? LIGHT_CODE_VARS : DARK_CODE_VARS;
  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }
}

export function useTheme() {
  const [theme, setThemeState] = useState<ThemeId>(loadStoredTheme);

  useEffect(() => {
    applyThemeToDocument(theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const setTheme = useCallback((next: ThemeId) => setThemeState(next), []);
  const cycleTheme = useCallback(() => {
    setThemeState((cur) => {
      const idx = THEME_OPTIONS.findIndex((o) => o.id === cur);
      return THEME_OPTIONS[(idx + 1) % THEME_OPTIONS.length].id;
    });
  }, []);

  return { theme, setTheme, cycleTheme };
}
