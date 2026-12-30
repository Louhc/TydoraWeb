import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { renderTydoraMarkdown } from "../server/dist/shared.mjs";
import { startBlogServer } from "../server/index.mjs";
import { renderHomePage, renderNotFoundPage } from "../server/ssg/templates.mjs";

test("P02 home template exposes navigation state, independent tag filters and one pinned marker", () => {
  const html = renderHomePage({
    posts: [{
      slug: "nested/long-title",
      displayTitle: "一篇用于验证长标题换行的置顶文章",
      title: "备用标题",
      date: "2026-12-11",
      excerpt: "摘要",
      words: 100,
      readingMinutes: 1,
      tags: ["UX", "长标签"],
      pinned: true,
    }],
    searchIndex: [],
    basePath: "/demo",
    assetVersion: "test",
  });

  assert.match(html, /class="active" aria-current="page">文章<\/a>/);
  assert.match(html, /aria-haspopup="dialog" aria-controls="search-overlay" aria-expanded="false"/);
  assert.match(html, /role="combobox"[\s\S]*aria-controls="search-results"/);
  assert.match(html, /id="search-results" class="search-results" role="listbox"/);
  assert.match(html, /class="year-label pinned-label"/);
  assert.doesNotMatch(html, /class="post-item-title"><span class="pin-badge"/);
  assert.match(html, /<h2 class="post-item-title"><a class="post-item-link" href="\/demo\/nested\/long-title.html">/);
  assert.match(html, /<button type="button" class="post-tag-chip" data-filter-tag="UX">#UX<\/button>/);
  assert.match(html, /id="post-count-badge" class="post-count-badge" role="status" aria-live="polite"/);
  assert.doesNotMatch(html, /class="site-footer-beian"/);
  assert.doesNotMatch(html, /static · zero runtime framework/);
  assert.match(html, /data-clear-filter>查看全部文章<\/button>/);
  assert.doesNotMatch(html, /id="hero-hitokoto"/);

  // 开启一言与备案配置时，前台正确渲染对应元素
  const configuredHtml = renderHomePage({
    posts: [],
    searchIndex: [],
    basePath: "/demo",
    assetVersion: "test",
    siteConfig: {
      siteTitle: "My Custom Blog",
      heroSubtitleMode: "hitokoto",
      icpText: "ICP-TEST-001",
      icpUrl: "https://beian.miit.gov.cn/",
    },
  });
  assert.match(configuredHtml, /<title>My Custom Blog<\/title>/);
  assert.match(configuredHtml, /<a class="site-footer-beian" href="https:\/\/beian\.miit\.gov\.cn\/" target="_blank" rel="noopener noreferrer">ICP-TEST-001<\/a>/);
  assert.match(configuredHtml, /id="hero-hitokoto"[^>]*data-hitokoto-api="\/demo\/api\/hitokoto"/);
});

test("P02 excerpt separates section headings and table containers remain keyboard scrollable without mutating Markdown", () => {
  const markdown = [
    "首段摘要没有结束标点",
    "",
    "## 信息层级",
    "",
    "后续正文用于验证摘要分隔。",
    "",
    "| 列 A | 列 B |",
    "| --- | --- |",
    "| 长内容 | 长内容 |",
  ].join("\n");
  const original = markdown;
  const rendered = renderTydoraMarkdown(markdown, { title: "标题", titleSource: "metadata" });

  assert.ok(rendered.excerpt.includes("信息层级："), rendered.excerpt);
  assert.ok(!rendered.excerpt.includes("信息层级 后续正文"), rendered.excerpt);
  assert.match(rendered.html, /<div class="table-scroll" tabindex="0" role="region" aria-label="表格，可横向滚动"><table>/);
  assert.equal(markdown, original);
});

test("raw HTML tables (including Tiptap tables) are wrapped once in .table-scroll and never overflow prose", async () => {
  const markdown = [
    "前文说明：",
    "",
    '<table style="min-width: 50px;">',
    "<tbody>",
    '<tr><th><p>景点 / 项目</p></th><th><p>官方成人票价</p></th><th><p>冬季开放时间</p></th></tr>',
    '<tr><td><p><strong>鼓浪屿核心景点</strong></p></td><td><p>五景点联票 90元（单买：日光岩50、菽庄花园30、皓月园10–15、风琴馆15、刻字馆5–10）</p></td><td><p>日光岩/菽庄花园/皓月园 8:00–17:30；八卦楼/管风琴中心 8:15–17:45</p></td></tr>',
    "</tbody>",
    "</table>",
    "",
    '<div class="table-scroll"><table><tbody><tr><td>已包裹</td></tr></tbody></table></div>',
    "",
    "```html",
    "<table><tr><td>代码块示例</td></tr></table>",
    "```",
  ].join("\n");

  const rendered = renderTydoraMarkdown(markdown, { title: "表格测试", titleSource: "metadata" });
  const wrappers = rendered.html.match(/class="table-scroll"/g) || [];
  assert.equal(wrappers.length, 2, "原生 HTML 表格应被包裹一次，已包裹表格不应重复包裹，代码块内表格不应被误包裹");
  assert.match(
    rendered.html,
    /<div class="table-scroll" tabindex="0" role="region" aria-label="表格，可横向滚动"><table>\s*<tbody>[\s\S]*鼓浪屿核心景点[\s\S]*<\/table><\/div>/,
  );
  assert.doesNotMatch(rendered.html, /class="table-scroll"[^>]*>\s*<div class="table-scroll"/);

  const proseCss = await readFile(new URL("../server/ssg/styles/prose.css", import.meta.url), "utf8");
  assert.doesNotMatch(proseCss, /\.prose\s+table\s*\{[^}]*width:\s*max-content/);
  assert.match(proseCss, /\.prose\s+table\s*\{[^}]*width:\s*100%/);
});

test("P02 not-found template keeps site navigation and return actions", () => {
  const html = renderNotFoundPage({ searchIndex: [], basePath: "/demo", assetVersion: "test" });
  assert.match(html, /<title>页面不存在 · Tydora Blog<\/title>/);
  assert.match(html, /<div class="error-code" aria-hidden="true">404<\/div>/);
  assert.match(html, /href="\/demo\/"[\s\S]*返回文章列表/);
  assert.match(html, /href="\/demo\/archive.html">浏览文章归档<\/a>/);
  assert.match(html, /id="search-overlay"/);
});

test("P02 Nginx maps Prod and Demo missing pages to their generated 404 documents", async () => {
  const config = await readFile(new URL("../deploy/nginx/homepage.conf", import.meta.url), "utf8");
  assert.match(config, /^    error_page 404 \/404\.html;$/m);
  assert.match(config, /location = \/404\.html \{/);
  assert.match(config, /location = \/demo\/404\.html \{\s*alias \/var\/www\/demo\/blog\/404\.html;/);
  assert.match(config, /location \^~ \/demo\/ \{[\s\S]*?error_page 404 \/demo\/404\.html;/);
});

test("P02 local static server returns the generated HTML 404 with a real 404 status", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-p02-404-"));
  const server = await startBlogServer({
    rootDir: path.join(tmp, "blog"),
    staticDir: path.join(tmp, "static"),
    port: 0,
    noAuth: true,
    basePath: "/demo",
    buildId: "dev",
  });

  try {
    await server._services.ssg.rebuildAll();
    const base = `http://127.0.0.1:${server.address().port}/demo`;
    const response = await fetch(`${base}/articles/missing.html`);
    const html = await response.text();
    assert.equal(response.status, 404);
    assert.match(response.headers.get("content-type"), /^text\/html/);
    assert.match(html, /<h1 class="hero-title">页面不存在<\/h1>/);
    assert.match(html, /href="\/demo\/"/);

    const apiResponse = await fetch(`${base}/api/not-a-route`);
    assert.equal(apiResponse.status, 404);
    assert.match(apiResponse.headers.get("content-type"), /^application\/json/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
});

test("hitokoto proxy endpoint is public even with auth enabled, sanitizes fields and degrades cleanly", async () => {
  const { createServer } = await import("node:http");
  let mode = "ok";
  const upstream = createServer((_req, res) => {
    if (mode === "error") {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("down");
      return;
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      id: 1,
      uuid: "test-uuid-1",
      hitokoto: "愿你历尽千帆，归来仍是少年。",
      from: "网络",
      from_who: "佚名",
      extra_field: "should-be-stripped",
    }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamPort = upstream.address().port;
  const prevUrl = process.env.TYDORA_HITOKOTO_URL;
  process.env.TYDORA_HITOKOTO_URL = `http://127.0.0.1:${upstreamPort}/`;

  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-hitokoto-"));
  const server = await startBlogServer({
    rootDir: path.join(tmp, "blog"),
    staticDir: path.join(tmp, "static"),
    port: 0,
    noAuth: false,
    token: "secret-test-token",
    buildId: "dev",
  });

  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/hitokoto`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const json = await res.json();
    assert.deepEqual(json, {
      hitokoto: "愿你历尽千帆，归来仍是少年。",
      from: "网络",
      from_who: "佚名",
      uuid: "test-uuid-1",
    });

    mode = "error";
    const errRes = await fetch(`${base}/api/hitokoto`);
    assert.equal(errRes.status, 502);
    assert.equal(errRes.headers.get("cache-control"), "no-store");
  } finally {
    if (prevUrl === undefined) delete process.env.TYDORA_HITOKOTO_URL;
    else process.env.TYDORA_HITOKOTO_URL = prevUrl;
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
    await rm(tmp, { recursive: true, force: true });
  }
});
