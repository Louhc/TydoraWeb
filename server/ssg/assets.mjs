/**
 * 博客外链静态资源同步器：
 * - tokens.css（直接源出 src/themes.css，前后台单一真相源）
 * - prose.css / blog.css / blog.js
 * - KaTeX（仅保留 .woff2 声明的精简 katex.min.css + 独立 .woff2 字体文件）
 * - 站点图标集（favicon.ico/png 各尺寸/apple-touch/android-chrome/site.webmanifest）
 *
 * 彻底消除每篇文章内联 1.5MB CSS 与 60 个 base64 字体的问题。
 */
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";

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

export async function syncBlogStaticAssets(staticDir) {
  const outRoot = path.join(staticDir, "static");
  const katexOutDir = path.join(outRoot, "katex");
  const katexFontsOutDir = path.join(katexOutDir, "fonts");

  await mkdir(katexFontsOutDir, { recursive: true });

  const [tokensCss, proseCss, blogCss, blogJs, themeInitJs] = await Promise.all([
    readFile(path.join(REPO_ROOT, "src", "themes.css"), "utf8"),
    readFile(path.join(SSG_DIR, "styles", "prose.css"), "utf8"),
    readFile(path.join(SSG_DIR, "styles", "blog.css"), "utf8"),
    readFile(path.join(SSG_DIR, "scripts", "blog.js"), "utf8"),
    readFile(path.join(SSG_DIR, "scripts", "theme-init.js"), "utf8"),
  ]);

  await Promise.all([
    writeFile(path.join(outRoot, "tokens.css"), tokensCss, "utf8"),
    writeFile(path.join(outRoot, "prose.css"), proseCss, "utf8"),
    writeFile(path.join(outRoot, "blog.css"), blogCss, "utf8"),
    writeFile(path.join(outRoot, "blog.js"), blogJs, "utf8"),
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
  // 另拷 favicon.ico 到站点根，兼容浏览器默认 /favicon.ico 请求。
  const faviconSrcDir = path.join(SSG_DIR, "favicon");
  const faviconFiles = await readdir(faviconSrcDir);
  await Promise.all(
    faviconFiles.map((name) => copyFile(path.join(faviconSrcDir, name), path.join(outRoot, name))),
  );
  const faviconIco = await readFile(path.join(faviconSrcDir, "favicon.ico"));
  await copyFile(path.join(faviconSrcDir, "favicon.ico"), path.join(staticDir, "favicon.ico"));

  return {
    version: shortHash([tokensCss, proseCss, blogCss, blogJs, themeInitJs, katexCss, faviconIco]),
  };
}
