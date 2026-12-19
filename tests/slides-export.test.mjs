import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";
import { hasMathFailure } from "../server/routes/system.mjs";
import { SLIDE_EXPORT_FIXTURES } from "./fixtures/slides-export.mjs";
import { allowedAttr, buildUnderlineCss } from "../server/dist/shared.mjs";

async function createHarness({ noAuth = false, basePath = "", buildId = "dev", rateLimit } = {}) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-slides-render-test-"));
  const server = await startBlogServer({
    rootDir: path.join(tmp, "blog"),
    staticDir: path.join(tmp, "static"),
    assetsDir: path.join(tmp, "static", "assets"),
    port: 0,
    noAuth,
    basePath,
    buildId,
    rateLimit,
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    tmp,
    server,
    origin,
    base: `${origin}${basePath}`,
    token: noAuth ? "" : await readFile(path.join(tmp, "blog", "token"), "utf8").then((value) => value.trim()),
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await rm(tmp, { recursive: true, force: true });
    },
  };
}

function renderRequest(harness, payload, options = {}) {
  const headers = {
    "content-type": "application/json",
    origin: harness.origin,
    "sec-fetch-site": "same-origin",
    "x-client-version": options.clientVersion ?? "dev",
    ...(harness.token ? { authorization: `Bearer ${harness.token}` } : {}),
    ...options.headers,
  };
  if (options.omitVersion) delete headers["x-client-version"];
  if (options.omitAuth) delete headers.authorization;
  return fetch(`${harness.base}/api/slides/${options.route ?? "render"}`, {
    signal: options.signal,
    method: "POST",
    headers,
    body: typeof payload === "string" ? payload : JSON.stringify(payload === undefined ? { markdown: SLIDE_EXPORT_FIXTURES.single.markdown, resolvedTheme: "light" } : payload),
  });
}

async function fileHashes(root) {
  const result = new Map();
  async function visit(directory, prefix = "") {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const relative = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), `${relative}/`);
      else if (entry.isFile()) {
        const bytes = await readFile(path.join(directory, entry.name));
        result.set(relative, crypto.createHash("sha256").update(bytes).digest("hex"));
      }
    }
  }
  await visit(root);
  return result;
}

async function seedWikiTargets(harness) {
  const { vault } = harness.server._services;
  await vault.createDoc("public-target", { title: "Public Target", body: "# Public Target" });
  await vault.setMetaEntry("public-target", { published: true, publishedAt: 100 });
  await vault.createDoc("private-target", { title: "Private Target", body: "# Private Target" });
}

function diagnostic(response, code) {
  assert.equal(response.status, 422);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json().then((body) => {
    assert.equal(body.error, "invalid_slides");
    assert.equal(Object.hasOwn(body, "slides"), false);
    assert.ok(body.diagnostics.some((item) => item.code === code));
    for (const item of body.diagnostics) {
      assert.ok(["error", "warning"].includes(item.severity));
      assert.equal(typeof item.reason, "string");
      assert.equal(typeof item.remedy, "string");
      assert.ok(item.reason);
      assert.ok(item.remedy);
    }
    return body;
  });
}

test("POST slides/render shares rendering, instance paths and Wiki visibility without writes or body logs", async () => {
  for (const demo of [false, true]) {
    const harness = await createHarness({ noAuth: demo, basePath: demo ? "/demo" : "" });
    const logs = [];
    const originalConsole = { log: console.log, warn: console.warn, error: console.error };
    console.log = (...args) => logs.push(args.join(" "));
    console.warn = (...args) => logs.push(args.join(" "));
    console.error = (...args) => logs.push(args.join(" "));
    try {
      await seedWikiTargets(harness);
      const before = await fileHashes(harness.tmp);
      const marker = `render-secret-marker-${demo ? "demo" : "prod"}`;
      const markdown = SLIDE_EXPORT_FIXTURES.emptyPages.markdown.replace(
        "# 第二页",
        `# 第二页\n\n${marker}\n\n[[public-target]] [[private-target|Readable Private]] [[missing-target]]`,
      );
      const response = await renderRequest(harness, { markdown, resolvedTheme: "dark" });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const body = await response.json();
      assert.equal(body.theme, "light", "explicit theme wins over resolved editor theme");
      assert.equal(body.slides.length, 2);
      assert.deepEqual(body.warnings.map((item) => item.code), ["EMPTY_SLIDE", "EMPTY_SLIDE", "EMPTY_SLIDE"]);
      assert.deepEqual(body.warnings.map((item) => item.line), [5, 8, 14]);
      assert.ok(body.warnings.every((item) => item.severity === "warning"));
      assert.deepEqual(body.slides.map((slide) => slide.startLine), SLIDE_EXPORT_FIXTURES.emptyPages.slides.map((slide) => slide.startLine));
      assert.deepEqual(body.slides.map((slide) => slide.id), ["slide-1", "slide-2"]);
      assert.ok(body.slides[1].html.includes(marker));
      const prefix = demo ? "/demo" : "";
      assert.ok(body.slides[1].html.includes(`<a class="wiki-link" href="${prefix}/public-target.html">public-target</a>`));
      assert.ok(body.slides[1].html.includes('<span class="wiki-link wiki-link-unresolved">Readable Private</span>'));
      assert.ok(body.slides[1].html.includes('<span class="wiki-link wiki-link-unresolved">missing-target</span>'));
      assert.equal(Object.hasOwn(body.slides[0], "markdown"), false);
      assert.equal(Object.hasOwn(body.slides[0], "headingIdPrefix"), false);
      assert.equal(body.slides[0].startLine, SLIDE_EXPORT_FIXTURES.emptyPages.slides[0].startLine);
      assert.equal(logs.join("\n").includes(marker), false, "request body entered server logs");
      assert.deepEqual(await fileHashes(harness.tmp), before, "temporary rendering wrote files");
    } finally {
      Object.assign(console, originalConsole);
      await harness.close();
    }
  }
});

