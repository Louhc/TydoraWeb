import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startBlogServer } from "../server/index.mjs";
import { createPaperMeta, setPaperMeta } from "../server/dist/shared.mjs";

const BROWSER_CANDIDATES = [
  process.env.BROWSER_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];
const browserExe = BROWSER_CANDIDATES.find((candidate) => candidate && existsSync(candidate));
assert.ok(browserExe, "Chrome/Edge executable not found");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve).once("error", reject));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // Retry until the browser or server is ready.
    }
    await sleep(150);
  }
  throw new Error(`等待 ${url} 超时`);
}

async function waitFor(check, description, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    try {
      lastValue = await check();
      if (lastValue) return lastValue;
    } catch {
      // Retry while navigation and static scripts settle.
    }
    await sleep(120);
  }
  throw new Error(`等待超时：${description}；最后值=${JSON.stringify(lastValue)}`);
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message || JSON.stringify(message.error)));
        else resolve(message.result);
      } else if (message.method === "Runtime.exceptionThrown") {
        this.errors.push(
          message.params?.exceptionDetails?.exception?.description ||
            message.params?.exceptionDetails?.text ||
            JSON.stringify(message.params),
        );
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // Already closed.
    }
  }
}

async function openPage(cdpBase, url) {
  const target = await (await fetch(`${cdpBase}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await waitFor(() => cdp.eval(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`), "页面加载");
  return { cdp, targetId: target.id };
}

async function navigate(cdp, url, selector) {
  await cdp.send("Page.navigate", { url });
  await waitFor(() => cdp.eval(`document.readyState === "complete" && !!document.querySelector(${JSON.stringify(selector)})`), `${url} ${selector}`);
}

