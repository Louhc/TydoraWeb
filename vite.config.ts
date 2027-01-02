import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import tailwindcss from "tailwindcss";

const here = path.dirname(fileURLToPath(import.meta.url));
const buildId = process.env.TYDORA_BUILD_ID || "dev";

function slidesExportDevAssets(): Plugin {
  const dist = path.resolve(here, "web", "dist");
  const prefixes = ["/edit/", "/demo/edit/"];
  return {
    name: "slides-export-dev-assets",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") return next();
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname);
        } catch {
          return next();
        }
        const prefix = prefixes.find((candidate) => pathname.startsWith(candidate));
        if (!prefix) return next();
        const relative = pathname.slice(prefix.length);
        const isManifest = relative === "slides-export-manifest.json";
        if (!isManifest && !/^assets\/(?:slides-export-[\w-]+\.css|fonts\/[\w.-]+\.woff2)$/.test(relative)) {
          return next();
        }
        try {
          let body: Buffer | string = await readFile(path.join(dist, relative));
          if (isManifest) {
            const manifest = JSON.parse(body.toString());
            body = JSON.stringify({ ...manifest, version: buildId });
          }
          res.statusCode = 200;
          res.setHeader("content-type", isManifest
            ? "application/json; charset=utf-8"
            : relative.endsWith(".css") ? "text/css; charset=utf-8" : "font/woff2");
          res.setHeader("cache-control", "no-store");
          res.setHeader("x-content-type-options", "nosniff");
          res.end(req.method === "HEAD" ? undefined : body);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}

/**
 * 仅保留 KaTeX CSS 中的 .woff2 字体声明，剥离 .woff / .ttf 回退，
 * 配合 assetsInlineLimit: 0 输出为独立可缓存的静态字体文件，不再 dataurl 内联进 CSS。
 */
function katexWoff2Only(): Plugin {
  return {
    name: "katex-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (!id.replace(/\\/g, "/").endsWith("katex/dist/katex.min.css")) return null;
      const stripped = code.replace(
        /,url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\("[^"]+"\)/g,
        "",
      );
      return { code: stripped, map: null };
    },
  };
}

const EXPORT_FONT_WEIGHTS = [400, 500, 600, 700] as const;

