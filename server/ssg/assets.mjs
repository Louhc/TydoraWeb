/**
 * 博客外链静态资源同步器：
 * - tokens.css（直接源出 src/themes.css，前后台单一真相源）
 * - prose.css / blog.css / blog.js
 * - paper.css（仅论文笔记静态页引用）
 * - slides.css / slides.js（仅 Slides 静态页引用）
 * - paper-reader（Vite manifest 中的独立 Reader 入口、依赖 chunk、CSS 与 PDF Worker）
 * - KaTeX（仅保留 .woff2 声明的精简 katex.min.css + 独立 .woff2 字体文件）
 * - 站点图标集（favicon.ico/png 各尺寸/apple-touch/android-chrome/site.webmanifest）
 *
 * 彻底消除每篇文章内联 1.5MB CSS 与 60 个 base64 字体的问题。
 */
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import {
  BUILTIN_THEMES,
  DEFAULT_SITE_CONFIG,
  DEFAULT_SITE_THEME_CONFIG,
  generateThemesCss,
  generateTypographyCss,
  normalizeSiteConfig,
  normalizeSiteThemeConfig,
  resolveThemeCssVars,
} from "../dist/shared.mjs";

const SSG_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SSG_DIR, "..", "..");

function stripNonWoff2Fonts(katexCss) {
  return katexCss.replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\("[^"]+"\)/g, "");
}

function shortHash(parts) {
  const h = crypto.createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest("hex").slice(0, 10);
}

async function syncPaperReaderAssets(outRoot) {
  const distDir = path.join(REPO_ROOT, "web", "dist");
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(distDir, ".vite", "manifest.json"), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const entry = Object.values(manifest).find((item) => item?.isEntry && item?.src?.endsWith("paper-reader-entry.tsx"));
  if (!entry?.file) throw new Error("Vite manifest 缺少 paper-reader 入口");

  const files = new Set();
  const visited = new Set();
  const collect = (key) => {
    if (visited.has(key)) return;
    visited.add(key);
    const chunk = manifest[key];
    if (!chunk) return;
    if (chunk.file) files.add(chunk.file);
    for (const file of [...(chunk.css || []), ...(chunk.assets || [])]) files.add(file);
    for (const imported of chunk.imports || []) collect(imported);
  };
  const entryKey = Object.keys(manifest).find((key) => manifest[key] === entry);
  collect(entryKey);

  const outputDir = path.join(outRoot, "paper-reader");
  await rm(outputDir, { recursive: true, force: true });
  await Promise.all(Array.from(files, async (file) => {
    if (!file || path.isAbsolute(file) || file.split("/").includes("..")) {
      throw new Error(`Vite manifest 包含非法资源路径：${file}`);
    }
    const target = path.join(outputDir, ...file.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(distDir, ...file.split("/")), target);
  }));

  return {
    script: entry.file,
    styles: Array.from(files).filter((file) => file.endsWith(".css")),
    files: Array.from(files).sort(),
  };
}

