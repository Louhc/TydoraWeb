import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SITE_CONFIG,
  DEFAULT_TYPOGRAPHY_CONFIG,
  generateTypographyCss,
  normalizeSiteConfig,
  resolveTypographyCssVars,
} from "../server/dist/shared.mjs";

test("normalizeSiteConfig provides neutral defaults and sanitizes URLs/modes", () => {
  const def = normalizeSiteConfig(null);
  assert.equal(def.siteTitle, DEFAULT_SITE_CONFIG.siteTitle);
  assert.equal(def.heroSubtitleMode, "static");
  assert.equal(def.icpText, "");
  assert.equal(def.siteOrigin, "");
  assert.equal(def.showPoweredBy, true);
  assert.deepEqual(def.typography, DEFAULT_TYPOGRAPHY_CONFIG);

  const custom = normalizeSiteConfig({
    siteTitle: "  My Notes  ",
    siteDescription: "Math & Systems",
    siteOrigin: "https://example.com/subpath/",
    heroSubtitleMode: "hitokoto",
    heroSubtitle: "Static line",
    footerText: "© 2026 Me",
    icpText: "ICP-123456",
    icpUrl: "javascript:alert(1)",
    showPoweredBy: false,
    typography: {
      fontSize: 99,
      lineHeight: 1.85,
      paragraphSpacing: 0.9,
      hrStyle: "solid",
      hrSpacing: "relaxed",
      inlineMathGap: 6,
      blockMathGap: 20,
      mathScale: 1.1,
    },
  });
  assert.equal(custom.siteTitle, "My Notes");
  assert.equal(custom.siteOrigin, "https://example.com");
  assert.equal(custom.heroSubtitleMode, "hitokoto");
  assert.equal(custom.icpText, "ICP-123456");
  assert.equal(custom.icpUrl, DEFAULT_SITE_CONFIG.icpUrl);
  assert.equal(custom.showPoweredBy, false);
  assert.equal(custom.typography.fontSize, 20);
  assert.equal(custom.typography.hrStyle, "solid");
  assert.equal(custom.typography.inlineMathGap, 6);

  const vars = resolveTypographyCssVars(custom.typography);
  assert.equal(vars["--editor-font-size"], "20px");
  assert.equal(vars["--hr-gap-top"], "32px");
  assert.equal(vars["--math-inline-gap"], "6px");
  assert.ok(generateTypographyCss(custom.typography).includes("--math-block-gap: 20px;"));
});
