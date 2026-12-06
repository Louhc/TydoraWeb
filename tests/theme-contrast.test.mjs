import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function relativeLuminance(hex) {
  const clean = hex.trim().replace(/^#/, "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const n = parseInt(full, 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function parseThemeBlocks(css) {
  const themes = {};
  const blockRe = /(:root|\[data-theme="([^"]+)"\])\s*\{([\s\S]*?)\}/g;
  let m;
  while ((m = blockRe.exec(css)) !== null) {
    const name = m[2] || "default-dark";
    const vars = {};
    const varRe = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,6})\s*;/g;
    let vm;
    while ((vm = varRe.exec(m[3])) !== null) {
      vars[vm[1]] = vm[2];
    }
    themes[name] = vars;
  }
  return themes;
}

test("all built-in themes meet WCAG 2.1 AA (>= 4.5:1) for primary, secondary, tertiary, and accent text", async () => {
  const css = await readFile(path.join(REPO_ROOT, "src", "themes.css"), "utf8");
  const themes = parseThemeBlocks(css);

  assert.ok(themes["default-dark"], "default-dark theme present");
  assert.ok(themes["white"], "white theme present");
  assert.ok(themes["black-yellow"], "black-yellow theme present");

  const fgKeys = ["--text-primary", "--text-secondary", "--text-tertiary", "--accent"];
  const bgKeys = ["--bg-primary", "--bg-secondary", "--bg-surface"];

  for (const [themeName, vars] of Object.entries(themes)) {
    for (const bgKey of bgKeys) {
      const bg = vars[bgKey];
      assert.ok(bg, `${themeName} missing ${bgKey}`);
      for (const fgKey of fgKeys) {
        const fg = vars[fgKey];
        assert.ok(fg, `${themeName} missing ${fgKey}`);
        const ratio = contrastRatio(fg, bg);
        assert.ok(
          ratio >= 4.5,
          `WCAG AA fail: ${themeName} ${fgKey} (${fg}) on ${bgKey} (${bg}) = ${ratio.toFixed(2)}:1 (< 4.5:1)`,
        );
      }
    }
  }
});
