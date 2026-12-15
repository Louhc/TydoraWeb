import { frames } from "@shared/slides-export";
import { player } from "./player";
import { fileName } from "./snapshot";
import type { Adapter } from "./useSlideExport";

export const html: Adapter = async (job, { content, doc }, signal) => {
  const { slides, images, links, theme } = content;
  const css = doc.head.querySelector("style")?.textContent;
  if (!slides.length || images.some(image => image.state !== "ready") || !css
    || /<\/style|@import|url\(\s*["']?(?!data:font\/woff2;base64,)/i.test(css)) throw Error();
  const notices = (content.licenses ?? []).map(item => item.text.replace(/--/g, "—")).join("\n");
  const body = frames(slides, images, links);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(player));
  signal.throwIfAborted();
  const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const policy = "default-src 'none'; base-uri 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; "
    + "form-action 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'sha256-" + hash + "'";
  const name = fileName(job);
  const title = name.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const mime = "text/html;charset=utf-8";
  const blob = new Blob([
    '<!doctype html><html lang="zh-CN" data-theme="' + (theme === "light" ? "white" : "dark") + '"><head>',
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '"><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">',
    '<meta http-equiv="x-dns-prefetch-control" content="off"><title>', title, '</title><style>', css,
    '</style></head><body class="slides-export-root slides-player"><div class="player-view">',
    '<main class="slides-shell" data-slides-theme="' + theme + '">', body, '</main></div>',
    '<nav aria-label="幻灯片"><button>上一页</button><output aria-live="polite"></output><button>下一页</button></nav>',
    '<script>', player, '</script><!-- ', notices, ' --></body></html>',
  ], { type: mime });
  return { format: "html", name, mime, pageCount: slides.length, blob };
};
