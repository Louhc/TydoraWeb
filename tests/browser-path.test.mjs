import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { resolveChromePath, defaultSystemChromePaths } from "../server/slides/browser.mjs";

const cached = path.join("cache", "chrome", "chrome-win64", "chrome.exe");
const handler = path.join("cache", "chrome", "chrome-win64", "chrome_crashpad_handler.exe");
const sysChrome = path.join("C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe");
const existsFrom = (set) => (p) => set.has(p);

test("explicit TYDORA_SLIDES_BROWSER always takes precedence", () => {
  assert.equal(resolveChromePath({
    envBrowser: "custom-browser",
    cachedPath: cached,
    isWin32: true,
    fileExists: existsFrom(new Set()),
    systemChromePaths: [sysChrome],
  }), "custom-browser");
});

test("non-Windows always returns cached pinned Chrome regardless of crashpad handler", () => {
  assert.equal(resolveChromePath({
    envBrowser: "",
    cachedPath: cached,
    isWin32: false,
    fileExists: existsFrom(new Set([sysChrome])),
    systemChromePaths: [sysChrome],
  }), cached);
});

test("Windows keeps cached Chrome when both chrome.exe and crashpad handler exist", () => {
  assert.equal(resolveChromePath({
    envBrowser: "",
    cachedPath: cached,
    isWin32: true,
    fileExists: existsFrom(new Set([cached, handler, sysChrome])),
    systemChromePaths: [sysChrome],
  }), cached);
});

test("Windows falls back to system Chrome when cached crashpad handler or binary is missing", () => {
  assert.equal(resolveChromePath({
    envBrowser: "",
    cachedPath: cached,
    isWin32: true,
    fileExists: existsFrom(new Set([cached, sysChrome])),
    systemChromePaths: [sysChrome],
  }), sysChrome);
  assert.equal(resolveChromePath({
    envBrowser: "",
    cachedPath: cached,
    isWin32: true,
    fileExists: existsFrom(new Set([sysChrome])),
    systemChromePaths: [sysChrome],
  }), sysChrome);
});

test("Windows returns cached path unchanged when no system Chrome is available", () => {
  assert.equal(resolveChromePath({
    envBrowser: "",
    cachedPath: cached,
    isWin32: true,
    fileExists: existsFrom(new Set([cached])),
    systemChromePaths: [sysChrome],
  }), cached);
});

test("defaultSystemChromePaths derives candidates from standard env roots", () => {
  const paths = defaultSystemChromePaths({ PROGRAMFILES: "C:\\PF", "PROGRAMFILES(X86)": "C:\\PF86", LOCALAPPDATA: "C:\\LA" });
  assert.equal(paths.length, 3);
  assert.ok(paths.every((p) => p.endsWith(path.join("Google", "Chrome", "Application", "chrome.exe"))));
});