test("POST slides/render enforces authentication, same origin, client version and strict JSON fields", async () => {
  const harness = await createHarness({ buildId: "current-build" });
  try {
    const unauthorized = await renderRequest(harness, undefined, { omitAuth: true, clientVersion: "current-build" });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get("cache-control"), "no-store");

    const crossOrigin = await renderRequest(harness, undefined, {
      clientVersion: "current-build",
      headers: { origin: "https://attacker.invalid", "sec-fetch-site": "cross-site" },
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal(crossOrigin.headers.get("cache-control"), "no-store");

    const crossScheme = await renderRequest(harness, undefined, {
      clientVersion: "current-build",
      headers: { origin: harness.origin.replace("http:", "https:") },
    });
    assert.equal(crossScheme.status, 403);

    for (const options of [{ omitVersion: true }, { clientVersion: "old-build" }]) {
      const stale = await renderRequest(harness, undefined, options);
      assert.equal(stale.status, 426);
      assert.equal(stale.headers.get("cache-control"), "no-store");
    }

    const invalidPayloads = [
      null,
      [],
      {},
      { markdown: 42, resolvedTheme: "light" },
      { markdown: SLIDE_EXPORT_FIXTURES.single.markdown, resolvedTheme: "auto" },
      { markdown: SLIDE_EXPORT_FIXTURES.single.markdown, resolvedTheme: "light", slug: "private-target" },
      { markdown: SLIDE_EXPORT_FIXTURES.single.markdown, resolvedTheme: "light", assetsBase: "/demo/assets" },
    ];
    for (const payload of invalidPayloads) {
      const response = await renderRequest(harness, payload, { clientVersion: "current-build" });
      assert.equal(response.status, 400, JSON.stringify(payload));
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(Object.hasOwn(await response.json(), "slides"), false);
    }

    const malformed = await renderRequest(harness, "{not-json", { clientVersion: "current-build" });
    assert.equal(malformed.status, 400);
    const wrongType = await renderRequest(harness, undefined, {
      clientVersion: "current-build",
      headers: { "content-type": "text/plain" },
    });
    assert.equal(wrongType.status, 400);
  } finally {
    await harness.close();
  }
});

test("POST slides/render returns 413 instead of a partial deck for oversized bodies", async () => {
  const harness = await createHarness({ noAuth: true, basePath: "/demo" });
  try {
    const response = await renderRequest(harness, {
      markdown: `---\ntype: slides\n---\n${"x".repeat(512 * 1024)}`,
      resolvedTheme: "light",
    });
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(Object.hasOwn(await response.json(), "slides"), false);
  } finally {
    await harness.close();
  }
});

test("POST slides/render locates invalid config, empty decks, KaTeX failures and unconsumed math without partial slides", async () => {
  const harness = await createHarness({ noAuth: true, basePath: "/demo" });
  try {
    const invalid = await renderRequest(harness, { markdown: SLIDE_EXPORT_FIXTURES.invalidConfig.markdown, resolvedTheme: "light" });
    const invalidBody = await diagnostic(invalid, "INVALID_CONFIG");
    assert.ok(invalidBody.diagnostics.some((item) => item.line === SLIDE_EXPORT_FIXTURES.invalidConfig.line));

    const empty = await renderRequest(harness, { markdown: SLIDE_EXPORT_FIXTURES.emptyDeck.markdown, resolvedTheme: "light" });
    const body = await diagnostic(empty, "EMPTY_DECK");
    assert.deepEqual(body.diagnostics.filter(d => d.severity === "error").map(d => d.code), ["EMPTY_DECK"]);
    assert.deepEqual(body.diagnostics.filter(d => d.code === "EMPTY_SLIDE").map(d => d.line), [5]);
    const fixture = SLIDE_EXPORT_FIXTURES.emptyPages;
    const valid = await renderRequest(harness, { markdown: fixture.markdown, resolvedTheme: "light" });
    assert.equal(valid.status, 200);
    assert.deepEqual((await valid.json()).warnings.map(d => d.line), fixture.warnings);

    const math = await renderRequest(harness, { markdown: SLIDE_EXPORT_FIXTURES.mathError.markdown, resolvedTheme: "light" });
    const mathBody = await diagnostic(math, "MATH_ERROR");
    assert.ok(mathBody.diagnostics.some((item) => item.page === 1));
    assert.equal(JSON.stringify(mathBody).includes("\\def\\bad"), false);

    assert.equal(hasMathFailure('<span data-type="inline-math" data-latex="x"></span>'), true);
    assert.equal(hasMathFailure('<span data-latex="x">fallback</span>'), true);
    assert.equal(hasMathFailure('<span class="katex"><math></math></span>'), false);
  } finally {
    await harness.close();
  }
});

test("Slides export CSS hides scrollbars without disabling overflow", async () => {
  const css = await readFile(path.join("web", "features", "slides", "export", "export.css"), "utf8");
  assert.match(css, /html, \.slides-export-root, \.slides-export-root \*\s*\{[^}]*scrollbar-width:\s*none\s*!important/s);
  assert.match(css, /::-webkit-scrollbar\s*\{[^}]*display:\s*none\s*!important/s);
  assert.match(css, /\.slides-player \.player-view\s*\{[^}]*overflow:\s*auto/s);
});

test("Vite emits a shared versioned Slides CSS, font and license manifest", { timeout: 120_000 }, async () => {
  const build = spawnSync(process.execPath, [path.join("node_modules", "vite", "bin", "vite.js"), "build"], {
    cwd: process.cwd(),
    env: { ...process.env, TYDORA_BUILD_ID: "slides-export-contract" },
    encoding: "utf8",
    maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
  const manifest = JSON.parse(await readFile(path.join("web", "dist", "slides-export-manifest.json"), "utf8"));
  assert.equal(manifest.version, "slides-export-contract");
  assert.match(manifest.style, /^assets\/slides-export-[\w-]+\.css$/);
  assert.deepEqual(manifest.weights, [400, 500, 600, 700]);
  assert.deepEqual(manifest.families.ui, ["Noto Sans SC", "Noto Sans JP"]);
  assert.deepEqual(manifest.families.mono, ["Roboto Mono"]);
  assert.ok(manifest.fonts.length > 800);
  assert.equal(new Set(manifest.fonts.map((font) => font.src)).size, manifest.fonts.length);
  for (const family of [...manifest.families.ui, ...manifest.families.mono]) {
    const weights = new Set(manifest.fonts.filter((font) => font.family === family).map((font) => font.weight));
    assert.deepEqual([...weights].sort(), [400, 500, 600, 700], family);
  }
  assert.ok(manifest.fonts.some((font) => font.family === "Noto Sans SC" && font.unicodeRange?.includes("U+")));
  assert.ok(manifest.fonts.some((font) => font.family === "KaTeX_Main" && font.weight === 400));

  const css = await readFile(path.join("web", "dist", manifest.style), "utf8");
  assert.match(css, /\.slides-prose/);
  assert.match(css, /\.slide-layout-cover/);
  assert.match(css, /\.slides-export-root/);
  assert.doesNotMatch(css, /\.(?:woff|ttf)\)/);
  for (const match of css.matchAll(/url\("\.\/fonts\/([^"]+\.woff2)"\)/g)) {
    await stat(path.join("web", "dist", "assets", "fonts", match[1]));
  }
  for (const font of manifest.fonts) {
    assert.match(font.src, /^assets\/fonts\/[\w.-]+-[\w-]+\.woff2$/);
    await stat(path.join("web", "dist", font.src));
  }
  const licenses = new Map(manifest.licenses.map((license) => [license.id, license]));
  for (const id of ["noto-sans-sc", "noto-sans-jp", "roboto-mono"]) {
    assert.equal(licenses.get(id).spdx, "OFL-1.1");
    assert.match(licenses.get(id).text, /SIL OPEN FONT LICENSE/);
  }
  assert.equal(licenses.get("katex").spdx, "MIT");
  assert.match(licenses.get("katex").text, /Khan Academy/);
});

test("Vite dev serves Slides export assets with the client build version", { timeout: 30_000 }, async () => {
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: path.join(process.cwd(), "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: true },
  });
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    for (const prefix of ["/edit/", "/demo/edit/"]) {
      const response = await fetch(`${origin}${prefix}slides-export-manifest.json`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") || "", /^application\/json/);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const manifest = await response.json();
      assert.equal(manifest.version, process.env.TYDORA_BUILD_ID || "dev");
      const css = await fetch(`${origin}${prefix}${manifest.style}`);
      assert.equal(css.status, 200);
      assert.match(css.headers.get("content-type") || "", /^text\/css/);
      assert.match(await css.text(), /\.slides-export-root/);
      const font = await fetch(`${origin}${prefix}${manifest.fonts[0].src}`);
      assert.equal(font.status, 200);
      assert.equal(font.headers.get("content-type"), "font/woff2");
      assert.equal(Buffer.from(await font.arrayBuffer()).toString("ascii", 0, 4), "wOF2");
    }
  } finally {
    await server.close();
  }
});

test("editor CSP allows blob PDF previews and nginx deployment verifies both editor routes", async () => {
  const { EDITOR_HTML_CSP, BLOG_HTML_CSP } = await import("../server/http-utils.mjs");
  assert.match(EDITOR_HTML_CSP, /frame-src 'self' blob:;/);
  assert.doesNotMatch(BLOG_HTML_CSP, /frame-src/);

  const config = await readFile(path.join("deploy", "nginx", "homepage.conf"), "utf8");
  for (const route of ["/edit/", "/demo/edit/"]) {
    const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const block = config.match(new RegExp(`location \\^~ ${escaped} \\{([\\s\\S]*?)\\n    \\}`));
    assert.ok(block, `missing Nginx location for ${route}`);
    assert.match(block[1], /add_header Content-Security-Policy "[^"]*frame-src 'self' blob:;/);
  }

  const apply = await readFile(path.join("deploy", "apply-nginx-fix.sh"), "utf8");
  assert.match(apply, /for route in \/edit\/ \/demo\/edit\/; do/);
  assert.match(apply, /curl -fsSI "http:\/\/127\.0\.0\.1:3081\$\{route\}"/);
  assert.match(apply, /grep -Fq "frame-src 'self' blob:;"/);
});