function slidesExportAssets(): Plugin {
  return {
    name: "slides-export-assets",
    apply: "build",
    async generateBundle() {
      const fontPackages = [
        { packageName: "noto-sans-sc", family: "Noto Sans SC", license: "noto-sans-sc" },
        { packageName: "noto-sans-jp", family: "Noto Sans JP", license: "noto-sans-jp" },
        { packageName: "roboto-mono", family: "Roboto Mono", license: "roboto-mono" },
      ];
      const licensePaths = new Map([
        ...fontPackages.map(({ packageName, license }) => [
          license,
          path.resolve(here, "node_modules", "@fontsource", packageName, "LICENSE"),
        ] as const),
        ["katex", path.resolve(here, "node_modules", "katex", "LICENSE")] as const,
      ]);
      const licenses = await Promise.all([...licensePaths].map(async ([id, filePath]) => ({
        id,
        spdx: id === "katex" ? "MIT" : "OFL-1.1",
        text: await readFile(filePath, "utf8"),
      })));
      const fonts: Array<{
        family: string;
        weight: number;
        style: string;
        unicodeRange: string | null;
        src: string;
        license: string;
      }> = [];
      const emitted = new Map<string, string>();
      let fontCss = "";

      const emitFontFaces = async (css: string, cssPath: string, license: string) => {
        const blocks = css.match(/@font-face\s*\{[\s\S]*?\}/g) ?? [];
        for (const block of blocks) {
          const familyMatch = block.match(/font-family:\s*(?:["']([^"']+)["']|([^;]+));/);
          const family = (familyMatch?.[1] ?? familyMatch?.[2])?.trim();
          const weight = Number(block.match(/font-weight:\s*(\d+)/)?.[1]);
          const style = block.match(/font-style:\s*([\w-]+)/)?.[1] ?? "normal";
          const unicodeRange = block.match(/unicode-range:\s*([^;]+);/)?.[1]?.trim() ?? null;
          const relative = block.match(/url\((?:\.\/)?([^)"']+\.woff2)\)/i)?.[1];
          if (!family || !weight || !relative) throw new Error(`Invalid export font face in ${cssPath}`);
          const sourcePath = path.resolve(path.dirname(cssPath), relative);
          let emittedPath = emitted.get(sourcePath);
          if (!emittedPath) {
            const reference = this.emitFile({
              type: "asset",
              name: path.basename(sourcePath),
              source: await readFile(sourcePath),
            });
            emittedPath = this.getFileName(reference);
            emitted.set(sourcePath, emittedPath);
          }
          fonts.push({ family, weight, style, unicodeRange, src: emittedPath, license });
          fontCss += `${block.replace(
            /src:[^;}]+;?/,
            `src: url("./fonts/${path.posix.basename(emittedPath)}") format("woff2");`,
          )}\n`;
        }
      };

      for (const fontPackage of fontPackages) {
        for (const weight of EXPORT_FONT_WEIGHTS) {
          const basename = fontPackage.packageName === "roboto-mono" ? `latin-${weight}.css` : `${weight}.css`;
          const cssPath = path.resolve(here, "node_modules", "@fontsource", fontPackage.packageName, basename);
          await emitFontFaces(await readFile(cssPath, "utf8"), cssPath, fontPackage.license);
        }
      }

      const katexCssPath = path.resolve(here, "node_modules", "katex", "dist", "katex.min.css");
      const katexCss = await readFile(katexCssPath, "utf8");
      await emitFontFaces(katexCss, katexCssPath, "katex");
      const katexWithoutFaces = katexCss.replace(/@font-face\s*\{[\s\S]*?\}/g, "");
      const [themes, prose, slides] = await Promise.all([
        readFile(path.resolve(here, "src", "themes.css"), "utf8"),
        readFile(path.resolve(here, "server", "ssg", "styles", "prose.css"), "utf8"),
        readFile(path.resolve(here, "server", "ssg", "styles", "slides.css"), "utf8"),
      ]);
      const exportDefaults = `.slides-export-root{--font-ui:"Noto Sans SC","Noto Sans JP",sans-serif;--font-mono:"Roboto Mono",monospace;font-family:var(--font-ui);}`;
      const styleReference = this.emitFile({
        type: "asset",
        name: "slides-export.css",
        source: [themes, prose, slides, katexWithoutFaces, fontCss, exportDefaults].join("\n"),
      });
      const manifest = {
        version: buildId,
        style: this.getFileName(styleReference),
        families: {
          ui: ["Noto Sans SC", "Noto Sans JP"],
          mono: ["Roboto Mono"],
        },
        weights: EXPORT_FONT_WEIGHTS,
        fonts,
        licenses,
      };
      this.emitFile({
        type: "asset",
        fileName: "slides-export-manifest.json",
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      });
    },
  };
}

function pwaOfflineAssets(): Plugin {
  return {
    name: "pwa-offline-assets",
    apply: "build",
    generateBundle(_options, bundle) {
      const precache = new Set<string>(["./", "./index.html", "./theme-init.js", "./manifest.webmanifest"]);
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (fileName.startsWith(".vite/") || fileName === "slides-export-manifest.json") continue;
        // 跳过体量巨大的 Noto 导出字体与 pdf.worker，仅预缓存主工作台 JS/CSS 与 KaTeX 字体（按需运行时缓存其余资源）
        if (/noto-sans-(?:sc|jp)/i.test(fileName)) continue;
        if (/pdf\.worker/i.test(fileName)) continue;
        if (/slides-export-/i.test(fileName)) continue;
        if (chunk.type === "chunk") {
          precache.add(`./${fileName}`);
        } else if (
          chunk.type === "asset" &&
          (/(?:main-|paper-reader-).*\.css$/i.test(fileName) || /KaTeX_.*\.woff2$/i.test(fileName))
        ) {
          precache.add(`./${fileName}`);
        }
      }

      const manifest = {
        name: "Tydora Web",
        short_name: "Tydora",
        description: "Tydora 写作与知识工作台（支持离线阅读与编辑）",
        start_url: "./",
        scope: "./",
        display: "standalone",
        background_color: "#1e1e2e",
        theme_color: "#1e1e2e",
        icons: [
          { src: "../static/apple-touch-icon.png", sizes: "180x180", type: "image/png", purpose: "any" },
          { src: "../static/favicon-32x32.png", sizes: "32x32", type: "image/png", purpose: "any" },
        ],
      };
      this.emitFile({
        type: "asset",
        fileName: "manifest.webmanifest",
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      });

      const swSource = `// Tydora Web Service Worker (buildId=${buildId})
const CACHE_NAME = ${JSON.stringify(`tydora-shell-${buildId}`)};
const ASSETS_CACHE_NAME = "tydora-assets-v1";
const PRECACHE_URLS = ${JSON.stringify(Array.from(precache))};

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        PRECACHE_URLS.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => undefined)
        )
      )
    )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith("tydora-shell-") && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // API 请求绝不走 SW 缓存（业务数据统一由 IndexedDB 管理，避免旧响应干扰乐观锁）
  if (url.pathname.includes("/api/")) return;

  // 页面导航：Network-First，断网回退到离线壳 index.html
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put("./index.html", copy)).catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches
            .match("./index.html", { ignoreSearch: true })
            .then((hit) => hit || caches.match("./", { ignoreSearch: true }))
        )
    );
    return;
  }

  // 用户上传的静态资源（/assets/* 与 /demo/assets/*）：独立持久缓存，跨版本部署不丢失
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/demo/assets/")) {
    event.respondWith(
      caches.open(ASSETS_CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.ok && res.type === "basic") {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          });
        })
      )
    );
    return;
  }

  // 静态资源（JS / CSS / 字体 / 图标）：Cache-First，未命中时回源并写入缓存
  const isStaticAsset =
    url.pathname.includes("/assets/") ||
    url.pathname.endsWith("/theme-init.js") ||
    url.pathname.endsWith("/manifest.webmanifest") ||
    /\\.(?:js|css|woff2?|png|svg|ico|webp|jpe?g|gif|avif|pdf)$/i.test(url.pathname);
  if (!isStaticAsset) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      });
    })
  );
});
`;
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: swSource,
      });
    },
  };
}

