/**
 * 公网博客 HTML 模板（极简学术/技术风，外链 CSS/JS，安全转义，零 inline XSS）。
 */
import { DEFAULT_SITE_CONFIG, iacrEprintHref, normalizeSiteConfig } from "../dist/shared.mjs";

function resolveSite(raw) {
  return raw ? normalizeSiteConfig(raw) : DEFAULT_SITE_CONFIG;
}

export function escHtml(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

/**
 * 安全的 `<script>` 内嵌 JSON 序列化：
 * 转义 `<` / `>` / `&` 与 U+2028/U+2029，彻底杜绝 `</script>` 闭合注入。
 */
export function safeJsonForScript(data) {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** 对 slug 每段做 encodeURIComponent，杜绝单引号/特殊字符引发的 URL 或属性注入 */
export function postHref(basePath, slug) {
  const prefix = (basePath || "").replace(/\/+$/, "");
  const encoded = String(slug)
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${prefix}/${encoded}.html`;
}

export function siteHref(basePath, rel) {
  const prefix = (basePath || "").replace(/\/+$/, "");
  const clean = rel.startsWith("/") ? rel : `/${rel}`;
  return `${prefix}${clean}`;
}

// ── 极简线稿图标（Lucide 风格） ──────────────────────────────────────────
const ic = (body) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICON_SEARCH = ic('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>');
const ICON_SUN = ic(
  '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
);
const ICON_PEN = ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>');
const ICON_ARROW_L = ic('<path d="M19 12H5M12 19l-7-7 7-7"/>');
const ICON_ARROW_R = ic('<path d="M5 12h14M12 5l7 7-7 7"/>');
const ICON_CAL = ic('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>');
const ICON_FILE = ic(
  '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v8h6M16 13H8M16 17H8"/>',
);
const ICON_CLOCK = ic('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>');
const ICON_SPARK = ic('<path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/>');
const ICON_LAYERS = ic('<path d="M12 2L2 7l10 5 10-5z"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5"/>');
const ICON_BOOK = ic(
  '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
);
const ICON_SLIDES = ic(
  '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4M7 7h6M7 11h10"/>',
);
const ICON_PLAY = ic('<path d="m7 4 13 8-13 8z"/>');
const ICON_CLOSE = ic('<path d="M18 6 6 18M6 6l12 12"/>');
const ICON_FULLSCREEN = ic('<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>');
const ICON_HELP = ic('<circle cx="12" cy="12" r="9"/><path d="M9.2 9a2.9 2.9 0 0 1 5.5 1.2c0 1.8-2.7 2-2.7 3.8M12 17h.01"/>');
const ICON_TERM = ic('<path d="M4 17l6-6-6-6M12 19h8"/>');
const ICON_PIN = ic(
  '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
);
const ICON_LOCK = ic(
  '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
);

function renderShell({
  title,
  description,
  activeNav,
  basePath,
  assetVersion,
  includeProse = false,
  includeKatex = false,
  includePaper = false,
  includeSlides = false,
  includeDecrypt = false,
  searchIndex = [],
  bodyHtml,
  topSlotHtml = "",
  headHtml = "",
  siteConfig = null,
}) {
  const site = resolveSite(siteConfig);
  const v = encodeURIComponent(assetVersion || "1");
  const staticBase = siteHref(basePath, "/static");
  const homeUrl = siteHref(basePath, "/");
  const archiveUrl = siteHref(basePath, "/archive.html");
  const aboutUrl = siteHref(basePath, "/about.html");
  const editUrl = siteHref(basePath, "/edit/");

  const navItems = [
    [homeUrl, "文章", "home"],
    [archiveUrl, "归档", "archive"],
    [aboutUrl, "关于", "about"],
  ]
    .map(
      ([href, label, key]) =>
        `<a href="${escHtml(href)}"${activeNav === key ? ' class="active" aria-current="page"' : ""}>${label}</a>`,
    )
    .join("");

  const cssLinks = [
    `<link rel="stylesheet" href="${escHtml(staticBase)}/tokens.css?v=${v}">`,
    includeKatex ? `<link rel="stylesheet" href="${escHtml(staticBase)}/katex/katex.min.css?v=${v}">` : "",
    includeProse ? `<link rel="stylesheet" href="${escHtml(staticBase)}/prose.css?v=${v}">` : "",
    includePaper ? `<link rel="stylesheet" href="${escHtml(staticBase)}/paper.css?v=${v}">` : "",
    `<link rel="stylesheet" href="${escHtml(staticBase)}/blog.css?v=${v}">`,
    includeSlides ? `<link rel="stylesheet" href="${escHtml(staticBase)}/slides.css?v=${v}">` : "",
  ]
    .filter(Boolean)
    .join("\n  ");

  const iconLinks = [
    `<link rel="icon" href="${escHtml(staticBase)}/favicon.ico" sizes="any">`,
    `<link rel="icon" type="image/png" sizes="32x32" href="${escHtml(staticBase)}/favicon-32x32.png">`,
    `<link rel="icon" type="image/png" sizes="16x16" href="${escHtml(staticBase)}/favicon-16x16.png">`,
    `<link rel="apple-touch-icon" href="${escHtml(staticBase)}/apple-touch-icon.png">`,
    `<link rel="manifest" href="${escHtml(staticBase)}/site.webmanifest">`,
  ].join("\n  ");

  const safeIndex = safeJsonForScript(searchIndex);

  return `<!doctype html>
<html lang="zh-CN" data-theme="black-yellow" data-hr-style="${escHtml(site.typography.hrStyle)}" data-heading-underline="${site.typography.headingUnderline ? "1" : "0"}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escHtml(title)}</title>
  ${description ? `<meta name="description" content="${escHtml(description)}">` : ""}
  ${headHtml}
  <script src="${escHtml(staticBase)}/theme-init.js?v=${v}"></script>
  ${iconLinks}
  ${cssLinks}
</head>
<body>
  ${topSlotHtml}
  <header class="site-header">
    <div class="site-header-inner">
      <a href="${escHtml(homeUrl)}" class="site-brand">
        <span class="site-brand-dot" aria-hidden="true"></span>
        <span>${escHtml(site.siteTitle)}</span>
      </a>
      <nav class="site-nav" aria-label="主导航">${navItems}</nav>
      <div class="site-header-actions">
        <button type="button" class="header-btn" data-open-search title="搜索文章 (⌘K / Ctrl+K)" aria-label="搜索文章" aria-haspopup="dialog" aria-controls="search-overlay" aria-expanded="false">
          ${ICON_SEARCH}
          <kbd class="header-kbd">⌘K</kbd>
        </button>
        <button type="button" id="theme-toggle" class="header-btn header-btn-icon" title="切换明暗主题" aria-label="切换明暗主题">
          ${ICON_SUN}
        </button>
        <a href="${escHtml(editUrl)}" class="header-btn header-edit-link" title="打开写作后台" aria-label="打开写作后台">
          ${ICON_PEN}
          <span>写作</span>
        </a>
      </div>
    </div>
  </header>

  ${bodyHtml}

  <footer class="site-footer">
    <div class="site-footer-inner">
      <span>${escHtml(site.footerText || `© ${new Date().getFullYear()} ${site.siteTitle}`)}${site.showPoweredBy ? ' · Written &amp; Rendered with <span class="hero-accent">.tydora</span>' : ""}</span>
      ${site.icpText ? `<a class="site-footer-beian" href="${escHtml(site.icpUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(site.icpText)}</a>` : ""}
    </div>
  </footer>

  <div id="search-overlay" class="search-overlay" hidden role="dialog" aria-modal="true" aria-label="搜索文章">
    <div class="search-modal">
      <div class="search-input-row">
        <div class="search-input-wrap">
          ${ICON_SEARCH}
          <input id="search-input" class="search-input" type="search" placeholder="搜索标题、#标签 或摘要..." autocomplete="off" role="combobox" aria-label="搜索文章" aria-autocomplete="list" aria-controls="search-results" aria-expanded="false">
        </div>
        <div class="search-type-filters" role="tablist" aria-label="按类型筛选">
          <button type="button" class="search-type-pill is-active" data-search-type="all" role="tab" aria-selected="true">全部</button>
          <button type="button" class="search-type-pill" data-search-type="normal" role="tab" aria-selected="false">文章</button>
          <button type="button" class="search-type-pill" data-search-type="slides" role="tab" aria-selected="false">幻灯片</button>
          <button type="button" class="search-type-pill" data-search-type="paper" role="tab" aria-selected="false">论文笔记</button>
        </div>
        <button type="button" class="search-close" data-close-search aria-label="关闭搜索" title="关闭搜索"><kbd class="search-esc">ESC</kbd></button>
      </div>
      <div id="search-results" class="search-results" role="listbox" aria-label="搜索结果"></div>
      <div class="search-help">
        <span class="search-help-info">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>
          <span>匹配标题、摘要、文件名 · 支持 #标签 筛选</span>
        </span>
        <span class="search-help-keys">
          <kbd>↑</kbd><kbd>↓</kbd><span>选择</span>
          <span aria-hidden="true">·</span>
          <kbd>↵ Enter</kbd><span>打开</span>
        </span>
      </div>
    </div>
  </div>

  <script id="blog-index" type="application/json">${safeIndex}</script>
  <script defer src="${escHtml(staticBase)}/blog.js?v=${v}"></script>
  ${includeSlides ? `<script defer src="${escHtml(staticBase)}/slides.js?v=${v}"></script>` : ""}
  ${includeDecrypt ? `<script defer src="${escHtml(staticBase)}/decrypt.js?v=${v}"></script>` : ""}
</body>
</html>
`;
}

function getPostDisplayTitle(post) {
  return post.displayTitle || post.title;
}

function renderDocumentSeo({ post, title, description, basePath, siteOrigin, siteConfig = null }) {
  const site = resolveSite(siteConfig);
  const canonicalUrl = absoluteSiteUrl(siteOrigin || site.siteOrigin, postHref(basePath, post.slug));
  const tags = Array.isArray(post.tags) ? post.tags : [];
  return [
    `<link rel="canonical" href="${escHtml(canonicalUrl)}">`,
    `<meta property="og:type" content="article">`,
    `<meta property="og:site_name" content="${escHtml(site.siteTitle)}">`,
    `<meta property="og:locale" content="zh_CN">`,
    `<meta property="og:title" content="${escHtml(title)}">`,
    `<meta property="og:description" content="${escHtml(description)}">`,
    `<meta property="og:url" content="${escHtml(canonicalUrl)}">`,
    `<meta property="article:modified_time" content="${escHtml(post.date)}">`,
    ...tags.map((tag) => `<meta property="article:tag" content="${escHtml(tag)}">`),
  ].join("\n  ");
}

function renderSlidesBadge(post, compact = false) {
  if (post.docType !== "slides") return "";
  const count = Number(post.slideCount || 0);
  return `<span class="post-type-badge post-type-slides${compact ? " post-type-badge-sm" : ""}">${ICON_SLIDES}<span>Slides · ${count} 页</span></span>`;
}

function groupPostsByYear(posts) {
  const map = new Map();
  for (const post of posts) {
    const year = (post.date || "").slice(0, 4) || "----";
    if (!map.has(year)) map.set(year, []);
    map.get(year).push(post);
  }
  return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
}

function collectTagStats(posts) {
  const counts = new Map();
  for (const post of posts) {
    for (const tag of post.tags || []) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function renderHomePage({ posts, searchIndex, basePath, assetVersion, siteConfig = null }) {
  const site = resolveSite(siteConfig);
  const tagStats = collectTagStats(posts);
  const pinnedPosts = posts.filter((p) => p.pinned);
  const normalPosts = posts.filter((p) => !p.pinned);
  const yearGroups = groupPostsByYear(normalPosts);

  const tagPillsHtml = [
    `<button type="button" class="tag-pill active" data-tag="" aria-pressed="true">全部文章</button>`,
    ...tagStats.map(
      ([tag, count]) =>
        `<button type="button" class="tag-pill" data-tag="${escHtml(tag)}" aria-pressed="false">#${escHtml(tag)}<span class="tag-pill-count">${count}</span></button>`,
    ),
    `<span id="post-count-badge" class="post-count-badge" role="status" aria-live="polite">${posts.length} 篇</span>`,
  ].join("");

  const renderPostCard = (p) => {
    const href = postHref(basePath, p.slug);
    const tagsAttr = (p.tags || []).join("\u001f");
    const tagsChips = (p.tags || [])
      .map(
        (t) =>
          `<button type="button" class="post-tag-chip" data-filter-tag="${escHtml(t)}">#${escHtml(t)}</button>`,
      )
      .join("");
    return `<article class="post-item${p.pinned ? " post-item-pinned" : ""}" data-doc-type="${escHtml(p.docType || "normal")}" data-tags="${escHtml(tagsAttr)}">
        <div class="post-item-head">
          <h2 class="post-item-title"><a class="post-item-link" href="${escHtml(href)}">${escHtml(getPostDisplayTitle(p))}</a></h2>
          <time class="post-item-date" datetime="${escHtml(p.date)}">${escHtml(p.date)}</time>
        </div>
        ${p.excerpt ? `<p class="post-item-excerpt">${escHtml(p.excerpt)}</p>` : ""}
        <div class="post-item-meta">
          ${p.encrypted ? `<span class="lock-badge">${ICON_LOCK}<span>已加密</span></span>` : ""}
          ${renderSlidesBadge(p)}
          <span class="meta-stat">${ICON_FILE}${p.words} 字</span>
          <span class="meta-stat">${ICON_CLOCK}${p.readingMinutes} min</span>
          ${tagsChips ? `<div class="post-tags">${tagsChips}</div>` : ""}
        </div>
      </article>`;
  };

  const pinnedSectionHtml =
    pinnedPosts.length > 0
      ? `<section class="year-group pinned-group">
      <div class="year-header">
        <span class="year-label pinned-label">${ICON_PIN}<span>置顶</span></span>
        <div class="year-rule" aria-hidden="true"></div>
      </div>
      <div class="post-list">
        ${pinnedPosts.map(renderPostCard).join("\n")}
      </div>
    </section>`
      : "";

  const yearSectionsHtml = yearGroups
    .map(
      ([year, items]) => `<section class="year-group">
      <div class="year-header">
        <span class="year-label">${escHtml(year)}</span>
        <div class="year-rule" aria-hidden="true"></div>
      </div>
      <div class="post-list">
        ${items.map(renderPostCard).join("\n")}
      </div>
    </section>`,
    )
    .join("\n");

  const groupsHtml = [pinnedSectionHtml, yearSectionsHtml].filter(Boolean).join("\n");

  const heroSubtitleHtml =
    site.heroSubtitleMode === "hitokoto"
      ? `<p id="hero-hitokoto" class="hero-desc hero-hitokoto" data-hitokoto-api="${escHtml(basePath)}/api/hitokoto" title="点击换一句" role="button" tabindex="0" aria-live="polite"><span class="hitokoto-text"></span><span class="hitokoto-from" hidden></span></p>`
      : site.heroSubtitleMode === "static" && (site.heroSubtitle || site.siteDescription)
        ? `<p class="hero-desc">${escHtml(site.heroSubtitle || site.siteDescription)}</p>`
        : "";

  const bodyHtml = `<main class="page-wrap">
    <section class="hero">
      <h1 class="hero-title hero-title-brand">${escHtml(site.siteTitle)}</h1>
      ${heroSubtitleHtml}
      <div id="tag-filter" class="tag-filter-bar" role="toolbar" aria-label="按标签筛选文章">
        ${tagPillsHtml}
      </div>
    </section>

    <div class="year-groups">
      ${groupsHtml || '<div class="empty-state"><strong>暂无已发布文章</strong><span>文章正式发布后会显示在这里。</span></div>'}
    </div>
    <div id="filter-empty" class="empty-state" hidden role="status">
      <strong>该标签下暂无文章</strong>
      <span>可以更换标签，或查看全部文章。</span>
      <button type="button" class="empty-state-action" data-clear-filter>查看全部文章</button>
    </div>
  </main>`;

  return renderShell({
    title: site.siteTitle,
    description: site.siteDescription,
    activeNav: "home",
    basePath,
    assetVersion,
    searchIndex,
    bodyHtml,
    siteConfig: site,
  });
}

