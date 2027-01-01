import { Browser, computeExecutablePath } from "@puppeteer/browsers";
import { existsSync } from "node:fs";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";

export const chromeVersion = "159.0.8154.59";

export function defaultSystemChromePaths(env = process.env) {
  return [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]
    .filter(Boolean)
    .map((root) => path.join(root, "Google", "Chrome", "Application", "chrome.exe"));
}

// Chrome for Testing 159 的 Windows 官方 zip 不含 chrome_crashpad_handler.exe，启动时 crashpad 自检失败。
// Windows 未显式指定浏览器且缓存缺该组件时回退系统 Chrome；Linux/macOS 与显式 TYDORA_SLIDES_BROWSER 不变。
export function resolveChromePath({
  envBrowser,
  cachedPath,
  isWin32 = process.platform === "win32",
  fileExists = existsSync,
  systemChromePaths = defaultSystemChromePaths(),
}) {
  if (envBrowser) return envBrowser;
  if (!isWin32) return cachedPath;
  const handlerPath = path.join(path.dirname(cachedPath), "chrome_crashpad_handler.exe");
  if (fileExists(cachedPath) && fileExists(handlerPath)) return cachedPath;
  const systemChrome = systemChromePaths.find((p) => fileExists(p));
  return systemChrome || cachedPath;
}

export function chromePath() {
  return resolveChromePath({
    envBrowser: process.env.TYDORA_SLIDES_BROWSER,
    cachedPath: computeExecutablePath({
      browser: Browser.CHROME, buildId: chromeVersion,
      cacheDir: fileURLToPath(new URL("../../.cache/puppeteer", import.meta.url)),
    }),
  });
}

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import puppeteer from "puppeteer-core";

// Edge on Windows may relaunch and close the original stderr pipe. Discover
// the endpoint from the task's private profile instead of the launcher pipe.
export async function launchBrowser({ signal, timeout = 30000, args = [] } = {}) {
  const executablePath = chromePath();
  if (process.platform !== "win32" || !/msedge\.exe$/i.test(executablePath)) {
    return puppeteer.launch({ executablePath, pipe: process.platform === "linux", args, timeout, protocolTimeout: timeout, signal });
  }
  const profile = await mkdtemp(join(tmpdir(), "slides-cdp-"));
  let child, browser, launchError;
  const close = async () => {
    try { await browser?.close(); } finally {
      if (child?.exitCode === null && !child.killed) child.kill();
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  };
  try {
    child = spawn(executablePath, [
      ...(await puppeteer.defaultArgs({ headless: true })).filter(arg => arg.startsWith("--")),
      ...args, "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-default-browser-check", "about:blank",
    ], { windowsHide: true, stdio: "ignore" });
    child.on("error", err => { launchError = err; });
    const end = Date.now() + Math.min(timeout, 10000);
    do {
      signal?.throwIfAborted();
      if (launchError) throw launchError;
      const data = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
      const [port, route] = data.trim().split(/\r?\n/);
      if (/^\d+$/.test(port) && route?.startsWith("/devtools/browser/")) {
        browser = await puppeteer.connect({ browserWSEndpoint: "ws://127.0.0.1:" + port + route, protocolTimeout: timeout });
        return { close, get connected() { return browser.connected; }, process: () => child, version: () => browser.version(),
          newPage: () => browser.newPage(), createBrowserContext: () => browser.createBrowserContext() };
      }
      await wait(50);
    } while (Date.now() < end);
    signal?.throwIfAborted();
    throw Error("Browser startup timed out");
  } catch (error) { await close(); throw error; }
}