test("POST slides/render applies Demo rate limits and returns generic 500 diagnostics", async () => {
  const demo = await createHarness({
    noAuth: true,
    basePath: "/demo",
    rateLimit: { windowMs: 60_000, ipMaxWrites: 1, guestMaxWrites: 1, globalMaxWrites: 10, maxBuckets: 10 },
  });
  try {
    assert.equal((await renderRequest(demo)).status, 200);
    const limited = await renderRequest(demo);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("cache-control"), "no-store");
    assert.equal(Object.hasOwn(await limited.json(), "slides"), false);
  } finally {
    await demo.close();
  }

  const prod = await createHarness();
  try {
    const { vault } = prod.server._services;
    const original = vault.getMeta;
    vault.getMeta = () => { throw new Error("internal render failure"); };
    const response = await renderRequest(prod);
    assert.equal(response.status, 500);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.deepEqual(body, { error: "render_failed" });
    assert.equal(Object.hasOwn(body, "slides"), false);
    vault.getMeta = original;
  } finally {
    await prod.close();
  }
});

test("export resources use inert parsing, scoped paths, deduplication and anonymous images", async () => {
  const { build } = await import("esbuild");
  const { launchBrowser } = await import("../server/slides/browser.mjs");
  const bundle = await build({ entryPoints: ["web/features/slides/export/resources.ts"], bundle: true,
    define: { "import.meta.url": "location.href" }, format: "iife", globalName: "resources", write: false });
  const browser = await launchBrowser({ timeout: 10000 });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    const requests = [];
    page.on("request", r => {
      requests.push(r.url());
      void r.respond({ contentType: "text/html", body: "" });
    });
    await page.goto("http://localhost/demo/edit/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate(async () => {
      const { collect, imageURL, readImage, fontData } = resources;
      function check(value) { if (!value) throw Error("resource contract"); }
      const html = '<iframe src="/bad"></iframe><img src="/assets/x" srcset="/bad"><script>throw 1</script>';
      const { images, slides } = collect({ slides: [0, 1].map(index => ({ index, html, background: "/demo/assets/x" })) });
      check(images.length === 1 && images[0].uses.length === 4 && !JSON.stringify(slides).includes("/bad"));
      for (const src of ["/assets/../x", "/assets/%252e%252e/x", "/assets/x%2fy", "/assets/%5c",
        "http://localhost/assets/x", "https://a:b@example.org/x", "data:text/html,x"]) {
        let rejected = false;
        try { imageURL(src); } catch { rejected = true; }
        check(rejected);
      }
      check(imageURL("/assets/x").href === "http://localhost/demo/assets/x");
      check(imageURL("https://example.org/x").origin !== location.origin);
      const controller = new AbortController();
      for (const type of ["text/html", "image/png", "image/svg+xml"]) {
        window.fetch = async (_, options) => {
          check(options.redirect === "error" && options.credentials === "same-origin");
          return new Response(type === "image/svg+xml"
            ? '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><script>throw 1</script><image href="/bad"/><rect width="2" height="2"/></svg>'
            : "invalid", { headers: { "content-type": type } });
        };
        const result = await readImage(images[0], controller.signal).catch(e => e);
        if (type === "image/svg+xml") check(images[0].mime === "image/png");
        else check(result.message.includes("1、2"));
      }
      window.fetch = async () => new Response(null, { status: 404 });
      const missing = collect({ slides: [{ index: 2, html: '<img src="/assets/missing.png">' }] }).images[0];
      const failure = await readImage(missing, controller.signal).catch(e => e);
      check(missing.state === "failed" && failure.code === "RESOURCE_FAILED" && failure.message.includes("第 3 页图片"));
      for (const type of ["font/woff2", "application/octet-stream"]) {
        window.fetch = async () => new Response("wOF2", { headers: { "content-type": type } });
        check(await fontData("assets/fonts/x.woff2", [11], controller.signal) === btoa("wOF2"));
      }
      for (const [type, body] of [["text/html", "wOF2"], ["application/octet-stream", "invalid"], ["font/woff2", "invalid"]]) {
        window.fetch = async () => new Response(body, { headers: { "content-type": type } });
        await fontData("assets/fonts/x.woff2", [11], controller.signal)
          .then(() => check(false), e => check(e.code === "RESOURCE_FAILED" && e.message.includes("第 11 页字体")));
      }
    });
    assert.deepEqual(requests.filter(url => url.endsWith("/bad")), []);
  } finally { await browser.close(); }
});

