// Tydora 自用博客服务器：存 .tydora（v1 JSON 信封）＋收浏览器渲染之静态 HTML＋生成索引。
// 仅监听 127.0.0.1:3082，由 nginx 反代 /api/。单用户 token 鉴权。
// .tydora v1 = { format:"tydora", version:1, title, created, updated, body:<markdown> }
//   body 为 TipTap markdown 序列化原文（与桌面逐字节同源）；meta 不入 body，避免污染序列化。
// slug = vault 相对路径去 .tydora，可含中文/空格/全形/子目录；仅拒路径危险符。
import http from "node:http";
import { readFile, writeFile, rename, mkdir, readdir, unlink, stat } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

// clone 模型：CSS 隨代碼走（server/ 目錄）；舊部署之 ROOT 副本作 fallback
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const readCss = async (name) => {
  try { return await readFile(path.join(SERVER_DIR, name), "utf8"); } catch {}
  try { return await readFile(path.join(ROOT, name), "utf8"); } catch {}
  return "";
};

const ROOT = process.env.BLOG_ROOT || "/root/blog";
const VAULT = path.join(ROOT, "vault");
const STATIC = process.env.BLOG_STATIC || "/var/www/blog";
const ASSETS = process.env.BLOG_ASSETS || path.join(STATIC, "assets");
const TOKEN_FILE = path.join(ROOT, "token");
const META = path.join(ROOT, "meta.json"); // 仅发布态：{ slug: { published, publishedAt } }
const PORT = Number(process.env.BLOG_PORT || 3082);
const NO_AUTH = process.env.BLOG_NO_AUTH === "1"; // dev 实例：免 token（独立 dev 库）
const EXT = ".tydora";
// 只读展示篇（dev）：protected.json 列 slug；游客仅可新建/写/删自己新建的篇。
let PROTECTED = new Set();
try { PROTECTED = new Set(JSON.parse(await readFile(path.join(ROOT, "protected.json"), "utf8"))); } catch {}
const guestOf = (req) => String(req.headers["x-guest-id"] || "");

await mkdir(VAULT, { recursive: true });
await mkdir(STATIC, { recursive: true });
await mkdir(ASSETS, { recursive: true });
let TOKEN;
try { TOKEN = (await readFile(TOKEN_FILE, "utf8")).trim(); }
catch { TOKEN = crypto.randomBytes(24).toString("hex"); await writeFile(TOKEN_FILE, TOKEN + "\n"); }
let meta = {};
try { meta = JSON.parse(await readFile(META, "utf8")); } catch {}
const saveMeta = async () => writeFile(META, JSON.stringify(meta, null, 2));

const validSlug = (s) =>
  typeof s === "string" && s.length > 0 && s.length <= 200 &&
  !s.startsWith("/") && !s.endsWith("/") && !s.includes("//") &&
  !s.includes("\\") && !s.includes("..") && !/[\x00-\x1f]/.test(s);
const json = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((resolve, reject) => {
  // ⚠️ 不可逐 chunk toString：多字节 UTF-8 字元可能被 chunk 邊界劈開 → replacement char ✗。
  // 先攒 Buffer，concat 後一次解碼 ✓。
  const chunks = [];
  let len = 0;
  req.on("data", (c) => { chunks.push(c); len += c.length; if (len > 32 * 1024 * 1024) { reject(new Error("too large")); req.destroy(); } });
  req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  req.on("error", reject);
});
const readRawBody = (req, limit = 16 * 1024 * 1024) => new Promise((resolve, reject) => {
  const chunks = [];
  let len = 0;
  req.on("data", (c) => { chunks.push(c); len += c.length; if (len > limit) { reject(new Error("too large")); req.destroy(); } });
  req.on("end", () => resolve(Buffer.concat(chunks)));
  req.on("error", reject);
});
const MIME_EXT = {
  "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg",
  "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/avif": "avif",
};
const EXT_MIME = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif",
};
const auth = (req) => NO_AUTH || (req.headers["authorization"] || "") === `Bearer ${TOKEN}`;

async function readDoc(slug) {
  const raw = await readFile(path.join(VAULT, slug + EXT), "utf8");
  const d = JSON.parse(raw);
  if (d.format !== "tydora" || d.version !== 1) throw new Error("bad tydora doc");
  return d;
}
async function writeDoc(slug, doc) {
  const target = path.join(VAULT, slug + EXT);
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = target + ".tmp";
  await writeFile(tmp, JSON.stringify(doc, null, 2));
  await rename(tmp, target);
}
async function walkVault(dir, base, out) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? base + "/" + e.name : e.name;
    if (e.isDirectory()) await walkVault(path.join(dir, e.name), rel, out);
    else if (e.name.endsWith(EXT)) out.push(rel.slice(0, -EXT.length));
  }
  return out;
}