export async function syncBlogStaticAssets(staticDir, rawSiteThemes = null, rawSiteConfig = null, options = {}) {
  const outRoot = path.join(staticDir, "static");
  const fontsOutDir = path.join(outRoot, "fonts");
  const katexOutDir = path.join(outRoot, "katex");
  const katexFontsOutDir = path.join(katexOutDir, "fonts");

  await mkdir(fontsOutDir, { recursive: true });
  await mkdir(katexFontsOutDir, { recursive: true });
  const reader = await syncPaperReaderAssets(outRoot);

  const siteThemes = rawSiteThemes ? normalizeSiteThemeConfig(rawSiteThemes) : DEFAULT_SITE_THEME_CONFIG;
  const siteConfig = rawSiteConfig ? normalizeSiteConfig(rawSiteConfig) : DEFAULT_SITE_CONFIG;
  const allThemes = [...BUILTIN_THEMES, ...siteThemes.customThemes];
  const tokensCss = generateThemesCss(allThemes) + "\n" + generateTypographyCss(siteConfig.typography);
  const themeManifestPayload = {
    defaults: {
      workbench: siteThemes.workbench,
      frontend: siteThemes.frontend,
    },
    themes: allThemes.map((t) => ({
      id: t.id,
      label: t.label,
      desc: t.desc,
      mode: t.mode,
      builtin: Boolean(t.builtin),
      colors: t.colors,
      vars: resolveThemeCssVars(t),
    })),
  };

  const [proseCss, paperCss, blogCss, blogJs, slidesCss, slidesJs, decryptJs, rawThemeInitJs] = await Promise.all([
    readFile(path.join(SSG_DIR, "styles", "prose.css"), "utf8"),
    readFile(path.join(SSG_DIR, "styles", "paper.css"), "utf8"),
    readFile(path.join(SSG_DIR, "styles", "blog.css"), "utf8"),
    readFile(path.join(SSG_DIR, "scripts", "blog.js"), "utf8"),
    readFile(path.join(SSG_DIR, "styles", "slides.css"), "utf8"),
    readFile(path.join(SSG_DIR, "scripts", "slides.js"), "utf8"),
    readFile(path.join(SSG_DIR, "scripts", "decrypt.js"), "utf8"),
    readFile(path.join(SSG_DIR, "scripts", "theme-init.js"), "utf8"),
  ]);

  const safeJson = (val) => JSON.stringify(val).replace(/</g, "\\u003c");
  const themeInstance = (options.basePath || "") === "/demo" ? "demo" : "prod";
  const themeInitJs =
    `window.__TYDORA_THEME_INSTANCE__=${safeJson(themeInstance)};\n` +
    `window.__TYDORA_THEME_DEFAULTS__=${safeJson(themeManifestPayload.defaults)};\n` +
    `window.__TYDORA_THEMES__=${safeJson(themeManifestPayload.themes)};\n` +
    rawThemeInitJs;

  await Promise.all([
    writeFile(path.join(outRoot, "tokens.css"), tokensCss, "utf8"),
    writeFile(path.join(outRoot, "prose.css"), proseCss, "utf8"),
    writeFile(path.join(outRoot, "paper.css"), paperCss, "utf8"),
    writeFile(path.join(outRoot, "blog.css"), blogCss, "utf8"),
    writeFile(path.join(outRoot, "blog.js"), blogJs, "utf8"),
    writeFile(path.join(outRoot, "slides.css"), slidesCss, "utf8"),
    writeFile(path.join(outRoot, "slides.js"), slidesJs, "utf8"),
    writeFile(path.join(outRoot, "decrypt.js"), decryptJs, "utf8"),
    writeFile(path.join(outRoot, "theme-init.js"), themeInitJs, "utf8"),
  ]);

  // KaTeX CSS（仅保留 .woff2）+ .woff2 字体独立拷贝
  const katexDist = path.join(REPO_ROOT, "node_modules", "katex", "dist");
  let katexCss = "";
  try {
    const rawKatex = await readFile(path.join(katexDist, "katex.min.css"), "utf8");
    katexCss = stripNonWoff2Fonts(rawKatex);
    await writeFile(path.join(katexOutDir, "katex.min.css"), katexCss, "utf8");

    const fontsSrcDir = path.join(katexDist, "fonts");
    const fontFiles = await readdir(fontsSrcDir);
    await Promise.all(
      fontFiles
        .filter((name) => name.endsWith(".woff2"))
        .map((name) => copyFile(path.join(fontsSrcDir, name), path.join(katexFontsOutDir, name))),
    );
  } catch (err) {
    console.warn("[ssg/assets] failed to sync KaTeX assets:", err?.message || err);
  }

  // 站点图标集（透明底 favicon.ico/png 各尺寸/apple-touch/android-chrome/manifest）同步到 static/，
  // 另拷 favicon.ico 到站点根，兼容浏览器默认 /favicon.ico 请求；site.webmanifest 动态填入站点名称。
  const faviconSrcDir = path.join(SSG_DIR, "favicon");
  const faviconFiles = await readdir(faviconSrcDir);
  let manifestJsonStr = "";
  await Promise.all(
    faviconFiles.map(async (name) => {
      if (name === "site.webmanifest") {
        const rawManifest = JSON.parse(await readFile(path.join(faviconSrcDir, name), "utf8"));
        rawManifest.name = siteConfig.siteTitle;
        rawManifest.short_name = siteConfig.siteTitle;
        manifestJsonStr = JSON.stringify(rawManifest, null, 2) + "\n";
        await writeFile(path.join(outRoot, name), manifestJsonStr, "utf8");
        return;
      }
      await copyFile(path.join(faviconSrcDir, name), path.join(outRoot, name));
    }),
  );
  const faviconIco = await readFile(path.join(faviconSrcDir, "favicon.ico"));
  await copyFile(path.join(faviconSrcDir, "favicon.ico"), path.join(staticDir, "favicon.ico"));

  // 站点品牌标题展示字体（按主题 fontPreset 联动：serif=Cormorant Garamond / sans=Outfit / mono=JetBrains Mono，零外链）
  const brandFontFiles = [
    "cormorant-garamond-600-latin.woff2",
    "outfit-latin.woff2",
    "jetbrains-mono-latin.woff2",
  ];
  const brandFontBufs = await Promise.all(
    brandFontFiles.map(async (fileName) => {
      try {
        const buf = await readFile(path.join(SSG_DIR, "fonts", fileName));
        await writeFile(path.join(fontsOutDir, fileName), buf);
        return buf;
      } catch (err) {
        console.warn(`[ssg/assets] failed to sync ${fileName}:`, err?.message || err);
        return Buffer.alloc(0);
      }
    }),
  );

  return {
    version: shortHash([tokensCss, proseCss, paperCss, blogCss, blogJs, slidesCss, slidesJs, decryptJs, themeInitJs, katexCss, faviconIco, ...brandFontBufs, manifestJsonStr, JSON.stringify(reader)]),
    reader,
  };
}
