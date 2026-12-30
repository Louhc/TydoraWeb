/**
 * 自清理 CDP 探针：验证「设置 → 站点」在线修改博客名、一言模式与 ICP 备案号，
 * 保存后自动重建前台静态博客并在首页与 site.webmanifest 中生效。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3102;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const EDGE_PATH =
  process.env.TYDORA_SLIDES_BROWSER ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-site-"));
const tmpStatic = path.join(tmpRoot, "static");
const tmpAssets = path.join(tmpStatic, "assets");
const ADMIN_TOKEN = "probe-site-admin-token";
const ADMIN_TOKEN_SHA256 = createHash("sha256").update(ADMIN_TOKEN).digest("hex");

const serverProc = spawn(process.execPath, ["server/blog-server.mjs"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    BLOG_ROOT: tmpRoot,
    BLOG_STATIC: tmpStatic,
    BLOG_ASSETS: tmpAssets,
    BLOG_PORT: String(PORT),
    BLOG_HOST: "127.0.0.1",
    BLOG_NO_AUTH: "1",
    BLOG_ADMIN_TOKEN_SHA256: ADMIN_TOKEN_SHA256,
  },
  stdio: "ignore",
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE_URL}/api/version`);
      if (res.ok) return;
    } catch {
      // wait
    }
    await sleep(150);
  }
  throw new Error("local blog-server failed to start");
}

let browser = null;

try {
  await waitForServer();
  browser = await puppeteer.launch({
    executablePath: EDGE_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const page = await browser.newPage();

  // 1. 管理员登录并进入「设置 → 站点」
  await page.goto(`${BASE_URL}/edit/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });
  const loginStatus = await page.evaluate(async (token) => {
    const r = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    return r.status;
  }, ADMIN_TOKEN);
  assert.equal(loginStatus, 200);
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("设置") || b.getAttribute("aria-label")?.includes("设置"),
    );
    btn?.click();
  });
  await page.waitForSelector('[data-settings-tab="site"]', { timeout: 5000 });
  await page.click('[data-settings-tab="site"]');
  await page.waitForSelector('[data-site-title="1"]', { timeout: 5000 });

  // 2. 填写自定义博客名称、开启一言、填写备案号并保存
  await page.focus('[data-site-title="1"]');
  await page.keyboard.down("Control");
  await page.keyboard.press("a");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await page.type('[data-site-title="1"]', "My Digital Garden");
  await page.select('[data-site-hero-mode="1"]', "hitokoto");
  await page.type('[data-site-icp-text="1"]', "京ICP备00000001号");
  await page.type('[data-site-about-md="1"]', "欢迎来到 **自定义关于页**。");
  await page.click('[data-site-save="1"]');
  await sleep(800);

  // 2b. 切换到「编辑器」页调整共享排版样式（分隔线=极简细实线、间距=宽松）并保存
  await page.click('[data-settings-tab="editor"]');
  await page.waitForSelector('[data-typo-hr-style="1"]', { timeout: 5000 });
  await page.select('[data-typo-hr-style="1"]', "solid");
  await page.select('[data-typo-hr-spacing="1"]', "relaxed");
  await page.click('[data-typo-save="1"]');
  await sleep(800);

  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.hrStyle),
    "solid",
    "后台应立即应用 solid 分隔线样式",
  );

  // 3. 访问前台首页与 site.webmanifest 验证站点配置与共享排版变量同步生效
  await page.goto(`${BASE_URL}/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  const front = await page.evaluate(() => ({
    title: document.title,
    brand: document.querySelector(".site-brand")?.textContent?.trim(),
    hasHitokoto: Boolean(document.getElementById("hero-hitokoto")),
    beian: document.querySelector(".site-footer-beian")?.textContent?.trim(),
    hrStyle: document.documentElement.dataset.hrStyle,
    hrGapTop: getComputedStyle(document.documentElement).getPropertyValue("--hr-gap-top").trim(),
  }));
  assert.equal(front.title, "My Digital Garden");
  assert.equal(front.brand, "My Digital Garden");
  assert.equal(front.hasHitokoto, true);
  assert.equal(front.beian, "京ICP备00000001号");
  assert.equal(front.hrStyle, "solid");
  assert.equal(front.hrGapTop, "32px");

  // 3b. 验证前台搜索框弹出与收起动画（is-open 切换与延时 hidden）
  await page.click("[data-open-search]");
  await sleep(60);
  const searchOpen = await page.evaluate(() => {
    const el = document.getElementById("search-overlay");
    return Boolean(el && !el.hidden && el.classList.contains("is-open"));
  });
  assert.equal(searchOpen, true, "点击搜索框后弹窗应带 is-open 动画展开");
  await page.keyboard.press("Escape");
  await sleep(40);
  const searchClosing = await page.evaluate(() => {
    const el = document.getElementById("search-overlay");
    return Boolean(el && !el.hidden && !el.classList.contains("is-open"));
  });
  assert.equal(searchClosing, true, "按 Esc 收起时应先移除 is-open 播放退场动画");
  await sleep(350);
  const searchClosed = await page.evaluate(() => Boolean(document.getElementById("search-overlay")?.hidden));
  assert.equal(searchClosed, true, "退场动画结束后弹窗应隐藏");

  const mfRes = await fetch(`${BASE_URL}/static/site.webmanifest`);
  assert.equal(mfRes.status, 200);
  const mf = await mfRes.json();
  assert.equal(mf.name, "My Digital Garden");

  // 4. 验证公网 /about.html 渲染自定义 Markdown 内容
  await page.goto(`${BASE_URL}/about.html?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  const aboutStrong = await page.evaluate(() => document.querySelector(".about-card strong")?.textContent?.trim());
  assert.equal(aboutStrong, "自定义关于页");

  console.log("PROBE_OK: site-config settings + SSG rebuild + hitokoto/beian/about/manifest sync passed");
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill("SIGTERM");
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