test("Slides export accepts only complete underline styles emitted by buildUnderlineCss", () => {
  const styles = ["straight", "wavy", "double", "dashed", "dotted"];
  const colors = ["#e03131", "rgb(224, 49, 49)", "rgba(224, 49, 49, 0.5)", "var(--accent)"];
  const widths = [undefined, "6", "2.5px", "1.2em", "0.8rem"];
  for (const style of styles) for (const color of colors) for (const width of widths) {
    const css = buildUnderlineCss(style, color, width).replace(/:\s+/g, ":").replace(/;\s+/g, ";");
    assert.equal(allowedAttr("style", css, false), true, `${style} ${color} ${width}: ${css}`);
  }
  for (const value of [
    "border-bottom:max(3px, 6px) double #e03131;padding-bottom:.12em",
    "border-bottom:2.5px dotted var(--accent);padding-bottom:.12em",
    "text-decoration-line:underline;text-decoration-style:wavy;text-decoration-color:rgb(224, 49, 49);text-decoration-thickness:2px;text-underline-offset:.18em;text-decoration-skip-ink:none",
  ]) assert.equal(allowedAttr("style", value, false), true, value);
  for (const value of [
    "border-bottom:1px solid #e03131",
    "border-bottom:2px double #e03131;padding-bottom:.12em",
    "border-bottom:max(2px, 6px) double #e03131;padding-bottom:.12em",
    "border-bottom:max(3px, 6px) double red;padding-bottom:.12em",
    "border-bottom:1px solid #e03131;padding-bottom:.12em;background-image:url(x)",
    "border-bottom:max(3px, 6px) double #e03131;padding-bottom:.12em;color:#fff",
    "text-decoration-line:underline;text-decoration-style:solid;text-decoration-color:#e03131;text-decoration-thickness:2px;text-underline-offset:.18em;text-decoration-skip-ink:none",
    "text-decoration-line:underline;text-decoration-style:wavy;text-decoration-color:#e03131;text-decoration-thickness:2px;text-underline-offset:.18em;text-decoration-skip-ink:none;color:#fff",
  ]) assert.equal(allowedAttr("style", value, false), false, value);
});

