import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_PATHS = [
  process.env.TYDORA_SLIDES_BROWSER,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-new-props-probe-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "profile");

function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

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

  // 预置一篇带标签的文章，验证新建页已有标签快选
  const seedRes = await fetch(`${base}/api/notes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      slug: "seed-note",
      title: "种子文档",
      md: "---\ntitle: 种子文档\ntags: [已有标签]\n---\n\n内容\n",
    }),
  });
  assert.equal(seedRes.status, 201);

  const browserPath = BROWSER_PATHS.find((p) => fs.existsSync(p));
  assert(browserPath, "未找到 Chrome/Edge");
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
  await send("Page.navigate", { url: `${base}/edit/?file=seed-note` });

  // 等待工作台加载完成并打开新建页
  for (let i = 0; i < 60; i++) {
    if (await ev(`!!document.querySelector('button[title="新建文章"]')`)) break;
    await sleep(100);
  }
  await ev(`document.querySelector('button[title="新建文章"]')?.click()`);
  for (let i = 0; i < 40; i++) {
    if (await ev(`!!document.querySelector('#tydora-new-title')`)) break;
    await sleep(100);
  }
  assert(await ev(`!!document.querySelector('[data-new-doc-properties="1"]')`), "新建页未渲染文档属性区");

  const today = localToday();
  // 1. 验证默认日期为今天，按钮文字为「清空日期」
  assert.equal(await ev(`document.querySelector('[data-new-date-input="1"]')?.value`), today);
  assert.equal(await ev(`document.querySelector('[data-new-date-toggle="1"]')?.textContent?.trim()`), "清空日期");

  // 2. 点击「清空日期」 -> 日期清空，按钮变为「设为今天」
  await ev(`document.querySelector('[data-new-date-toggle="1"]')?.click()`);
  await sleep(100);
  assert.equal(await ev(`document.querySelector('[data-new-date-input="1"]')?.value`), "");
  assert.equal(await ev(`document.querySelector('[data-new-date-toggle="1"]')?.textContent?.trim()`), "设为今天");

  // 3. 修改为非今天日期 -> 按钮仍为「设为今天」
  await ev(`(() => {
    const el = document.querySelector('[data-new-date-input="1"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '2025-05-01');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(100);
  assert.equal(await ev(`document.querySelector('[data-new-date-input="1"]')?.value`), "2025-05-01");
  assert.equal(await ev(`document.querySelector('[data-new-date-toggle="1"]')?.textContent?.trim()`), "设为今天");

  // 4. 点击「设为今天」 -> 回到今天，按钮变回「清空日期」
  await ev(`document.querySelector('[data-new-date-toggle="1"]')?.click()`);
  await sleep(100);
  assert.equal(await ev(`document.querySelector('[data-new-date-input="1"]')?.value`), today);
  assert.equal(await ev(`document.querySelector('[data-new-date-toggle="1"]')?.textContent?.trim()`), "清空日期");

  // 5. 填写标题
  await ev(`(() => {
    const el = document.querySelector('#tydora-new-title');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '属性测试文档');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(100);

  // 6. 添加新标签（按 Enter 不应触发表单提交）+ 点击已有标签候选
  await ev(`(() => {
    const el = document.querySelector('[data-chip-input="new-doc-tags"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '新标签');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await sleep(150);
  assert(await ev(`!!document.querySelector('#tydora-new-title')`), "标签输入框按 Enter 误触发了表单提交");

  // 点击已有标签快选（若已索引）
  const hasSuggestion = await ev(`!!document.querySelector('[data-chip-suggestions="new-doc-tags"] button')`);
  if (hasSuggestion) {
    await ev(`document.querySelector('[data-chip-suggestions="new-doc-tags"] button')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`);
    await sleep(100);
  }

  // 7. 展开「更多属性」，添加自定义属性 author: Alice（按 Enter 不误提交）
  await ev(`document.querySelector('[data-more-props-toggle="1"]')?.click()`);
  await sleep(100);
  await ev(`(() => {
    const k = document.querySelector('[data-new-custom-key="1"]');
    const v = document.querySelector('[data-new-custom-value="1"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(k, 'author');
    k.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(v, 'Alice');
    v.dispatchEvent(new Event('input', { bubbles: true }));
    v.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
  await sleep(100);
  assert(await ev(`!!document.querySelector('[data-new-custom-field="author"]')`), "自定义属性未添加到列表");

  // 8. 点击创建按钮
  await ev(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('创建并开始写作'))?.click()`);
  for (let i = 0; i < 60; i++) {
    if (await ev(`!document.querySelector('#tydora-new-title')`)) break;
    await sleep(100);
  }
  assert(await ev(`!document.querySelector('#tydora-new-title')`), "新建文档后未退出新建视图");

  // 校验落盘内容
  const createdDoc = await (await fetch(`${base}/api/notes/${encodeURIComponent("属性测试文档")}`)).json();
  assert.match(createdDoc.md, new RegExp(`date: ${today}`), createdDoc.md);
  assert.match(createdDoc.md, /tags: \[新标签/, createdDoc.md);
  assert.match(createdDoc.md, /author: Alice/, createdDoc.md);

  // 9. 再测试 Slides 新建（切换 dark 主题 + 清空日期 + 标签）
  await ev(`document.querySelector('button[title="新建文章"]')?.click()`);
  for (let i = 0; i < 40; i++) {
    if (await ev(`!!document.querySelector('#tydora-new-title')`)) break;
    await sleep(100);
  }
  await ev(`(() => {
    const el = document.querySelector('#tydora-new-title');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '深色演示');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-doc-type="slides"]')?.click();
  })()`);
  await sleep(150);
  await ev(`(() => {
    const sel = document.querySelector('[data-new-slide-theme="1"]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'dark');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-new-date-toggle="1"]')?.click();
  })()`);
  await sleep(100);
  await ev(`Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('创建并开始写作'))?.click()`);
  for (let i = 0; i < 60; i++) {
    if (await ev(`!document.querySelector('#tydora-new-title')`)) break;
    await sleep(100);
  }
  const slideDoc = await (await fetch(`${base}/api/notes/${encodeURIComponent("深色演示")}`)).json();
  assert.match(slideDoc.md, /type: slides/, slideDoc.md);
  assert.match(slideDoc.md, /theme: dark/, slideDoc.md);
  assert.ok(!/^date:/m.test(slideDoc.md), `清空日期后不应写入 date 字段:\n${slideDoc.md}`);

  console.log("PROBE_OK", {
    today,
    hasSuggestion,
    normalCreated: true,
    slidesCreated: true,
  });
} finally {
  try { ws?.close(); } catch {}
  try { browser?.kill(); } catch {}
  try { await new Promise((r) => (server ? server.close(r) : r())); } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}
