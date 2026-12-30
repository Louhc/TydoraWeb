/**
 * 自清理 CDP 探针：验证主题卡片仅预览、自定义主题草稿、前后台独立浅/深配对、跟随系统开关、
 * 白天/黑夜切换按钮显隐与功能，以及点击底部「保存」才持久化并同步公网前台。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import puppeteer from "puppeteer-core";

const PORT = 3100;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const EDGE_PATH =
  process.env.TYDORA_SLIDES_BROWSER ||
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-themes-"));
const tmpStatic = path.join(tmpRoot, "static");
const tmpAssets = path.join(tmpStatic, "assets");

const ADMIN_TOKEN = "probe-theme-admin-token";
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

async function openThemeSettings(page) {
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.title?.includes("设置") || b.getAttribute("aria-label")?.includes("设置"),
    );
    btn?.click();
  });
  await page.waitForSelector("button", { timeout: 5000 });
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "主题" || b.textContent?.includes("外观"),
    );
    btn?.click();
  });
  await page.waitForSelector('[data-settings-theme="paper-warm"]', { timeout: 5000 });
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

  // 1. 管理员登录并打开「设置 → 主题」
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
  assert.equal(loginStatus, 200, "管理员解锁应返回 200");
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector("header", { timeout: 10000 });

  const initialTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  assert.equal(initialTheme, "black-yellow", "初始后台主题应为 black-yellow");

  await openThemeSettings(page);
  const builtinCount = await page.$$eval("[data-settings-theme]", (els) => els.length);
  assert.equal(builtinCount, 8, "顶部应展示 8 套内置主题卡片");

  // 2. 点击顶部主题卡片「素笺 (paper-warm)」应仅预览，不更改已保存主题
  await page.click('[data-settings-theme="paper-warm"]');
  await page.waitForSelector('[data-theme-exit-preview="1"]', { timeout: 3000 });
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "paper-warm",
    "点击卡片应实时预览素笺主题",
  );
  // 点击「退出预览」应恢复原主题 black-yellow
  await page.click('[data-theme-exit-preview="1"]');
  await sleep(100);
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "black-yellow",
    "退出预览应恢复原已保存主题",
  );

  // 3. 新建自定义主题（仅加入草稿）+ 配置前后台浅/深配对（均关闭跟随系统）+ 点击底部「保存」
  await page.click('[data-theme-new="1"]');
  await page.waitForSelector('[data-theme-draft-label="1"]', { timeout: 5000 });
  await page.evaluate(() => {
    const input = document.querySelector('[data-theme-draft-label="1"]');
    input.value = "";
  });
  await page.type('[data-theme-draft-label="1"]', "暮色测试主题");
  await page.click('[data-theme-draft-apply="1"]');
  await sleep(150);

  // 读取新建的自定义主题 ID
  const customId = await page.evaluate(() => {
    const opts = [...document.querySelectorAll('[data-theme-dark="workbench"] option')];
    const found = opts.find((o) => o.value.startsWith("custom-"));
    return found ? found.value : "";
  });
  assert.ok(customId.startsWith("custom-"), `自定义主题应出现在下拉选项中，got=${customId}`);

  // 后台：浅色=paper-warm，深色=customId，跟随系统=false
  await page.select('[data-theme-light="workbench"]', "paper-warm");
  await page.select('[data-theme-dark="workbench"]', customId);
  // 前台：浅色=sage-light，深色=nord-dark
  await page.select('[data-theme-light="frontend"]', "sage-light");
  await page.select('[data-theme-dark="frontend"]', "nord-dark");

  // 验证切换至「通用」设置页再切回「主题」时未保存更改保持持久化
  await page.click('[data-settings-tab="general"]');
  await sleep(100);
  await page.click('[data-settings-tab="theme"]');
  await sleep(100);
  const persistedDraft = await page.evaluate(() => ({
    wbLight: document.querySelector('[data-theme-light="workbench"]')?.value,
    feDark: document.querySelector('[data-theme-dark="frontend"]')?.value,
  }));
  assert.equal(persistedDraft.wbLight, "paper-warm", "切换设置页后后台白天草稿应保留");
  assert.equal(persistedDraft.feDark, "nord-dark", "切换设置页后前台黑夜草稿应保留");

  // 验证未保存时按 Esc 关闭设置会弹出提示框，点击「保存并关闭」会保存并关闭
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-theme-unsaved-dialog="1"]', { timeout: 3000 });
  await page.click('[data-theme-unsaved-save="1"]');
  await sleep(800);

  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    customId,
    "保存并关闭后后台深色主题应生效为自定义主题",
  );

  // 4. 后台未开启跟随系统 → 顶部栏应显示白天/黑夜切换按钮，点击切换 paper-warm <-> customId
  await page.waitForSelector('[data-day-night-toggle="1"]', { timeout: 5000 });
  await page.click('[data-day-night-toggle="1"]');
  await sleep(150);
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "paper-warm",
    "点击后台白天/黑夜按钮应切换到浅色主题 paper-warm",
  );
  await page.click('[data-day-night-toggle="1"]');
  await sleep(150);
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    customId,
    "再次点击应切回深色自定义主题",
  );

  // 5. 前台未开启跟随系统 → 应显示 #theme-toggle，点击切换 nord-dark <-> sage-light
  await page.goto(`${BASE_URL}/?cb=${Date.now()}`, { waitUntil: "networkidle0" });
  await page.waitForSelector("#theme-toggle", { timeout: 10000 });
  const frontVisible = await page.evaluate(() => {
    const el = document.getElementById("theme-toggle");
    return Boolean(el && !el.hidden && getComputedStyle(el).display !== "none");
  });
  assert.equal(frontVisible, true, "前台关闭跟随系统时应显示白天/黑夜按钮");
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "nord-dark",
    "前台深色主题应为配置的 nord-dark",
  );
  await page.click("#theme-toggle");
  await sleep(150);
  assert.equal(
    await page.evaluate(() => document.documentElement.dataset.theme),
    "sage-light",
    "点击前台白天/黑夜按钮应切换到配置的浅色主题 sage-light",
  );

  console.log("PROBE_OK: preview-only cards + explicit save + workbench/frontend day-night toggle passed");
} finally {
  if (browser) await browser.close().catch(() => {});
  serverProc.kill("SIGTERM");
  await sleep(200);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