test("Slides export keeps double and wavy underline styles through collection and PDF validation", async () => {
  const { renderSlideDeck } = await import("../server/ssg/render-slides.mjs");
  const { build } = await import("esbuild");
  const { launchBrowser } = await import("../server/slides/browser.mjs");
  const { validatePrintJob } = await import("../server/slides/print-pdf.mjs");
  const deck = renderSlideDeck("---\ntype: slides\n---\n# 下划线\n\n{{Double|red|6|中文双下划线}} {{Wavy|blue|2|波浪}}");
  assert.deepEqual(deck.errors, []);
  const doubleCss = "border-bottom:max(3px, 6px) double #e03131;padding-bottom:.12em";
  const wavyCss = "text-decoration-line:underline;text-decoration-style:wavy;text-decoration-color:#1c7ed6;text-decoration-thickness:2px;text-underline-offset:.18em;text-decoration-skip-ink:none";
  assert.ok(deck.slides[0].html.includes(`style="${doubleCss}"`));
  assert.ok(deck.slides[0].html.includes(`style="${wavyCss}"`));
  const bundle = await build({ entryPoints: ["web/features/slides/export/resources.ts"], bundle: true,
    define: { "import.meta.url": "location.href" }, format: "iife", globalName: "resources", write: false });
  const browser = await launchBrowser({ timeout: 10000 });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", request => void request.respond({ contentType: "text/html", body: "" }));
    await page.goto("http://localhost/demo/edit/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const result = await page.evaluate(input => {
      const content = resources.collect(input);
      const styles = [];
      const visit = nodes => {
        for (const node of nodes) {
          if (typeof node === "string") continue;
          if (node.tag === "span" && node.attrs.class === "md-underline") styles.push(node.attrs.style);
          visit(node.children);
        }
      };
      visit(content.slides[0].nodes);
      return { styles, job: { theme: "light", slides: content.slides, images: [] } };
    }, { slides: deck.slides, theme: "light" });
    assert.deepEqual(result.styles, [doubleCss, wavyCss]);
    assert.doesNotThrow(() => validatePrintJob(result.job));
  } finally {
    await browser.close();
  }
});

