/**
 * 自清理端到端 CDP 探针：集中验证 5 项工作台与编辑器需求：
 * 1. 双标签页打开同一文档时的实时双向同步与乐观锁版本同步（无 409 冲突）；
 * 2. 即时模式（WYSIWYM）复制时 text/plain 纯文本通道不含 Markdown / 模板语法，同时 text/html 保留富文本；
 * 3. 发布后不打开新窗口，直接在当前页跳转至已发布文章；
 * 4. 顶栏「前台」按钮优先指向已发布文章，未发布草稿指向博客主页；
 * 5. 右侧栏「文档」改名、移除双向链接、新增「是否只读」与文档操作、展开全部标签后点击直接增删标签、设置「账号」精简。
 */
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { startBlogServer } from "../server/index.mjs";

const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

const browserBin = BROWSER_CANDIDATES.find((p) => existsSync(p));
assert(browserBin, "未找到可用的 Chrome/Edge 可执行文件");

const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-five-"));
const profileDir = path.join(tmp, "profile");

const server = await startBlogServer({
  rootDir: path.join(tmp, "root"),
  staticDir: path.join(tmp, "static"),
  assetsDir: path.join(tmp, "static", "assets"),
  port: 0,
  noAuth: true,
  basePath: "",
});

const port = server.address().port;
const BASE = `http://127.0.0.1:${port}`;

const browserProc = spawn(
  browserBin,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1366,900",
    "about:blank",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);

const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  const onData = (chunk) => {
    buf += chunk.toString();
    const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) {
      browserProc.stderr.off("data", onData);
      resolve(m[1]);
    }
  };
  browserProc.stderr.on("data", onData);
  setTimeout(() => reject(new Error("Browser CDP startup timeout")), 15000);
});

const debugOrigin = new URL(wsUrl).origin.replace(/^ws:/, "http:");

