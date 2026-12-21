import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_PATHS = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
assert(browserPath, "未找到 Edge/Chrome");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-enc-probe-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "profile");

let server, browser, ws;
try {
  server = await startBlogServer({
    rootDir,
    staticDir,
    port: 0,
    noAuth: true,
    siteOrigin: "http://127.0.0.1",
    buildId: "dev",
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const secretText = "这是受密码保护的机密正文内容_XYZ";
  const pass = "Pass2026!";

  const createRes = await fetch(`${base}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug: "enc-demo",
      title: "加密演示",
      md: `---\ntitle: 加密演示\ntags: []\n---\n\n${secretText}\n`,
    }),
  });
  assert.equal(createRes.status, 201);
  const pubRes = await fetch(`${base}/api/publish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: "enc-demo" }),
  });
  assert.equal(pubRes.status, 200);

  browser = spawn(browserPath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1440,900",
    "about:blank",
  ], { stdio: "ignore" });

  let cdpPort;
  for (let i = 0; i < 80; i++) {
    const p = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(p)) {
      cdpPort = Number(fs.readFileSync(p, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, "CDP 未启动");
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  await new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => {
    const i = ++id;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

  await send("Runtime.enable");
  await send("Page.enable");

  // 1. Open workbench, enable encryption via pill switch + floating password modal
  await send("Page.navigate", { url: `${base}/edit/?file=enc-demo` });
  for (let i = 0; i < 60; i++) {
    if (await ev(`!!document.querySelector('.tiptap')`)) break;
    await sleep(100);
  }
  await ev(`(() => {
    const rightBtn = document.querySelector('button[aria-label="切换右侧栏"]');
    if (rightBtn && rightBtn.getAttribute('aria-expanded') !== 'true') rightBtn.click();
  })()`);
  await sleep(150);
  await ev(`document.querySelector('#right-tab-meta')?.click()`);
  await sleep(150);

  await ev(`document.querySelector('[data-toggle-encrypt="1"]')?.click()`);
  await sleep(150);
  assert.equal(await ev(`!!document.querySelector('[data-encrypt-modal="1"]')`), true, "未弹出密码设置浮窗");
  assert.equal(await ev(`document.querySelector('[data-encrypt-public-title="1"]')?.value`), "加密演示", "显示标题默认值应为原标题");

  await ev(`(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const pt = document.querySelector('[data-encrypt-public-title="1"]');
    const p1 = document.querySelector('[data-encrypt-password="1"]');
    setter.call(pt, '隐藏后的展示标题');
    pt.dispatchEvent(new Event('input', { bubbles: true }));
    setter.call(p1, ${JSON.stringify(pass)});
    p1.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(100);
  await ev(`document.querySelector('[data-encrypt-submit="1"]').click()`);
  for (let i = 0; i < 40; i++) {
    if (await ev(`document.querySelector('[data-toggle-encrypt="1"]')?.getAttribute('aria-checked') === 'true'`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`document.querySelector('[data-toggle-encrypt="1"]')?.getAttribute('aria-checked')`), "true");
  assert.equal(await ev(`document.querySelector('[data-toggle-encrypt="1"]')?.disabled`), true, "非管理员开启加密后开关应禁止关闭");
  assert.equal(await ev(`!!document.querySelector('aside [data-note-encrypted-badge="1"]')`), true, "文件树未显示密码锁标识");
  console.log("[PASS] 后台文章属性胶囊开关单次密码加密、文件树密码锁标识与权限锁定均正常");

  // 2. Clear localStorage to simulate a fresh visitor -> verify password lock gate appears
  await ev(`localStorage.clear()`);
  await send("Page.navigate", { url: `${base}/edit/?file=enc-demo` });
  for (let i = 0; i < 60; i++) {
    if (await ev(`!!document.querySelector('[data-note-lock-gate="1"]')`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`!!document.querySelector('[data-note-lock-gate="1"]')`), true, "清除本地凭证后未出现密码锁定界面");
  assert.equal(await ev(`document.body.textContent.includes(${JSON.stringify(secretText)})`), false, "未解锁前泄露了正文");

  // Enter right password to unlock in workbench
  await ev(`(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const inp = document.querySelector('[data-note-unlock-input="1"]');
    setter.call(inp, ${JSON.stringify(pass)});
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(80);
  await ev(`document.querySelector('[data-note-unlock-submit="1"]').click()`);
  for (let i = 0; i < 40; i++) {
    if (await ev(`document.querySelector('.tiptap')?.textContent?.includes(${JSON.stringify(secretText)})`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`document.querySelector('.tiptap')?.textContent?.includes(${JSON.stringify(secretText)})`), true);

  // Reload workbench WITHOUT clearing localStorage -> should stay unlocked for 30 days & never store plaintext password
  const wbStorage = await ev(`JSON.stringify(localStorage)`);
  assert.doesNotMatch(wbStorage, new RegExp(pass), "localStorage 不得保存明文密码");
  await send("Page.navigate", { url: `${base}/edit/?file=enc-demo` });
  for (let i = 0; i < 60; i++) {
    if (await ev(`document.querySelector('.tiptap')?.textContent?.includes(${JSON.stringify(secretText)})`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`document.querySelector('.tiptap')?.textContent?.includes(${JSON.stringify(secretText)})`), true, "后台解锁后刷新 30 天内应免密进入");
  console.log("[PASS] 后台密码解锁后 30 天内刷新免密（且不保存明文密码）");

  // 3. Open published static page -> verify WebCrypto client-side decryption & 30-day persistence
  await send("Page.navigate", { url: `${base}/enc-demo.html` });
  for (let i = 0; i < 60; i++) {
    if (await ev(`!!document.querySelector('[data-encrypted-gate="1"]')`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`document.body.textContent.includes(${JSON.stringify(secretText)})`), false, "前台未解锁前泄露正文");
  assert.equal(await ev(`document.querySelector('.article-title')?.textContent`), "隐藏后的展示标题", "前台未解锁前应显示隐藏标题");
  assert.equal(await ev(`document.body.textContent.includes('加密演示')`), false, "前台未解锁前泄露了真实标题");

  // Wrong password first
  await ev(`(() => {
    document.querySelector('[data-encrypted-input="1"]').value = 'wrong-pass';
    document.querySelector('[data-encrypted-submit="1"]').click();
  })()`);
  for (let i = 0; i < 40; i++) {
    if (await ev(`document.querySelector('[data-encrypted-error="1"]')?.textContent?.includes('密码错误')`)) break;
    await sleep(100);
  }
  assert.match(await ev(`document.querySelector('[data-encrypted-error="1"]')?.textContent || ''`), /密码错误/);

  // Correct password -> WebCrypto decrypts and displays plaintext
  await ev(`(() => {
    document.querySelector('[data-encrypted-input="1"]').value = ${JSON.stringify(pass)};
    document.querySelector('[data-encrypted-submit="1"]').click();
  })()`);
  for (let i = 0; i < 40; i++) {
    if (await ev(`document.querySelector('[data-encrypted-target="1"]')?.textContent?.includes(${JSON.stringify(secretText)})`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`document.querySelector('[data-encrypted-target="1"]')?.textContent?.includes(${JSON.stringify(secretText)})`), true);
  assert.equal(await ev(`document.querySelector('.article-title')?.textContent`), "加密演示", "前台解密后应还原真实标题");

  // Reload static page -> should auto-decrypt without prompting for password & never store plaintext password
  const blogStorage = await ev(`JSON.stringify(localStorage)`);
  assert.doesNotMatch(blogStorage, new RegExp(pass), "前台 localStorage 不得保存明文密码");
  await send("Page.navigate", { url: `${base}/enc-demo.html` });
  for (let i = 0; i < 60; i++) {
    if (await ev(`document.querySelector('[data-encrypted-target="1"]')?.textContent?.includes(${JSON.stringify(secretText)})`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`document.querySelector('[data-encrypted-target="1"]')?.textContent?.includes(${JSON.stringify(secretText)})`), true, "前台解锁后刷新 30 天内应自动解密");
  assert.equal(await ev(`document.querySelector('[data-encrypted-relock="1"]')?.hidden`), false, "解锁后应显示销毁令牌按钮");

  // Click destroy-token button -> redirects to home page and re-opening requires password again
  await ev(`document.querySelector('[data-encrypted-relock="1"]').click()`);
  for (let i = 0; i < 40; i++) {
    if (await ev(`location.pathname === '/' || location.pathname === '/index.html'`)) break;
    await sleep(100);
  }
  assert.ok(await ev(`location.pathname === '/' || location.pathname === '/index.html'`), "点击销毁令牌后应回到主页");

  await send("Page.navigate", { url: `${base}/enc-demo.html` });
  for (let i = 0; i < 60; i++) {
    if (await ev(`!!document.querySelector('[data-encrypted-gate="1"]')`)) break;
    await sleep(100);
  }
  assert.equal(await ev(`!!document.querySelector('[data-encrypted-gate="1"]')`), true, "销毁令牌后再次打开应重新要求输入密码");
  assert.equal(await ev(`document.querySelector('[data-encrypted-relock="1"]')?.hidden`), true, "未解锁前不应显示销毁令牌按钮");
  console.log("[PASS] 前台静态页 WebCrypto 解密、30 天免密缓存及销毁令牌重锁回主页全部通过");
} finally {
  if (ws) try { ws.close(); } catch {}
  if (browser) { browser.kill(); await sleep(300); }
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
}