const sampleJob = { theme: "light", images: [], slides: [
  { index: 0, layout: "default", nodes: [{ tag: "p", attrs: {}, children: ["证明效率 日本語"] }] },
] };
function pdfRequest(harness, body = sampleJob, options = {}) {
  return renderRequest(harness, body, { ...options, route: "pdf" });
}

test("slides/pdf enforces auth, version, same origin, demo limits and strict page/image schema", async () => {
  const prod = await createHarness({ buildId: "current" });
  const demo = await createHarness({ basePath: "/demo", noAuth: true,
    rateLimit: { windowMs: 60000, ipMaxWrites: 1, guestMaxWrites: 1, globalMaxWrites: 10, maxBuckets: 10 } });
  try {
    assert.equal((await pdfRequest(prod, sampleJob, { omitAuth: true })).status, 401);
    assert.equal((await pdfRequest(prod, sampleJob, { clientVersion: "old" })).status, 426);
    const send = (payload, headers) => pdfRequest(prod, payload, { clientVersion: "current", headers });
    assert.equal((await send(sampleJob, { origin: "https://other.example" })).status, 403);
    for (const patch of [{ theme: "auto" }, { html: "<script>" }, { slides: [] }, { images: [{ id: 0, mime: "image/svg+xml", bytes: "AAAA" }] },
      ...[{ index: 1 }, { layout: "bad" }, { background: "https://example.org/" }, { background: 0 },
        { nodes: [{ tag: "script", attrs: {}, children: [] }] },
        { nodes: [{ tag: "img", image: 0, attrs: { src: "file:///x" }, children: [] }] },
        { nodes: [{ tag: "p", attrs: { style: "color:url(x)" }, children: [] }] },
      ].map(p => ({ slides: [{ ...sampleJob.slides[0], ...p }] }))]) {
      const response = await send({ ...sampleJob, ...patch });
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.doesNotMatch(await response.text(), /%PDF|script|file:/);
    }
    assert.equal((await pdfRequest(demo, { ...sampleJob, slides: Array(201).fill(sampleJob.slides[0]) })).status, 413);
    assert.equal((await pdfRequest(demo)).status, 429);
  } finally { await prod.close(); await demo.close(); }
});

test("slides/pdf prints native text and image-only pages, rejects missing text and overflow", async () => {
  const { verifyPdf } = await import("../server/slides/print-pdf.mjs");
  const h = await createHarness();
  try {
    const response = await pdfRequest(h, { ...sampleJob,
      images: [{ id: 0, mime: "image/png", bytes: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }],
      slides: [...sampleJob.slides, { index: 1, layout: "center", nodes: [{ tag: "img", image: 0, children: [], attrs: {} }] }],
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), "%PDF-");
    await assert.rejects(verifyPdf(bytes, [{ blocks: [{ text: "证明效率 日本語丢字" }], readings: [] }, { blocks: [], readings: [] }]), { code: "PDF_TEXT_MISMATCH", page: 1 });
    await assert.rejects(verifyPdf(bytes, [{ blocks: [{ text: "证明效率" }], readings: ["日本語"] }, { blocks: [], readings: [] }]),
      { code: "PDF_TEXT_MISMATCH", page: 1 });
    const long = { ...sampleJob, slides: [{ ...sampleJob.slides[0], nodes: Array(100).fill(sampleJob.slides[0].nodes[0]) }] };
    const overflow = await diagnostic(await pdfRequest(h, long), "PDF_OVERFLOW");
    assert.equal(overflow.diagnostics[0].page, 1);
    assert.equal((await import("../server/slides/print-pdf.mjs")).activePrints(), 0);
  } finally { await h.close(); }
});