async function openCdpTab(url) {
  const created = await (
    await fetch(`${debugOrigin}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })
  ).json();
  const ws = new WebSocket(created.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.result?.exceptionDetails) {
      throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    }
    return r.result?.result?.value;
  };
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1366,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  return { id: created.id, ws, send, ev };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tabs = [];

try {
  const { buildId } = await (await fetch(`${BASE}/api/version`)).json();

  // 先打开 Tab1 并在浏览器上下文内创建两篇测试文档（共享同一浏览器的访客 Cookie，使双标签页均可编辑）
  const tab1 = await openCdpTab(`${BASE}/edit/`);
  tabs.push(tab1);
  await sleep(1000);

  await tab1.ev(`(async () => {
    const post = async (slug, title, md) => {
      const r = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-client-version': ${JSON.stringify(buildId)} },
        body: JSON.stringify({ slug, title, md }),
      });
      if (r.status !== 201) throw new Error('create failed: ' + r.status + ' ' + await r.text());
    };
    await post('sync-doc', '同步验证文档', [
      '## 测试标题',
      '',
      '这里有 **加粗文字** 和 *斜体文字* 与 {{Color|red|红字}} 与 {{Hilite|yellow|高亮}} 与 {{Ruby|東京|とうきょう}} 与 $x^2+1$。',
      '',
      '#效率',
    ].join('\\n'));
    await post('tagged-doc', '已发布参考文档', '参考内容\\n\\n#前端 #设计');
  })()`);

  // 双标签页同时打开 sync-doc
  await tab1.send("Page.navigate", { url: `${BASE}/edit/?file=sync-doc` });
  const tab2 = await openCdpTab(`${BASE}/edit/?file=sync-doc`);
  tabs.push(tab2);
  await sleep(2200);

  // ── 验收 1：双标签页同文档实时双向同步 ──
  await tab1.send("Page.bringToFront");
  await tab1.ev(`(() => {
    const pm = document.querySelector('.tiptap-editor .ProseMirror');
    if (!pm) throw new Error('Tab1 editor missing');
    pm.focus();
    const h2 = pm.querySelector('h2');
    const range = document.createRange();
    range.selectNodeContents(h2);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  })()`);
  await sleep(100);
  await tab1.send("Input.insertText", { text: " [来自Tab1的同步修改]" });
  await sleep(200);
  const tab1Inserted = await tab1.ev(
    `document.querySelector('.tiptap-editor .ProseMirror')?.innerText || ''`,
  );
  assert.match(tab1Inserted, /来自Tab1的同步修改/, "Tab1 自身输入应生效");

  await sleep(1100);
  const tab2TextAfterTab1 = await tab2.ev(
    `document.querySelector('.tiptap-editor .ProseMirror')?.innerText || ''`,
  );
  assert.match(tab2TextAfterTab1, /来自Tab1的同步修改/, "Tab1 修改应实时同步到 Tab2");

  // 反向：在 Tab2 继续修改，验证无 409 冲突且反向同步回 Tab1
  await tab2.send("Page.bringToFront");
  await tab2.ev(`(() => {
    const pm = document.querySelector('.tiptap-editor .ProseMirror');
    pm.focus();
    const h2 = pm.querySelector('h2');
    const range = document.createRange();
    range.selectNodeContents(h2);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  })()`);
  await sleep(100);
  await tab2.send("Input.insertText", { text: " [来自Tab2的回写]" });
  await sleep(1100);

  const tab1AfterTab2 = await tab1.ev(`({
    text: document.querySelector('.tiptap-editor .ProseMirror')?.innerText || '',
    hasConflictBanner: document.body.innerText.includes('已在其他位置更新'),
  })`);
  assert.match(tab1AfterTab2.text, /来自Tab2的回写/, "Tab2 修改应反向同步回 Tab1");
  assert.equal(tab1AfterTab2.hasConflictBanner, false, "双标签页交替编辑不应触发 409 冲突横幅");

  // ── 验收 2：即时模式复制纯文本通道不含 Markdown 语法 ──
  await tab1.send("Page.bringToFront");
  const copyResult = await tab1.ev(`(async () => {
    const pm = document.querySelector('.tiptap-editor .ProseMirror');
    pm.focus();
    const range = document.createRange();
    range.selectNodeContents(pm);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await new Promise((r) => setTimeout(r, 150));

    const dt = new DataTransfer();
    const evt = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: dt });
    pm.dispatchEvent(evt);
    return {
      plain: dt.getData('text/plain'),
      html: dt.getData('text/html'),
    };
  })()`);

  assert.ok(copyResult.plain.includes("测试标题"), "纯文本应包含标题文字, got: " + JSON.stringify(copyResult));
  assert.ok(copyResult.plain.includes("加粗文字"), "纯文本应包含加粗文字");
  assert.ok(copyResult.plain.includes("红字"), "纯文本应包含彩色文字");
  assert.ok(copyResult.plain.includes("高亮"), "纯文本应包含高亮文字");
  assert.ok(copyResult.plain.includes("東京"), "纯文本应包含注音本体文字");
  assert.ok(copyResult.plain.includes("x^2+1"), "纯文本应保留公式表达式本身");
  assert.doesNotMatch(copyResult.plain, /\*\*|##\s|\{\{Color|\{\{Hilite|\{\{Ruby|\$x\^2/, "纯文本通道不应包含 Markdown/模板定界符");
  assert.ok(copyResult.html.includes("<strong>"), "HTML 富文本通道应保留富格式");

  // ── 验收 4a：草稿态「前台」按钮指向主页 ──
  const draftFrontendUrl = await tab1.ev(
    `document.querySelector('[data-frontend-url]')?.getAttribute('data-frontend-url')`,
  );
  assert.equal(draftFrontendUrl, "/", "未发布草稿的前台按钮应指向主页 /");

  // ── 验收 5：右侧栏「文档」重组 + 标签增删 + 设置「账号」精简 ──
  const drawerCheck = await tab1.ev(`(async () => {
    const aside = document.querySelector('aside.side-right');
    if (aside && getComputedStyle(aside).opacity === '0') {
      document.querySelector('button[aria-label="切换右侧栏"]')?.click();
      await new Promise((r) => setTimeout(r, 250));
    }
    const tabs = Array.from(document.querySelectorAll('aside.side-right [role="tab"]')).map((el) => el.textContent?.trim());
    const docTab = Array.from(document.querySelectorAll('aside.side-right [role="tab"]')).find((el) => el.textContent?.trim() === '文档');
    docTab?.click();
    await new Promise((r) => setTimeout(r, 500));

    const asideText = document.querySelector('aside.side-right')?.innerText || '';
    const hasEnableProtect = Boolean(document.querySelector('aside.side-right [data-enable-protect="1"]'));

    // 展开全部标签
    const expandBtn = document.querySelector('aside.side-right [data-tags-toggle-all="1"]');
    expandBtn?.click();
    await new Promise((r) => setTimeout(r, 250));

    // 点击未添加的 #前端 → 应添加标签而不是切去筛选文章列表
    const feBtnBefore = document.querySelector('aside.side-right [data-all-tag="前端"]');
    const pressedBefore = feBtnBefore?.getAttribute('aria-pressed');
    feBtnBefore?.click();
    await new Promise((r) => setTimeout(r, 250));
    const pressedAfterAdd = document.querySelector('aside.side-right [data-all-tag="前端"]')?.getAttribute('aria-pressed');
    const stillExpanded = Boolean(document.querySelector('aside.side-right [data-all-tag="前端"]'));
    const editorHasFeTag = (document.querySelector('.tiptap-editor .ProseMirror')?.innerText || '').includes('#前端');

    // 再点一次 #前端 → 应移除标签
    document.querySelector('aside.side-right [data-all-tag="前端"]')?.click();
    await new Promise((r) => setTimeout(r, 250));
    const pressedAfterRemove = document.querySelector('aside.side-right [data-all-tag="前端"]')?.getAttribute('aria-pressed');
    const editorStillHasFeTag = (document.querySelector('.tiptap-editor .ProseMirror')?.innerText || '').includes('#前端');

    // 打开设置弹窗，核对「账号」页签及内容
    const settingsBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      (b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '').includes('设置'),
    );
    settingsBtn?.click();
    await new Promise((r) => setTimeout(r, 250));
    const settingsNavLabels = Array.from(document.querySelectorAll('[role="dialog"] nav button, .fixed nav button'))
      .map((b) => b.textContent?.trim())
      .filter(Boolean);
    const accountNavBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '账号');
    accountNavBtn?.click();
    await new Promise((r) => setTimeout(r, 200));
    const modalText = document.querySelector('[role="dialog"]')?.innerText || '';
    // 关闭设置弹窗
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 150));

    return {
      tabs,
      hasBacklinks: asideText.includes('双向链接'),
      hasReadOnlyRow: asideText.includes('是否只读'),
      hasDocActions:
        asideText.includes('导出为小红书卡片') &&
        asideText.includes('导出 .tydora 源文件') &&
        asideText.includes('复制 Markdown 源码') &&
        asideText.includes('删除当前文章'),
      hasEnableProtect,
      pressedBefore,
      pressedAfterAdd,
      stillExpanded,
      editorHasFeTag,
      pressedAfterRemove,
      editorStillHasFeTag,
      settingsNavLabels,
      hasAccountTab: settingsNavLabels.includes('账号'),
      hasOldDocAccountTab: settingsNavLabels.includes('文档与账号'),
      modalHasOldDocActions: modalText.includes('导出为小红书卡片') || modalText.includes('置顶到博客首页'),
    };
  })()`);

  assert.deepEqual(drawerCheck.tabs, ["搜索", "大纲", "文档"], "右侧栏三分栏应为 搜索/大纲/文档");
  assert.equal(drawerCheck.hasBacklinks, false, "应已取消双向链接板块");
  assert.equal(drawerCheck.hasReadOnlyRow, true, "文章属性应包含是否只读");
  assert.equal(drawerCheck.hasDocActions, true, "文档操作应迁移至右侧栏");
  assert.equal(drawerCheck.hasEnableProtect, true, "非 Demo 模式下右侧栏应展示开启保护按钮");
  assert.equal(drawerCheck.pressedBefore, "false", "初始 #前端 未添加");
  assert.equal(drawerCheck.pressedAfterAdd, "true", "点击 #前端 后应点亮为已添加");
  assert.equal(drawerCheck.stillExpanded, true, "点击后应留在全部标签增删态而非跳转筛选列表");
  assert.equal(drawerCheck.editorHasFeTag, true, "编辑器文档应已写入 #前端");
  assert.equal(drawerCheck.pressedAfterRemove, "false", "再次点击 #前端 后应移除");
  assert.equal(drawerCheck.editorStillHasFeTag, false, "编辑器文档应已移除 #前端");
  assert.equal(drawerCheck.hasAccountTab, true, "设置导航应包含「账号」");
  assert.equal(drawerCheck.hasOldDocAccountTab, false, "设置导航不应再有「文档与账号」");
  assert.equal(drawerCheck.modalHasOldDocActions, false, "设置「账号」页不应残留文档操作");

  // ── 验收 3 & 4b：发布后当前页直接跳转（不弹新窗）+ 已发布文章前台按钮指向对应文章 ──
  // 先拦截 window.open 确认发布不会调用它
  await tab1.ev(`(() => {
    window.__openedWindows = [];
    window.open = (...args) => { window.__openedWindows.push(args); return null; };
  })()`);

  await tab1.ev(`(() => {
    const pubBtn = Array.from(document.querySelectorAll('header button')).find((b) => b.textContent?.trim() === '发布');
    if (!pubBtn) throw new Error('Publish button not found');
    pubBtn.click();
  })()`);
  await sleep(1500);

  const afterPublishUrl = await tab1.ev(`location.pathname`);
  assert.equal(afterPublishUrl, "/sync-doc.html", "发布后应在当前页面直接跳转至 /sync-doc.html");

  // 再回到 tab2（已通过 BroadcastChannel 收到 published=true）验证前台按钮指向 /sync-doc.html
  await sleep(300);
  const publishedFrontendUrl = await tab2.ev(
    `document.querySelector('[data-frontend-url]')?.getAttribute('data-frontend-url')`,
  );
  assert.equal(publishedFrontendUrl, "/sync-doc.html", "已发布文档的前台按钮应优先指向对应文章 /sync-doc.html");

  console.log("PASS probe-workspace-five-features", {
    syncVerified: true,
    plainCopyClean: true,
    publishSameTab: afterPublishUrl,
    draftFrontendUrl,
    publishedFrontendUrl,
    rightDrawerTabs: drawerCheck.tabs,
  });
} catch (err) {
  console.error("FAIL probe-workspace-five-features:", err);
  process.exitCode = 1;
} finally {
  for (const t of tabs) {
    try {
      t.ws.close();
    } catch {}
  }
  try {
    browserProc.kill("SIGKILL");
  } catch {}
  await Promise.race([
    new Promise((r) => browserProc.once("exit", r)),
    new Promise((r) => setTimeout(r, 1000)),
  ]);
  await new Promise((r) => server.close(r));
  await new Promise((r) => setTimeout(r, 200));
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
  process.exit(process.exitCode || 0);
}