export function renderArchivePage({ posts, searchIndex, basePath, assetVersion, siteConfig = null }) {
  const site = resolveSite(siteConfig);
  const yearGroups = groupPostsByYear(posts);

  const sections = yearGroups
    .map(([year, items]) => {
      const list = items
        .map(
          (p) => `<div class="archive-item">
          <span class="archive-dot" aria-hidden="true"></span>
          <time class="archive-date" datetime="${escHtml(p.date)}">${escHtml(p.date)}</time>
          <a class="archive-link" href="${escHtml(postHref(basePath, p.slug))}">${escHtml(getPostDisplayTitle(p))}</a>
          <span class="archive-badges">
            ${p.pinned ? `<span class="pin-badge pin-badge-sm">置顶</span>` : ""}
            ${renderSlidesBadge(p, true)}
          </span>
        </div>`,
        )
        .join("\n");

      return `<section class="year-group">
      <div class="year-header">
        <span class="year-label">${escHtml(year)}</span>
        <div class="year-rule" aria-hidden="true"></div>
      </div>
      <div class="archive-timeline">
        ${list}
      </div>
    </section>`;
    })
    .join("\n");

  const bodyHtml = `<main class="page-wrap">
    <section class="hero">
      <h1 class="hero-title">归档</h1>
      <p class="hero-desc">共收录 ${posts.length} 篇文章，按更新时间倒序排列。</p>
    </section>
    <div class="year-groups">
      ${sections || '<div class="empty-state">暂无已发布文章</div>'}
    </div>
  </main>`;

  return renderShell({
    title: `归档 · ${site.siteTitle}`,
    description: `${site.siteTitle} 文章归档`,
    activeNav: "archive",
    basePath,
    assetVersion,
    searchIndex,
    bodyHtml,
    siteConfig: site,
  });
}