test("slides/pdf accepts wrapped prose and indented code but rejects changed words", async () => {
  const { verifyPdf } = await import("../server/slides/print-pdf.mjs");
  const h = await createHarness();
  try {
    const prose = "The receiver verifies the signature and checks the commitment. ".repeat(4).trim();
    const code = "struct Note {\n    bytes32 value;              // commitment\n}";
    const response = await pdfRequest(h, { theme: "light", images: [], slides: [
      { index: 0, layout: "default", nodes: [
        { tag: "p", attrs: {}, children: [prose] },
        { tag: "pre", attrs: {}, children: [{ tag: "code", attrs: {}, children: [code] }] },
      ] },
    ] });
    assert.equal(response.status, 200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    for (const changed of [prose.replace("receiver verifies", "receiververifies"), prose.replace("signature", "sign")]) {
      await assert.rejects(verifyPdf(bytes, [{ blocks: [{ text: changed }, { text: code }], readings: [] }]),
        { code: "PDF_TEXT_MISMATCH", page: 1 });
    }
    const cjkInline = await pdfRequest(h, { theme: "light", images: [], slides: [
      { index: 0, layout: "default", nodes: [
        { tag: "p", attrs: {}, children: [
          "四种布局：",
          { tag: "code", attrs: {}, children: ["default"] },
          "、",
          { tag: "code", attrs: {}, children: ["center"] },
          "、",
          { tag: "mark", attrs: { class: "md-hilite" }, children: ["高亮"] },
          "。",
        ] },
      ] },
    ] });
    assert.equal(cjkInline.status, 200);
  } finally { await h.close(); }
});

test("slides/pdf ignores KaTeX vertical scroll rounding and retains horizontal overflow detection", { timeout: 30_000 }, async () => {
  const h = await createHarness();
  let browser;
  try {
    const shortDeck = await (await renderRequest(h, {
      markdown: String.raw`---
type: slides
---
# 公式

$$
x=\left(R,\,B,\,\{NF_i\}_{i=0}^{m-1},\,\{C_j^{\text{out}}\}_{j=0}^{n-1}\right)
$$`,
      resolvedTheme: "light",
    })).json();
    const wideDeck = await (await renderRequest(h, {
      markdown: `---\ntype: slides\n---\n# 超宽公式\n\n$$\n${Array(180).fill("x").join("+")}\n$$`,
      resolvedTheme: "light",
    })).json();
    assert.ok(Array.isArray(shortDeck.slides), JSON.stringify(shortDeck));
    assert.ok(Array.isArray(wideDeck.slides), JSON.stringify(wideDeck));
    const { build } = await import("esbuild");
    const { launchBrowser } = await import("../server/slides/browser.mjs");
    const bundle = await build({ entryPoints: ["web/features/slides/export/resources.ts"], bundle: true,
      define: { "import.meta.url": "location.href" }, format: "iife", globalName: "resources", write: false });
    browser = await launchBrowser({ timeout: 10000 });
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", request => void request.respond({ contentType: "text/html", body: "" }));
    await page.goto("http://localhost/demo/edit/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const jobs = await page.evaluate(decks => decks.map(deck => {
      const { slides, images } = resources.collect(deck);
      return { theme: deck.theme, slides, images };
    }), [shortDeck, wideDeck]);
    const shortResponse = await pdfRequest(h, jobs[0]);
    assert.equal(shortResponse.status, 200);
    await shortResponse.arrayBuffer();
    await diagnostic(await pdfRequest(h, jobs[1]), "PDF_OVERFLOW");
  } finally {
    await browser?.close();
    await h.close();
  }
});

