/**
 * 自清理 CDP 探针：验证格式工具栏按钮随光标所在格式实时点亮（含首屏异步加载、切换文章重建 WebEditor、切模式返回等场景），
 * 以及激活态主题色底色/外圈样式（bg-t-accent/15 + ring-t-accent/45）正确生效。
 */
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

const tmp = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-toolbar-active-"));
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
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    "--window-size=1280,900",
    "about:blank",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);

async function connectTab() {
  const portFile = path.join(profileDir, "DevToolsActivePort");
  let debugPort;
  for (let i = 0; i < 100; i++) {
    const data = await readFile(portFile, "utf8").catch(() => "");
    debugPort = Number(data.split("\n")[0]);
    if (debugPort) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(debugPort, "Browser CDP startup timeout");
  const debugOrigin = `http://127.0.0.1:${debugPort}`;
  const targets = await (await fetch(`${debugOrigin}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page");
  assert(pageTarget, "No page target");
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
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
      throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    }
    return r.result?.result?.value;
  };
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  return { ws, send, ev };
}

try {
  const { buildId } = await (await fetch(`${BASE}/api/version`)).json();

  const mdA = [
    "# 第一篇文章",
    "",
    "普通文字 **甲篇加粗文本** 和 *甲篇斜体文本*。",
  ].join("\n");

  const mdB = [
    "## 乙篇二级标题",
    "",
    "正文含 **乙篇加粗**、*乙篇斜体*、`乙篇代码`、{{Color|red|乙篇红字}}、{{Hilite|yellow|乙篇高亮}}、{{Wavy|blue|2|乙篇波浪}}。",
    "",
    "- 乙篇列表项",
    "",
    "> 乙篇引用内容",
  ].join("\n");

  for (const [slug, title, md] of [
    ["doc-a", "第一篇文章", mdA],
    ["doc-b", "第二篇文章", mdB],
  ]) {
    const res = await fetch(`${BASE}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-client-version": buildId },
      body: JSON.stringify({ slug, title, md }),
    });
    assert.equal(res.status, 201);
  }

  const { ws, send, ev } = await connectTab();
  await send("Page.navigate", { url: `${BASE}/edit/` });
  await new Promise((r) => setTimeout(r, 1800));

  // Helper: place DOM selection inside the element matching text and verify toolbar buttons
  const runScenario = async (noteTitle, checks) => {
    return await ev(`(async () => {
      const findNoteBtn = () => Array.from(document.querySelectorAll('button, [role="treeitem"], div, span'))
        .find((el) => el.children.length === 0 && el.textContent?.trim() === ${JSON.stringify(noteTitle)});
      const btn = findNoteBtn();
      if (btn) btn.click();
      await new Promise((r) => setTimeout(r, 700));

      const ed = document.querySelector('.tiptap-editor .ProseMirror');
      if (!ed) throw new Error('ProseMirror editor not found');
      const placeCaretInText = async (needle) => {
        const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const idx = node.textContent.indexOf(needle);
          if (idx !== -1) {
            ed.focus();
            const range = document.createRange();
            range.setStart(node, idx + 1);
            range.collapse(true);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            // 触发 selectionchange 并等待 ProseMirror 同步 selectionUpdate
            document.dispatchEvent(new Event('selectionchange'));
            await new Promise((r) => setTimeout(r, 120));
            return true;
          }
        }
        throw new Error('Needle not found in editor: ' + needle);
      };

      const getToolbarState = () => {
        const bar = document.querySelector('.format-toolbar');
        const map = {};
        for (const b of bar.querySelectorAll('button[aria-label]')) {
          const label = b.getAttribute('aria-label');
          const cs = getComputedStyle(b);
          map[label] = {
            pressed: b.getAttribute('aria-pressed') === 'true',
            text: b.textContent?.trim() || '',
            bg: cs.backgroundColor,
            boxShadow: cs.boxShadow,
            color: cs.color,
          };
        }
        return map;
      };

      const out = [];
      for (const c of ${JSON.stringify(checks)}) {
        await placeCaretInText(c.needle);
        out.push({ needle: c.needle, state: getToolbarState() });
      }
      return out;
    })()`);
  };

  // 1. 首屏加载第一篇文章后验证
  const resA = await runScenario("doc-a", [
    { needle: "甲篇加粗文本" },
    { needle: "甲篇斜体文本" },
  ]);
  assert.equal(resA[0].state["加粗 (⌘B)"].pressed, true, "首篇文章加粗按钮应点亮");
  assert.equal(resA[0].state["斜体 (⌘I)"].pressed, false, "首篇文章斜体按钮不应误亮");
  assert.notEqual(resA[0].state["加粗 (⌘B)"].bg, "rgba(0, 0, 0, 0)", "激活态应有主题色底色");
  assert.doesNotMatch(
    resA[0].state["加粗 (⌘B)"].boxShadow,
    /rgb\(59,\s*130,\s*246/,
    "激活态外圈不应退回 Tailwind 默认蓝",
  );
  assert.equal(resA[1].state["斜体 (⌘I)"].pressed, true, "首篇文章斜体按钮应点亮");
  assert.equal(resA[1].state["加粗 (⌘B)"].pressed, false, "移出加粗后加粗按钮应熄灭");

  // 2. 切换至第二篇文章（触发 WebEditor key 重建）后逐项验证
  const resB = await runScenario("doc-b", [
    { needle: "乙篇二级标题" },
    { needle: "乙篇加粗" },
    { needle: "乙篇代码" },
    { needle: "乙篇红字" },
    { needle: "乙篇高亮" },
    { needle: "乙篇波浪" },
    { needle: "乙篇列表项" },
    { needle: "乙篇引用内容" },
  ]);

  assert.equal(resB[0].state["标题级别"].pressed, true, "切文章后 H2 标题按钮应点亮");
  assert.equal(resB[0].state["标题级别"].text, "2", "切文章后标题按钮应显示级别 2");
  assert.equal(resB[1].state["加粗 (⌘B)"].pressed, true, "切文章后加粗按钮应点亮");
  assert.equal(resB[1].state["标题级别"].pressed, false, "移至正文后标题按钮应熄灭");
  assert.equal(resB[2].state["行内代码 (⌘E)"].pressed, true, "切文章后行内代码按钮应点亮");
  assert.equal(resB[3].state["文字颜色"].pressed, true, "切文章后文字颜色按钮应点亮");
  assert.equal(resB[4].state["高亮底色"].pressed, true, "切文章后高亮底色按钮应点亮");
  assert.equal(
    resB[5].state["下划线样式"].pressed,
    true,
    "切文章后下划线按钮应点亮",
  );
  assert.equal(resB[6].state["无序列表"].pressed, true, "切文章后无序列表按钮应点亮");
  assert.equal(resB[7].state["引用块"].pressed, true, "切文章后引用块按钮应点亮");

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const measure = () => ev(`(() => {
    const bar = document.querySelector(".format-toolbar");
    const buttons = [...bar.querySelectorAll("button")];
    const rect = bar.getBoundingClientRect();
    return {
      width: bar.clientWidth, total: bar.scrollWidth, offset: bar.scrollLeft,
      y: Math.round(rect.top + rect.height / 2), scrollbar: getComputedStyle(bar).scrollbarWidth,
      rows: new Set(buttons.map(b => b.offsetTop)).size, count: buttons.length,
      lastVisible: buttons.at(-1).getBoundingClientRect().right <= rect.right,
    };
  })()`);
  const arrowState = () => ev(`[...document.querySelectorAll(".format-toolbar-frame > button")].map(b => b.disabled)`);
  const clickArrow = async (side) => {
    await ev(`document.querySelector(".format-toolbar-frame > button:${side}-child").click()`);
    await pause(550);
  };
  const wide = await measure();
  assert.deepEqual(await arrowState(), []);
  assert.ok(wide.lastVisible && wide.rows === 1 && wide.count === 19, JSON.stringify(wide));
  await send("Emulation.setDeviceMetricsOverride", { width: 920, height: 800, deviceScaleFactor: 1, mobile: false });
  await pause(400);
  const desktop = await measure();
  assert.ok(desktop.total > desktop.width, JSON.stringify(desktop));
  const selection = () => ev('document.querySelector(".ProseMirror").editor.state.selection.toJSON()');
  const before = await selection();
  const mouse = async (type, x) => {
    const result = await send("Input.dispatchMouseEvent", {
      type, x, y: desktop.y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1,
    });
    assert.equal(result.error, undefined);
  };
  const heading = await ev(`(() => {
    const rect = document.querySelector('.format-tool-button[aria-label="标题级别"]').getBoundingClientRect();
    return Math.round(rect.left + rect.width / 2);
  })()`);
  const drag = async (from, to) => {
    await mouse("mousePressed", from);
    await mouse("mouseMoved", to);
    await mouse("mouseReleased", to);
    await pause(150);
  };
  await drag(heading, heading - 60);
  const scrolled = await measure();
  assert.ok(scrolled.offset > 0, JSON.stringify(scrolled));
  assert.equal(await ev('!!document.querySelector(".format-popover")'), false);
  await drag(heading, heading + 100);
  assert.equal((await measure()).offset, 0);
  assert.deepEqual(await selection(), before);
  await drag(heading, heading + 2);
  assert.equal(await ev('!!document.querySelector(".format-popover")'), true);
  await mouse("mousePressed", heading);
  await mouse("mouseReleased", heading);
  await pause(120);
  assert.equal(await ev('!!document.querySelector(".format-popover")'), false);
  console.log("PASS desktop drag, selection and click", scrolled);
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await pause(450);
  const narrow = await measure();
  assert.equal(narrow.scrollbar, "none");
  assert.ok(narrow.rows === 1 && narrow.total > narrow.width, JSON.stringify(narrow));
  const savedSelection = await selection();
  assert.deepEqual(await arrowState(), [true, false]);
  await clickArrow("last");
  assert.deepEqual(await arrowState(), [false, false]);
  assert.ok((await measure()).offset > 0);
  await clickArrow("last");
  assert.ok((await measure()).lastVisible);
  assert.deepEqual(await arrowState(), [false, true]);
  await clickArrow("first");
  await clickArrow("first");
  assert.deepEqual(await arrowState(), [true, false]);
  assert.deepEqual(await selection(), savedSelection);
  console.log("PASS toolbar arrows, boundaries and selection");
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 150, y: narrow.y, deltaX: 0, deltaY: 1200 });
  await pause(300);
  const end = await measure();
  assert.ok(end.offset > 0 && end.lastVisible, JSON.stringify(end));
  await ev('document.querySelector(".format-toolbar [aria-label=文字颜色]").click()');
  await pause(120);
  assert.ok(await ev(`(() => {
    const rect = document.querySelector(".format-popover")?.getBoundingClientRect();
    return rect && rect.left >= 0 && rect.right <= innerWidth;
  })()`));
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 150, y: narrow.y, deltaX: -1200, deltaY: 0 });
  await pause(300);
  assert.equal((await measure()).offset, 0);
  assert.equal(await ev('!!document.querySelector(".format-popover")'), false);
  await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  for (const x of [300, 250, 200, 150, 100]) {
    await send("Input.dispatchTouchEvent", {
      type: x === 300 ? "touchStart" : "touchMove", touchPoints: [{ x, y: narrow.y }],
    });
    await pause(40);
  }
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await pause(250);
  assert.ok((await measure()).offset > 0, "触摸滑动应横向滚动");
  await send("Emulation.clearDeviceMetricsOverride");
  await pause(450);
  assert.deepEqual(await arrowState(), []);
  console.log("PASS toolbar scroll", { wide, narrow, end });
  console.log("PASS probe-toolbar-active", {
    docAChecks: resA.length,
    docBChecks: resB.length,
    activeBtnStyle: {
      bg: resA[0].state["加粗 (⌘B)"].bg,
      color: resA[0].state["加粗 (⌘B)"].color,
      boxShadow: resA[0].state["加粗 (⌘B)"].boxShadow,
    },
  });

  ws.close();
} catch (err) {
  console.error("FAIL probe-toolbar-active:", err);
  process.exitCode = 1;
} finally {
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