function indexHtml(posts) {
  const items = posts.map((p) => `<li><a href="${encodeURI("/" + p.slug + ".html")}">${esc(p.title)}</a><span class="d">${p.updated ? new Date(p.updated).toISOString().slice(0, 10) : ""}</span></li>`).join("\n");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Blog</title>
<style>
:root{color-scheme:dark}body{margin:0;background:#14161a;color:#e6e6e6;font:16px/1.7 -apple-system,"Segoe UI","Noto Sans SC",sans-serif}
.wrap{max-width:760px;margin:0 auto;padding:48px 20px}h1{font-size:28px}a{color:#e8b339;text-decoration:none}a:hover{text-decoration:underline}
ul{list-style:none;padding:0}li{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #2a2d33}.d{opacity:.55;font-size:13px;white-space:nowrap}
.ed{display:inline-block;margin-top:28px;padding:6px 14px;border:1px solid #333;border-radius:8px;color:#9aa0a6;font-size:13px}
</style></head><body><div class="wrap"><h1>Blog</h1><ul>${items || "<li>（暂无文章）</li>"}</ul><a class="ed" href="/edit/">后台</a></div></body></html>`;
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function regenIndex() {
  const posts = [];
  for (const [slug, m] of Object.entries(meta)) {
    if (!m.published) continue;
    let title = slug, updated = m.publishedAt;
    try { const d = await readDoc(slug); title = d.title || slug; updated = d.updated || updated; } catch {}
    posts.push({ slug, title, updated });
  }
  posts.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  if (SHELL_V2) {
    const enriched = [];
    for (const p of posts) {
      let excerpt = "", words = 0, tags = [];
      try {
        const d = await readDoc(p.slug);
        const text = cleanMd(d.body || "");
        words = (text.match(/[一-鿿\w]/g) || []).length;
        excerpt = text.slice(0, 140);
      } catch {}
      enriched.push({ ...p, excerpt, words, tags, reading: Math.max(1, Math.round(words / 400)) + " min read", date: new Date(p.updated || Date.now()).toISOString().slice(0, 10) });
    }
    await writeFile(path.join(STATIC, "index.html"), homeV2(enriched));
    await writeFile(path.join(STATIC, "archive.html"), archiveV2(enriched));
    await writeFile(path.join(STATIC, "about.html"), aboutV2());
    return;
  }
  await writeFile(path.join(STATIC, "index.html"), indexHtml(posts));
}

// ── v2 博客前端殼（設計稿 tydora_blog_frontend.tsx 之布局；配色走 themes.css vars，明暗可切）──
// 僅 BLOG_SHELL=v2 之实例（dev）启用；prod 默认 v1 凍結。
const SHELL_V2 = process.env.BLOG_SHELL === "v2";
const BASE = process.env.BLOG_BASE || ""; // 实例路徑前綴（dev=/dev；prod 空）
let SHELL_CSS = "", THEMES_CSS = "";
SHELL_CSS = await readCss("blog-shell.css");
THEMES_CSS = (await readCss("../src/themes.css")) || (await readCss("themes.css"));
const stripTags = (s) => String(s).replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
// 摘要用：剝模板/數學/代碼/鏈接字面量，只留可讀文字
const cleanMd = (md) => String(md)
  .replace(/```[\s\S]*?```/g, " ")
  .replace(/\{\{(?:[^{}|]*\|)*([^{}|]*)\}\}/g, "$1")
  .replace(/\$\$[\s\S]*?\$\$/g, " ")
  .replace(/\$([^$\n]*)\$/g, "$1")
  .replace(/\\[a-zA-Z]+/g, " ")
  .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
  .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/^[>#\-\s*|]+/gm, " ")
  .replace(/[*_`~#>|]/g, " ")
  .replace(/\s+/g, " ").trim();
const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-4 h-4"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-4 h-4"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
// ── 設計稿图标（lucide 线稿，stroke=currentColor）──
const IC = (body, cls = "") => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${cls}">${body}</svg>`;
const ARROW_L = IC('<path d="M19 12H5M12 19l-7-7 7-7"/>');
const ARROW_R = IC('<path d="M5 12h14M12 5l7 7-7 7"/>');
const PEN = IC('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>');
const CAL = IC('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>');
const FILETXT = IC('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v8h6M16 13H8M16 17H8"/>');
const CLOCK = IC('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>');
const SPARK = IC('<path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/>');
const LAYERS = IC('<path d="M12 2L2 7l10 5 10-5z"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5"/>');
const BOOK = IC('<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>');
const TERM = IC('<path d="M4 17l6-6-6-6M12 19h8"/>');

// ── 文章頁专属 CSS（設計稿 tydora_blog_frontend.tsx 之排版；配色走 themes.css vars）──
// ⚠ export 烘焙會帶入 global.css 的 html,body{font-size:14px;overflow:hidden} ——
// 此處復位 16px／可滾，否則 rem utilities 全縮 12.5%（顶栏 896／toc 196 之病根）。
// HEAD_CSS：布局／图标尺寸／root 复位 —— 必於 <head> 先 paint 前生效，
// 否則 body 內巨型 export <style> 解析期間 svg 無尺寸 → 「巨大图标」閃現。
// 与 export css 冲突者皆 !important（export 在 body 較晚但無 important）。
const HEAD_CSS = `
html,body{font-size:16px!important;height:auto!important;overflow:auto!important}
body{background:var(--bg-primary)!important;color:var(--text-primary)!important}
.export-page,.tiptap-export-content{background:transparent!important}
.tydora-blog-content .export-page{padding:0!important;max-width:none!important;margin:0!important}
.tydora-blog-content .tiptap-export-content>:first-child{margin-top:0!important}
.blog-boot{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:var(--bg-primary)}
.blog-spin{width:28px;height:28px;border-radius:50%;border:3px solid var(--border);border-top-color:var(--accent);animation:blogspin .8s linear infinite}
@keyframes blogspin{to{transform:rotate(360deg)}}
.blog-progress{position:fixed;top:0;left:0;right:0;height:2px;z-index:50;pointer-events:none}
#blog-progress-bar{height:100%;width:0;background:linear-gradient(90deg,var(--accent),var(--text-strong,var(--accent)));transition:width .075s linear}
.blog-main{max-width:1024px;margin:0 auto;padding:40px 32px 96px;width:100%}
.blog-crumb{max-width:720px;margin:0 0 32px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.blog-crumb a{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:500;color:var(--text-secondary);text-decoration:none;transition:color .15s}
.blog-crumb a svg{width:14px;height:14px}
.blog-crumb-back:hover{color:var(--text-primary)}
.blog-crumb-edit:hover{color:var(--accent)}
.blog-cols{display:flex;align-items:flex-start;gap:48px}
.blog-article{width:100%;max-width:720px;min-width:0}
.blog-head{padding-bottom:32px;margin-bottom:32px;border-bottom:1px solid var(--border)}
.blog-head h1{font-size:34px;font-weight:700;letter-spacing:-.02em;line-height:1.25;margin:0 0 16px}
.blog-meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;font-size:12px;color:var(--text-secondary)}
.blog-meta .mi{display:inline-flex;align-items:center;gap:6px;font-variant-numeric:tabular-nums}
.blog-meta .mi-date{font-family:var(--font-mono,monospace)}
.blog-meta svg{width:14px;height:14px;opacity:.75}
.blog-tag{padding:2px 8px;border-radius:4px;background:var(--bg-secondary);border:1px solid var(--border);font-size:11px;font-weight:500;color:var(--text-secondary)}
.blog-toc{display:none;width:224px;flex-shrink:0}
@media(min-width:1024px){.blog-toc{display:block}}
.blog-toc-inner{position:sticky;top:96px}
.blog-toc-title{font-size:11px;font-weight:600;letter-spacing:.1em;color:var(--text-tertiary);margin-bottom:12px}
.blog-toc-nav{border-left:1px solid var(--border);padding-left:12px;display:flex;flex-direction:column;gap:8px}
.blog-toc-link{display:block;font-size:13px;line-height:1.4;color:var(--text-secondary);text-decoration:none;transition:color .15s}
.blog-toc-link.lv3{padding-left:12px;font-size:12px}
.blog-toc-link:hover{color:var(--text-primary)}
.blog-toc-link.active{color:var(--accent);font-weight:500}
.blog-code{margin:24px 0;border-radius:12px;overflow:hidden;border:1px solid var(--border);background:var(--bg-secondary)}
.blog-code-head{display:flex;align-items:center;justify-content:space-between;padding:8px 16px;font-family:var(--font-mono,monospace);font-size:11px;border-bottom:1px solid var(--border);color:var(--text-tertiary);background:var(--bg-hover)}
.blog-code-head>span{text-transform:uppercase;letter-spacing:.08em}
.blog-code-copy{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:4px;border:none;background:transparent;color:inherit;font:inherit;cursor:pointer;transition:background .15s,color .15s}
.blog-code-copy:hover{background:var(--bg-surface);color:var(--text-primary)}
.blog-foot{margin-top:64px;padding-top:32px;border-top:1px solid var(--border)}
.blog-foot-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:32px}
.blog-colophon{display:inline-flex;align-items:center;gap:8px;font-size:12px;padding:6px 12px;border-radius:999px;border:1px solid var(--border);background:var(--bg-secondary);color:var(--text-secondary)}
.blog-colophon svg{width:14px;height:14px;color:var(--accent)}
.blog-top{border:none;background:none;font-size:12px;color:var(--text-secondary);cursor:pointer;transition:color .15s}
.blog-top:hover{color:var(--text-primary)}
.blog-pn-grid{display:grid;grid-template-columns:1fr;gap:12px}
@media(min-width:640px){.blog-pn-grid{grid-template-columns:1fr 1fr}}
.blog-pn{display:block;padding:16px;border-radius:12px;border:1px solid var(--border);background:var(--bg-secondary);text-decoration:none;transition:border-color .15s;min-width:0}
.blog-pn:hover{border-color:color-mix(in srgb,var(--accent) 45%,var(--border))}
.blog-pn-label{display:flex;align-items:center;gap:4px;font-size:11px;color:var(--text-tertiary);margin-bottom:4px}
.blog-pn-label svg{width:12px;height:12px}
.blog-pn.next .blog-pn-label{justify-content:flex-end}
.blog-pn.next .blog-pn-title{text-align:right}
.blog-pn-title{font-size:14px;font-weight:500;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:color .15s}
.blog-pn:hover .blog-pn-title{color:var(--accent)}
@media(max-width:640px){.blog-main{padding:32px 20px 80px}.blog-head h1{font-size:28px}}
`;
// BODY_CSS：正文排版_override —— 必於 export <style> 之後（同 specificity 後者勝）
const BODY_CSS = `
.tydora-blog-content{font-size:16px;line-height:1.88;color:var(--text-primary)}
.tydora-blog-content p{margin:16px 0;font-size:16px;line-height:1.88}
.tydora-blog-content h2{font-size:21px;font-weight:600;letter-spacing:-.01em;margin:44px 0 16px;padding-bottom:10px;border-bottom:1px solid var(--border);background:none;display:flex;align-items:center;gap:8px;scroll-margin-top:96px}
.tydora-blog-content h2::after{content:"#";font-family:var(--font-mono,monospace);font-size:14px;color:var(--accent);opacity:0;transition:opacity .15s}
.tydora-blog-content h2:hover::after{opacity:1}
.tydora-blog-content h3{font-size:17px;font-weight:600;margin:32px 0 12px;display:flex;align-items:center;gap:8px;scroll-margin-top:96px}
.tydora-blog-content h3::after{content:"#";font-family:var(--font-mono,monospace);font-size:12px;color:var(--accent);opacity:0;transition:opacity .15s}
.tydora-blog-content h3:hover::after{opacity:1}
.tydora-blog-content ul:not([data-type="taskList"]){list-style:none;padding-left:4px;margin:16px 0;display:flex;flex-direction:column;gap:10px}
.tydora-blog-content ul:not([data-type="taskList"])>li{position:relative;padding-left:18px;line-height:1.85;margin:0}
.tydora-blog-content ul:not([data-type="taskList"])>li::before{content:"";position:absolute;left:0;top:.72em;width:6px;height:6px;border-radius:50%;background:var(--accent);opacity:.8}
.tydora-blog-content ol{margin:16px 0;padding-left:24px;display:flex;flex-direction:column;gap:10px}
.tydora-blog-content li{line-height:1.85}
.tydora-blog-content blockquote{margin:24px 0;padding:12px 16px;border-left:3px solid var(--accent);border-radius:0 8px 8px 0;background:var(--bg-secondary);color:var(--text-secondary);font-size:15.5px;line-height:1.85}
.tydora-blog-content blockquote p{margin:0;font-size:15.5px;line-height:1.85}
.tydora-blog-content div.tiptap-mathematics-render{margin:28px 0;padding:24px 20px;border-radius:12px;border:1px solid var(--border);background:var(--bg-secondary);text-align:center;overflow-x:auto;overflow-y:hidden;transition:border-color .15s}
.tydora-blog-content div.tiptap-mathematics-render:hover{border-color:color-mix(in srgb,var(--accent) 35%,var(--border))}
/* y 必 hidden：KaTeX strut 溢 3px 會生豎滾動條佔 15px，致居中偏 8px */
.tydora-blog-content div.tiptap-mathematics-render .block-math-inner{display:block;overflow-x:auto;overflow-y:hidden;padding:2px 0 6px;text-align:center}
.tydora-blog-content .katex-display{margin:0;text-align:center}
.tydora-blog-content .katex{font-size:1.15em}
.tydora-blog-content .blog-code pre{margin:0;padding:16px;font-size:13.5px;line-height:1.7;overflow-x:auto;background:transparent!important;border:none!important;border-radius:0!important}
.tydora-blog-content .code-block-toolbar-wrapper{margin:0!important;padding:0!important;background:transparent!important;border:none!important;border-radius:0!important;box-shadow:none!important}
.tydora-blog-content table{width:100%;border-collapse:separate;border-spacing:0;margin:24px 0;border:1px solid var(--border);border-radius:12px;overflow:hidden;font-size:14px;text-align:left}
.tydora-blog-content thead tr{background:var(--bg-secondary)}
.tydora-blog-content th{padding:10px 16px;font-weight:600;color:var(--text-primary);border-bottom:1px solid var(--border)}
.tydora-blog-content td{padding:10px 16px;color:var(--text-secondary);border-top:1px solid var(--border)}
.tydora-blog-content tbody tr:first-child td{border-top:none}
.tydora-blog-content tbody tr:hover{background:var(--bg-hover)}
`;
// 閱讀進度條 ＋ 目錄 scrollspy ＋ 代碼複製（靜頁無框架，原生 JS）
const ARTICLE_JS = `
(function(){
var bar=document.getElementById("blog-progress-bar");
var links=[].slice.call(document.querySelectorAll(".blog-toc-link"));
var hs=links.map(function(a){return document.getElementById(a.getAttribute("data-toc"));}).filter(Boolean);
function upd(){
var h=document.documentElement;var max=h.scrollHeight-h.clientHeight;
if(bar)bar.style.width=(max>0?(h.scrollTop/max)*100:0)+"%";
var cur=null;for(var i=0;i<hs.length;i++){if(hs[i].getBoundingClientRect().top<=120)cur=hs[i].id;}
links.forEach(function(a){a.classList.toggle("active",a.getAttribute("data-toc")===cur);});
}
document.addEventListener("scroll",upd,{passive:true});window.addEventListener("resize",upd);upd();
window.__blogCopyCode=function(btn){var pre=btn.closest(".blog-code").querySelector("pre");if(!pre)return;var t=pre.innerText;
function done(){btn.textContent="已复制";setTimeout(function(){btn.textContent="复制";},1800);}
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(done,function(){});}
else{var ta=document.createElement("textarea");ta.value=t;document.body.appendChild(ta);ta.select();try{document.execCommand("copy");done();}catch(e){}document.body.removeChild(ta);}};
})();
`;
function shellHead(title, indexJson) {
  return `<!doctype html><html lang="zh-CN" data-theme="black-yellow"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>${THEMES_CSS}</style><style>${SHELL_CSS}</style>
<style>html{scroll-behavior:smooth}body{background:var(--bg-primary);color:var(--text-primary)}::selection{background:var(--accent);color:var(--bg-primary)}html[data-theme="white"]{--accent:#b45309;--accent-hover:#b45309;--text-strong:#b45309}
.mi-ic svg{width:14px;height:14px;opacity:.75}
.blog-tl{border-left:1px solid var(--border);padding-left:24px;display:flex;flex-direction:column;gap:24px}
.blog-tl-item{position:relative}
.blog-tl-dot{position:absolute;left:-29px;top:8px;width:10px;height:10px;border-radius:50%;background:var(--bg-primary);border:2px solid var(--accent);transition:background .15s}
.blog-tl-item:hover .blog-tl-dot{background:var(--accent)}
.blog-about-card{padding:32px;border-radius:16px;border:1px solid var(--border);background:var(--bg-secondary);display:flex;flex-direction:column;gap:20px;line-height:1.85;font-size:15.5px;color:var(--text-secondary)}
.blog-about-grid{display:grid;grid-template-columns:1fr;gap:12px;padding-top:8px}
@media(min-width:640px){.blog-about-grid{grid-template-columns:repeat(3,1fr)}}
.blog-about-feat{padding:16px;border-radius:12px;border:1px solid var(--border);background:var(--bg-primary)}
.blog-about-ic{display:block;margin-bottom:8px;color:var(--accent)}
.blog-about-ic svg{width:16px;height:16px}${HEAD_CSS}</style>
<script>window.addEventListener("load",function(){var b=document.getElementById("blog-boot");if(b)b.remove();});setTimeout(function(){var b=document.getElementById("blog-boot");if(b)b.remove();},8000);</script>
<script>
(function(){var t=localStorage.getItem("blog-theme")||"black-yellow";document.documentElement.dataset.theme=t;
window.__blogToggle=function(){var n=document.documentElement.dataset.theme==="black-yellow"?"white":"black-yellow";document.documentElement.dataset.theme=n;localStorage.setItem("blog-theme",n);var b=document.getElementById("theme-btn");if(b)b.innerHTML=n==="black-yellow"?${JSON.stringify(SUN)}:${JSON.stringify(MOON)};};
window.__blogSearch=function(open){var o=document.getElementById("search-overlay");if(!o)return;o.style.display=open?"flex":"none";if(open){var i=document.getElementById("search-input");i.value="";window.__blogFilter("");i.focus();}};
window.__blogFilter=function(q){var list=document.getElementById("search-list");q=(q||"").toLowerCase();var idx=window.__blogIndex||[];var hit=idx.filter(function(p){return !q||p.title.toLowerCase().includes(q)||p.slug.toLowerCase().includes(q)||(p.excerpt||"").toLowerCase().includes(q);});list.innerHTML=hit.map(function(p){return '<a class="block px-4 py-3 hover:bg-[var(--bg-hover)] border-b border-[var(--border)]" href="'+encodeURI(p.url)+'"><div class="text-sm font-medium">'+p.title.replace(/&/g,"&amp;").replace(/</g,"&lt;")+'</div><div class="text-xs text-[var(--text-secondary)] mt-0.5 font-mono">'+p.slug.replace(/&/g,"&amp;").replace(/</g,"&lt;")+'</div></a>';}).join("")||'<div class="px-4 py-6 text-center text-xs text-[var(--text-secondary)]">无匹配</div>';};
document.addEventListener("keydown",function(e){if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();window.__blogSearch(true);}if(e.key==="Escape")window.__blogSearch(false);});
document.addEventListener("DOMContentLoaded",function(){var b=document.getElementById("theme-btn");if(b)b.innerHTML=document.documentElement.dataset.theme==="black-yellow"?${JSON.stringify(SUN)}:${JSON.stringify(MOON)};});})();
</script></head>`;
}
function headerV2(active, indexJson) {
  const nav = [["index.html", "文章", "home"], ["archive.html", "归档", "archive"], ["about.html", "关于", "about"]]
    .map(([href, label, key]) => `<a href="${href}" class="px-2.5 py-1.5 rounded-md text-xs sm:text-[13px] font-medium transition-colors ${active === key ? "text-[var(--text-primary)] bg-[var(--bg-hover)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}">${label}</a>`).join("");
  return `<body class="min-h-screen flex flex-col"><div id="blog-boot" class="blog-boot"><div class="blog-spin"></div></div>
<header class="sticky top-0 z-40 h-14 backdrop-blur-md border-b border-[var(--border)] bg-[var(--bg-primary)]/80">
<div class="max-w-5xl mx-auto h-full px-5 sm:px-8 flex items-center justify-between gap-4">
<a href="index.html" class="flex items-center gap-2.5 group"><span class="w-2 h-2 rounded-full bg-[var(--accent)] transition-transform group-hover:scale-125"></span><span class="font-semibold text-[15px] tracking-tight">Tydora Blog</span></a>
<div class="flex items-center gap-1 sm:gap-2">
<nav class="flex items-center gap-0.5 sm:gap-1 mr-1 sm:mr-2">${nav}</nav>
<button onclick="__blogSearch(true)" title="搜索文章 (Ctrl+K)" class="px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 border border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-3.5 h-3.5"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg><kbd class="hidden sm:inline font-mono text-[10px] opacity-75">⌘K</kbd></button>
<button id="theme-btn" onclick="__blogToggle()" title="切换明暗" class="p-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--accent)]"></button>
<a href="${BASE}/edit/" class="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="w-3.5 h-3.5"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg><span>后台</span></a>
</div></div></header>
<div id="search-overlay" style="display:none" class="fixed inset-0 z-50 bg-black/50 items-start justify-center pt-24 px-4" onclick="if(event.target===this)__blogSearch(false)">
<div class="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] shadow-2xl overflow-hidden">
<input id="search-input" oninput="__blogFilter(this.value)" placeholder="搜索标题 / slug / 摘要..." class="w-full px-4 py-3 bg-transparent text-sm focus:outline-none border-b border-[var(--border)]"/>
<div id="search-list" class="max-h-80 overflow-y-auto"></div>
</div></div>
<script>window.__blogIndex=${indexJson};</script>`;
}
const footerV2 = () => `<footer class="border-t border-[var(--border)] mt-auto"><div class="max-w-5xl mx-auto px-5 sm:px-8 py-8 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-secondary)]"><span>© ${new Date().getFullYear()} Tydora Blog · Written &amp; Rendered with <span class="text-[var(--accent)]">.tydora</span></span><span class="font-mono">static · no runtime framework</span></div></footer></body></html>`;
const indexJsonOf = (posts) => JSON.stringify(posts.map((p) => ({ slug: p.slug, title: p.title, excerpt: p.excerpt || "", url: BASE + "/" + p.slug + ".html" })));
function yearGroups(posts) {
  const map = new Map();
  for (const p of posts) { const y = (p.date || "").slice(0, 4) || "----"; if (!map.has(y)) map.set(y, []); map.get(y).push(p); }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}
function homeV2(posts) {
  // 標籤篩選 pills（設計稿 ALL_TAGS 行）：靜頁以原生 JS 切 article 顯示
  const tags = [...new Set(posts.flatMap((p) => p.tags))];
  const pillOn = "px-3 py-1 rounded-full text-xs font-medium bg-[var(--text-primary)] text-[var(--bg-primary)]";
  const pillOff = "px-3 py-1 rounded-full text-xs font-medium bg-[var(--bg-secondary)] text-[var(--text-secondary)] border border-[var(--border)] hover:text-[var(--accent)]";
  const groups = yearGroups(posts).map(([year, ps]) => `<section><div class="flex items-center gap-3 mb-5"><span class="font-mono text-xs font-semibold tracking-widest text-[var(--text-secondary)]">${year}</span><div class="h-px flex-1 bg-[var(--border)]"></div></div>
<div class="space-y-2">${ps.map((p) => `<article class="group -mx-4 px-4 py-4 rounded-xl transition-all hover:bg-[var(--bg-secondary)] cursor-pointer" data-tags="${esc(p.tags.join(","))}" onclick="location.href=encodeURI('${BASE}/${p.slug}.html')">
<div class="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1 sm:gap-4"><h2 class="text-[17px] font-semibold tracking-tight group-hover:text-[var(--accent)]">${esc(p.title)}</h2><time class="font-mono text-xs tabular-nums shrink-0 text-[var(--text-secondary)]">${p.date}</time></div>
<p class="mt-2 text-[14px] leading-relaxed line-clamp-2 text-[var(--text-secondary)]">${esc(p.excerpt)}</p>
<div class="mt-3 flex flex-wrap items-center gap-3 text-[12px] text-[var(--text-secondary)]"><span class="inline-flex items-center gap-1.5 mi-ic">${FILETXT}${p.words} 字</span><span class="inline-flex items-center gap-1.5 mi-ic">${CLOCK}${p.reading}</span>${p.tags.map((t) => `<span class="px-2 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px]">#${esc(t)}</span>`).join("")}</div>
</article>`).join("")}</div></section>`).join("");
  return shellHead("Tydora Blog", indexJsonOf(posts)) + headerV2("home", indexJsonOf(posts)) +
    `<main class="max-w-3xl mx-auto px-5 sm:px-8 pt-14 pb-24 w-full">
<section class="mb-12"><h1 class="text-3xl sm:text-4xl font-bold tracking-tight mb-3">Tydora Blog</h1>
<p class="text-[15px] leading-relaxed text-[var(--text-secondary)]">笔记、密码学、语言与随笔 — Written &amp; Rendered with <span class="text-[var(--accent)]">.tydora</span></p>
<div class="mt-7 flex flex-wrap items-center gap-2" id="tag-filter"><button data-tag="" class="${pillOn}">全部文章</button>${tags.map((t) => `<button data-tag="${esc(t)}" class="${pillOff}">#${esc(t)}</button>`).join("")}<span class="${pillOff}">${posts.length} 篇</span></div></section>
<div class="space-y-12">${groups || '<div class="text-sm text-[var(--text-secondary)]">（暂无文章）</div>'}</div>
<script>(function(){var f=document.getElementById("tag-filter");if(!f)return;f.addEventListener("click",function(e){var b=e.target.closest("button[data-tag]");if(!b)return;var t=b.getAttribute("data-tag");[].forEach.call(f.querySelectorAll("button[data-tag]"),function(x){x.className=x===b?${JSON.stringify(pillOn)}:${JSON.stringify(pillOff)};});[].forEach.call(document.querySelectorAll("article[data-tags]"),function(a){a.style.display=!t||(","+a.getAttribute("data-tags")+",").indexOf(","+t+",")>=0?"":"none";});});})();</script></main>` + footerV2();
}
function archiveV2(posts) {
  // 設計稿之時間線：左豎線＋圓點，日期＋標題一行
  const items = posts.map((p) => `<div class="blog-tl-item"><span class="blog-tl-dot"></span><div class="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-4"><time class="font-mono text-xs tabular-nums shrink-0 text-[var(--text-secondary)]">${p.date}</time><a href="${encodeURI(BASE + "/" + p.slug + ".html")}" class="text-left text-[15px] font-medium text-[var(--text-primary)] hover:text-[var(--accent)] transition-colors">${esc(p.title)}</a></div></div>`).join("");
  return shellHead("归档 · Tydora Blog", indexJsonOf(posts)) + headerV2("archive", indexJsonOf(posts)) +
    `<main class="max-w-3xl mx-auto px-5 sm:px-8 pt-14 pb-24 w-full"><h1 class="text-2xl sm:text-3xl font-bold tracking-tight mb-2">归档</h1><p class="text-sm mb-10 text-[var(--text-secondary)]">共收录 ${posts.length} 篇文章，按发布时间倒序排列。</p>
<div class="blog-tl">${items || '<div class="text-sm text-[var(--text-secondary)]">（暂无文章）</div>'}</div></main>` + footerV2();
}
function aboutV2() {
  const ij = "[]";
  const feat = (ic, title, desc) => `<div class="blog-about-feat"><span class="blog-about-ic">${ic}</span><div class="text-sm font-semibold mb-1 text-[var(--text-primary)]">${title}</div><div class="text-xs leading-relaxed text-[var(--text-secondary)]">${desc}</div></div>`;
  return shellHead("关于 · Tydora Blog", ij) + headerV2("about", ij) +
    `<main class="max-w-3xl mx-auto px-5 sm:px-8 pt-14 pb-24 w-full"><h1 class="text-2xl sm:text-3xl font-bold tracking-tight mb-6">关于 Tydora Blog</h1>
<div class="blog-about-card">
<p>这里是一个围绕<strong>密码学、系统工程与日常学习</strong>建立的个人数字花园。所有文章均在自研的 <span class="text-[var(--accent)] font-medium">Tydora</span> 网页端编辑器中撰写，以纯文本 <code class="font-mono text-sm">.tydora</code> 格式持久化，并编译为轻量级静态页面发布。</p>
<div class="blog-about-grid">${feat(LAYERS, "动静分离", "静态页毫秒级直出，写作后台独立鉴权")}${feat(BOOK, "富文本扩展", "原生支持 LaTeX 数学、日文注音与行内高亮")}${feat(TERM, "纯文本归档", "每篇文章均对应 Git 管理的 .tydora 源文件")}</div>
<p class="text-xs">写作后台：<a class="text-[var(--accent)] hover:underline" href="${BASE}/edit/">${BASE}/edit/</a>${SHELL_V2 ? "（免 token，独立库）" : "（需 token）"}；developer 预览：<a class="text-[var(--accent)] hover:underline" href="/dev/edit/">/dev/edit/</a>。</p>
</div></main>` + footerV2();
}
function articleV2(p, bodyHtml, styles, toc, prev, next, indexJson) {
  // 目錄：設計稿之 sticky 右欄＋scrollspy 高亮（active 由 ARTICLE_JS 驅動）
  const tocHtml = toc.length ? `<aside class="blog-toc"><div class="blog-toc-inner"><div class="blog-toc-title">目录</div><nav class="blog-toc-nav">${toc.map((t) => `<a href="#${t.id}" data-toc="${t.id}" class="blog-toc-link${t.level === 3 ? " lv3" : ""}">${esc(t.text)}</a>`).join("")}</nav></div></aside>` : "";
  const card = (q, dir) => q ? `<a href="${encodeURI(BASE + "/" + q.slug + ".html")}" class="blog-pn${dir === "next" ? " next" : ""}"><div class="blog-pn-label">${dir === "next" ? `<span>下一篇</span>${ARROW_R}` : `${ARROW_L}<span>上一篇</span>`}</div><div class="blog-pn-title">${esc(q.title)}</div></a>` : `<span></span>`;
  return shellHead(p.title + " · Tydora Blog", indexJson) + headerV2("home", indexJson) +
    `<div class="blog-progress"><div id="blog-progress-bar"></div></div>
<main class="blog-main">
<div class="blog-crumb">
<a href="index.html" class="blog-crumb-back">${ARROW_L}<span>返回文章列表</span></a>
<a href="${BASE}/edit/?file=${encodeURIComponent(p.slug)}" class="blog-crumb-edit">${PEN}<span>编辑此文</span></a>
</div>
<div class="blog-cols">
<article class="blog-article">
<header class="blog-head"><h1>${esc(p.title)}</h1>
<div class="blog-meta"><span class="mi mi-date">${CAL}${p.date}</span><span class="mi">${FILETXT}${p.words} 字</span><span class="mi">${CLOCK}${p.reading}</span>${p.tags.map((t) => `<span class="blog-tag">#${esc(t)}</span>`).join("")}</div></header>
<style>${styles}</style>
<style>${BODY_CSS}</style>
<div class="tydora-blog-content">${bodyHtml}</div>
<footer class="blog-foot">
<div class="blog-foot-row"><span class="blog-colophon">${SPARK}<span>创作于 Tydora · 静态构建</span></span><button class="blog-top" onclick="window.scrollTo({top:0,behavior:'smooth'})">回到顶部 ↑</button></div>
<div class="blog-pn-grid">${card(prev, "prev")}${card(next, "next")}</div>
</footer>
</article>${tocHtml}</div></main>` + footerV2().replace("</body>", `<script>${ARTICLE_JS}</script></body>`);
}

// 將 v1 完整 export doc 重 wrap 為 v2 殼（publish 與 rebuild 共用）
async function wrapArticleV2(slug, html) {
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
  let body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/) || [, html])[1];
  body = body.replace(/(href|src)="\/(?!dev\/|\/)/g, `$1="${BASE}/`);
  // 殼已顯示標題/品牌：去 export 品牌頭與正文首個 h1，避免重複標題（設計稿要求）
  body = body.replace(/<div class="export-app-header"[\s\S]*?<\/div>/, "");
  body = body.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, "");
  // 剝烘焙之 inline 背景（prepareExportElement 固定黑黄），令內容跟隨頁面明暗主題
  body = body.replace(/style="([^"]*)"/g, (m, s) => 'style="' + s.replace(/background(-color)?:[^;]+;?/g, "") + '"');
  const toc = [];
  let ti = 0;
  body = body.replace(/<h([23])([^>]*)>([\s\S]*?)<\/h\1>/g, (m, lv, attrs, inner) => {
    const id = "toc-" + ti++;
    toc.push({ id, level: Number(lv), text: stripTags(inner) });
    return `<h${lv}${attrs} id="${id}">${inner}</h${lv}>`;
  });
  // 代碼塊：設計稿之圓角卡片＋語言標籤＋複製按鈕（lang 取自 code 之 language-* class）
  // lang 來源：NodeView 外wrapper 之 data-language（pre.code-block-content 無 language class）→ code/pre 之 language-* → text
  body = body.replace(/(<div[^>]*code-block-toolbar-wrapper[^>]*>\s*)?<pre([^>]*)>([\s\S]*?)<\/pre>/g, (m, wrap, attrs, inner) => {
    const lang = ((wrap || "").match(/data-language="([^"]+)"/) || inner.match(/class="[^"]*language-([\w+#.-]+)/) || attrs.match(/language-([\w+#.-]+)/) || [, "text"])[1];
    return `${wrap || ""}<div class="blog-code"><div class="blog-code-head"><span>${esc(lang)}</span><button class="blog-code-copy" onclick="__blogCopyCode(this)">复制</button></div><pre${attrs}>${inner}</pre></div>`;
  });
  const text = stripTags(body);
  const words = (text.match(/[一-鿿\w]/g) || []).length;
  const d = await readDoc(slug).catch(() => null);
  const p = {
    slug, title: String(d?.title || slug),
    date: new Date(d?.updated || Date.now()).toISOString().slice(0, 10),
    words, reading: Math.max(1, Math.round(words / 400)) + " min read",
    tags: [],
  };
  const pubs = [];
  for (const [s2, m2] of Object.entries(meta)) {
    if (!m2.published) continue;
    let t2 = s2, u2 = m2.publishedAt;
    try { const dd = await readDoc(s2); t2 = dd.title || s2; u2 = dd.updated || u2; } catch {}
    pubs.push({ slug: s2, title: t2, updated: u2 });
  }
  pubs.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const i = pubs.findIndex((x) => x.slug === slug);
  const prev = i > 0 ? pubs[i - 1] : null;
  const next = i >= 0 && i < pubs.length - 1 ? pubs[i + 1] : null;
  return articleV2(p, body, styles, toc, prev, next, indexJsonOf(pubs.map((x) => ({ ...x, excerpt: "" }))));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    if (req.method === "GET" && p.startsWith("/assets/")) {
      const name = path.basename(decodeURIComponent(p.slice("/assets/".length)));
      if (!name || name.includes("..")) return json(res, 400, { error: "bad asset" });
      const data = await readFile(path.join(ASSETS, name)).catch(() => null);
      if (!data) return json(res, 404, { error: "nf" });
      const ext = path.extname(name).slice(1).toLowerCase();
      res.writeHead(200, { "content-type": EXT_MIME[ext] || "application/octet-stream", "cache-control": "public, max-age=3600" });
      return res.end(data);
    }
    if (!p.startsWith("/api/")) return json(res, 404, { error: "nf" });
    if (!auth(req)) return json(res, 401, { error: "unauthorized" });
    const seg = p.slice("/api/".length).split("/").filter(Boolean);
    // slug 可含子路径：/api/notes/<slug...> → seg[1..] join
    const slugOf = (from) => decodeURIComponent(seg.slice(from).join("/"));

    if (req.method === "POST" && seg[0] === "assets" && seg.length === 1) {
      const ct = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      const origName = decodeURIComponent(String(req.headers["x-filename"] || ""));
      const extFromName = path.extname(origName).slice(1).toLowerCase();
      const ext = MIME_EXT[ct] || (EXT_MIME[extFromName] ? extFromName : "");
      if (!ext) return json(res, 400, { error: "unsupported image type" });
      const buf = await readRawBody(req);
      if (!buf.length) return json(res, 400, { error: "empty file" });
      const stamp = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
      const filename = `img-${stamp}-${crypto.randomBytes(3).toString("hex")}.${ext}`;
      await writeFile(path.join(ASSETS, filename), buf);
      return json(res, 200, { ok: true, url: `/assets/${filename}`, name: filename });
    }
    if (req.method === "GET" && seg[0] === "notes" && seg.length === 1) {
      const slugs = await walkVault(VAULT, "", []);
      const list = [];
      for (const slug of slugs) {
        let title = slug, updated = 0;
        try { const d = await readDoc(slug); title = d.title || slug; updated = d.updated || 0; } catch {}
        if (!updated) { const st = await stat(path.join(VAULT, slug + EXT)); updated = st.mtimeMs; }
        list.push({ slug, title, updated, published: !!meta[slug]?.published, protected: PROTECTED.has(slug), owner: meta[slug]?.owner || "" });
      }
      list.sort((a, b) => b.updated - a.updated);
      return json(res, 200, list);
    }
    if (req.method === "GET" && seg[0] === "notes" && seg.length >= 2) {
      const slug = slugOf(1);
      if (!validSlug(slug)) return json(res, 400, { error: "bad slug" });
      const d = await readDoc(slug);
      return json(res, 200, { slug, title: d.title || slug, md: d.body || "" });
    }
    if (req.method === "PUT" && seg[0] === "notes" && seg.length >= 2) {
      const slug = slugOf(1);
      if (!validSlug(slug)) return json(res, 400, { error: "bad slug" });
      const guest = guestOf(req);
      if (PROTECTED.has(slug)) return json(res, 403, { error: "read-only demo" });
      const exists = await readDoc(slug).then(() => true).catch(() => false);
      const owner = meta[slug]?.owner || "";
      if (exists && owner && owner !== guest) return json(res, 403, { error: "not owner" });
      if (!exists) { meta[slug] = { ...(meta[slug] || {}), owner: guest }; await saveMeta(); }
      const body = JSON.parse(await readBody(req));
      let created = Date.now();
      try { created = (await readDoc(slug)).created || created; } catch {}
      await writeDoc(slug, {
        format: "tydora", version: 1,
        title: String(body.title || slug),
        created, updated: Date.now(),
        body: String(body.md ?? ""),
      });
      return json(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && seg[0] === "notes" && seg.length >= 2) {
      const slug = slugOf(1);
      if (!validSlug(slug)) return json(res, 400, { error: "bad slug" });
      if (PROTECTED.has(slug)) return json(res, 403, { error: "read-only demo" });
      const owner = meta[slug]?.owner || "";
      if (owner && owner !== guestOf(req)) return json(res, 403, { error: "not owner" });
      await unlink(path.join(VAULT, slug + EXT)).catch(() => {});
      await unlink(path.join(STATIC, slug + ".html")).catch(() => {});
      delete meta[slug];
      await saveMeta(); await regenIndex();
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && seg[0] === "rebuild" && seg.length === 1) {
      // 以現有 v1 靜態頁重 wrap 為 v2 殼（promote 用；不經瀏覽器）
      if (!SHELL_V2) return json(res, 400, { error: "shell v2 disabled" });
      let rebuilt = 0, skipped = 0;
      for (const [slug, m] of Object.entries(meta)) {
        if (!m.published) continue;
        const target = path.join(STATIC, slug + ".html");
        let old = "";
        try { old = await readFile(target, "utf8"); } catch { skipped++; continue; }
        // 只數 div 實標：inline CSS 亦含 .tydora-blog-content 選擇器，裸字計數會誤判嵌套
        const marks = (old.match(/<div class="tydora-blog-content">/g) || []).length;
        if (marks > 1) { skipped++; continue; } // 嵌套殼：拒自動处理，需自备份/重發布復原
        if (marks === 1) {
          // 單層 v2 → 還原出 export doc 再重 wrap（冪等）
          const ex = [...old.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).filter((s) => s.includes(".katex") || s.includes("export-page")).join("\n");
          let inner = (old.match(/<div class="tydora-blog-content">([\s\S]*)<\/div>\s*<footer/) || [, ""])[1];
          inner = inner.replace(/ id="toc-\d+"/g, "");
          // 冪等：剝舊代碼卡片殼，免重 wrap 時嵌套雙層
          inner = inner.replace(/<div class="blog-code"><div class="blog-code-head">[\s\S]*?<\/div><pre/g, "<pre").replace(/<\/pre><\/div>/g, "</pre>");
          old = `<html><head><style>${ex}</style></head><body>${inner}</body></html>`;
        }
        const out = await wrapArticleV2(slug, old);
        const tmp = target + ".tmp";
        await writeFile(tmp, out);
        await rename(tmp, target);
        rebuilt++;
      }
      await regenIndex();
      return json(res, 200, { ok: true, rebuilt, skipped });
    }
    if (req.method === "POST" && seg[0] === "publish" && seg.length === 1) {
      const body = JSON.parse(await readBody(req));
      const slug = String(body.slug || "");
      if (!validSlug(slug)) return json(res, 400, { error: "bad slug" });
      if (PROTECTED.has(slug)) return json(res, 403, { error: "read-only demo" });
      const owner = meta[slug]?.owner || "";
      if (owner && owner !== guestOf(req)) return json(res, 403, { error: "not owner" });
      const html = String(body.html || "");
      if (!html.includes("<")) return json(res, 400, { error: "bad html" });
      console.log("[publish]", slug, "len", html.length, "already-v2", html.includes("tydora-blog-content"));
      const target = path.join(STATIC, slug + ".html");
      await mkdir(path.dirname(target), { recursive: true });
      let out = html;
      if (SHELL_V2) out = await wrapArticleV2(slug, html);
      const tmp = target + ".tmp";
      await writeFile(tmp, out);
      await rename(tmp, target);
      meta[slug] = { ...(meta[slug] || {}), published: true, publishedAt: Date.now() };
      await saveMeta(); await regenIndex();
      return json(res, 200, { ok: true, url: encodeURI("/" + slug + ".html") });
    }
    if (req.method === "POST" && seg[0] === "unpublish" && seg.length >= 2) {
      const slug = slugOf(1);
      if (PROTECTED.has(slug)) return json(res, 403, { error: "read-only demo" });
      const owner = meta[slug]?.owner || "";
      if (owner && owner !== guestOf(req)) return json(res, 403, { error: "not owner" });
      if (meta[slug]) { meta[slug].published = false; await saveMeta(); }
      await unlink(path.join(STATIC, slug + ".html")).catch(() => {});
      await regenIndex();
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: "nf" });
  } catch (e) {
    return json(res, 500, { error: String(e && e.message || e) });
  }
});
server.listen(PORT, "127.0.0.1", () => console.log(`blog api on 127.0.0.1:${PORT}`));
