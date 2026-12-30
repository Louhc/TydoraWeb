import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SITE_CONFIG, normalizeSiteConfig } from "../server/dist/shared.mjs";

test("normalizeSiteConfig provides neutral defaults and sanitizes URLs/modes", () => {
  const def = normalizeSiteConfig(null);
  assert.equal(def.siteTitle, DEFAULT_SITE_CONFIG.siteTitle);
  assert.equal(def.heroSubtitleMode, "static");
  assert.equal(def.icpText, "");
  assert.equal(def.siteOrigin, "");
  assert.equal(def.showPoweredBy, true);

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
  });
  assert.equal(custom.siteTitle, "My Notes");
  assert.equal(custom.siteOrigin, "https://example.com");
  assert.equal(custom.heroSubtitleMode, "hitokoto");
  assert.equal(custom.icpText, "ICP-123456");
  assert.equal(custom.icpUrl, DEFAULT_SITE_CONFIG.icpUrl);
  assert.equal(custom.showPoweredBy, false);
});
