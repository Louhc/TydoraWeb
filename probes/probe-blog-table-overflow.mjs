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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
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
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result?.value;
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

const SAMPLE_MD = `---
title: 表格防溢出实测
date: 2026-12-19
tags: [测试]
---

## 一、原生 HTML 表格（Tiptap 格式）

细则（出行前仍建议以各官方小程序实时公告为准）：

<table style="min-width: 75px;">
<colgroup><col><col><col></colgroup>
<tbody>
<tr><th><p>景点 / 项目</p></th><th><p>官方成人票价</p></th><th><p>冬季开放时间 (1月初)</p></th></tr>
<tr><td><p><strong>鼓浪屿轮渡船票</strong></p></td><td><p>普通舱往返 <strong>35元</strong>（豪华舱50元 / 精品船80–98元）</p></td><td><p>东渡邮轮中心 <strong>7:30–17:30</strong>；轮渡2号厅夜航 <strong>17:50–23:45</strong></p></td></tr>
<tr><td><p><strong>鼓浪屿核心景点</strong></p></td><td><p>五景点联票 <strong>90元</strong>（单买：日光岩50、菽庄花园30、皓月园10–15、风琴馆15、刻字馆5–10）</p></td><td><p>日光岩/菽庄花园/皓月园 <strong>8:00–17:30</strong>；八卦楼/管风琴中心 <strong>8:15–17:45</strong></p></td></tr>
<tr><td><p><strong>厦门大学（思明校区）</strong></p></td><td><p><strong>免费</strong></p></td><td><p>工作日 10:30–17:30（限2000人）；周末/寒暑假 8:30–17:30（8000–12000人）；法定节假日 8:30–17:30</p></td></tr>
</tbody>
</table>

## 二、宽列 GFM 表格

| 列一 | 列二 | 列三 | 列四 | 列五 | 列六 | 列七 | 列八 | 列九 | 列十 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 数据内容 A1 | 数据内容 B1 | 数据内容 C1 | 数据内容 D1 | 数据内容 E1 | 数据内容 F1 | 数据内容 G1 | 数据内容 H1 | 数据内容 I1 | 数据内容 J1 |
| 数据内容 A2 | 数据内容 B2 | 数据内容 C2 | 数据内容 D2 | 数据内容 E2 | 数据内容 F2 | 数据内容 G2 | 数据内容 H2 | 数据内容 I2 | 数据内容 J2 |

## 三、目录占位章节

### 3.1 子章节一

普通正文内容。
`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tydora-table-overflow-"));
const rootDir = path.join(tmp, "blog");
const staticDir = path.join(tmp, "static");
const profileDir = path.join(tmp, "browser-profile");
fs.mkdirSync(path.join(rootDir, "vault"), { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

let server;
let browser;
let cdp;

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
  const createRes = await fetch(`${base}/api/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slug: "table-check", title: "表格防溢出实测", md: SAMPLE_MD }),
  });
  const createText = await createRes.text();
  assert.equal(createRes.status, 201, `创建测试笔记失败: ${createText}`);
  const pubRes = await fetch(`${base}/api/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slug: "table-check" }),
  });
  assert.equal(pubRes.status, 200, `发布测试笔记失败: ${await pubRes.text()}`);

  const browserPath = BROWSER_PATHS.find((candidate) => fs.existsSync(candidate));
  assert(browserPath, "未找到可用的 Edge/Chrome 浏览器");

  browser = spawn(
    browserPath,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--window-size=1280,800",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  let cdpPort;
  for (let attempt = 0; attempt < 100; attempt++) {
    const activePort = path.join(profileDir, "DevToolsActivePort");
    if (fs.existsSync(activePort)) {
      cdpPort = Number(fs.readFileSync(activePort, "utf8").split("\n")[0]);
      if (cdpPort) break;
    }
    await sleep(100);
  }
  assert(cdpPort, "CDP 未启动");

  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const target = targets.find((item) => item.type === "page");
  assert(target, "未找到 CDP page target");

  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  const checkViewport = async (name, width, height, mobile) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    await cdp.send("Page.navigate", { url: `${base}/table-check.html` });
    await sleep(600);

    const metrics = await cdp.eval(`(() => {
      const prose = document.querySelector(".prose");
      const toc = document.querySelector(".article-toc");
      const proseRect = prose.getBoundingClientRect();
      const tocRect = toc && getComputedStyle(toc).display !== "none" ? toc.getBoundingClientRect() : null;
      const tables = Array.from(document.querySelectorAll(".prose table")).map((table) => {
        const wrapper = table.closest(".table-scroll");
        const wRect = wrapper ? wrapper.getBoundingClientRect() : null;
        const tRect = table.getBoundingClientRect();
        return {
          wrapped: !!wrapper,
          wrapperRight: wRect ? Math.round(wRect.right) : null,
          wrapperClientWidth: wrapper ? wrapper.clientWidth : null,
          wrapperScrollWidth: wrapper ? wrapper.scrollWidth : null,
          tableWidth: Math.round(tRect.width),
          tableHeight: Math.round(tRect.height),
        };
      });
      return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        proseRight: Math.round(proseRect.right),
        proseWidth: Math.round(proseRect.width),
        tocLeft: tocRect ? Math.round(tocRect.left) : null,
        tables,
      };
    })()`);

    console.log(`[${name} ${width}x${height}]`, JSON.stringify(metrics));

    assert(
      metrics.docScrollWidth <= metrics.innerWidth,
      `${name}: 页面发生横向溢出 docScrollWidth=${metrics.docScrollWidth} > innerWidth=${metrics.innerWidth}`,
    );
    assert.equal(metrics.tables.length, 2, `${name}: 应渲染 2 张表格`);

    for (const [idx, tbl] of metrics.tables.entries()) {
      assert.equal(tbl.wrapped, true, `${name} table[${idx}] 必须被 .table-scroll 包裹`);
      assert(
        tbl.wrapperRight <= metrics.proseRight + 1,
        `${name} table[${idx}] 超出 .prose 右边界: ${tbl.wrapperRight} > ${metrics.proseRight}`,
      );
      if (metrics.tocLeft !== null) {
        assert(
          tbl.wrapperRight <= metrics.tocLeft,
          `${name} table[${idx}] 与右侧 TOC 重叠: ${tbl.wrapperRight} > ${metrics.tocLeft}`,
        );
      }
    }

    if (!mobile) {
      // 3 列原生 HTML 表格在桌面端应自然折行，无需横向滚动
      const htmlTable = metrics.tables[0];
      assert(
        htmlTable.wrapperScrollWidth <= htmlTable.wrapperClientWidth + 1,
        `桌面端 3 列普通表格不应产生横向滚动: scrollWidth=${htmlTable.wrapperScrollWidth}, clientWidth=${htmlTable.wrapperClientWidth}`,
      );
    }

    // 10 列宽表格在窄屏移动端应由 .table-scroll 内部横向滚动承接
    if (mobile) {
      const wideTable = metrics.tables[1];
      assert(
        wideTable.wrapperScrollWidth > wideTable.wrapperClientWidth,
        `移动端 10 列宽表格应在 .table-scroll 内横向滚动而非被压扁: scrollWidth=${wideTable.wrapperScrollWidth}, clientWidth=${wideTable.wrapperClientWidth}`,
      );
    }
  };

  await checkViewport("desktop", 1280, 800, false);
  await checkViewport("mobile", 375, 812, true);
  console.log("[PASS] 前台博客表格防溢出 CDP 探针全部通过");
} finally {
  if (cdp) cdp.close();
  if (browser) {
    browser.kill();
    await sleep(300);
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  } catch {}
}
