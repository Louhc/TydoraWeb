import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startBlogServer } from "../server/index.mjs";
import {
  createPaperMeta,
  patchDocumentMetadata,
  serializePaperRef,
  setPaperMeta,
} from "../server/dist/shared.mjs";

const BROWSER_CANDIDATES = [
  process.env.BROWSER_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const browserExe = BROWSER_CANDIDATES.find((candidate) => existsSync(candidate));
assert.ok(browserExe, "Chrome/Edge executable not found");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Retry until the browser is ready.
    }
    await sleep(150);
  }
  throw new Error(`等待 ${url} 超时`);
}

function makePdf() {
  const pageCount = 3;
  const fontObject = pageCount + 3;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${index + 3} 0 R`).join(" ")}] /Count ${pageCount} >>`,
  ];
  for (let index = 0; index < pageCount; index++) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObject} 0 R >> >> /Contents ${fontObject + index + 1} 0 R >>`);
  }
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let index = 0; index < pageCount; index++) {
    const lines = [
      `Tydora P04 Reader - Page ${index + 1}`,
      "YAML metadata PDF regression",
      "Paper anchors and reading progress remain unchanged",
      ...Array.from({ length: 20 }, (_, line) => `Page ${index + 1}, reading line ${line + 4}`),
    ];
    const stream = `BT /F1 14 Tf 72 730 Td ${lines.map((line) => `(${line}) Tj 0 -25 Td`).join(" ")} ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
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

  async waitFor(expression, label, timeoutMs = 25000) {
    const deadline = Date.now() + timeoutMs;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.eval(`!!(${expression})`)) return;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(120);
    }
    const diagnostic = await this.eval(`({ url: location.href, text: document.body?.innerText?.slice(0, 1200) })`).catch(() => null);
    throw new Error(`等待超时：${label}; ${lastError}; ${JSON.stringify(diagnostic)}; exceptions=${JSON.stringify(this.errors)}`);
  }

  async navigate(url, ready) {
    await this.send("Page.navigate", { url });
    await this.waitFor(`document.readyState === "complete" && (${ready})`, url);
    await sleep(150);
  }

  async setInput(selector, value) {
    await this.eval(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("input not found: " + ${JSON.stringify(selector)});
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
  }

  async editInline(label, value) {
    await this.eval(`(() => {
      const button = Array.from(document.querySelectorAll(".fm-inline-value")).find((node) => node.getAttribute("aria-label") === ${JSON.stringify(`${label}，点击编辑`)});
      if (!button) throw new Error("inline button not found: " + ${JSON.stringify(label)});
      button.click();
    })()`);
    const selector = `input[aria-label="${label}"]`;
    await this.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, `打开${label}编辑`);
    await this.setInput(selector, value);
    await this.eval(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))`);
  }

  async key(key, code, windowsVirtualKeyCode) {
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      windowsVirtualKeyCode,
      nativeVirtualKeyCode: windowsVirtualKeyCode,
      text: key === "Enter" ? "\r" : undefined,
    });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode });
    await sleep(60);
  }

  async typeText(text) {
    for (const char of text) {
      if (char === " ") {
        await this.send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: " ",
          code: "Space",
          text: " ",
          windowsVirtualKeyCode: 32,
        });
        await this.send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
      } else {
        await this.send("Input.insertText", { text: char });
      }
      await sleep(35);
    }
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // Already closed.
    }
  }
}

const tmpRoot = await mkdtemp(path.join(process.env.TYDORA_PROBE_TMP || os.tmpdir(), "tydora-p04-metadata-"));
const profileDir = path.join(tmpRoot, "browser-profile");
const paperId = "00000000-0000-4000-8000-000000000004";
const pdf = makePdf();
const pdfHash = crypto.createHash("sha256").update(pdf).digest("hex");
const pdfUrl = `/assets/papers/${paperId}/${pdfHash}.pdf`;
let browser;
let server;
let cdp;

try {
  browser = spawn(browserExe, [
    "--headless=new",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: "ignore" });

  let cdpPort = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    const activePort = path.join(profileDir, "DevToolsActivePort");
    if (existsSync(activePort)) {
      cdpPort = Number((await readFile(activePort, "utf8")).split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert.ok(cdpPort, "CDP 未启动");
  const cdpBase = `http://127.0.0.1:${cdpPort}`;
  await waitForHttp(`${cdpBase}/json/list`);
  const target = await (await fetch(`${cdpBase}/json/new?about:blank`, { method: "PUT" })).json();
  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  for (const basePath of ["", "/demo"]) {
    const label = basePath ? "demo" : "prod";
    const rootDir = path.join(tmpRoot, label, "blog");
    const staticDir = path.join(tmpRoot, label, "static");
    const assetsDir = path.join(staticDir, "assets");
    const assetPath = path.join(assetsDir, "papers", paperId, `${pdfHash}.pdf`);
    await mkdir(path.dirname(assetPath), { recursive: true });
    await writeFile(assetPath, pdf);
    server = await startBlogServer({
      rootDir,
      staticDir,
      assetsDir,
      port: 0,
      noAuth: label === "demo",
      basePath,
      siteOrigin: "https://blog.example.test",
      buildId: "dev",
    });
    const origin = `http://127.0.0.1:${server.address().port}${basePath}`;
    const token = label === "prod" ? (await readFile(path.join(rootDir, "token"), "utf8")).trim() : "";
    if (label === "prod") {
      assert.equal((await fetch(`${origin}/api/notes`)).status, 401);
    }

    async function api(method, apiPath, body) {
      const response = await fetch(`${origin}${apiPath}`, {
        method,
        headers: {
          "content-type": "application/json",
          "x-client-version": "dev",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    }

    async function create(slug, title, md) {
      const result = await api("POST", "/api/notes", { slug, title, md });
      assert.equal(result.status, 201, `${label} create ${slug}: ${JSON.stringify(result.data)}`);
      return result.data;
    }

    const normalSlug = "p04/normal";
    const initialNormal = [
      "---",
      "title: P04 Normal YAML",
      "tags: [shared, normal-yaml]",
      "custom: keep",
      "---",
      "# Normal Body H1",
      "",
      "Normal intro marker",
      "",
      "#body-only",
      "",
      "[[P04 Target YAML]]",
      "",
      "## Normal Section",
    ].join("\n");
    const targetBody = "---\ntitle: P04 Target YAML\ntags: [shared]\n---\n# Target Body H1\n\nTarget body";
    const anchor = {
      anchorId: "p04-anchor",
      label: "第二页页锚",
      kind: "page",
      pageIndex: 1,
      pdfHash,
      rects: [],
    };
    const paperBody = patchDocumentMetadata(setPaperMeta([
      "# Paper Body H1",
      "Paper note marker",
      serializePaperRef(anchor),
      "## Paper Notes",
      ...Array.from({ length: 12 }, (_, index) => `Paper reading line ${index + 1}`),
    ].join("\n\n"), {
      ...createPaperMeta("P04 Original Paper"),
      authors: ["P04 Author"],
      pdfUrl,
      pdfHash,
      pageCount: 3,
    }), { title: "P04 Paper YAML", tags: ["shared", "paper-yaml"] });
    const slidesBody = [
      "---",
      "title: P04 Slides YAML",
      "tags: [shared, slides-yaml]",
      "type: slides",
      "theme: auto",
      'aspectRatio: "16:9"',
      "---",
      "# Slide Cover",
      "",
      "Slides first page",
      "",
      "#body-only",
      "",
      "---",
      "layout: center",
      'background: "#101827"',
      "tags: [page-only]",
      "---",
      "## Slide Two",
      "",
      "Slides second page",
      "",
      "---",
      "layout: section",
      "---",
      "## Slide Three",
      "",
      "Slides third page",
    ].join("\n");

    const normalCreated = await create(normalSlug, "Normal Envelope", initialNormal);
    await create("p04/target", "Target Envelope", targetBody);
    await create("p04/paper", "Paper Envelope", paperBody);
    await create("p04/slides", "Slides Envelope", slidesBody);
    for (const slug of [normalSlug, "p04/target", "p04/paper", "p04/slides"]) {
      assert.equal((await api("POST", "/api/publish", { slug })).status, 200, `${label} publish ${slug}`);
    }

    const detail1 = await api("GET", `/api/notes/${normalSlug}`);
    assert.equal(detail1.data.title, "Normal Envelope");
    assert.equal(detail1.data.displayTitle, "P04 Normal YAML");
    assert.equal(detail1.data.md, initialNormal);
    const updatedNormal = initialNormal
      .replace("title: P04 Normal YAML", "title: P04 Normal Updated")
      .replace("tags: [shared, normal-yaml]", "tags: [shared, normal-updated]");
    const saved = await api("PUT", `/api/notes/${normalSlug}`, {
      title: "Normal Envelope",
      md: updatedNormal,
      expectedRevision: normalCreated.revision,
      expectedDocId: normalCreated.docId,
    });
    assert.equal(saved.status, 200);
    assert.equal((await api("POST", "/api/publish", { slug: normalSlug })).status, 200);
    const list = await api("GET", "/api/notes");
    const normalSummary = list.data.find((note) => note.slug === normalSlug);
    assert.equal(normalSummary.title, "Normal Envelope");
    assert.equal(normalSummary.displayTitle, "P04 Normal Updated");
    const detail2 = await api("GET", `/api/notes/${normalSlug}`);
    assert.equal(detail2.data.slug, normalSlug);
    assert.equal(detail2.data.title, "Normal Envelope");
    assert.equal(detail2.data.displayTitle, "P04 Normal Updated");
    assert.equal(detail2.data.md, updatedNormal);

    for (const query of ["P04 Normal Updated", "Normal Envelope", normalSlug]) {
      const result = await api("GET", `/api/search?q=${encodeURIComponent(query)}`);
      assert.equal(result.data.totalFiles, 1, `${label} search ${query}`);
      assert.equal(result.data.results[0].displayTitle, "P04 Normal Updated");
    }
    assert.equal((await api("GET", "/api/search?q=%23normal-updated")).data.totalFiles, 1);
    assert.equal((await api("GET", "/api/search?q=%23normal-yaml")).data.totalFiles, 0);
    assert.equal((await api("GET", "/api/search?q=%23body-only")).data.totalFiles, 0);
    const range = await fetch(`${origin}${pdfUrl}`, { headers: { range: "bytes=0-4" } });
    assert.equal(range.status, 206);
    assert.equal(await range.text(), "%PDF-");

    await cdp.navigate(`${origin}/`, `document.querySelectorAll(".post-item").length === 4`);
    const homeTitles = await cdp.eval(`[...document.querySelectorAll(".post-item-link")].map((el) => el.textContent).sort()`);
    assert.deepEqual(homeTitles, ["P04 Normal Updated", "P04 Paper YAML", "P04 Slides YAML", "P04 Target YAML"].sort());
    const homeTags = await cdp.eval(`[...document.querySelectorAll(".tag-pill[data-tag]")].map((el) => el.dataset.tag).filter(Boolean)`);
    for (const tag of ["shared", "normal-updated", "paper-yaml", "slides-yaml"]) assert.ok(homeTags.includes(tag));
    assert.equal(homeTags.includes("body-only"), false);
    assert.equal(homeTags.includes("page-only"), false);
    await cdp.eval(`document.querySelector('button[data-tag="normal-updated"]').click()`);
    assert.deepEqual(await cdp.eval(`[...document.querySelectorAll(".post-item:not([hidden]) .post-item-link")].map((el) => el.textContent)`), ["P04 Normal Updated"]);
    assert.equal(await cdp.eval(`document.getElementById("post-count-badge").textContent`), "1 篇");
    await cdp.eval(`document.querySelector('button[data-tag=""]').click()`);

    async function publicSearch(query, expectedTitle, expectedUrl) {
      await cdp.eval(`(() => {
        const overlay = document.getElementById("search-overlay");
        if (overlay.hidden) document.querySelector("[data-open-search]").click();
        const input = document.getElementById("search-input");
        input.value = ${JSON.stringify(query)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.waitFor(`document.querySelectorAll(".search-item").length === 1 && document.querySelector(".search-item-title")?.textContent === ${JSON.stringify(expectedTitle)}`, `${label} 公开搜索 ${query}`);
      assert.equal(await cdp.eval(`document.querySelector(".search-item").getAttribute("href")`), expectedUrl);
      await cdp.eval(`document.querySelector("[data-close-search]").click()`);
    }
    await publicSearch("P04 Normal Updated", "P04 Normal Updated", `${basePath}/p04/normal.html`);
    await publicSearch("Normal Envelope", "P04 Normal Updated", `${basePath}/p04/normal.html`);
    await publicSearch("p04/normal", "P04 Normal Updated", `${basePath}/p04/normal.html`);
    await publicSearch("paper-yaml", "P04 Paper YAML", `${basePath}/p04/paper.html`);

    await cdp.navigate(`${origin}/archive.html`, `document.querySelectorAll(".archive-link").length === 4`);
    assert.deepEqual(await cdp.eval(`[...document.querySelectorAll(".archive-link")].map((el) => el.textContent).sort()`), homeTitles);

    await cdp.navigate(`${origin}/p04/normal.html`, `document.querySelector(".article-title")?.textContent === "P04 Normal Updated"`);
    const normal = await cdp.eval(`({
      title: document.title,
      h1: [...document.querySelectorAll(".article-title, .prose h1")].map((el) => el.textContent),
      tags: [...document.querySelectorAll(".article-header .post-tag-chip")].map((el) => el.textContent),
      seoTags: [...document.querySelectorAll('meta[property="article:tag"]')].map((el) => el.content),
      canonical: document.querySelector('link[rel="canonical"]').href,
      og: document.querySelector('meta[property="og:title"]').content,
      wiki: document.querySelector(".wiki-link").getAttribute("href"),
      css: document.querySelector('link[href*="blog.css"]').getAttribute("href"),
      body: document.querySelector(".prose").innerText,
    })`);
    assert.equal(normal.title, "P04 Normal Updated · LOUHC's BLOG");
    assert.deepEqual(normal.h1, ["P04 Normal Updated", "Normal Body H1"]);
    assert.deepEqual(normal.tags, ["#shared", "#normal-updated"]);
    assert.deepEqual(normal.seoTags, ["shared", "normal-updated"]);
    assert.equal(normal.canonical, `https://blog.example.test${basePath}/p04/normal.html`);
    assert.equal(normal.og, "P04 Normal Updated");
    assert.equal(normal.wiki, `${basePath}/p04/target.html`);
    assert.ok(normal.css.startsWith(`${basePath}/static/`));
    assert.ok(normal.body.includes("#body-only"));
    assert.equal(await cdp.eval(`!!document.querySelector(".md-tag, span[data-tag]")`), false);

    await cdp.navigate(`${origin}/p04/paper.html`, `document.querySelector(".article-title")?.textContent === "P04 Paper YAML" && !!document.querySelector(".paper-reader-app .textLayer span")`);
    const paper = await cdp.eval(`(() => {
      const manifest = JSON.parse(document.getElementById("paper-manifest").textContent);
      return {
        title: document.title,
        heading: document.querySelector(".article-title").textContent,
        bodyH1: document.querySelector(".paper-prose h1")?.textContent,
        metadata: document.querySelector(".paper-metadata").innerText,
        manifest,
        canonical: document.querySelector('link[rel="canonical"]').href,
        og: document.querySelector('meta[property="og:title"]').content,
        seoTags: [...document.querySelectorAll('meta[property="article:tag"]')].map((el) => el.content),
      };
    })()`);
    assert.equal(paper.title, "P04 Paper YAML · 论文笔记 · LOUHC's BLOG");
    assert.equal(paper.heading, "P04 Paper YAML");
    assert.equal(paper.bodyH1, "Paper Body H1");
    assert.ok(paper.metadata.includes("P04 Original Paper"));
    assert.equal(paper.manifest.post.title, "P04 Paper YAML");
    assert.equal(paper.manifest.paper.title, "P04 Original Paper");
    assert.equal(paper.manifest.pdfHash, pdfHash);
    assert.equal(paper.manifest.pdfUrl, `${basePath}${pdfUrl}`);
    assert.equal(paper.canonical, `https://blog.example.test${basePath}/p04/paper.html`);
    assert.equal(paper.og, "P04 Paper YAML");
    assert.deepEqual(paper.seoTags, ["shared", "paper-yaml"]);
    await cdp.eval(`document.querySelector('[data-paper-anchor="p04-anchor"]').click()`);
    await cdp.waitFor(`document.querySelector(".pdf-page-input input")?.value === "2" && document.querySelector(".paper-reader-anchor-message.status")?.textContent.includes("已定位")`, `${label} PaperRef 定位`);
    await cdp.send("Page.reload");
    await cdp.waitFor(`document.querySelector(".paper-reader-app .textLayer span") && document.querySelector(".pdf-page-input input")?.value === "2"`, `${label} PDF 阅读进度恢复`);

    await cdp.navigate(`${origin}/p04/slides.html`, `document.querySelectorAll(".slide-frame").length === 3 && document.getElementById("slides-title")?.textContent === "P04 Slides YAML"`);
    const slides = await cdp.eval(`({
      title: document.title,
      cover: document.querySelector(".slide-content h1")?.textContent,
      tags: [...document.querySelectorAll(".slides-meta .post-tag-chip")].map((el) => el.textContent),
      seoTags: [...document.querySelectorAll('meta[property="article:tag"]')].map((el) => el.content),
      canonical: document.querySelector('link[rel="canonical"]').href,
      og: document.querySelector('meta[property="og:title"]').content,
      background: document.querySelector(".slides-backgrounds")?.textContent,
    })`);
    assert.equal(slides.title, "P04 Slides YAML · Slides · LOUHC's BLOG");
    assert.equal(slides.cover, "Slide Cover");
    assert.deepEqual(slides.tags, ["#shared", "#slides-yaml"]);
    assert.deepEqual(slides.seoTags, ["shared", "slides-yaml"]);
    assert.equal(slides.canonical, `https://blog.example.test${basePath}/p04/slides.html`);
    assert.equal(slides.og, "P04 Slides YAML");
    assert.ok(slides.background.includes("background-color:#101827"));
    await cdp.eval(`document.querySelector("[data-slides-play]").click()`);
    await cdp.waitFor(`document.querySelector(".slides-shell")?.getAttribute("role") === "dialog" && document.querySelector("[data-slides-play]")?.getAttribute("aria-expanded") === "true"`, `${label} Slides 播放`);
    await cdp.eval(`document.querySelector("[data-slides-next]").click()`);
    await cdp.waitFor(`document.getElementById("slides-page-status")?.textContent.trim() === "2 / 3" && document.getElementById("slides-progress")?.getAttribute("aria-valuenow") === "2"`, `${label} Slides 下一页`);
    await cdp.eval(`document.querySelector("[data-slides-next]").click()`);
    await cdp.waitFor(`document.getElementById("slides-page-status")?.textContent.trim() === "3 / 3"`, `${label} Slides 第三页`);
    await cdp.eval(`document.querySelector("[data-slides-previous]").click()`);
    await cdp.waitFor(`document.getElementById("slides-page-status")?.textContent.trim() === "2 / 3"`, `${label} Slides 上一页`);
    await cdp.key("Escape", "Escape", 27);
    await cdp.waitFor(`document.querySelector("[data-slides-play]")?.getAttribute("aria-expanded") === "false" && !document.querySelector(".slides-shell")?.hasAttribute("aria-modal")`, `${label} Slides 退出播放`);

    if (label === "demo") {
      await cdp.navigate(`${origin}/edit/?file=p04%2Ftarget`, `document.querySelector("[data-display-title]")?.textContent === "P04 Target YAML" && !!document.querySelector(".ProseMirror")?.editor`);
      await cdp.eval(`document.querySelector('button[aria-label="展开文档属性"]')?.click()`);
      await cdp.editInline("文档标题", "Renamed Target P04");
      await cdp.waitFor(`document.querySelector("[data-display-title]")?.textContent === "Renamed Target P04"`, "YAML 标题同步 HeaderBar");
      await cdp.setInput('input[aria-label="筛选文章"]', "Renamed Target");
      await cdp.waitFor(`[...document.querySelectorAll(".tree-name")].some((el) => el.textContent === "Renamed Target P04")`, "YAML 标题同步 Sidebar");
      let renamed;
      for (let attempt = 0; attempt < 60; attempt++) {
        renamed = await api("GET", "/api/notes/p04/target");
        if (renamed.data.displayTitle === "Renamed Target P04") break;
        await sleep(150);
      }
      assert.equal(renamed.data.displayTitle, "Renamed Target P04");
      assert.equal(renamed.data.title, "Target Envelope");
      assert.equal(renamed.data.slug, "p04/target");
      assert.ok(renamed.data.md.includes("# Target Body H1"));

      await cdp.navigate(`${origin}/edit/?file=p04%2Fnormal`, `document.querySelector("[data-display-title]")?.textContent === "P04 Normal Updated" && !!document.querySelector(".ProseMirror")?.editor`);
      await cdp.eval(`document.querySelector(".ProseMirror").editor.commands.focus("end")`);
      await cdp.key("Enter", "Enter", 13);
      const oldQuery = "[[P04 Target YAML";
      await cdp.typeText(oldQuery);
      await cdp.waitFor(`document.querySelector(".wiki-autocomplete-empty") && document.querySelectorAll(".wiki-autocomplete-item").length === 0`, "旧 WikiLink 标题别名已移除");
      await cdp.key("Escape", "Escape", 27);
      await cdp.eval(`(() => {
        const editor = document.querySelector(".ProseMirror").editor;
        const to = editor.state.selection.from;
        editor.chain().focus().deleteRange({ from: to - ${oldQuery.length}, to }).run();
      })()`);
      await cdp.typeText("[[Renamed Target P04");
      await cdp.waitFor(`[...document.querySelectorAll(".wiki-autocomplete-item")].some((el) => el.textContent === "Renamed Target P04")`, "WikiLink 使用更新后的 YAML 标题");
      await cdp.key("Enter", "Enter", 13);
      await cdp.waitFor(`[...document.querySelectorAll(".ProseMirror .wiki-link")].some((el) => el.textContent === "Renamed Target P04")`, "WikiLink 标题别名插入");
      await cdp.eval(`[...document.querySelectorAll(".ProseMirror .wiki-link")].find((el) => el.textContent === "Renamed Target P04").click()`);
      await cdp.waitFor(`document.querySelector("[data-display-title]")?.textContent === "Renamed Target P04" && document.body.innerText.includes("文档路径：p04/target.tydora")`, "WikiLink 标题别名跳转");
    }

    assert.deepEqual(cdp.errors, [], `${label} browser runtime errors`);
    cdp.errors.length = 0;
    await new Promise((resolve) => server.close(resolve));
    server = null;
    console.log(`PASS P04 ${label}: API/search/home/archive/Normal/Paper/Slides/SEO/assets${label === "demo" ? "/WikiLink editor" : ""}`);
  }
} finally {
  if (cdp) await cdp.send("Browser.close").catch(() => {});
  if (browser && browser.exitCode === null) {
    await Promise.race([
      new Promise((resolve) => browser.once("exit", resolve)),
      sleep(3000).then(() => browser.kill()),
    ]);
  }
  cdp?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true });
}