test("slides/pdf abort and unavailable browser never deliver partial output", async () => {
  const h = await createHarness();
  const original = process.env.TYDORA_SLIDES_BROWSER;
  try {
    process.env.TYDORA_SLIDES_BROWSER = path.join(h.tmp, "not-installed");
    const res = await pdfRequest(h);
    assert.equal(res.status, 503);
    assert.doesNotMatch(await res.text(), /%PDF|not-installed/);
    if (original) process.env.TYDORA_SLIDES_BROWSER = original;
    else delete process.env.TYDORA_SLIDES_BROWSER;
    const { printPdf, activePrints } = await import("../server/slides/print-pdf.mjs");
    await assert.rejects(printPdf(sampleJob, { timeout: 1 }), { status: 504, code: "PRINT_TIMEOUT" });
    assert.equal(activePrints(), 0);
    const controller = new AbortController();
    const pending = pdfRequest(h, sampleJob, { signal: controller.signal });
    await new Promise(resolve => setTimeout(resolve, 100));
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    for (let i = 0; i < 100 && activePrints(); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(activePrints(), 0);
  } finally {
    if (original) process.env.TYDORA_SLIDES_BROWSER = original;
    else delete process.env.TYDORA_SLIDES_BROWSER;
    await h.close();
  }
});

test("slide names sanitize, fall back and avoid duplicate extensions", async () => {
  const { build } = await import("esbuild");
  const { outputFiles } = await build({ entryPoints: ["web/features/slides/export/snapshot.ts"],
    bundle: true, format: "esm", write: false });
  const { fileName } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
  for (const [displayTitle, slug, expected] of [
    [" A/B? ", "", "A_B_.pdf"], ["CON.pdf", "", "_CON.pdf"], ["", "a/b", "b.pdf"],
    [" . ", "", "Slides.pdf"], ["a.pdf.PDF", "", "a.pdf"], ["", "", "Slides.pdf"],
  ]) assert.equal(fileName({ displayTitle, slug, format: "pdf" }), expected);
});

test("external worker reads anonymous CORS only and never follows redirects", async () => {
  const { build } = await import("esbuild");
  const { createServer } = await import("node:http");
  const { launchBrowser } = await import("../server/slides/browser.mjs");
  const worker = await build({ entryPoints: ["web/features/slides/export/external.worker.ts"], write: false });
  const hits = [];
  const source = createServer((req, res) => {
    hits.push([req.url, req.headers.cookie, req.headers.referer]);
    if (req.url !== "/denied") res.setHeader("access-control-allow-origin", "*");
    if (req.url === "/redirect") res.writeHead(302, { location: "/never" });
    res.end("test");
  });
  const host = createServer((req, res) => {
    if (req.url === "/worker.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      res.end(worker.outputFiles[0].text);
    } else {
      res.writeHead(200, { "content-type": "text/html", "content-security-policy": "connect-src 'self'" });
      res.end("<!doctype html>");
    }
  });
  const browser = await launchBrowser();
  try {
    for (const server of [source, host]) await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:" + host.address().port);
    const result = await page.evaluate(async port => {
      document.cookie = "probe=test";
      const w = new Worker("/worker.js", { type: "module" });
      const responses = [];
      for (const route of ["/ok", "/denied", "/redirect"]) {
        const blob = await new Promise((resolve, reject) => {
          w.onmessage = e => resolve(e.data);
          w.onerror = reject;
          w.postMessage("http://127.0.0.1:" + port + route);
        });
        responses.push(blob && await blob.text());
      }
      w.terminate();
      return responses;
    }, source.address().port);
    assert.deepEqual(result, ["test", null, null]);
    assert.deepEqual(hits, ["/ok", "/denied", "/redirect"].map(route => [route, undefined, undefined]));
  } finally {
    await browser.close();
    for (const server of [source, host]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
});

test("single-file slides seal the final player bytes and isolate untrusted prose", async () => {
  const { build } = await import("esbuild");
  const { launchBrowser } = await import("../server/slides/browser.mjs");
  const bundle = await build({ stdin: { contents: 'export {collect} from "./resources";export {html} from "./html";',
    resolveDir: path.resolve("web/features/slides/export") }, bundle: true, format: "iife", globalName: "api",
    define: { "import.meta.url": "location.href" }, write: false });
  const browser = await launchBrowser({ timeout: 10000 });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    page.on("request", request => void request.respond({ contentType: "text/html", body: "" }));
    await page.goto("http://localhost/demo/edit/");
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const text = await page.evaluate(async () => {
      const content = api.collect({ slides: [{ index: 0, layout: "cover",
        html: '<p id="root" name="player">日本語 &amp; 中文</p><img src="/assets/x" onerror="bad()">'
          + '<a href="https://example.org/read">读</a><a href="/?token=secret">unsafe</a>'
          + '<form>private-index</form><script>bad()</script>' }] });
      const doc = document.implementation.createHTMLDocument();
      const main = doc.createElement("main");
      main.className = "slides-shell";
      main.dataset.slidesTheme = "light";
      const style = doc.createElement("style");
      style.textContent = "@font-face{src:url(data:font/woff2;base64,d09GMg==)}";
      doc.head.append(style);
      doc.body.append(main);
      Object.assign(content.images[0], { state: "ready", mime: "image/png", bytes: "AA==" });
      const { blob } = await api.html({ format: "html", slug: "test", displayTitle: "</title><script>bad()</script>" },
        { doc, content: { ...content, theme: "light" } }, new AbortController().signal);
      return new TextDecoder("utf-8", { fatal: true }).decode(await blob.arrayBuffer());
    });
    assert.match(text, /<head><meta http-equiv="Content-Security-Policy"/);
    assert.match(text, /<meta charset="utf-8"/);
    const scripts = [...text.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1);
    const digest = crypto.createHash("sha256").update(scripts[0][1]).digest("base64");
    assert(text.includes("script-src 'sha256-" + digest + "'"));
    for (const name of ["default-src","base-uri","connect-src","frame-src","object-src","form-action"])
      assert(text.includes(name + " 'none'"));
    assert.match(text, /日本語 &amp; 中文/);
    assert.match(text, /href="https:\/\/example.org\/read" rel="noopener noreferrer" target="_blank"/);
    assert.match(text, /src="data:image\/png;base64,/);
    assert.match(text, /url\(data:font\/woff2;base64,/);
    assert.doesNotMatch(text, /onerror|private-index|secret|id="root"|name="player"|\/assets\/x/);
  } finally { await browser.close(); }
});