export default defineConfig({
  root: path.resolve(here, "web"),
  base: "./",
  define: {
    __TYDORA_BUILD_ID__: JSON.stringify(buildId),
  },
  plugins: [slidesExportDevAssets(), katexWoff2Only(), slidesExportAssets(), pwaOfflineAssets()],
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    alias: {
      "@": path.resolve(here, "src"),
      "@shared": path.resolve(here, "shared"),
    },
  },
  css: {
    postcss: {
      plugins: [tailwindcss(path.resolve(here, "tailwind.config.ts"))],
    },
  },
  build: {
    outDir: path.resolve(here, "web/dist"),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    manifest: true,
    rollupOptions: {
      input: {
        main: path.resolve(here, "web", "index.html"),
        "paper-reader": path.resolve(here, "web", "features", "paper", "reader", "paper-reader-entry.tsx"),
      },
      output: {
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names?.[0] ?? assetInfo.name ?? "";
          if (/^pdf\.worker\.min\.mjs$/i.test(name)) {
            return "assets/pdf.worker.min-[hash].js";
          }
          if (/\.woff2?$/i.test(name)) {
            return "assets/fonts/[name]-[hash][extname]";
          }
          return "assets/[name]-[hash][extname]";
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3082",
        bypass(req) {
          const url = req.url || "";
          if (
            /\.(?:ts|tsx|jsx|mjs)(?:\?|$)/.test(url) &&
            !url.startsWith("/api/notes/") &&
            !url.startsWith("/api/assets")
          ) {
            return url;
          }
          return undefined;
        },
      },
      "/assets": "http://127.0.0.1:3082",
      "/demo/api": {
        target: "http://127.0.0.1:3083",
        rewrite: (p) => p.replace(/^\/demo/, ""),
      },
      "/demo/assets": {
        target: "http://127.0.0.1:3083",
        rewrite: (p) => p.replace(/^\/demo/, ""),
      },
    },
  },
});
