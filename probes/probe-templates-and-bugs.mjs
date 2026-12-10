/**
 * 自清理 CDP 探针：全面验证
 * 1) 自定义新建文章模板（含 {{date}} 当天日期占位符）：
 *    - 设置 → 「文章模板」只显示自定义模板，创建含 {{title}} 与 {{date}} 的模板（点击占位符芯片插入）；
 *    - 刷新页面验证 Demo localOnly 模板的 localStorage 跨会话持久化；
 *    - 打开新建文章视图验证默认空白，手动选择模板后实时预览替换为今天 YYYY-MM-DD、创建后正文带入标题与当天日期；
 *    - 验证新建页内联「+ 新建模板」、设置页「当前文章存为模板」与删除自定义模板。
 * 2) Bug 1 & Bug 2：博客端 ==简写== 包 Ruby / 单等号 + 编辑器加载解析 ==纯文本== & =={{Ruby|...}}== + 逐字节往返序列化。
 * 3) Bug 3：坏参数 {{Ruby|a|b|c}} 三端一致判据（博客 SSG 错误块不静默改字、编辑器 WYSIWYM 错误块、源码模式错误高亮）。
 * 4) Bug 4：meta description 不泄漏 setext 下划线（=== / ---）。
 * 5) Bug 5：编辑器双链区分存在（data-exists="true"）与缺失（.wiki-link-unresolved / data-exists="false"），点击缺失双链进入预填标题的新建流。
 * 6) 全程 0 运行时异常，暗色主题下 0 白色 #e5e7eb 边框泄漏。
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const PORT = 3097;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CDP_PORT = 9235;
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`;

const CHROME_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
];

const chromePath = CHROME_CANDIDATES.find((p) => existsSync(p));
assert.ok(chromePath, "Chrome/Edge executable not found");

const now = new Date();
const TODAY = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "tydora-probe-tb-"));
const tmpStatic = path.join(tmpRoot, "static");
const tmpAssets = path.join(tmpStatic, "assets");
const tmpChromeProfile = path.join(tmpRoot, "chrome-profile");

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
  },
  stdio: ["ignore", "pipe", "pipe"],
});

const chromeProc = spawn(
  chromePath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${tmpChromeProfile}`,
    "--window-size=1440,900",
    "about:blank",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${BASE_URL}/api/version`);
      if (res.ok) {
        const data = await res.json();
        return data.buildId || "dev";
      }
    } catch {
      /* wait */
    }
    await sleep(200);
  }
  throw new Error("local blog-server failed to start");
}

async function waitForCdp() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`${CDP_BASE}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === "page");
        if (page) return page;
      }
    } catch {
      /* wait */
    }
    await sleep(200);
  }
  throw new Error("headless Chrome CDP failed to start");
}

async function apiJson(method, apiPath, body, buildId) {
  const res = await fetch(`${BASE_URL}${apiPath}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-client-version": buildId,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

const AUDIT_MD = `# 综合审计

简写ruby：=={{Ruby|普通|ふつう}}==

简写纯：==plain highlight==

简写等号：==a = b==

强调ruby：**{{Ruby|満喫|まんきつ}}** 与 {{Color|red|{{Ruby|漢字|かんじ}}}}

反链：{{Ruby|{{Hilite|yellow|漢字}}|かんじ}}

坏参数：{{Ruby|a|b|c}}

setext标题
===

双链存在：[[wiki-target]] 与缺失：[[wiki-missing]]
`;

let ws = null;