export function renderAboutPage({
  searchIndex,
  basePath,
  assetVersion,
  noAuth = false,
  siteConfig = null,
  aboutBodyHtml = "",
  hasMath = false,
}) {
  const site = resolveSite(siteConfig);
  const editUrl = siteHref(basePath, "/edit/");
  const feat = (icon, name, desc) =>
    `<section class="about-feat"><span class="about-feat-ic">${icon}</span><h2 class="about-feat-title">${name}</h2><div class="about-feat-desc">${desc}</div></section>`;

  const cardHtml = aboutBodyHtml
    ? `<div class="about-card prose">${aboutBodyHtml}</div>`
    : `<div class="about-card">
      <p>所有文章均在 <span class="hero-accent">Tydora</span> 网页端工作台撰写，以纯文本 JSON 信封 <code class="hero-accent">.tydora</code> 持久化存储，并由服务端共享解析器直接编译为轻量级静态页面与外链可缓存资源。</p>
      <div class="about-grid">
        ${feat(ICON_LAYERS, "服务端直出 SSG", "直接从 .tydora 源码生成干净静态 HTML，外链可缓存 CSS 与独立 KaTeX woff2 字体")}
        ${feat(ICON_BOOK, "学术排版扩展", "原生支持 LaTeX 数学公式、日文注音、语义高亮、下划线与 15 种 Callout 提示框")}
        ${feat(ICON_TERM, "纯文本单一真相源", "前后台共用字数、大纲、标签与模板解析契约，序列化逐字节一致")}
      </div>
      <p>写作后台：<a class="hero-accent" href="${escHtml(editUrl)}">${escHtml(editUrl)}</a>${noAuth ? "（演示实例，免 Token）" : "（单用户 Token 鉴权）"}。</p>
    </div>`;

  const bodyHtml = `<main class="page-wrap">
    <section class="hero">
      <h1 class="hero-title">关于 ${escHtml(site.siteTitle)}</h1>
      <p class="hero-desc">${escHtml(site.siteDescription)}</p>
    </section>
    ${cardHtml}
  </main>`;

  return renderShell({
    title: `关于 · ${site.siteTitle}`,
    description: `关于 ${site.siteTitle}`,
    activeNav: "about",
    basePath,
    assetVersion,
    includeProse: Boolean(aboutBodyHtml),
    includeKatex: Boolean(aboutBodyHtml && hasMath),
    searchIndex,
    bodyHtml,
    siteConfig: site,
  });
}

