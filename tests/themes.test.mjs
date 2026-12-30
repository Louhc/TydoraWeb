import test from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_THEMES,
  evaluateThemeContrast,
  generateThemesCss,
  normalizeCustomTheme,
  normalizeSiteThemeConfig,
  parseThemeImportJson,
  resolveThemeCssVars,
} from "../server/dist/shared.mjs";

test("all 8 built-in themes pass WCAG 2.1 AA contrast and emit valid CSS vars", () => {
  assert.equal(BUILTIN_THEMES.length, 8);
  const darkCount = BUILTIN_THEMES.filter((t) => t.mode === "dark").length;
  const lightCount = BUILTIN_THEMES.filter((t) => t.mode === "light").length;
  assert.equal(darkCount, 4);
  assert.equal(lightCount, 4);

  for (const theme of BUILTIN_THEMES) {
    const report = evaluateThemeContrast(theme);
    assert.equal(
      report.ok,
      true,
      `Theme ${theme.id} failed WCAG AA: ${report.issues.join("; ")}`,
    );
    const vars = resolveThemeCssVars(theme);
    assert.match(vars["--accent-rgb"], /^\d+, \d+, \d+$/);
    assert.ok(vars["--content-max-width"].endsWith("px"));
    assert.ok(vars["--hljs-keyword"].startsWith("#"));
  }

  const css = generateThemesCss(BUILTIN_THEMES);
  for (const theme of BUILTIN_THEMES) {
    assert.ok(css.includes(`[data-theme="${theme.id}"]`), `CSS missing ${theme.id}`);
  }
});

test("normalizeCustomTheme and parseThemeImportJson reject built-in overwrites and sanitize inputs", () => {
  // Cannot overwrite built-in theme id
  assert.equal(
    normalizeCustomTheme({
      id: "black-yellow",
      label: "Hijack",
      mode: "dark",
      colors: { bgPrimary: "#000000", bgSecondary: "#111111", bgSurface: "#222222", textPrimary: "#ffffff", textSecondary: "#cccccc", accent: "#ffaa00" },
    }),
    null,
  );

  // Valid custom theme normalizes hex colors and presets
  const custom = normalizeCustomTheme({
    id: "Custom Sunset!",
    label: "暮色暖棕",
    desc: "自定义暖色",
    mode: "dark",
    colors: {
      bgPrimary: "#211",
      bgSecondary: "#1a1414",
      bgSurface: "#2d2424",
      textPrimary: "#f5e9dc",
      textSecondary: "#cbb9a8",
      accent: "#f59e0b",
    },
    fontPreset: "serif",
    radiusPreset: "soft",
    widthPreset: "wide",
  });
  assert.ok(custom);
  assert.equal(custom.id, "custom-sunset");
  assert.equal(custom.colors.bgPrimary, "#221111");
  assert.equal(custom.fontPreset, "serif");
  assert.equal(custom.widthPreset, "wide");
  const vars = resolveThemeCssVars(custom);
  assert.equal(vars["--content-max-width"], "880px");
  assert.equal(vars["--radius-code-block"], "12px");

  // Import JSON reassigns built-in id safely instead of failing
  const imported = parseThemeImportJson(
    JSON.stringify({
      id: "white",
      label: "导入浅色",
      mode: "light",
      colors: {
        bgPrimary: "#ffffff",
        bgSecondary: "#f3f4f6",
        bgSurface: "#e5e7eb",
        textPrimary: "#111827",
        textSecondary: "#374151",
        accent: "#2563eb",
      },
    }),
  );
  assert.equal(imported.length, 1);
  assert.notEqual(imported[0].id, "white");
  assert.equal(imported[0].label, "导入浅色");

  // Site config supports independent workbench/frontend pairs and migrates legacy fields
  const siteCfg = normalizeSiteThemeConfig({
    customThemes: [custom],
    workbench: {
      lightThemeId: "paper-warm",
      darkThemeId: custom.id,
    },
    frontend: {
      lightThemeId: "non-existent",
      darkThemeId: "nord-dark",
    },
  });
  assert.equal(siteCfg.workbench.lightThemeId, "paper-warm");
  assert.equal(siteCfg.workbench.darkThemeId, custom.id);
  assert.equal(siteCfg.frontend.lightThemeId, "white");
  assert.equal(siteCfg.frontend.darkThemeId, "nord-dark");

  // Legacy defaultLightThemeId / defaultDarkThemeId migration
  const migrated = normalizeSiteThemeConfig({
    customThemes: [custom],
    defaultLightThemeId: "sage-light",
    defaultDarkThemeId: custom.id,
  });
  assert.equal(migrated.frontend.lightThemeId, "sage-light");
  assert.equal(migrated.frontend.darkThemeId, custom.id);

  // Rejects mismatched mode assignments (dark theme in light slot / light theme in dark slot)
  const mismatched = normalizeSiteThemeConfig({
    customThemes: [custom],
    workbench: { lightThemeId: "nord-dark", darkThemeId: "paper-warm" },
    frontend: { lightThemeId: custom.id, darkThemeId: "white" },
  });
  assert.equal(mismatched.workbench.lightThemeId, "white");
  assert.equal(mismatched.workbench.darkThemeId, "black-yellow");
  assert.equal(mismatched.frontend.lightThemeId, "white");
  assert.equal(mismatched.frontend.darkThemeId, "black-yellow");
});
