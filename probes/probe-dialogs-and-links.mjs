/**
 * 自清理端到端 CDP 探针：验证表格/Ruby/超链接弹窗插入与点击编辑，以及超链接右键直跳网页：
 * 1. 点击工具栏「插入表格」弹出 TableDialog，自定义 4×2 尺寸并确认 → 插入 4 行 2 列表格；
 * 2. 选中正文文字后点击「Ruby」弹出 RubyDialog，自动带入下方本体文本 → 填读音并确认 → 生成 Ruby 节点；
 * 3. 左键点击已有 Ruby 节点弹出 RubyDialog（不展开字面量），修改上下文本并保存 → 更新生效，且保留外层高亮；
 * 4. 选中正文文字后点击「超链接」（不再弹出 window.prompt），自动带入显示文本 → 填 URL 并确认 → 生成超链接；
 * 5. 左键点击已有超链接弹出 LinkDialog（不展开字面量），修改显示文本与 URL 并保存 → 更新生效；
 * 6. 右键点击超链接直接调用 window.open 跳转网页，且不弹出编辑器右键菜单。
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

const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-dialogs-"));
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
  return { ws, send, ev };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tab = null;

try {
  const { buildId } = await (await fetch(`${BASE}/api/version`)).json();
  tab = await openCdpTab(`${BASE}/edit/`);
  await sleep(1000);

  await tab.ev(`(async () => {
    const r = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-version': ${JSON.stringify(buildId)} },
      body: JSON.stringify({
        slug: 'dialogs-doc',
        title: '对话框测试文档',
        md: [
          '测试选区注音：漢字目标 与 链接目标。',
          '',
          '已有注音：{{Hilite|yellow|{{Ruby|東京|とうきょう}}}}',
          '',
          '表格位置：',
        ].join('\\n'),
      }),
    });
    if (r.status !== 201) throw new Error('create failed: ' + r.status);
  })()`);

  await tab.send("Page.navigate", { url: `${BASE}/edit/?file=dialogs-doc` });
  await sleep(1800);

  // 监测是否误调用 window.prompt，并记录 window.open 调用
  await tab.ev(`(() => {
    window.__promptCalled = 0;
    window.prompt = () => { window.__promptCalled++; return null; };
    window.__openedLinks = [];
    window.open = (url, target, features) => {
      window.__openedLinks.push({ url, target, features });
      return null;
    };
  })()`);

  // Helper: React controlled input setter
  const result = await tab.ev(`(async () => {
    const setInputValue = (el, val) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const selectText = async (needle) => {
      const pm = document.querySelector('.tiptap-editor .ProseMirror');
      const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const idx = n.textContent.indexOf(needle);
        if (idx !== -1) {
          pm.focus();
          const range = document.createRange();
          range.setStart(n, idx);
          range.setEnd(n, idx + needle.length);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
          await new Promise((r) => setTimeout(r, 120));
          return;
        }
      }
      throw new Error('needle not found: ' + needle);
    };

    const clickToolbarBtn = (labelIncludes) => {
      const btn = Array.from(document.querySelectorAll('.format-toolbar button[aria-label]'))
        .find((b) => (b.getAttribute('aria-label') || '').includes(labelIncludes));
      if (!btn) throw new Error('toolbar button not found: ' + labelIncludes);
      btn.click();
    };

    // 1. 选中「漢字目标」→ 点击 Ruby → 验证下方本体自动带入 → 填入读音并插入
    await selectText('漢字目标');
    clickToolbarBtn('注音');
    await new Promise((r) => setTimeout(r, 150));
    const rubyBasePrefill = document.querySelector('[data-ruby-base="1"]')?.value;
    setInputValue(document.querySelector('[data-ruby-rt="1"]'), 'かんじもくひょう');
    document.querySelector('[data-ruby-confirm="1"]')?.click();
    await new Promise((r) => setTimeout(r, 200));

    // 2. 左键点击已有高亮 Ruby「東京」→ 弹出对话框编辑（不展开字面量）→ 修改上下文本并保存
    const tokyoEl = Array.from(document.querySelectorAll('.tiptap-editor span.md-ruby'))
      .find((el) => el.textContent?.trim() === '東京');
    if (!tokyoEl) throw new Error('東京 ruby not found');
    const pm = document.querySelector('.tiptap-editor .ProseMirror');
    window.getSelection()?.removeAllRanges();
    tokyoEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await new Promise((r) => setTimeout(r, 180));
    const editRubyBase = document.querySelector('[data-ruby-base="1"]')?.value;
    const editRubyRt = document.querySelector('[data-ruby-rt="1"]')?.value;
    setInputValue(document.querySelector('[data-ruby-base="1"]'), '京都');
    setInputValue(document.querySelector('[data-ruby-rt="1"]'), 'きょうと');
    document.querySelector('[data-ruby-confirm="1"]')?.click();
    await new Promise((r) => setTimeout(r, 200));
    const editedRuby = Array.from(document.querySelectorAll('.tiptap-editor span.md-ruby'))
      .find((el) => el.textContent?.trim() === '京都');
    const editedRubyKeptHilite = Boolean(editedRuby?.closest('mark'));
    const editedRubyRt = editedRuby?.getAttribute('data-rt');

    // 3. 选中「链接目标」→ 点击超链接 → 验证无 prompt、显示文本自动带入 → 填 URL 插入
    await selectText('链接目标');
    clickToolbarBtn('超链接');
    await new Promise((r) => setTimeout(r, 150));
    const linkTextPrefill = document.querySelector('[data-link-text="1"]')?.value;
    setInputValue(document.querySelector('[data-link-href="1"]'), 'https://example.com/init');
    document.querySelector('[data-link-confirm="1"]')?.click();
    await new Promise((r) => setTimeout(r, 200));

    // 4. 左键点击刚生成的超链接 → 弹出 LinkDialog（不展开 linkSource）→ 修改文本和 URL 并保存
    const linkEl = document.querySelector('.tiptap-editor a[href="https://example.com/init"]');
    if (!linkEl) throw new Error('inserted link not found');
    window.getSelection()?.removeAllRanges();
    linkEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await new Promise((r) => setTimeout(r, 180));
    const editLinkText = document.querySelector('[data-link-text="1"]')?.value;
    const editLinkHref = document.querySelector('[data-link-href="1"]')?.value;
    setInputValue(document.querySelector('[data-link-text="1"]'), '新链接文字');
    setInputValue(document.querySelector('[data-link-href="1"]'), 'https://example.com/updated');
    document.querySelector('[data-link-confirm="1"]')?.click();
    await new Promise((r) => setTimeout(r, 200));

    // 5. 右键点击更新后的超链接 → 直接 window.open 跳转，不弹右键菜单
    const updatedLink = document.querySelector('.tiptap-editor a[href="https://example.com/updated"]');
    if (!updatedLink) throw new Error('updated link not found');
    updatedLink.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 200, clientY: 200 }));
    await new Promise((r) => setTimeout(r, 180));
    const contextMenuOpened = Boolean(document.querySelector('.web-context-menu, [role="menu"]'));

    // 6. 点击工具栏「插入表格」→ 在弹窗改为 4 行 2 列 → 插入表格
    await selectText('表格位置：');
    const sel = window.getSelection();
    sel.collapseToEnd();
    document.dispatchEvent(new Event('selectionchange'));
    await new Promise((r) => setTimeout(r, 80));
    clickToolbarBtn('插入表格');
    await new Promise((r) => setTimeout(r, 150));
    setInputValue(document.querySelector('[data-table-rows="1"]'), '4');
    setInputValue(document.querySelector('[data-table-cols="1"]'), '2');
    document.querySelector('[data-table-confirm="1"]')?.click();
    await new Promise((r) => setTimeout(r, 200));

    const tableRows = document.querySelectorAll('.tiptap-editor table tr').length;
    const tableCols = document.querySelectorAll('.tiptap-editor table tr:first-child th, .tiptap-editor table tr:first-child td').length;

    return {
      promptCalled: window.__promptCalled,
      rubyBasePrefill,
      insertedRubyRt: Array.from(document.querySelectorAll('.tiptap-editor span.md-ruby')).find((el) => el.textContent?.trim() === '漢字目标')?.getAttribute('data-rt'),
      editRubyBase,
      editRubyRt,
      editedRubyRt,
      editedRubyKeptHilite,
      linkTextPrefill,
      editLinkText,
      editLinkHref,
      updatedLinkText: updatedLink.textContent?.trim(),
      openedLinks: window.__openedLinks,
      contextMenuOpened,
      tableRows,
      tableCols,
    };
  })()`);

  assert.equal(result.promptCalled, 0, "插入超链接不得调用 window.prompt");
  assert.equal(result.rubyBasePrefill, "漢字目标", "选中文本点击插入 Ruby 应带入下方本体文本");
  assert.equal(result.insertedRubyRt, "かんじもくひょう", "应成功插入 Ruby 节点");
  assert.equal(result.editRubyBase, "東京", "点击已有 Ruby 应预填本体文本");
  assert.equal(result.editRubyRt, "とうきょう", "点击已有 Ruby 应预填上方读音");
  assert.equal(result.editedRubyRt, "きょうと", "修改后的 Ruby 读音应生效");
  assert.equal(result.editedRubyKeptHilite, true, "修改 Ruby 后应保留外层高亮 mark");
  assert.equal(result.linkTextPrefill, "链接目标", "选中文本点击插入超链接应带入显示文本");
  assert.equal(result.editLinkText, "链接目标", "点击已有超链接应预填显示文本");
  assert.equal(result.editLinkHref, "https://example.com/init", "点击已有超链接应预填链接地址");
  assert.equal(result.updatedLinkText, "新链接文字", "修改后的超链接显示文本应生效");
  assert.equal(result.openedLinks.length, 1, "右键点击超链接应触发 window.open");
  assert.equal(result.openedLinks[0].url, "https://example.com/updated", "右键跳转目标 URL 应正确");
  assert.equal(result.contextMenuOpened, false, "右键点击超链接不应弹出编辑器右键菜单");
  assert.equal(result.tableRows, 4, "表格行数应为 4");
  assert.equal(result.tableCols, 2, "表格列数应为 2");

  console.log("PASS probe-dialogs-and-links", {
    table: `${result.tableRows}x${result.tableCols}`,
    rubyInsertAndEdit: true,
    linkInsertEditAndRightClickJump: result.openedLinks[0].url,
  });
} catch (err) {
  console.error("FAIL probe-dialogs-and-links:", err);
  process.exitCode = 1;
} finally {
  try {
    tab?.ws.close();
  } catch {}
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