export function renderNotFoundPage({ searchIndex, basePath, assetVersion, siteConfig = null }) {
  const site = resolveSite(siteConfig);
  const bodyHtml = `<main class="page-wrap error-page">
    <div class="error-code" aria-hidden="true">404</div>
    <h1 class="hero-title">页面不存在</h1>
    <p class="hero-desc">这篇文章可能已取消发布、移动，或你访问的地址有误。</p>
    <div class="error-actions">
      <a class="error-action-primary" href="${escHtml(siteHref(basePath, "/"))}">${ICON_ARROW_L}<span>返回文章列表</span></a>
      <a class="error-action-secondary" href="${escHtml(siteHref(basePath, "/archive.html"))}">浏览文章归档</a>
    </div>
  </main>`;

  return renderShell({
    title: `页面不存在 · ${site.siteTitle}`,
    description: "请求的页面不存在",
    activeNav: "",
    basePath,
    assetVersion,
    searchIndex,
    bodyHtml,
    siteConfig: site,
  });
}

export function renderArticlePage({
  post,
  bodyHtml,
  toc,
  hasMath,
  prev,
  next,
  searchIndex,
  basePath,
  assetVersion,
  siteOrigin = "",
  siteConfig = null,
}) {
  const site = resolveSite(siteConfig);
  const homeUrl = siteHref(basePath, "/");
  const editUrl = `${siteHref(basePath, "/edit/")}?file=${encodeURIComponent(post.slug)}`;
  const title = getPostDisplayTitle(post);
  const description = post.excerpt || title;
  const hasToc = Array.isArray(toc) && toc.length > 0;

  const tocItemsHtml = hasToc
    ? toc
        .map(
          (item) =>
            `<a href="#${escHtml(item.id)}" data-toc="${escHtml(item.id)}" class="toc-link${item.level === 3 ? " level-3" : ""}">${escHtml(item.text)}</a>`,
        )
        .join("\n            ")
    : "";

  const tocHtml = hasToc
    ? `<aside class="article-toc" aria-label="文章目录">
        <div class="article-toc-sticky">
          <div class="article-toc-label">目录</div>
          <nav class="article-toc-nav">
            ${tocItemsHtml}
          </nav>
        </div>
      </aside>`
    : "";

  const mobileTocHtml = hasToc
    ? `<details class="mobile-toc" aria-label="文章目录">
          <summary class="mobile-toc-summary">
            <span>本文目录</span>
            <span class="mobile-toc-count">${toc.length} 节</span>
          </summary>
          <nav class="mobile-toc-nav">
            ${tocItemsHtml}
          </nav>
        </details>`
    : "";

  const tagsHtml = (post.tags || [])
    .map(
      (tag) =>
        `<a class="post-tag-chip" href="${escHtml(homeUrl)}?tag=${encodeURIComponent(tag)}">#${escHtml(tag)}</a>`,
    )
    .join("");

  const renderPnCard = (item, dir) => {
    if (!item) return `<span></span>`;
    const href = postHref(basePath, item.slug);
    const label =
      dir === "next"
        ? `<span>下一篇</span>${ICON_ARROW_R}`
        : `${ICON_ARROW_L}<span>上一篇</span>`;
    return `<a href="${escHtml(href)}" class="pn-card ${dir}">
      <div class="pn-label">${label}</div>
      <div class="pn-title">${escHtml(getPostDisplayTitle(item))}</div>
    </a>`;
  };

  const mainHtml = `<main class="article-shell">
    <div class="article-layout${hasToc ? " has-toc" : ""}">
      <article class="article-main">
        <div class="article-crumb">
          <a href="${escHtml(homeUrl)}">${ICON_ARROW_L}<span>返回文章列表</span></a>
          <a href="${escHtml(editUrl)}">${ICON_PEN}<span>编辑此文</span></a>
        </div>

        <header class="article-header">
          <h1 class="article-title">${escHtml(title)}</h1>
          <div class="article-meta">
            ${post.pinned ? `<span class="pin-badge">${ICON_PIN}<span>置顶</span></span>` : ""}
            <span class="meta-stat article-meta-date">${ICON_CAL}<time datetime="${escHtml(post.date)}">${escHtml(post.date)}</time></span>
            <span class="meta-stat">${ICON_FILE}${post.words} 字</span>
            <span class="meta-stat">${ICON_CLOCK}${post.readingMinutes} min read</span>
            ${tagsHtml ? `<div class="post-tags">${tagsHtml}</div>` : ""}
          </div>
        </header>

        ${mobileTocHtml}

        <div class="prose">
          ${bodyHtml}
        </div>

        <footer class="article-footer">
          <div class="article-footer-bar">
            <span class="colophon-pill">${ICON_SPARK}<span>创作于 Tydora · 静态构建</span></span>
            <button type="button" id="back-to-top" class="back-to-top">回到顶部 ↑</button>
          </div>
          <div class="pn-grid">
            ${renderPnCard(prev, "prev")}
            ${renderPnCard(next, "next")}
          </div>
        </footer>
      </article>
      ${tocHtml}
    </div>
  </main>`;

  return renderShell({
    title: `${title} · ${site.siteTitle}`,
    description,
    activeNav: "home",
    basePath,
    assetVersion,
    includeProse: true,
    includeKatex: hasMath,
    searchIndex,
    headHtml: renderDocumentSeo({ post, title, description, basePath, siteOrigin, siteConfig: site }),
    topSlotHtml:
      '<div class="reading-progress" aria-hidden="true"><div id="reading-progress-bar" class="reading-progress-bar"></div></div>',
    bodyHtml: mainHtml,
    siteConfig: site,
  });
}