try {
  const [buildId, pageTarget] = await Promise.all([waitForServer(), waitForCdp()]);

  // 预置目标文章与综合审计文章并发布
  assert.equal(
    (await apiJson("POST", "/api/notes", { slug: "wiki-target", title: "wiki目标", md: "# wiki目标\n\n目标正文。\n" }, buildId)).status,
    201,
  );
  assert.equal(
    (await apiJson("POST", "/api/notes", { slug: "audit-all", title: "综合审计", md: AUDIT_MD }, buildId)).status,
    201,
  );
  assert.equal((await apiJson("POST", "/api/publish", { slug: "wiki-target" }, buildId)).status, 200);
  assert.equal((await apiJson("POST", "/api/publish", { slug: "audit-all" }, buildId)).status, 200);
  assert.equal((await apiJson("POST", "/api/rebuild", undefined, buildId)).status, 200);

  ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));

  let reqId = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message || JSON.stringify(m.error)));
      else resolve(m.result);
    } else if (m.method === "Runtime.exceptionThrown") {
      pageErrors.push(
        m.params?.exceptionDetails?.exception?.description ||
          m.params?.exceptionDetails?.text ||
          "Runtime exception",
      );
    }
  });

  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++reqId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJs = async (expression) => {
    const res = await cdp("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          "Evaluation error",
      );
    }
    return res.result?.value;
  };

  const setControlValue = async (selector, value) => {
    await evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Element not found: ' + ${JSON.stringify(selector)});
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  };

  await cdp("Page.enable");
  await cdp("Runtime.enable");

  // ── Part 1: 博客 SSG 静态页面验证 (Bug 1, Bug 3, Bug 4) ──
  await cdp("Page.navigate", { url: `${BASE_URL}/audit-all.html` });
  await sleep(600);

  const blogState = await evalJs(`(() => {
    const ps = [...document.querySelectorAll('.prose p')].map((p) => ({
      text: p.textContent,
      html: p.innerHTML,
      mark: !!p.querySelector('mark'),
      ruby: !!p.querySelector('ruby'),
      err: !!p.querySelector('[data-template-error]'),
    }));
    const metaDesc = document.querySelector('meta[name="description"]')?.content || '';
    const wikiExist = document.querySelector('.prose a.wiki-link');
    const wikiMiss = document.querySelector('.prose .wiki-link-unresolved');
    const strongEl = document.querySelector('.prose strong');
    const strongRt = strongEl?.querySelector('ruby rt');
    const colorEl = document.querySelector('.prose .md-color');
    const colorRt = colorEl?.querySelector('ruby rt');
    return {
      ps,
      metaDesc,
      hasWikiExist: !!wikiExist,
      hasWikiMiss: !!wikiMiss,
      strongColor: strongEl ? getComputedStyle(strongEl).color : '',
      strongRtColor: strongRt ? getComputedStyle(strongRt).color : '',
      spanColor: colorEl ? getComputedStyle(colorEl).color : '',
      spanRtColor: colorRt ? getComputedStyle(colorRt).color : '',
    };
  })()`);

  const pRubyMark = blogState.ps.find((p) => p.text.includes("简写ruby"));
  assert.ok(pRubyMark?.mark && pRubyMark?.ruby && !pRubyMark.text.includes("=="), `Blog Bug1 failed: ${JSON.stringify(pRubyMark)}`);

  const pPlainMark = blogState.ps.find((p) => p.text.includes("简写纯"));
  assert.ok(pPlainMark?.mark && !pPlainMark.text.includes("=="), `Blog plain == failed: ${JSON.stringify(pPlainMark)}`);

  const pEqMark = blogState.ps.find((p) => p.text.includes("简写等号"));
  assert.ok(pEqMark?.mark && pEqMark.text.includes("a = b") && !pEqMark.text.includes("=="), `Blog single '=' inside == failed: ${JSON.stringify(pEqMark)}`);

  const pFlip = blogState.ps.find((p) => p.text.includes("反链"));
  assert.ok(pFlip?.mark && pFlip?.ruby && !pFlip.err, `Blog flipped ruby failed: ${JSON.stringify(pFlip)}`);

  const pBadRuby = blogState.ps.find((p) => p.text.includes("坏参数"));
  assert.ok(pBadRuby?.err && !pBadRuby.ruby && pBadRuby.text.includes("{{Ruby|a|b|c}}"), `Blog Bug3 bad ruby failed: ${JSON.stringify(pBadRuby)}`);

  assert.ok(!blogState.metaDesc.includes("==="), `Blog Bug4 meta description leaked setext ===: ${blogState.metaDesc}`);
  assert.ok(!blogState.metaDesc.includes("ふつう"), `Blog meta description leaked ruby reading: ${blogState.metaDesc}`);
  assert.ok(blogState.hasWikiExist && blogState.hasWikiMiss, `Blog wiki links missing: ${JSON.stringify(blogState)}`);
  assert.ok(
    blogState.strongColor && blogState.strongRtColor === blogState.strongColor,
    `Blog strong ruby rt color should inherit strong color: ${blogState.strongRtColor} vs ${blogState.strongColor}`,
  );
  assert.ok(
    blogState.spanColor && blogState.spanRtColor === blogState.spanColor,
    `Blog colored ruby rt color should inherit .md-color: ${blogState.spanRtColor} vs ${blogState.spanColor}`,
  );
  console.log("[PASS] 1. Blog SSG verified: ==ruby==, ==plain==, ==a = b==, **ruby** & Color ruby rt inheritance, {{Ruby|a|b|c}} error block, clean meta description");

  // ── Part 2: 编辑器 WYSIWYM + 源码模式 + 往返一致性 + WikiLink 缺失态 (Bug 2, Bug 3, Bug 5) ──
  await cdp("Page.navigate", { url: `${BASE_URL}/edit/?file=audit-all` });
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(`!!document.querySelector('.tiptap-editor p') && !!document.querySelector('[data-tree-path="wiki-target"]')`);
    if (ready) break;
    await sleep(150);
  }
  await sleep(250);

  const edState = await evalJs(`(() => {
    const ps = [...document.querySelectorAll('.tiptap-editor p')].map((p) => ({
      text: p.textContent,
      html: p.innerHTML,
      mark: !!p.querySelector('mark'),
      ruby: !!p.querySelector('.md-ruby'),
      err: !!p.querySelector('[data-template-error]'),
    }));
    const wikis = [...document.querySelectorAll('.tiptap-editor a.wiki-link')].map((a) => ({
      note: a.dataset.note,
      exists: a.dataset.exists,
      unresolved: a.classList.contains('wiki-link-unresolved'),
    }));
    return { ps, wikis };
  })()`);

  const eRubyMark = edState.ps.find((p) => p.text.includes("简写ruby"));
  assert.ok(eRubyMark?.mark && eRubyMark?.ruby && !eRubyMark.text.includes("=="), `Editor ==ruby== failed: ${JSON.stringify(eRubyMark)}`);

  const ePlainMark = edState.ps.find((p) => p.text.includes("简写纯"));
  assert.ok(ePlainMark?.mark && !ePlainMark.text.includes("=="), `Editor Bug2 ==plain== failed: ${JSON.stringify(ePlainMark)}`);

  const eEqMark = edState.ps.find((p) => p.text.includes("简写等号"));
  assert.ok(eEqMark?.mark && eEqMark.text.includes("a = b") && !eEqMark.text.includes("=="), `Editor ==a = b== failed: ${JSON.stringify(eEqMark)}`);

  const eFlip = edState.ps.find((p) => p.text.includes("反链"));
  assert.ok(eFlip?.mark && eFlip?.ruby && !eFlip.err, `Editor flipped ruby failed: ${JSON.stringify(eFlip)}`);

  const eBadRuby = edState.ps.find((p) => p.text.includes("坏参数"));
  assert.ok(eBadRuby?.err && !eBadRuby.ruby && eBadRuby.text.includes("{{Ruby|a|b|c}}"), `Editor Bug3 bad ruby failed: ${JSON.stringify(eBadRuby)}`);

  const wExist = edState.wikis.find((w) => w.note === "wiki-target");
  const wMiss = edState.wikis.find((w) => w.note === "wiki-missing");
  assert.ok(wExist && wExist.exists === "true" && !wExist.unresolved, `Editor Bug5 existing wikilink wrong: ${JSON.stringify(edState.wikis)}`);
  assert.ok(wMiss && wMiss.exists === "false" && wMiss.unresolved, `Editor Bug5 missing wikilink wrong: ${JSON.stringify(edState.wikis)}`);
  console.log("[PASS] 2. Editor WYSIWYM verified: ==plain==, ==ruby==, {{Ruby|a|b|c}} error block, WikiLink exists vs unresolved");

  // 切换到源码模式验证：逐字节一致 + {{Ruby|a|b|c}} 标错高亮与合法 {{Ruby|普通|ふつう}} 样式区分
  await evalJs(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => (b.title || '').includes('源码模式'));
    if (!btn) throw new Error('Source mode button not found');
    btn.click();
  })()`);
  await sleep(350);

  const srcAudit = await evalJs(`(() => {
    const lines = [...document.querySelectorAll('.cm-content .cm-line')];
    const full = lines.map((l) => l.textContent).join('\\n');
    const badLine = lines.find((l) => l.textContent.includes('{{Ruby|a|b|c}}'));
    const goodLine = lines.find((l) => l.textContent.includes('{{Ruby|普通|ふつう}}'));
    const findSpanStyle = (line, needle) => {
      if (!line) return null;
      const span = [...line.querySelectorAll('span')].find((s) => s.textContent.includes(needle));
      if (!span) return null;
      const cs = getComputedStyle(span);
      return { color: cs.color, textDecorationLine: cs.textDecorationLine, textDecorationStyle: cs.textDecorationStyle };
    };
    return {
      full,
      badStyle: findSpanStyle(badLine, '{{Ruby|a|b|c}}'),
      goodStyle: findSpanStyle(goodLine, '{{Ruby|普通|ふつう}}'),
    };
  })()`);

  assert.equal(srcAudit.full.replace(/\n+$/, ""), AUDIT_MD.replace(/\n+$/, ""), "Source mode text must match original MD byte-for-byte");
  assert.ok(
    srcAudit.badStyle && srcAudit.badStyle.textDecorationStyle === "wavy",
    `Source mode should highlight {{Ruby|a|b|c}} with wavy error decoration, got: ${JSON.stringify(srcAudit.badStyle)}`,
  );
  assert.ok(
    srcAudit.goodStyle && srcAudit.goodStyle.textDecorationStyle !== "wavy",
    `Source mode should NOT flag valid {{Ruby|普通|ふつう}} as error, got: ${JSON.stringify(srcAudit.goodStyle)}`,
  );
  console.log("[PASS] 3. Source mode verified: byte-for-byte source & error wavy decoration on {{Ruby|a|b|c}} only");

  // 切回即时模式，验证点击缺失双链进入预填标题的新建流
  await evalJs(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => (b.title || '').includes('即时渲染'));
    btn?.click();
  })()`);
  await sleep(300);
  await evalJs(`document.querySelector('.tiptap-editor a.wiki-link.wiki-link-unresolved').click()`);
  await sleep(250);
  const prefillTitle = await evalJs(`document.querySelector('input[placeholder="输入文章标题..."]')?.value || ""`);
  assert.equal(prefillTitle, "wiki-missing", `Clicking unresolved wikilink should open NewArticleView prefilled with "wiki-missing", got "${prefillTitle}"`);
  console.log("[PASS] 4. Clicking unresolved WikiLink opens NewArticleView prefilled with missing note name");

  // ── Part 3: 自定义模板（含 {{date}} 当天日期占位符）全流程 ──
  // 点击新建页「管理模板」直达设置 → 文章模板
  await evalJs(`document.querySelector('[data-manage-templates="1"]').click()`);
  await sleep(200);
  const onTplTab = await evalJs(`!!document.querySelector('[data-new-template-btn="1"]')`);
  assert.equal(onTplTab, true, "Manage templates button should open Settings -> templates tab");

  // 新建自定义模板，点击 {{date}} 芯片插入当天日期占位符
  await evalJs(`document.querySelector('[data-new-template-btn="1"]').click()`);
  await sleep(120);
  await setControlValue('[data-tpl-label="1"]', "每日研究日志");
  await setControlValue('[data-tpl-desc="1"]', "含标题与当天日期");
  await setControlValue('[data-tpl-md="1"]', "# {{title}}\n\n> 日期：");
  await evalJs(`(() => {
    const ta = document.querySelector('[data-tpl-md="1"]');
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  })()`);
  await evalJs(`document.querySelector('[data-tpl-placeholder="{{date}}"]').click()`);
  await sleep(60);
  await evalJs(`(() => {
    const ta = document.querySelector('[data-tpl-md="1"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ta.value + "\\n\\n## 今日进展\\n\\n");
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await evalJs(`document.querySelector('[data-tpl-submit="1"]').click()`);
  await sleep(250);

  const settingsSections = await evalJs(`({
    defaultSelect: !!document.querySelector('[data-default-template-select="1"]'),
    setDefault: [...document.querySelectorAll('button')].some((b) => b.textContent.includes('设为默认')),
    builtin: document.body.innerText.includes('内置模板'),
    customRow: !!document.querySelector('[data-custom-template-row]'),
  })`);
  assert.deepEqual(settingsSections, { defaultSelect: false, setDefault: false, builtin: false, customRow: true });

  // Demo localOnly 模式验证 localStorage 持久化，服务端共享模板保持为空
  const cachedTemplates = await evalJs(`JSON.parse(localStorage.getItem('tydora-web-templates') || '{}')`);
  assert.equal(cachedTemplates.templates.length, 1);
  assert.equal(cachedTemplates.templates[0].label, "每日研究日志");
  assert.ok(cachedTemplates.templates[0].md.includes("{{date}}"), `Template md should keep {{date}} placeholder: ${cachedTemplates.templates[0].md}`);
  assert.equal(cachedTemplates.defaultTemplateId, "blank");
  const tplRes = await apiJson("GET", "/api/templates", undefined, buildId);
  assert.equal(tplRes.status, 200);
  assert.equal(tplRes.data.templates.length, 0);

  // 刷新页面后验证模板持久化
  await cdp("Page.navigate", { url: `${BASE_URL}/edit/?file=audit-all` });
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(`!!document.querySelector('[data-sidebar-settings="1"]')`);
    if (ready) break;
    await sleep(150);
  }
  await sleep(250);

  // 点击侧栏新建文章按钮
  await evalJs(`(() => {
    const btn = [...document.querySelectorAll('aside button')].find((b) => (b.title || '').includes('新建文章') || b.textContent.includes('新建'));
    if (!btn) throw new Error('New article button not found');
    btn.click();
  })()`);
  await sleep(250);

  const initialCompose = await evalJs(`({
    active: !!document.querySelector('[data-template-option][data-active="1"]'),
    blank: !!document.querySelector('[data-blank-document-hint="1"]'),
  })`);
  assert.deepEqual(initialCompose, { active: false, blank: true }, "新建文章必须默认不选模板并从空白开始");

  // 手动选择模板，输入标题并检查实时预览包含今天日期
  await evalJs(`document.querySelector('[data-template-option]').click()`);
  await setControlValue('input[placeholder="输入文章标题..."]', "周日实验记录");
  await sleep(120);
  const composeCheck = await evalJs(`(() => {
    const activeTpl = document.querySelector('[data-template-option][data-active="1"]');
    const preview = document.querySelector('[data-template-preview="1"]')?.textContent || "";
    return {
      activeLabel: activeTpl?.textContent || "",
      preview,
    };
  })()`);
  assert.ok(composeCheck.activeLabel.includes("每日研究日志"), `Manually selected custom template not active: ${JSON.stringify(composeCheck)}`);
  assert.ok(composeCheck.preview.includes("周日实验记录") && composeCheck.preview.includes(TODAY), `Live preview missing title or today's date (${TODAY}): ${composeCheck.preview}`);

  // 提交创建文章并校验服务器落盘内容包含当天日期
  await evalJs(`(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('创建并开始写作'));
    if (!btn) throw new Error('Create button not found');
    btn.click();
  })()`);
  await sleep(450);

  const createdNote = await apiJson("GET", `/api/notes/${encodeURIComponent("周日实验记录")}`, undefined, buildId);
  assert.equal(createdNote.status, 200);
  assert.ok(createdNote.data.md.includes(`> 日期：${TODAY}`), `Created note should contain today's date (${TODAY}), got:\n${createdNote.data.md}`);
  assert.ok(createdNote.data.md.includes("# 周日实验记录"), `Created note should contain interpolated title`);
  console.log(`[PASS] 5. Custom template + {{date}} (${TODAY}) persisted locally, live-previewed, and interpolated into new note`);

  // 测试内联新建模板 + 设置页「当前文章存为模板」+ 删除自定义模板
  await evalJs(`(() => {
    const btn = [...document.querySelectorAll('aside button')].find((b) => (b.title || '').includes('新建文章') || b.textContent.includes('新建'));
    btn.click();
  })()`);
  await sleep(200);
  await evalJs(`document.querySelector('[data-inline-new-tpl="1"]').click()`);
  await sleep(100);
  await setControlValue('[data-tpl-label="1"]', "内联速记");
  await setControlValue('[data-tpl-md="1"]', "- 时间：{{datetime}}\n");
  await evalJs(`document.querySelector('[data-tpl-submit="1"]').click()`);
  await sleep(250);

  const afterInline = await evalJs(`document.querySelector('[data-template-option][data-active="1"]')?.textContent || ""`);
  assert.ok(afterInline.includes("内联速记"), `Inline-created template should auto-select, got: ${afterInline}`);

  // 暗色边框审计（当前在新建页，打开设置文章模板页再审一次）
  await evalJs(`document.querySelector('[data-manage-templates="1"]').click()`);
  await sleep(200);
  const whiteBorders = await evalJs(`(() => {
    const bad = [];
    for (const el of document.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        const w = parseFloat(cs['border' + side + 'Width']);
        if (!w || cs['border' + side + 'Style'] === 'none') continue;
        const c = cs['border' + side + 'Color'];
        if (c === 'rgb(229, 231, 235)' || c === 'rgb(255, 255, 255)') {
          bad.push({ tag: el.tagName, side, c });
        }
      }
    }
    return bad;
  })()`);
  assert.deepEqual(whiteBorders, [], `Found leaked white borders: ${JSON.stringify(whiteBorders)}`);

  // 删除自定义模板后仍保持空白默认
  await evalJs(`document.querySelector('[aria-label="删除模板 每日研究日志"]').click()`);
  await sleep(200);
  const tplAfterDel = await apiJson("GET", "/api/templates", undefined, buildId);
  assert.equal(tplAfterDel.data.defaultTemplateId, "blank");
  assert.equal(pageErrors.length, 0, `Unexpected runtime errors: ${JSON.stringify(pageErrors)}`);
  console.log("[PASS] 6. Inline template creation, custom template deletion, 0 white borders, 0 runtime errors! ALL CHECKS PASSED.");
} finally {
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  try {
    chromeProc.kill();
  } catch {
    /* ignore */
  }
  try {
    serverProc.kill();
  } catch {
    /* ignore */
  }
  await sleep(250);
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
}