async function search(cdp, query, expectedTitle, expectedUrl) {
  await cdp.eval(`(() => {
    const overlay = document.getElementById("search-overlay");
    if (overlay.hidden) document.querySelector("[data-open-search]").click();
    const input = document.getElementById("search-input");
    input.value = ${JSON.stringify(query)};
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(
    () => cdp.eval(`[...document.querySelectorAll(".search-item-title")].some((el) => el.textContent === ${JSON.stringify(expectedTitle)})`),
    `搜索 ${query}`,
  );
  const result = await cdp.eval(`({
    titles: [...document.querySelectorAll(".search-item-title")].map((el) => el.textContent),
    hrefs: [...document.querySelectorAll(".search-item")].map((el) => el.getAttribute("href")),
  })`);
  assert.deepEqual(result.titles, [expectedTitle]);
  assert.deepEqual(result.hrefs, [expectedUrl]);
}

const tmpRoot = await mkdtemp(path.join(process.env.TYDORA_PROBE_TMP || os.tmpdir(), "tydora-p03-browser-"));
const profileDir = path.join(tmpRoot, "browser-profile");
const cdpPort = await freePort();
const cdpBase = `http://127.0.0.1:${cdpPort}`;
const servers = new Set();
let browser;
let page;

try {
  browser = spawn(
    browserExe,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${profileDir}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { windowsHide: true },
  );
  browser.stdout.resume();
  browser.stderr.resume();
  await waitForHttp(`${cdpBase}/json/list`);

  for (const basePath of ["", "/demo"]) {
    const label = basePath ? "demo" : "prod";
    const rootDir = path.join(tmpRoot, label, "blog");
    const staticDir = path.join(tmpRoot, label, "static");
    const server = await startBlogServer({
      rootDir,
      staticDir,
      assetsDir: path.join(staticDir, "assets"),
      port: 0,
      noAuth: true,
      basePath,
      siteOrigin: "https://blog.example.test",
    });
    servers.add(server);
    const origin = `http://127.0.0.1:${server.address().port}${basePath}`;
    const buildId = (await (await fetch(`${origin}/api/version`)).json()).buildId;

    async function api(method, apiPath, body) {
      const response = await fetch(`${origin}${apiPath}`, {
        method,
        headers: { "content-type": "application/json", "x-client-version": buildId },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    }

    const ordinarySlug = "p03-browser-title";
    const ordinaryBody = [
      "浏览器引言-marker",
      "",
      "# 浏览器展示标题",
      "",
      "浏览器正文-marker",
      "",
      "# 浏览器后续 H1",
      "",
      "## 浏览器章节",
      "",
      "章节正文-marker",
    ].join("\n");
    const paperSlug = "p03-browser-paper";
    const yamlSlug = "yaml-title";
    const yamlBody = "---\ntitle: 同名测试\ntags: [yaml-only, 'two, three']\n---\n# 同名测试\n\n#body-only";
    const paperBody = setPaperMeta(
      "论文引言-marker\n\n# 浏览器论文笔记\n\n论文正文-marker",
      createPaperMeta("浏览器原论文标题"),
    );
    for (const [slug, title, md] of [
      [ordinarySlug, "P03 旧元数据标题", ordinaryBody],
      [yamlSlug, "YAML 旧信封", yamlBody],
      [paperSlug, "论文备用标题", paperBody],
    ]) {
      assert.equal((await api("POST", "/api/notes", { slug, title, md })).status, 201);
      assert.equal((await api("POST", "/api/publish", { slug })).status, 200);
      const saved = await api("GET", `/api/notes/${slug}`);
      assert.equal(saved.data.title, title);
      assert.equal(saved.data.md, md);
      if (slug === yamlSlug) assert.equal(saved.data.displayTitle, "同名测试");
    }

    page = await openPage(cdpBase, `${origin}/`);
    const cdp = page.cdp;
    const titles = await cdp.eval(`[...document.querySelectorAll(".post-item-link")].map(el => el.textContent).sort()`);
    assert.deepEqual(titles, ["浏览器展示标题", "浏览器论文笔记", "同名测试"].sort(),
      await cdp.eval(`location.href + " " + document.body.innerText.slice(0, 300)`));
    const home = await cdp.eval(`({
      text: document.querySelector(".year-groups").innerText,
      articleHref: [...document.querySelectorAll(".post-item-link")].find((el) => el.textContent === "浏览器展示标题")?.getAttribute("href"),
      css: document.querySelector('link[href$="blog.css"], link[href*="blog.css?"]')?.getAttribute("href"),
    })`);
    assert.ok(home.text.includes("浏览器展示标题"));
    assert.ok(home.text.includes("浏览器论文笔记"));
    assert.ok(!home.text.includes("P03 旧元数据标题"));
    assert.equal(home.articleHref, `${basePath}/${ordinarySlug}.html`);
    assert.ok(home.css.startsWith(`${basePath}/static/`));
    assert.deepEqual(await cdp.eval(`[...document.querySelectorAll(".tag-pill[data-tag]")].map(el => el.dataset.tag).filter(Boolean).sort()`), ["two, three", "yaml-only"]);

    for (const query of ["浏览器展示标题", "P03 旧元数据标题", ordinarySlug]) {
      await search(cdp, query, "浏览器展示标题", `${basePath}/${ordinarySlug}.html`);
    }
    await cdp.eval(`document.getElementById("search-overlay").hidden = true`);

    await navigate(cdp, `${origin}/archive.html`, ".archive-link");
    assert.ok(await cdp.eval(`[...document.querySelectorAll(".archive-link")].some((el) => el.textContent === "浏览器展示标题" && el.getAttribute("href") === ${JSON.stringify(`${basePath}/${ordinarySlug}.html`)})`));

    await navigate(cdp, `${origin}/${yamlSlug}.html`, ".article-title");
    assert.deepEqual(await cdp.eval(`[...document.querySelectorAll(".article-title, .prose h1")].map(el => el.textContent)`), ["同名测试", "同名测试"]);
    assert.deepEqual(await cdp.eval(`[...document.querySelectorAll(".post-tag-chip")].map(el => el.textContent)`), ["#yaml-only", "#two, three"]);
    await navigate(cdp, `${origin}/${ordinarySlug}.html`, ".article-title");
    const article = await cdp.eval(`({
      documentTitle: document.title,
      mainTitle: document.querySelector(".article-title").textContent,
      bodyH1: [...document.querySelectorAll(".prose h1")].map((el) => el.textContent),
      bodyH2: [...document.querySelectorAll(".prose h2")].map((el) => ({ text: el.textContent, id: el.id })),
      prose: document.querySelector(".prose").innerText,
      description: document.querySelector('meta[name="description"]').content,
    })`);
    assert.equal(article.documentTitle, "浏览器展示标题 · LOUHC's BLOG");
    assert.equal(article.mainTitle, "浏览器展示标题");
    assert.deepEqual(article.bodyH1, ["浏览器后续 H1"]);
    assert.deepEqual(article.bodyH2, [{ text: "浏览器章节#", id: "toc-0" }]);
    assert.ok(article.prose.includes("浏览器引言-marker"));
    assert.ok(article.prose.includes("浏览器正文-marker"));
    assert.ok(article.description.includes("浏览器引言-marker"));
    assert.ok(article.description.includes("浏览器正文-marker"));
    assert.ok(!article.description.includes("浏览器展示标题"));

    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.equal(await cdp.eval(`document.documentElement.scrollWidth <= innerWidth + 1`), true, `${label} 普通文章 390px 横向溢出`);
    const mobileArticleTitle = await cdp.eval(`(() => {
      const rect = document.querySelector(".article-title").getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, viewport: innerWidth };
    })()`);
    assert.ok(mobileArticleTitle.width > 0 && mobileArticleTitle.left >= -1 && mobileArticleTitle.right <= mobileArticleTitle.viewport + 1, JSON.stringify(mobileArticleTitle));
    await cdp.send("Emulation.clearDeviceMetricsOverride");

    await navigate(cdp, `${origin}/${paperSlug}.html`, ".paper-metadata");
    const paper = await cdp.eval(`(() => {
      const manifest = JSON.parse(document.getElementById("paper-manifest").textContent);
      return {
        documentTitle: document.title,
        mainTitle: document.querySelector(".article-title").textContent,
        metadata: document.querySelector(".paper-metadata").innerText,
        prose: document.querySelector(".paper-prose").innerText,
        manifestPostTitle: manifest.post.title,
        manifestPaperTitle: manifest.paper.title,
        canonical: document.querySelector('link[rel="canonical"]').href,
        ogTitle: document.querySelector('meta[property="og:title"]').content,
      };
    })()`);
    assert.equal(paper.documentTitle, "浏览器论文笔记 · 论文笔记 · LOUHC's BLOG");
    assert.equal(paper.mainTitle, "浏览器论文笔记");
    assert.ok(paper.metadata.includes("原论文"));
    assert.ok(paper.metadata.includes("浏览器原论文标题"));
    assert.ok(paper.prose.includes("论文引言-marker"));
    assert.ok(!paper.prose.includes("浏览器论文笔记"));
    assert.equal(paper.manifestPostTitle, "浏览器论文笔记");
    assert.equal(paper.manifestPaperTitle, "浏览器原论文标题");
    assert.equal(paper.canonical, `https://blog.example.test${basePath}/${paperSlug}.html`);
    assert.equal(paper.ogTitle, "浏览器论文笔记");

    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.equal(await cdp.eval(`document.querySelector(".paper-notes").getBoundingClientRect().width > 0`), true);
    assert.equal(await cdp.eval(`document.querySelector(".paper-metadata").getBoundingClientRect().height > 0`), true);
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    assert.deepEqual(cdp.errors, [], `${label} browser runtime errors`);

    await fetch(`${cdpBase}/json/close/${page.targetId}`);
    cdp.close();
    page = null;
    await new Promise((resolve) => server.close(resolve));
    servers.delete(server);
    console.log(`PASS P03 ${label}: YAML tags and H1, home/archive/search/SEO/H1/paper/mobile and prefixed URLs`);
  }

  if (browser && browser.exitCode === null) {
    const targets = await (await fetch(`${cdpBase}/json/list`)).json();
    const target = targets.find((item) => item.type === "page");
    if (target) {
      const cdp = new CDP(target.webSocketDebuggerUrl);
      await cdp.send("Browser.close").catch(() => {});
      cdp.close();
    }
  }
} finally {
  if (page?.cdp) await page.cdp.send("Browser.close").catch(() => {});
  if (browser && browser.exitCode === null) {
    await Promise.race([
      new Promise((resolve) => browser.once("exit", resolve)),
      sleep(3000).then(() => browser.kill()),
    ]);
  }
  page?.cdp.close();
  for (const server of servers) await new Promise((resolve) => server.close(resolve));
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true });
}