/** 渲染加密文章页：HTML 中不含任何正文明文与密钥，由浏览器 WebCrypto 输入密码本地解密 */
export function renderEncryptedArticlePage({
  post,
  encryptedPayload,
  prev,
  next,
  searchIndex,
  basePath,
  assetVersion,
  siteOrigin = "",
  siteConfig = null,
}) {
  const site = resolveSite(siteConfig);
  const homeUrl = siteHref(basePath, "/");
  const editUrl = `${siteHref(basePath, "/edit/")}?file=${encodeURIComponent(post.slug)}`;
  const title = getPostDisplayTitle(post);
  const description = "此文章已加密，输入密码后查看";
  const katexHref = `${siteHref(basePath, "/static/katex/katex.min.css")}?v=${encodeURIComponent(assetVersion || "1")}`;
  const safePayload = JSON.stringify({ ...encryptedPayload, katexHref }).replace(/</g, "\\u003c");

  const renderPnCard = (item, dir) => {
    if (!item) return `<div class="pn-empty"></div>`;
    const href = postHref(basePath, item.slug);
    const label =
      dir === "next"
        ? `<span>下一篇</span>${ICON_ARROW_R}`
        : `${ICON_ARROW_L}<span>上一篇</span>`;
    return `<a href="${escHtml(href)}" class="pn-card ${dir}">
      <div class="pn-label">${label}</div>
      <div class="pn-title">${escHtml(getPostDisplayTitle(item))}</div>
    </a>`;
  };

  const mainHtml = `<main class="article-shell">
    <div class="article-layout">
      <article class="article-main">
        <div class="article-crumb">
          <a href="${escHtml(homeUrl)}">${ICON_ARROW_L}<span>返回文章列表</span></a>
          <a href="${escHtml(editUrl)}">${ICON_PEN}<span>编辑此文</span></a>
        </div>

        <header class="article-header">
          <h1 class="article-title">${escHtml(title)}</h1>
          <div class="article-meta">
            ${post.pinned ? `<span class="pin-badge">${ICON_PIN}<span>置顶</span></span>` : ""}
            <span class="lock-badge">${ICON_LOCK}<span>已加密</span></span>
            <span class="meta-stat article-meta-date">${ICON_CAL}<time datetime="${escHtml(post.date)}">${escHtml(post.date)}</time></span>
            <button type="button" class="encrypted-relock-btn" data-encrypted-relock="1" data-home-url="${escHtml(homeUrl)}" title="重新上锁并返回主页，下次查看需重新输入密码" hidden>${ICON_LOCK}<span>重新上锁</span></button>
          </div>
        </header>

        <section class="encrypted-gate" data-encrypted-gate="1" aria-label="文章密码解锁">
          <div class="encrypted-gate-icon" aria-hidden="true">${ICON_LOCK}</div>
          <h2>此文章已加密</h2>
          <p>请输入访问密码以解密并查看正文内容</p>
          <form class="encrypted-form" data-encrypted-form="1">
            <input type="password" class="encrypted-input" data-encrypted-input="1" placeholder="输入密码..." autocomplete="off" aria-label="文章密码" required>
            <button type="submit" class="encrypted-submit" data-encrypted-submit="1">解锁查看</button>
          </form>
          <p class="encrypted-error" data-encrypted-error="1" role="alert"></p>
        </section>

        <div class="prose" data-encrypted-target="1" hidden></div>
        <script id="tydora-encrypted-payload" type="application/json">${safePayload}</script>

        <footer class="article-footer">
          <div class="article-footer-bar">
            <span class="colophon-pill">${ICON_SPARK}<span>创作于 Tydora · 静态构建</span></span>
            <button type="button" id="back-to-top" class="back-to-top">回到顶部 ↑</button>
          </div>
          <div class="pn-grid">
            ${renderPnCard(prev, "prev")}
            ${renderPnCard(next, "next")}
          </div>
        </footer>
      </article>
    </div>
  </main>`;

  return renderShell({
    title: `${title} · ${site.siteTitle}`,
    description,
    activeNav: "home",
    basePath,
    assetVersion,
    includeProse: true,
    includeKatex: false,
    includeDecrypt: true,
    searchIndex,
    headHtml: renderDocumentSeo({ post, title, description, basePath, siteOrigin, siteConfig: site }),
    bodyHtml: mainHtml,
    siteConfig: site,
  });
}


