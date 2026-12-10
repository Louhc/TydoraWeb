import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import tailwindcss from "tailwindcss";

const here = path.dirname(fileURLToPath(import.meta.url));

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

export default defineConfig({
  root: path.resolve(here, "web"),
  base: "./",
  define: {
    __TYDORA_BUILD_ID__: JSON.stringify(process.env.TYDORA_BUILD_ID || "dev"),
  },
  plugins: [katexWoff2Only()],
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