function renderSlideBackgroundStyles(slides, basePath) {
  const rules = slides.flatMap((slide) => {
    if (!slide.background) return [];
    if (/^(?:\/assets\/|https?:\/\/)/i.test(slide.background)) {
      const background = slide.background.startsWith("/assets/")
        ? siteHref(basePath, slide.background)
        : slide.background;
      const url = JSON.stringify(background)
        .replace(/</g, "\\3c ")
        .replace(/>/g, "\\3e ")
        .replace(/&/g, "\\26 ");
      return [`#${slide.id} .slide{background-image:url(${url});}`];
    }
    if (/^linear-gradient\(/i.test(slide.background)) {
      return [`#${slide.id} .slide{background-image:${slide.background};}`];
    }
    return [`#${slide.id} .slide{background-color:${slide.background};}`];
  });
  return rules.length ? `<style class="slides-backgrounds">${rules.join("")}</style>` : "";
}

export function renderSlidesArticlePage({
  post,
  hasMath,
  searchIndex,
  basePath,
  assetVersion,
  siteOrigin = "",
  siteConfig = null,
}) {
  const site = resolveSite(siteConfig);
  const homeUrl = siteHref(basePath, "/");
  const editUrl = `${siteHref(basePath, "/edit/")}?file=${encodeURIComponent(post.slug)}`;
  const title = getPostDisplayTitle(post);
  const description = post.excerpt || title;
  const slides = Array.isArray(post.slides) ? post.slides : [];
  const slideCount = slides.length;
  const theme = post.slidesMeta?.theme || "auto";
  const errors = Array.isArray(post.slidesErrors) ? post.slidesErrors : [];

  const tagsHtml = (post.tags || [])
    .map((tag) => `<a class="post-tag-chip" href="${escHtml(homeUrl)}?tag=${encodeURIComponent(tag)}">#${escHtml(tag)}</a>`)
    .join("");

  const diagnosticsHtml = errors.length
    ? `<aside class="slides-diagnostics" aria-label="Slides 格式诊断">
        <strong>Slides 格式诊断</strong>
        <ul>${errors.map((error) => `<li>${error.line ? `第 ${error.line} 行：` : ""}${escHtml(error.message)}</li>`).join("")}</ul>
      </aside>`
    : "";

  const slidesHtml = slides.map((slide) => {
    const classes = [
      "slide",
      `slide-layout-${slide.layout}`,
      slide.className ? `slide-class-${slide.className}` : "",
      slide.background && /^(?:\/assets\/|https?:\/\/)/i.test(slide.background) ? "slide-has-image" : "",
    ].filter(Boolean).join(" ");
    return `<section id="${escHtml(slide.id)}" class="slide-frame" data-slide-index="${slide.index}" aria-roledescription="幻灯片" aria-label="第 ${slide.index + 1} 页，共 ${slideCount} 页">
      <div class="${classes}">
        <div class="slide-content slides-prose">${slide.html}</div>
      </div>
    </section>`;
  }).join("\n");

  const mainHtml = `<main class="slides-shell" data-slides-theme="${escHtml(theme)}" data-slide-count="${slideCount}">
    <div class="slides-toolbar">
      <div class="slides-toolbar-inner">
      <a class="slides-toolbar-link slides-back-link" href="${escHtml(homeUrl)}">${ICON_ARROW_L}<span>返回文章列表</span></a>
      <header class="slides-heading">
        <div class="slides-title-row">
          <h1 id="slides-title" title="${escHtml(title)}">${escHtml(title)}</h1>
          <span class="slides-count">${ICON_SLIDES}<span>${slideCount} Slides</span></span>
        </div>
        ${post.date || tagsHtml ? `<div class="slides-meta">
          ${post.date ? `<time datetime="${escHtml(post.date)}">${escHtml(post.date)}</time>` : ""}
          ${tagsHtml ? `<div class="post-tags">${tagsHtml}</div>` : ""}
        </div>` : ""}
      </header>
      <div class="slides-toolbar-actions">
        <button type="button" class="slides-play" data-slides-play aria-label="播放幻灯片" aria-haspopup="dialog" aria-expanded="false"${slideCount ? "" : " disabled"}>${ICON_PLAY}<span>播放</span></button>
        <a class="slides-toolbar-link slides-edit-link" href="${escHtml(editUrl)}">${ICON_PEN}<span>编辑此文</span></a>
      </div>
      </div>
    </div>
    ${diagnosticsHtml}
    ${renderSlideBackgroundStyles(slides, basePath)}
    <div id="slides-scroll" class="slides-scroll" data-slides-scroll tabindex="0" role="region" aria-label="${escHtml(title)}，纵向滚动幻灯片">
      ${slidesHtml || '<div class="slides-empty"><strong>没有可显示的 Slide</strong><span>请根据格式诊断补充有效内容。</span></div>'}
    </div>
    <div class="slides-status" data-slides-controls role="group" aria-label="演示进度与控制">
      <button type="button" class="slides-control-button slides-presentation-only" data-slides-exit aria-label="退出播放" title="退出播放 (Escape)" hidden>${ICON_CLOSE}<span>退出</span></button>
      <button type="button" class="slides-control-button" data-slides-previous aria-label="上一页" title="上一页 (ArrowLeft / ArrowUp / PageUp / Shift+Space / P)" disabled>${ICON_ARROW_L}</button>
      <span id="slides-page-status" class="slides-page-status" aria-live="polite" aria-atomic="true">${slideCount ? 1 : 0} / ${slideCount}</span>
      <div id="slides-progress" class="slides-progress" role="progressbar" aria-label="当前 Slide" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-valuetext="${slideCount ? `第 1 页，共 ${slideCount} 页` : "没有 Slide"}">
        <div id="slides-progress-bar" class="slides-progress-bar"></div>
      </div>
      <button type="button" class="slides-control-button" data-slides-next aria-label="下一页" title="下一页 (ArrowRight / ArrowDown / PageDown / Space / N)"${slideCount > 1 ? "" : " disabled"}>${ICON_ARROW_R}</button>
      <button type="button" class="slides-control-button slides-presentation-only" data-slides-fullscreen aria-label="进入原生全屏" aria-pressed="false" title="进入原生全屏 (F)" hidden>${ICON_FULLSCREEN}<span>全屏</span></button>
    </div>
    <button type="button" class="slides-control-button slides-help-button" data-slides-help-button aria-label="键盘快捷键帮助" aria-controls="slides-shortcuts" aria-expanded="false" title="键盘快捷键 (?)">${ICON_HELP}</button>
    <section id="slides-shortcuts" class="slides-shortcuts" data-slides-help role="dialog" aria-modal="false" aria-labelledby="slides-shortcuts-title" tabindex="-1" hidden>
      <header class="slides-shortcuts-header">
        <strong id="slides-shortcuts-title">键盘快捷键</strong>
        <button type="button" class="slides-shortcuts-close" data-slides-help-close aria-label="关闭快捷键帮助" title="关闭快捷键帮助 (Escape)">${ICON_CLOSE}</button>
      </header>
      <div data-slides-help-scroll>
        <p class="slides-shortcuts-mode">Scroll Mode · 滚动阅读</p>
        <dl class="slides-shortcuts-list">
          <div><dt>下一页</dt><dd><kbd>→</kbd> <kbd>↓</kbd> <kbd>PageDown</kbd> <kbd>Space</kbd> <kbd>N</kbd></dd></div>
          <div><dt>上一页</dt><dd><kbd>←</kbd> <kbd>↑</kbd> <kbd>PageUp</kbd> <kbd>Shift</kbd> + <kbd>Space</kbd> <kbd>P</kbd></dd></div>
          <div><dt>第一页 / 最后一页</dt><dd><kbd>Home</kbd> / <kbd>End</kbd></dd></div>
          <div><dt>播放并进入原生全屏</dt><dd><kbd>F</kbd></dd></div>
          <div><dt>打开 / 关闭帮助</dt><dd><kbd>?</kbd> / <kbd>Escape</kbd></dd></div>
        </dl>
      </div>
      <div data-slides-help-presentation hidden>
        <p class="slides-shortcuts-mode">Presentation Mode · 播放</p>
        <dl class="slides-shortcuts-list">
          <div><dt>下一页</dt><dd><kbd>→</kbd> <kbd>↓</kbd> <kbd>PageDown</kbd> <kbd>Space</kbd> <kbd>N</kbd></dd></div>
          <div><dt>上一页</dt><dd><kbd>←</kbd> <kbd>↑</kbd> <kbd>PageUp</kbd> <kbd>Shift</kbd> + <kbd>Space</kbd> <kbd>P</kbd></dd></div>
          <div><dt>第一页 / 最后一页</dt><dd><kbd>Home</kbd> / <kbd>End</kbd></dd></div>
          <div><dt>鼠标翻页</dt><dd><kbd>滚轮</kbd><span class="slides-shortcuts-note">或点击左半区上一页、右半区下一页</span></dd></div>
          <div><dt>切换原生全屏</dt><dd><kbd>F</kbd></dd></div>
          <div><dt>退出全屏 / 退出播放</dt><dd><kbd>Escape</kbd><span class="slides-shortcuts-note">先退出原生全屏，再退出播放</span></dd></div>
          <div><dt>打开 / 关闭帮助</dt><dd><kbd>?</kbd> / <kbd>Escape</kbd></dd></div>
        </dl>
      </div>
      <p class="slides-shortcuts-footnote">输入、编辑和内部滚动区域保留原生键盘行为。</p>
    </section>
    <span id="slides-fullscreen-status" class="slides-sr-only" role="status" aria-live="polite"></span>
  </main>`;

  return renderShell({
    title: `${title} · Slides · ${site.siteTitle}`,
    description,
    activeNav: "home",
    basePath,
    assetVersion,
    includeProse: false,
    includeKatex: hasMath,
    includeSlides: true,
    searchIndex,
    headHtml: renderDocumentSeo({ post, title, description, basePath, siteOrigin, siteConfig: site }),
    bodyHtml: mainHtml,
    siteConfig: site,
  });
}

const PAPER_PDF_PATH_RE = /^\/assets\/papers\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/([a-f0-9]{64})\.pdf$/i;

export function resolvePaperPdf(basePath, pdfUrl) {
  const match = String(pdfUrl || "").match(PAPER_PDF_PATH_RE);
  if (!match) return { paperId: "", url: "" };
  return {
    paperId: match[1],
    url: siteHref(basePath, `/assets/papers/${match[1]}/${match[2].toLowerCase()}.pdf`),
  };
}

function paperDoiHref(value) {
  const doi = String(value || "").trim();
  if (!/^10\.\d{4,9}\/\S+$/i.test(doi)) return "";
  return `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`;
}

function paperArxivHref(value) {
  const id = String(value || "").trim();
  if (!/^(?:\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[a-z]{2})?\/\d{7}(?:v\d+)?)$/i.test(id)) return "";
  return `https://arxiv.org/abs/${encodeURIComponent(id)}`;
}

function absoluteSiteUrl(siteOrigin, href) {
  const origin = String(siteOrigin || "").trim().replace(/\/+$/, "");
  if (!origin) return href;
  try {
    const url = new URL(href, `${origin}/`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : href;
  } catch {
    return href;
  }
}

export function renderPaperArticlePage({
  post,
  bodyHtml,
  toc,
  hasMath,
  searchIndex,
  basePath,
  assetVersion,
  readerAssets = null,
  siteOrigin = "",
  siteConfig = null,
}) {
  const site = resolveSite(siteConfig);
  const effectiveOrigin = siteOrigin || site.siteOrigin;
  const paper = post.paperMeta;
  const homeUrl = siteHref(basePath, "/");
  const editUrl = `${siteHref(basePath, "/edit/")}?file=${encodeURIComponent(post.slug)}`;
  const pageUrl = postHref(basePath, post.slug);
  const canonicalUrl = absoluteSiteUrl(effectiveOrigin, pageUrl);
  const pdf = resolvePaperPdf(basePath, paper.pdfUrl);
  const title = getPostDisplayTitle(post);
  const description = post.excerpt || title;
  const eprintUrl = iacrEprintHref(paper.eprintId);
  const doiUrl = paperDoiHref(paper.doi);
  const arxivUrl = paperArxivHref(paper.arxivId);

  const tagsHtml = (post.tags || [])
    .map((tag) => `<a class="post-tag-chip" href="${escHtml(homeUrl)}?tag=${encodeURIComponent(tag)}">#${escHtml(tag)}</a>`)
    .join("");

  const tocItemsHtml = (toc || [])
    .map((item) => `<a href="#${escHtml(item.id)}" class="paper-toc-link${item.level === 3 ? " level-3" : ""}">${escHtml(item.text)}</a>`)
    .join("");
  const tocHtml = tocItemsHtml
    ? `<details class="paper-notes-toc">
        <summary><span>笔记目录</span><span>${toc.length} 节</span></summary>
        <nav aria-label="论文笔记目录">${tocItemsHtml}</nav>
      </details>`
    : "";

  const metadataRows = [
    paper.title
      ? `<div class="paper-meta-row"><dt>原论文</dt><dd>${escHtml(paper.title)}</dd></div>`
      : "",
    paper.authors.length
      ? `<div class="paper-meta-row"><dt>作者</dt><dd>${escHtml(paper.authors.join(", "))}</dd></div>`
      : "",
    paper.year !== null
      ? `<div class="paper-meta-row"><dt>年份</dt><dd>${paper.year}</dd></div>`
      : "",
    paper.venue
      ? `<div class="paper-meta-row"><dt>发表</dt><dd>${escHtml(paper.venue)}</dd></div>`
      : "",
    paper.eprintId
      ? `<div class="paper-meta-row"><dt>IACR</dt><dd>${eprintUrl ? `<a href="${escHtml(eprintUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(paper.eprintId)}</a>` : escHtml(paper.eprintId)}</dd></div>`
      : "",
    paper.doi
      ? `<div class="paper-meta-row"><dt>DOI</dt><dd>${doiUrl ? `<a href="${escHtml(doiUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(paper.doi)}</a>` : escHtml(paper.doi)}</dd></div>`
      : "",
    paper.arxivId
      ? `<div class="paper-meta-row"><dt>arXiv</dt><dd>${arxivUrl ? `<a href="${escHtml(arxivUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(paper.arxivId)}</a>` : escHtml(paper.arxivId)}</dd></div>`
      : "",
    paper.pageCount !== null
      ? `<div class="paper-meta-row"><dt>页数</dt><dd>${paper.pageCount} 页</dd></div>`
      : "",
  ].filter(Boolean).join("");

  const manifest = {
    schema: paper.schema,
    paperId: pdf.paperId,
    pdfUrl: pdf.url,
    pdfHash: paper.pdfHash,
    pageCount: paper.pageCount,
    paper: {
      title: paper.title,
      authors: paper.authors,
      year: paper.year,
      venue: paper.venue,
      doi: paper.doi,
      arxivId: paper.arxivId,
      eprintId: paper.eprintId || "",
    },
    post: {
      slug: post.slug,
      title: getPostDisplayTitle(post),
      date: post.date,
    },
    anchors: post.paperAnchors || [],
    anchorConflicts: post.paperAnchorConflicts || [],
  };

  const structuredData = {
    "@context": "https://schema.org",
    "@type": "ScholarlyArticle",
    headline: title,
    description,
    url: canonicalUrl,
    ...(paper.authors.length
      ? { author: paper.authors.map((name) => ({ "@type": "Person", name })) }
      : {}),
    ...(paper.year !== null ? { datePublished: String(paper.year) } : {}),
    ...(paper.venue ? { publication: { "@type": "PublicationIssue", name: paper.venue } } : {}),
    ...(eprintUrl || doiUrl || arxivUrl ? { sameAs: [eprintUrl, doiUrl, arxivUrl].filter(Boolean) } : {}),
  };

  const readerScript = pdf.url && readerAssets?.script
    ? `<script type="module" src="${escHtml(siteHref(basePath, `/static/paper-reader/${readerAssets.script}`))}"></script>`
    : "";
  const readerStyles = readerScript
    ? (readerAssets.styles || []).map((file) => `<link rel="stylesheet" href="${escHtml(siteHref(basePath, `/static/paper-reader/${file}`))}">`)
    : [];

  const headHtml = [
    ...readerStyles,
    renderDocumentSeo({ post, title, description, basePath, siteOrigin }),
    `<script type="application/ld+json">${safeJsonForScript(structuredData)}</script>`,
  ].join("\n  ");

  const readerFallback = pdf.url
    ? `<div class="paper-reader-fallback" data-paper-reader-fallback>
        ${ICON_BOOK}
        <p>如果交互阅读器不可用，可以直接打开原始 PDF。</p>
        <a class="paper-pdf-link" href="${escHtml(pdf.url)}" target="_blank" rel="noopener noreferrer">打开 / 下载 PDF</a>
      </div>`
    : `<div class="paper-reader-fallback" data-paper-reader-fallback>
        ${ICON_BOOK}
        <p>这篇论文笔记尚未关联有效的 PDF。</p>
      </div>`;

  const mainHtml = `<main class="paper-shell">
    <div class="article-crumb paper-crumb">
      <a href="${escHtml(homeUrl)}">${ICON_ARROW_L}<span>返回文章列表</span></a>
      <a href="${escHtml(editUrl)}">${ICON_PEN}<span>编辑此文</span></a>
    </div>
    <div class="paper-workspace" data-mobile-panel="notes" style="--paper-notes-size: 44%;">
      <div class="paper-mobile-tabs" role="tablist" aria-label="论文阅读面板">
        <button type="button" id="paper-notes-tab" role="tab" aria-controls="paper-notes-panel" aria-selected="true" data-paper-panel="notes">笔记</button>
        <button type="button" id="paper-pdf-tab" role="tab" aria-controls="paper-reader-panel" aria-selected="false" data-paper-panel="pdf" tabindex="-1">PDF</button>
      </div>
      <article class="paper-notes" id="paper-notes-panel" aria-labelledby="paper-notes-tab">
        <header class="article-header paper-header">
          <h1 class="article-title">${escHtml(title)}</h1>
          <div class="article-meta">
            <span class="meta-stat article-meta-date">${ICON_CAL}<time datetime="${escHtml(post.date)}">${escHtml(post.date)}</time></span>
            <span class="meta-stat">${ICON_FILE}${post.words} 字</span>
            <span class="meta-stat">${ICON_CLOCK}${post.readingMinutes} min read</span>
            ${tagsHtml ? `<div class="post-tags">${tagsHtml}</div>` : ""}
          </div>
          ${metadataRows ? `<dl class="paper-metadata">${metadataRows}</dl>` : ""}
        </header>
        ${tocHtml}
        <div class="prose paper-prose">
          ${bodyHtml}
        </div>
      </article>
      <button type="button" class="paper-splitter" role="separator" aria-label="调整笔记与 PDF 分栏宽度" aria-orientation="vertical" aria-valuemin="20" aria-valuemax="80" aria-valuenow="44" title="拖动调整分栏；双击或按 Home 恢复默认比例；左右方向键微调"></button>
      <aside class="paper-reader" id="paper-reader-panel" aria-label="论文 PDF 阅读器" aria-labelledby="paper-pdf-tab">
        <div class="paper-reader-head">
          <button type="button" class="paper-back-notes" data-paper-back-notes>${ICON_ARROW_L}<span>返回笔记</span></button>
          ${paper.pageCount !== null ? `<span>${paper.pageCount} 页</span>` : ""}
        </div>
        <div id="paper-reader-root"></div>
        ${readerFallback}
      </aside>
    </div>
    <script id="paper-manifest" type="application/json">${safeJsonForScript(manifest)}</script>
    ${readerScript}
  </main>`;

  return renderShell({
    title: `${title} · 论文笔记 · ${site.siteTitle}`,
    description,
    activeNav: "home",
    basePath,
    assetVersion,
    includeProse: true,
    includeKatex: hasMath,
    includePaper: true,
    searchIndex,
    headHtml,
    bodyHtml: mainHtml,
    siteConfig: site,
  });
}
