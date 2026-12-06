> **归档声明（已过时）**：本报告编写于 2026-12-06 架构重构之前，其中列举的自动保存跨文章覆写、打开文章竞态、全库 N+1 拉取、浏览器截屏式发布、缺少 Tailwind 配置、单体 server/blog-server.mjs 等核心问题均已解决。请以当前 main 分支源码为准。
# TydoraWeb 代码架构体检报告

> **审查日期**：2026-12-06
> **审查范围**：全仓静态代码分析、依赖与打包产物剖析（esbuild metafile 实测）、状态机与副作用追踪、CSS 层叠冲突审计。
> **结论先行**：`src/Editor/extensions/` 下的 TipTap/Markdown 核心引擎是高价值资产，值得保留；但**外层的 Web 壳（`web/dashboard.tsx`）、发布与博客渲染链路（`handlePublish` → `server/blog-server.mjs`）、样式与构建体系已经严重腐化**——当前线上同时存在**会静默覆盖用户文章的 P0 数据损坏竞态**、**每打几个字拉取全库文章的 N+1 请求风暴**、**发布时把 `{{Hilite}}` 高亮全部抹掉的正则破坏 Bug**，以及 **5.73 MB（其中超过一半是桌面死代码与废图）的畸形打包体积**。

---

## 0. 先说真话：当前仓库最糟糕的 5 件事

1. **P0 数据损坏炸弹（自动保存跨文章覆写）**：`web/dashboard.tsx:319-344` 中，`scheduleSave` 在 700ms 防抖回调里使用 `activeRef.current` 作为目标 slug，而切文章函数 `open(slug)` **既不取消也不 flush 挂起的 `saveTimer`**。结果：你在文章 A 里改了一行字，700ms 内切到文章 B，定时器触发后直接把 **文章 A 的内容 `PUT` 覆盖进了文章 B**。
2. **每停顿 700ms 触发一次全库 N+1 HTTP 风暴**：`web/dashboard.tsx:339-368` 每次自动保存成功都调用 `refresh()` 生成新的 `notes` 数组引用，触发 `useEffect(..., [notes])`，而该 effect 对列表里**每一篇笔记**并发发起 `GET /api/notes/:slug` 重建全库双向链接/标签索引。写一句话停顿 10 次、库里 50 篇文章 = **500 次 HTTP 请求**。
3. **畸形的「浏览器截屏式发布 + 服务端正则手术」架构**：发布文章不是由共享解析器渲染 `.tydora`，而是由浏览器把整个页面的 `document.styleSheets`（**1.52 MB CSS，含 60 个 base64 KaTeX 字体、Dashboard 样式、小红书样式、桌面 `global.css`**）加上一张 **1.29 MB base64 `icon.png`** 打包成 **~2.8 MB** HTML 发给服务端；然后 `server/blog-server.mjs:386-429` 用脆弱正则强行开刀——不仅把 1.29 MB 的图标删掉（白传），第 394 行的 `background(-color)` 正则还**顺手把所有 `{{Hilite}}` 的 `<mark style="background-color:...">` 高亮全部抹白**，并且每篇静态博客页面至今仍内联塞着 **1.52 MB 无法缓存的垃圾 CSS**。
4. **打包体积失控（`bundle.js` 4.25 MB + `bundle.css` 1.48 MB = 5.73 MB）**：
   - 单单一张从未在前台显示过的 `src/assets/icon.png?inline` 就占了 **`bundle.js` 的 1,286 KB（近 30%）**；
   - 为了从 `src/export/exporters.ts` 导入一个 `buildHtmlDoc`，顺带把完全没用到的 **`jspdf`（332.6 KB）+ `canvg`/`pako`/`core-js`（175.8 KB）+ `html2canvas`（200.9 KB）+ 全量 `highlight.js`（166.1 KB）** 整包打进前端（合计 ~875 KB 死代码）；
   - 整套桌面多语言 `i18next` + 1400 行 `zh-CN.json`/`en-US.json`（~179 KB）只服务极少数编辑器内置文案，而 Web 壳全部硬编码中文；
   - `build.mjs` 把 KaTeX 的 `.woff/.woff2/.ttf/.eot` 四套字体全部 dataurl 内联进 `bundle.css`，单这一项就膨胀到 **1,424.6 KB**。
5. **Tailwind 构建已断裂 + 桌面 CSS 跨界污染**：根目录根本没有 `tailwind.config.*`，`npm run tw` 无法复现当前的 `web/tw.css` 与 `server/blog-shell.css`（两份都是手工冻结的 1 行快照）；同时引入了桌面 Tauri 的 `src/global.css`（强制 `html, body { font-size: 14px; overflow: hidden }` 和 `#root { border-radius: 12px }`），导致 Dashboard 所有 Tailwind `rem` 尺寸被静默缩小 12.5%，逼得博客服务端用满屏 `!important` 去擦屁股。

---

## 1. 文件膨胀与职责耦合

### 1.1 全仓超过 300 行的代码/样式/语言文件清单

排除 `node_modules`、`web/dist`、`package-lock.json`、`archive/` 历史截图与干跑 JSON 后，仓库内共 **22 个文件达到或超过 300 行**：

| 行数 | 体积 | 文件路径 | 所属层 | 架构诊断 |
| ---: | ---: | --- | --- | --- |
| 3,614 | 96.5 KB | [`src/Editor/theme.css`](src/Editor/theme.css) | 编辑器样式 | 桌面整包拷贝，含大量 Web 不用的 mermaid/frontmatter/mindmap/macOS 规则 |
| 1,401 | 59.3 KB | [`src/i18n/locales/en-US.json`](src/i18n/locales/en-US.json) | 桌面国际化 | 覆盖桌面白板/脑图/终端/更新器，Web 实际使用不足 2% |
| 1,401 | 59.2 KB | [`src/i18n/locales/zh-CN.json`](src/i18n/locales/zh-CN.json) | 桌面国际化 | 同上，直接打进 `bundle.js` 68.1 KB |
| 1,169 | 41.9 KB | [`src/export/exporters.ts`](src/export/exporters.ts) | 导出巨石 | Web 只用第 61 行的 `buildHtmlDoc`，却强耦合了 PDF/PNG/微信公众号导出 |
| 1,059 | 56.6 KB | [`src/Editor/extensions/ruby.ts`](src/Editor/extensions/ruby.ts) | 编辑器核心 | 高复杂度合理资产（注音解析/序列化/光标展开状态机），建议仅按职责拆子模块 |
| 992 | 43.5 KB | [`src/export/xiaohongshu/render.ts`](src/export/xiaohongshu/render.ts) | 小红书导出 | 混杂样式注入、DOM 分页、封面绘制与 `html-to-image` 栅格化，体积偏大 |
| **939** | **60.8 KB** | [`web/dashboard.tsx`](web/dashboard.tsx) | **Web 主壳** | **全仓最严重的 God Component，必须推倒重写** |
| 620 | 23.8 KB | [`src/Editor/extensions/math.ts`](src/Editor/extensions/math.ts) | 编辑器核心 | 含粘贴 HTML/Text 预处理、块/行内公式扩展，可保留 |
| 620 | 14.1 KB | [`src/export/xiaohongshu/XhsPreviewPanel.css`](src/export/xiaohongshu/XhsPreviewPanel.css) | 小红书样式 | 含 Web 已砍掉的缩放/全屏/拖拽面板样式 |
| 588 | 19.9 KB | [`src/wikilink/LinkIndexService.ts`](src/wikilink/LinkIndexService.ts) | 索引服务 | 混入大量 `@tauri-apps/plugin-fs` 磁盘扫描死代码，Web 只用内存方法 |
| 559 | 23.7 KB | [`src/Editor/markdown-templates.ts`](src/Editor/markdown-templates.ts) | 编辑器核心 | `{{Ruby}}/{{Color}}/{{Hilite}}/{{Wavy}}` 模板解析单一真相源，核心资产 |
| **558** | **44.5 KB** | [`server/blog-server.mjs`](server/blog-server.mjs) | **服务端+SSG** | **API + 存储 + 鉴权 + 400 行内联 HTML/CSS/JS 字符串拼接 + 正则 HTML 改写** |
| 494 | 18.3 KB | [`src/Editor/extensions/code-block-toolbar.ts`](src/Editor/extensions/code-block-toolbar.ts) | 编辑器扩展 | 命令式 DOM NodeView；仍读桌面 `window.__tydoraCustomCodeThemes` |
| 479 | 20.5 KB | [`src/Editor/extensions/link-source.ts`](src/Editor/extensions/link-source.ts) | 编辑器核心 | 链接源码展开交互，核心资产 |
| 467 | 22.9 KB | [`src/Editor/extensions/template-live.ts`](src/Editor/extensions/template-live.ts) | 编辑器核心 | 输入/粘贴即时模板收拢，核心资产 |
| 457 | 18.1 KB | [`src/export/dom.ts`](src/export/dom.ts) | 导出工具 | 强耦合 Tauri `readFile`/`invoke("fetch_remote_image")` + 1.29 MB `icon.png` |
| **438** | **25.9 KB** | [`web/web-context-menu.tsx`](web/web-context-menu.tsx) | **Web 右键菜单** | **UI、30+ 手写 SVG、命令执行、FileReader 上传、定位与渲染期 `setState` 混杂** |
| 388 | 17.7 KB | [`src/Editor/markdown-position-map.ts`](src/Editor/markdown-position-map.ts) | 编辑器核心 | MD 偏移 ↔ PM 位置映射，核心资产 |
| 370 | 11.3 KB | [`src/Editor/extensions/wiki-link.ts`](src/Editor/extensions/wiki-link.ts) | 编辑器扩展 | 依赖 `LinkIndexService` 与 `window` 自定义事件 |
| 351 | 13.5 KB | [`src/Editor/TableFloatingToolbar.tsx`](src/Editor/TableFloatingToolbar.tsx) | 编辑器浮栏 | 含 Bug（始终改写全文第一个表格、ref 复用冲突）且强绑 `react-i18next` |
| 321 | 15.4 KB | [`src/Editor/useSmoothCaret.ts`](src/Editor/useSmoothCaret.ts) | 编辑器交互 | 自绘平滑光标，经过大量踩坑沉淀，可保留 |
| 320 | 11.1 KB | [`src/tags/TagIndexService.ts`](src/tags/TagIndexService.ts) | 索引服务 | 混入 `@tauri-apps/plugin-fs` 磁盘遍历死代码，Web 只用内存方法 |

### 1.2 职责严重耦合的典型组件剖析

1. **[`web/dashboard.tsx`](web/dashboard.tsx)（939 行）—— 教科书级「上帝组件」**
   单个函数组件塞进了 **32 个 `useState`、12 个 `useEffect`、10 个 `useRef`**，强行把至少 **9 个正交职责** 揉成一团：
   - **网络与鉴权层**（L54-83）：硬编码 `DEV` 路径判断、`window.prompt` 索要 Token、游客 UUID 生成、无类型 `api()` 封装、`window.__blogAssetsBase` 全局副作用；
   - **文档状态与自动保存引擎**（L132-136, L314-347, L401）：列表拉取、文章切换、700ms 自动保存定时器；
   - **全库双链/标签索引编排**（L350-400）：在 UI 组件里直接拉取全库文件并驱动全局单例 `LinkIndexService`/`TagIndexService`；
   - **侧栏物理拖拽手势**（L161-236）：75 行鼠标事件状态机 + `localStorage` 持久化；
   - **光标与滚动条跨会话恢复**（L255-306）：50ms 轮询 DOM 的恢复器 + `beforeunload` 监听；
   - **编辑器桥接与格式化命令**（L451-562）：通过 `document.querySelectorAll(".ProseMirror")` 反向抓取 `(el as any).editor`，重复实现了源码模式和 WYSIWYM 模式的格式化分支；
   - **查找/替换引擎**（L480-528）：直接操作 `md` 字符串并命令式调用 `liveEditor().commands.setContent(next)`；
   - **发布与导出管线**（L460-478, L570-606）：直接在点击事件里做 DOM 克隆、Canvas 注音重测、离屏创建临时 TipTap `Editor`、抓取全页面 CSS、调用 `buildHtmlDoc` 并发起发布；
   - **所有 UI 视图**（L609-937）：左侧目录树/过滤列表、顶栏、格式工具栏 + 颜色弹层、双编辑器挂载、查找浮框、双链弹层、标签弹层、右侧大纲/属性抽屉、删除确认弹窗、Toast 队列。

2. **[`server/blog-server.mjs`](server/blog-server.mjs)（558 行）—— API 服务与字符串模板静态站生成器混为一谈**
   - 既是 REST API 服务器（L431-557）和 `.tydora` 文件存储引擎（L58-78），又把整套 v1/v2 博客前台的 HTML、11 个 SVG 图标、90 行 `HEAD_CSS` + 30 行 `BODY_CSS`、前端阅读进度/搜索/切主题原生 JS 全部写死在后端 `.mjs` 的模板字符串里（L80-429）。
   - 更致命的是，`server/blog-server.mjs` 同时承担了**对浏览器产出的完整 HTML 做正则反编译/再封装**（`wrapArticleV2` 与 `POST /api/rebuild`，L386-520）。

3. **[`web/web-context-menu.tsx`](web/web-context-menu.tsx)（438 行）—— 展示、命令、I/O 与菜单状态机混杂**
   - 自写 30 个内联 SVG 图标（L16-48），与项目已安装的 `lucide-react` 完全割裂；
   - 137 行巨大的 `switch (name)` 命令分发器（L97-234）直接调用已废弃的 `document.execCommand("copy")`、`window.prompt`、`navigator.clipboard` 以及 `FileReader.readAsDataURL`（把大图直接塞进 Markdown 变成超长 base64！）；
   - 同时手写淡出定时器、子菜单防抖关闭、视口夹取和键盘拦截。

4. **[`web/web-editor.tsx`](web/web-editor.tsx)（289 行，逼近 300 线）**
   - 顶部的 `MixedListSplit` 扩展、`Image` 宽度与 `/assets/` 路径重写扩展、`Paragraph` 扩展全部内联在组件文件里；
   - 还残留了一套 35 行完全未使用的内联工具栏 UI（L241-275，`showToolbar` 默认为 `true`，但唯一调用方 `dashboard.tsx:799` 写死传 `showToolbar={false}`）；
   - 第 105 行直接向全局泄漏调试句柄 `(window as any).__dbg = { Editor, buildWebExtensions }`。

---

## 2. 核心逻辑复用度（`.tydora` 解析与渲染审计）

**结论：`.tydora` 的格式定义、元数据提取和 Markdown 渲染在 Dashboard 与博客前台之间几乎没有共享核心，存在 5 条彼此割裂的链路，且已产生多个肉眼可见的功能性 Bug。**

### 2.1 当前 5 条割裂的 `.tydora` / Markdown 处理链路

| 链路 | 位置 | 解析/渲染方式 | 与其他链路的分歧 |
| --- | --- | --- | --- |
| 1. 后台即时渲染 | [`web/web-editor.tsx`](web/web-editor.tsx) | TipTap + `buildWebExtensions()` + `RubyMeasure` | 最完整，但依赖浏览器实时 DOM 布局 |
| 2. 后台源码模式 | [`web/web-source-editor.tsx`](web/web-source-editor.tsx) | CodeMirror 6 + `tydoraMarkdownLanguage` | 独立 Lezer 词法解析，仅做高亮 |
| 3. 后台发布 HTML | [`web/dashboard.tsx:570-590`](web/dashboard.tsx#L570-L590) | WYSIWYM 克隆 live DOM；Source 模式下创建**未挂载 DOM 的 `new Editor()`** → `prepareExportElement()` → `buildHtmlDoc()` | **同一篇文章在 IR 模式点发布 vs 在源码模式点发布，产出的 HTML 不一致！** |
| 4. 小红书卡片导出 | [`web/dashboard.tsx:460-478`](web/dashboard.tsx#L460-L478) → [`src/export/xiaohongshu/render.ts`](src/export/xiaohongshu/render.ts) | `cloneForExport()`（单独写了 canvas 注音去重与测宽补丁）→ `prepareExportElement()` → `inlineImages()` → `html-to-image` | 有注音去重补丁（发布链路没有）；`inlineImages()` 遇到外链图调用 Tauri `invoke` 直接报错 |
| 5. 博客前台壳与列表 | [`server/blog-server.mjs`](server/blog-server.mjs) | **完全无 Markdown 解析器**：正文靠正则改写浏览器传来的 HTML（L386-429）；列表摘要/字数靠自写正则 `cleanMd()`（L130-140） | 破坏高亮、注音摘要抽错字、标签永远为空、字数/TOC 与正文不一致 |

### 2.2 重复实现与不一致引发的具体缺陷

1. **发布流程直接破坏 `{{Hilite}}` 高亮（真实线上 Bug）**
   - `TydoraHighlight`（[`src/Editor/extensions/highlight-ext.ts:110-115`](src/Editor/extensions/highlight-ext.ts#L110-L115)）通过内联 `style="background-color: rgba(...)"` 渲染高亮底色；
   - 而 `server/blog-server.mjs:394` 为了剥离导出容器的固定黑黄背景，对整个正文执行了无差别正则：
     ```js
     body = body.replace(/style="([^"]*)"/g, (m, s) => 'style="' + s.replace(/background(-color)?:[^;]+;?/g, "") + '"');
     ```
   - **后果**：文章里所有 `{{Hilite|...|文字}}` 的 `<mark>` 背景色在发布到 v2 博客前台后**全部被清零消失**。

2. **博客前台「标签筛选」功能是空壳**
   - Dashboard 有完整的 `TagIndexService` + `extractTagsFromContent()`（[`src/tags/TagIndexService.ts:29-57`](src/tags/TagIndexService.ts#L29-L57)），能解析 frontmatter 和 `#tag`；
   - 但 `server/blog-server.mjs:104`（`regenIndex`）和 `415`（`wrapArticleV2`）直接写死了 **`tags = []`**，导致首页的 `#tag-filter` 筛选条和文章头部的标签区域**永远为空**。

3. **首页摘要正则 `cleanMd` 把 `{{Ruby|漢字|かんじ}}` 抽成读音而非本体**
   - [`server/blog-server.mjs:132`](server/blog-server.mjs#L132)：
     ```js
     .replace(/\{\{(?:[^{}|]*\|)*([^{}|]*)\}\}/g, "$1")
     ```
   - 这个正则对 `{{Color|red|文字}}`、`{{Wavy|||文字}}` 取最后一段是对的，但对 `{{Ruby|漢字|かんじ}}`（本体在第二段、读音在最后一段），会把正文的 `漢字` **替换成假名读音 `かんじ`** 出现在首页摘要里！

4. **大纲（TOC）与字数统计在三处各有各的算法**
   - **Dashboard 右侧大纲**（[`web/dashboard.tsx:444-448`](web/dashboard.tsx#L444-L448)）：直接对原始 `md` 跑 `/^(#{1,3})\s+(.+)$/gm`，会**把代码块里的 `# 注释` 误识别成标题**，且包含 `H1`；
   - **博客文章页目录**（[`server/blog-server.mjs:397`](server/blog-server.mjs#L397)）：在 HTML 里正则匹配 `<h([23])...>`，只认 `H2/H3` 且不含代码块；
   - **字数统计**：首页卡片对 `cleanMd(d.body)` 计数（L108），文章页对 `stripTags(body)` 计数（L409）——同一篇文章在首页和详情页显示**两个不同的字数**。

5. **工具栏与右键菜单使用两套冲突的调色板与语法**
   - `web/dashboard.tsx:118-119, 769, 780` 硬编码了 12 个 OneDark/TokyoNight `#hex` 颜色，点击后直接插入 `{{Color|#f6d679|彩色文字}}` 与 `{{Hilite|#f6d679|高亮文字}}`（违反 `AGENTS.md` 第 6 条推荐的语义 `id` 约定）；
   - `web/web-context-menu.tsx:350-357` 使用的是 `TEXT_COLORS` / `HIGHLIGHT_COLORS`（6 色语义调色板，序列化为 `{{Color|red|...}}` / `{{Hilite|yellow|...}}`）；
   - 顶栏点颜色永远只插入硬编码占位词 `"彩色文字"` / `"高亮文字"`，甚至**不会把当前选中的文字染色**（选区会被直接覆盖成占位词！）。

6. **`.tydora` 信封结构没有共享契约**
   - 服务端在 `blog-server.mjs:58-63, 471-476` 维护 `{ format: "tydora", version: 1, title, created, updated, body }`；
   - 前端 `handleExport`（`dashboard.tsx:596-602`）手写一份拼装，且因 `GET /api/notes/:slug` 未返回 `created`/`updated`，导出时直接把 `created` 伪造为 `Date.now()`，丢失原始创建时间。

7. **发布链路还顺带隐藏了 HTML 注入 / 重建脆性风险**
   - `blog-server.mjs:392` 无条件删掉正文里**第一个 `<h1>`**，若作者正文没有用 H1 写标题而是在文中用了 H1 章节，会凭空丢掉章节标题；
   - `blog-server.mjs:509` 在 `POST /api/rebuild` 中用 `.replace(/<\/pre><\/div>/g, "</pre>")` 剥离旧代码卡片壳，是极脆的全局正则，任何紧贴 `</pre>` 结束的 `</div>` 都会被破坏 DOM 闭合；
   - `blog-server.mjs:314` 直接把 `JSON.stringify` 插入 `<script>window.__blogIndex=${indexJson};</script>` 且未转义 `</script>`（`</` → `<\/`）；L329 的 `onclick="location.href=encodeURI('${BASE}/${p.slug}.html')"` 在 `slug` 含单引号 `'` 时可直接闭合 JS 字符串造成 XSS。

---

## 3. 状态管理与副作用风险（`useEffect` 深度排查）

全仓共检查 38 处 `useEffect` / `useLayoutEffect`。以下是按严重级别排序的真实竞态、性能风暴与状态撕裂点：

### P0（数据损坏级）

1. **自动保存跨文章覆写竞态** — [`web/dashboard.tsx:319-344`](web/dashboard.tsx#L319-L344)
   ```ts
   const open = useCallback(async (slug: string) => {
     capturePos(activeRef.current, modeRef.current);
     const n = await api("GET", encodeURI("/api/notes/" + slug));
     setActive(slug); setMd(n.md); setTitle(n.title);
   }, []);

   const scheduleSave = useCallback((nextMd: string, nextTitle?: string) => {
     ...
     saveTimer.current = window.setTimeout(async () => {
       await api("PUT", encodeURI("/api/notes/" + activeRef.current), { title: nextTitle ?? titleRef.current, md: nextMd });
   ```
   - **触发路径**：编辑文章 A → `saveTimer` 挂起 700ms（闭包捕获了文章 A 的 `nextMd`）→ 700ms 内点击左侧切到文章 B → `open(B)` 立即将 `activeRef.current` 更新为 `B` → 定时器到期 → 向 **`/api/notes/B` 写入文章 A 的正文和文章 B 的标题**！
   - **附加缺陷**：删除文章（`handleDelete`）、页面卸载（`beforeunload`）同样没有清理或 flush `saveTimer.current`；删完文章后挂起的保存甚至可能把刚删掉的文章重新写回服务器。

2. **文章切换无请求序号 / `AbortController` 竞态** — [`web/dashboard.tsx:319-323`](web/dashboard.tsx#L319-L323)
   - 快速连点侧栏文章 A → B，若网络抖动导致 `GET /api/notes/A` 晚于 `GET /api/notes/B` 返回，界面会被静默回滚成文章 A，且若此时已有编辑或自动保存触发，会叠加上述跨文章覆写风险。

### P1（性能风暴与隐蔽失控）

3. **全库 N+1 HTTP 拉取风暴（每次自动保存触发一次）** — [`web/dashboard.tsx:337-368`](web/dashboard.tsx#L337-L368)
   - `scheduleSave` 保存完调用 `refresh()` → `setNotes(list)` 产生新数组引用；
   - `useEffect(..., [notes])`（L351-368）监听 `[notes]`：
     ```ts
     const full = await Promise.all(notes.map(async (n) => {
       if ((n as any).md) return n; // GET /api/notes 永远不返回 md，此判断恒假！
       try { return await api("GET", encodeURI("/api/notes/" + n.slug)); } catch { return n; }
     }));
     ```
   - **后果**：每次敲字停顿 700ms，就清空全内存 `LinkIndexService`/`TagIndexService`，再**把整个 vault 里每一篇文章全部重新 GET 一遍**。文章数一上百，服务器 I/O、浏览器并发连接、GC 全部被打爆。
   - **附带 Bug**：`TagIndexService` / `LinkIndexService` 是非响应式全局单例，L839-860 在 JSX 渲染期间直接调用 `LinkIndexService.getBacklinks(title)`、`TagIndexService.getAllTags()`——索引异步重建完成后**并不会触发 React 重渲染**，所以刚打开页面点开反链/标签面板大概率看到空的「无」，直到下一次无关 state 变化才会突然蹦出来。

4. **50ms DOM 轮询强抢光标与滚动位置** — [`web/dashboard.tsx:279-306`](web/dashboard.tsx#L279-L306)
   - 切换文章或模式时启动 `setInterval(..., 50)`（最多 40 次 = 2 秒），不断探查 `liveEditor()`（靠 `document.querySelectorAll(".ProseMirror")` 找 DOM 挂载的 `.editor` 属性）并强制 `setTextSelection` + 覆写 `scrollTop`。
   - **风险**：如果用户在恢复前已经点击或滚动，或文章切换时旧的 `WebEditor` 尚未完全卸载、`liveEditor()` 误命中旧节点，就会出现光标跳回旧位或写到旧实例上的竞态。

### P2（受控/非受控撕裂与状态失同步）

5. **`WebEditor` 忽略 `editable` 和 `value` 的后续更新** — [`web/web-editor.tsx:218-226`](web/web-editor.tsx#L218-L226)
   - `useEditor({ editable, content: value })` 只在首次挂载时消费 `editable` 和 `value`。
   - **后果 1**：如果初始进入 `?file=xxx` 时 `notes` 与 `cur` 尚未就绪或 `readOnly` 状态动态翻转，`editor.setEditable(!readOnly)` **永远不会被调用**；
   - **后果 2**：`dashboard.tsx:504` 的查找替换不得不绕开 React 数据流，命令式强调 `liveEditor()?.commands.setContent(next)`。

6. **`WebSourceEditor` 的 `readOnly` 冻结在首帧 + 同步回路隐患** — [`web/web-source-editor.tsx:74-104`](web/web-source-editor.tsx#L74-L104)
   - `EditorView` 创建的 `useEffect` 依赖是 `[]`，`readOnly` 变更后不生效（没有用 CodeMirror `Compartment` reconfigure）；
   - L99-104 同步外部 `value` 时执行全量 `v.dispatch({ changes: ... })`，未打 annotation 标记，因此 L90 的 `updateListener` 会再次回调 `onChangeRef.current(...)` 触发一轮多余的 `setMd` + `scheduleSave`（甚至在只读切换/替换场景下误触发「保存中...」）。

7. **`TableFloatingToolbar` 改错表格 + ref 冲突** — [`src/Editor/TableFloatingToolbar.tsx:46-56, 146-156, 262, 298`](src/Editor/TableFloatingToolbar.tsx#L46-L56)
   - `handleResizeTable` 序列化整篇 Markdown 后从第 0 行起找第一个 `|` 开头的表格来替换——**如果文章有多个表格，调整第 2 个表格会直接改写第 1 个表格**；
   - `gridPickerRef` 同时挂在了父容器（L298）和子浮层（L262）上，造成 ref 覆盖；且 L147-151 用 `&&` 要求三个 ref 同时存在才关闭，逻辑脆弱。

### P3（React 19 反模式与隐性抖动）

8. **`WebContextMenu` 在 Render 期间同步 `setState` 与读写 Ref** — [`web/web-context-menu.tsx:318-325`](web/web-context-menu.tsx#L318-L325)
   - 直接在组件函数体（渲染阶段）读写 `prevPos.current`、`lastOpenAt.current` 并调用 `setClosing(false)` / `setSkipAnim(rapid)`，违反 React 19 严格模式纯渲染约定。
   - L261-272 的 `useEffect([activeSubmenu, submenuPos])` 内部调用 `setSubmenuPos({ x, y })`，用 `getBoundingClientRect()` 浮点数与整数坐标直接 `!==` 比较，窄屏或非整数 DPR 下存在微抖动/二次重排风险。

9. **零散的全局 `window` 事件总线与幽灵快捷键**
   - 编辑器与 Web 壳之间通过至少 8 个无类型 `window.addEventListener` / `CustomEvent` 通信（`wiki-link-click`、`tag-click`、`wiki-link-trigger`、`tag-trigger`、`table-toolbar-show`、`table-toolbar-hide`、`underline-style-changed`、`tydora:caret-sync`），缺乏统一契约与生命周期管理；
   - 左侧栏底部（`dashboard.tsx:664`）显示了 `<kbd>⌘ \</kbd>` 快捷键提示，但全仓根本没有绑定 `Cmd/Ctrl + \`。

---

## 4. 死代码、依赖膨胀与样式污染

### 4.1 打包产物体积剖析（`esbuild` metafile 实测）

当前执行 `build.mjs` 同等配置产出：
- **`bundle.js`：4,356.6 KB（4.25 MB，已 minify）**
- **`bundle.css`：1,520.6 KB（1.48 MB，已 minify）**
- **首屏静态资源总计：5.73 MB**（一个自用 Markdown 博客后台竟然比大部分重型 IDE 还重）。

以下是 `bundle.js` 与 `bundle.css` 中**最触目惊心的死代码/废载荷账单**：

| 载荷来源 | 打包后体积 | 为什么进了包？ | Web 是否真正需要？ |
| --- | ---: | --- | --- |
| `src/assets/icon.png?inline` | **1,286.0 KB** | `src/export/dom.ts:4` 静态导入，仅用于 `createExportHeader()` | **完全不需要**（v2 发布时 `blog-server.mjs:391` 直接正则删掉了！） |
| `jspdf` + `canvg` + `pako` + `core-js` | **~508.4 KB** | `dashboard.tsx:23` 只 import `buildHtmlDoc`，但 `exporters.ts:3` 顶层 import `jsPDF` 未被 esbuild tree-shake 掉 | **0 调用，100% 死代码** |
| `html2canvas` | **200.9 KB** | `exporters.ts:2` 顶层 import；小红书实际用的是 `html-to-image`（12.8 KB） | **0 调用，100% 死代码** |
| `highlight.js`（全量） | **166.1 KB** | `exporters.ts:4` 仅给未使用的 `buildWechatHtml` 用；编辑器用的是 `lowlight` | **0 调用，100% 死代码** |
| `i18next` + `react-i18next` + `zh-CN.json` + `en-US.json` | **179.4 KB** | 仅 `toc.ts` 与 `TableFloatingToolbar.tsx` 引用了极少量 key | **严重过重**（整套桌面 1400 行词典陪跑） |
| `@tauri-apps/api` + `@tauri-apps/plugin-fs` | **3.4 KB**（+ 潜在运行崩溃） | `dom.ts`、`LinkIndexService.ts`、`TagIndexService.ts`、`vault-file-scanner.ts` 残留桌面 import | **Web 不可用**（`dom.ts:163` 在外链图小红书导出时会直接抛异常！） |
| `katex/dist/katex.min.css`（全量 4 格式字体 dataurl） | **1,424.6 KB**（在 `bundle.css`） | `build.mjs:23` 把 `.woff/.woff2/.ttf/.eot` 全设为 `dataurl` loader | **极端浪费**（现代浏览器只需 `.woff2` 静态文件按需加载，约 ~250 KB 且可长期缓存；更不该被 inline 塞进每篇博客文章！） |

> **一句话结论**：只把上述死依赖和 1.29 MB 废图切掉、KaTeX 字体改为独立 `.woff2` 文件，**`bundle.js` 可立刻从 4.25 MB 砍到 ~1.8 MB（降幅 >55%），`bundle.css` 从 1.48 MB 砍到 ~80 KB（降幅 ~95%），单篇静态博客 HTML 体积下降 >90%**。

### 4.2 未使用的文件、依赖与工程卫生问题

1. **明确未使用的 npm 依赖（`package.json`）**
   - `@tiptap/extensions`（`dependencies`）：全仓 **0 处 import**，只在 `postinstall` 里被 `scripts/patch-tiptap-focus.mjs` 打补丁；
   - `vite`（`devDependencies`）：全仓无 `vite.config.*`，实际构建走 `esbuild`（`build.mjs`）；
   - `jspdf`、`html2canvas`、`highlight.js`、`@tauri-apps/api`、`@tauri-apps/plugin-fs`：Web 运行时实际无有效用途（见 4.1）。

2. **死代码文件与仓库杂物**
   - [`src/vite-env.d.ts`](src/vite-env.d.ts)：无引用、项目未用 Vite；
   - [`src/services/vault-file-scanner.ts`](src/services/vault-file-scanner.ts)（80 行）：纯 Tauri `readDir` 文件扫描器，仅被 `LinkIndexService` / `TagIndexService` 中 Web 从未调用的桌面方法 import；
   - [`web/web-editor.tsx:241-275`](web/web-editor.tsx#L241-L275)：`showToolbar` 内联简陋工具栏，永远不会渲染；
   - [`server/themes.css`](server/themes.css)：与 [`src/themes.css`](src/themes.css) 逐字节完全重复的副本，且两份文件的顶部中文注释均已出现 UTF-8/GBK 编码乱码（`/* ========== 涓婚 CSS 鍙橀噺 ========== */`）；
   - [`scripts/pin-deps.mjs:6,15`](scripts/pin-deps.mjs#L6-L15)：硬编码了开发者个人机器绝对路径 `D:\workspace\Tydora` 和 `C:\Users\lenovo\AppData\Local\Temp\tydora-web-demo`；
   - [`web/index.html:7,18`](web/index.html#L7-L18)：写死手工缓存版本号 `?v=20261205a`，没有构建期 content-hash；
   - [`probes/`](probes/)（72 个一次性 CDP 探测脚本）与 [`archive/`](archive/)（33 个文件 / 2.08 MB 截图与一次性迁移脚本）堆积在主仓库根目录，建议按需清理或迁出主开发视野；
   - 注释与实现严重漂移：`web/dashboard.tsx:3` 仍写着「源码 = textarea 双向同步」（实际已换 CodeMirror 6）；`web/web-editor.tsx:2-3` 仍写着「砍 wikilink、tag、搜索高亮、代码块/表格浮动工具栏、Toc」（实际全部加回来了）。

### 4.3 全局 CSS 与 Tailwind / 内联样式冲突点

当前样式层处于**「6 层样式互殴 + 缺失构建配置」**的失控状态（`web/entry.tsx:4-13`）：

```
web/tw.css (Tailwind preflight + 手工快照 utilities)
  → src/themes.css (CSS 变量)
  → src/global.css (桌面 Tauri 全局重置 & 窗口圆角)
  → src/Editor/theme.css (3,614 行桌面编辑器样式)
  → WikiLink.css / Tag.css (合计 26 个 !important)
  → katex.min.css (1.42 MB 内联字体)
  → web/web.css (给 Tailwind preflight 和桌面样式打补丁)
  → + 运行时 JS 动态注入: export-typography.ts / render.ts 的 <style>
  → + 发布后 server/blog-server.mjs 的 HEAD_CSS + BODY_CSS (!important 反覆盖)
```

具体冲突清单：

1. **Tailwind 配置缺失，`npm run tw` 实质已坏**：项目没有 `tailwind.config.js`，`web/tw.css`（13.6 KB）和 `server/blog-shell.css`（12.6 KB）是两份彼此独立的 1 行编译快照。`web/web.css:15` 甚至被迫手写 `button:hover > .mode-tip { opacity: 1; }`，因为快照里缺少 `group-hover` 工具类。以后在 JSX 里随便加一个新 Tailwind 类名（如 `w-96`、`gap-6`），**不会生效**。
2. **`src/global.css` 与 Tailwind 的 `rem` 基准值及重置冲突**：
   - `src/global.css:27` 强设 `html, body { font-size: 14px; overflow: hidden; }`，导致 Dashboard 里全部基于 16px 设计的 Tailwind `rem` 工具类缩水 12.5%；
   - `src/global.css:12-18` 的 `*, *::before, *::after { margin: 0; padding: 0; }` 在 `tw.css` 之后加载，虽然优先级 `0,0,0` 低于 Tailwind 工具类 `0,1,0`，但直接踩扁了编辑器/浏览器默认排版；
   - `src/global.css:32-39` 把 Tauri 桌面无边框窗口的 `#root { border-radius: 12px; overflow: clip; }` 带进了网页端；
   - `src/global.css:49-132` 整整 80 行都是 `html.platform-macos / platform-windows / platform-linux` 红绿灯和窗口控制按钮死规则。
3. **Tailwind Preflight 破坏编辑器列表样式，被迫二次打补丁**：`web/tw.css` 的 preflight 把 `ul, ol` 重置为 `list-style: none`，导致编辑器列表圆点/编号消失，于是 `web/web.css:18-27` 又手工重写了一套 `list-style: disc/circle/square/decimal/...` 去救火。
4. **`!important` 升级军备竞赛**：
   - `src/wikilink/WikiLink.css`（68 行里 **11 个 `!important`**）与 `src/tags/Tag.css`（56 行里 **15 个 `!important`**）用大量 `!important` 覆盖主题样式；
   - `server/blog-server.mjs` 因为把 `global.css` 和 `Editor/theme.css` 全量烘焙进了文章页，被迫在 `HEAD_CSS` 和 `BODY_CSS` 中用 **11 个 `!important`**（L163-167, L243-244）硬压回 `font-size: 16px`、`overflow: auto`、`background: transparent`。
5. **三套重复的文章排版样式维护点**：同一套标题/链接/列表/注音/代码块排版同时存在于 `src/Editor/theme.css`、`src/export/export-typography.ts`（注释还提醒「必须手工与 `theme.css` 同步」）和 `server/blog-server.mjs`（`BODY_CSS`），改一处必漂移另外两处。
6. **硬编码颜色与 CSS 变量混用**：`dashboard.tsx` 中大量出现 `bg-[#9ece6a]`、`COLORS`/`HILITES` 十六进制字面量，与 `var(--accent)` 主题系统混写，切换到浅色主题或新主题时会立刻露出破绽。

---

## 5. 重构 vs 重写建议

不要对 `web/dashboard.tsx` 和 `server/blog-server.mjs` 继续打补丁了——它们的耦合度与隐蔽 Bug 密度已经超过「小修小补」的临界点。正确的策略是：**保核心（编辑器引擎）、拆边界（去 Tauri/去死包）、重写壳（Dashboard + 发布与博客生成链路）**。

### 5.1 模块处置矩阵

| 类别 | 模块 / 文件 | 建议 | 理由 |
| --- | --- | --- | --- |
| **🟢 保留复用** | `src/Editor/extensions/`（`ruby.ts`, `math.ts`, `underline.ts`, `text-color.ts`, `highlight-ext.ts`, `callout.ts`, `link-source.ts`, `template-live.ts`, `markdown-setup.ts`, `strip-style.ts`, `hardbreak-cleanup.ts`, `search-highlight.ts`, `toc.ts`, `wiki-link.ts`, `tag.ts`）<br>`src/Editor/markdown-templates.ts`, `markdown-language.ts`, `markdown-search.ts`, `markdown-position-map.ts`, `ruby-measure.ts`, `useSmoothCaret.ts`<br>`patches/tiptap-markdown+0.9.0.patch` | **原样保留，封装为 `packages/editor-core`** | 这些文件沉淀了「序列化逐字节一致」和复杂 IME/注音/数学/模板交互的核心壁垒，**推倒重写代价极高且极易引入序列化回归**。只需剔除其中的桌面假设（如 `toc.ts` 去掉重型 `i18next` 依赖）。 |
| **🟡 手术重构** | `src/wikilink/LinkIndexService.ts`、`src/tags/TagIndexService.ts` | **剥离 Tauri，拆成纯内存索引 + 可订阅 store** | 删掉 `@tauri-apps/plugin-fs` 与 `vault-file-scanner.ts`；支持增量单篇更新 `upsertNote(slug, title, md)` / `removeNote(slug)`，彻底根除全库 N+1 拉取；提供 `subscribe()` 让 React 自动响应更新。 |
| **🟡 手术重构** | `src/export/dom.ts`、`src/export/exporters.ts`、`src/export/xiaohongshu/*` | **拆分精简** | 删掉 `jspdf` / `html2canvas` / `highlight.js` / 1.29MB `icon.png` / Tauri `invoke`；`exporters.ts` 仅保留纯 HTML 组装（如果仍需）；小红书图片内联走浏览器 `fetch` 或同源后端代理端点 `/api/proxy-image`。 |
| **🟡 手术重构** | `web/web-editor.tsx`、`web/web-source-editor.tsx`、`src/Editor/TableFloatingToolbar.tsx` | **重构为规范组件接口** | `WebEditor` 暴露 `forwardRef` 命令句柄（彻底干掉 `liveEditor()` DOM 嗅探与 `window.__dbg`），补齐 `editable` 动态同步与受控外部更新；`WebSourceEditor` 用 CM6 `Compartment` 响应 `readOnly`；修复 `TableFloatingToolbar` 定位当前表格（基于 PM 选区节点位置而非全文正则找第一个表格）。 |
| **🔴 推倒重写** | **`web/dashboard.tsx`** | **直接推倒重写** | 939 行巨型组件，存在 P0 跨文章覆写竞态、N+1 风暴、32 个杂乱 state。重拆为独立 API client + AutoSave 状态机（按 `slug` 绑定、切文自动 flush/cancel、`AbortController`）+ 轻量 Store（Zustand 或 reducer context）+ 清晰子组件。 |
| **🔴 推倒重写** | **`server/blog-server.mjs`（静态站渲染与发布部分）** | **推倒重写发布管线与前台模板** | 彻底废除「浏览器抓 1.5MB CSS 上传 + 服务端正则手术」；改为：**`.tydora` 单一真相源 → 共享 Markdown/模板渲染器（markdown-it + 共享 `markdown-templates` 规则 + KaTeX + highlight）在服务端或构建脚本直接产出干净 HTML**，外链独立可缓存的 `blog.css` + `katex.css`（分离 `.woff2` 字体），统一标签、摘要、字数与 TOC 口径，彻底修复高亮丢失和 XSS 风险。 |
| **🔴 推倒重写** | **`web/web-context-menu.tsx`** | **重写** | 删除 30 个重复手写 SVG（统一用 `lucide-react`）、删除 render 期 `setState`、删除 `execCommand` 与 base64 塞图（改为走 `/api/assets` 上传）、与顶部工具栏共享同一份 Command Registry 与语义调色板。 |
| **🔴 推倒重建** | **构建与 CSS 体系**（`build.mjs`、`web/tw.css`、`server/blog-shell.css`、`src/global.css`） | **重建为标准 Vite + Tailwind 配置** | `vite` 本就躺在 `devDependencies` 里！改用 Vite（或带 content-hash + 字体独立输出的 esbuild）+ 正式 `tailwind.config.ts`；删掉 `src/global.css` 桌面窗口样式；从 `Editor/theme.css` 剥离死选择器并抽出一份前后台共用的 `prose.css`；`themes.css` 单一来源（消除 `src/` 与 `server/` 双份拷贝与乱码）。 |

### 5.2 推荐的新目录结构

兼顾现有 `AGENTS.md` 中的单仓库 `git clone` 部署模型（无需拆成多仓，保持 `/opt/TydoraWeb` 一键 `npm run build`）：

```text
TydoraWeb/
├── shared/                          # 前后端共享的纯 TS 领域层（零 DOM / 零 Tauri 依赖）
│   ├── tydora-format.ts             # .tydora v1 schema、校验、读写封装、摘要/字数/TOC/标签提取
│   ├── palette.ts                   # 唯一语义调色板（TEXT_COLORS / HIGHLIGHT_COLORS），顶栏/右键/渲染共用
│   ├── markdown-templates.ts        # 迁自 src/Editor/markdown-templates.ts（纯字符串规则，前后端共用）
│   └── render-html.ts               # 统一的 .tydora → 干净正文 HTML 渲染器（服务端发布/重建直接调用）
│
├── editor/                          # 从桌面继承的编辑器核心（明确边界，方便未来与桌面 diff 同步）
│   ├── extensions/                  # TipTap 扩展集群（ruby/math/underline/color/hilite/callout/...）
│   ├── components/
│   │   ├── RichEditor.tsx           # 重构后的 WebEditor（forwardRef 暴露受控句柄，无 DOM 嗅探）
│   │   ├── SourceEditor.tsx         # 重构后的 CodeMirror 6（Compartment 响应 readOnly，无回环 onChange）
│   │   ├── TableFloatingToolbar.tsx # 修复多表格定位 & ref 冲突
│   │   └── ContextMenu.tsx          # 重写后的右键菜单（复用 lucide-react + shared/palette）
│   ├── hooks/
│   │   └── useSmoothCaret.ts
│   ├── styles/
│   │   ├── editor.css               # 精简后的编辑器专属样式（剔除 mermaid/mindmap/frontmatter/macOS）
│   │   └── prose.css                # 编辑器与博客前台**唯一共享**的正文排版样式（终结 3 份漂移）
│   └── services/
│       ├── linkIndex.ts             # 纯内存 + 增量 upsert + 可订阅（彻底去掉 Tauri fs）
│       └── tagIndex.ts              # 纯内存 + 增量 upsert + 可订阅（彻底去掉 Tauri fs）
│
├── web/                             # Dashboard Web 应用壳（彻底拆小，每文件 < 200 行）
│   ├── main.tsx                     # 入口（Vite 构建，自动 content-hash，无手工 ?v=）
│   ├── api/
│   │   └── notesApi.ts              # 强类型 HTTP Client（含 AbortSignal、token/guest 鉴权）
│   ├── state/
│   │   ├── useNoteStore.ts          # 文章列表/当前文档状态 + 请求序号防竞态
│   │   ├── useAutoSave.ts           # 按 slug 绑定的防抖保存机（切文/删文/卸载自动 flush 或 cancel）
│   │   └── useSidebarLayout.ts      # 侧栏拖拽与持久化
│   ├── features/
│   │   ├── sidebar/                 # Sidebar.tsx, NoteTree.tsx, NoteSearchFilter.tsx
│   │   ├── toolbar/                 # EditorToolbar.tsx, HeaderBar.tsx（与右键共用命令表）
│   │   ├── inspector/               # RightDrawer.tsx, OutlinePanel.tsx, MetaSettingsPanel.tsx
│   │   ├── overlays/                # FindReplaceBar.tsx, BacklinksPopover.tsx, TagPopover.tsx, DeleteModal.tsx
│   │   └── xhs/                     # XhsPanel.tsx + 去 Tauri 化后的轻量小红书渲染器
│   └── styles/
│       ├── tokens.css               # 唯一一份主题变量源（替代重复的 src/themes.css 与 server/themes.css）
│       └── app.css                  # Tailwind 入口 + Dashboard 少量自定义样式（无 desktop global.css）
│
├── server/                          # 后端 API 与静态博客生成（拆分职责，每文件 < 200 行）
│   ├── index.mjs                    # HTTP 启动与路由分发
│   ├── vault.mjs                    # .tydora 磁盘读写、原子落盘、slug 安全校验、单次索引接口
│   ├── auth.mjs                     # Token / Guest / Protected 权限中间件
│   └── ssg/                         # 静态博客生成器（不再对浏览器 HTML 做正则手术！）
│       ├── buildPost.mjs            # 调用 shared/render-html.ts 直接从 .tydora 生成静态页
│       ├── templates.mjs            # 首页/归档/关于/文章模板（安全转义 + 共享标签/摘要/TOC）
│       └── assets/                  # 外链静态 CSS/JS（tokens.css + prose.css + blog.css + 独立 katex woff2）
│
├── tailwind.config.ts               # 补齐正式 Tailwind 配置（扫描 web/ 与 server/ssg/）
├── vite.config.ts                   # 替代简陋 build.mjs（自动 tree-shaking、字体分包、content-hash）
└── deploy/                          # 部署脚本（保留现有 prod.sh / dev.sh 模型）
```

### 5.3 建议执行顺序（按投资回报率与止血优先级）

1. **Phase 0 — 立刻止血（1 天，最高 ROI）**：
   - 修复 `dashboard.tsx` 的 P0 自动保存跨文章覆写（切文前 flush/cancel `saveTimer` + 绑定 `slug` + `open()` 加序列号防竞态）；
   - 给服务端加一个 `GET /api/notes?include=meta` 或增量索引更新，**立刻干掉每次保存拉取全库的 N+1 风暴**；
   - 修复 `server/blog-server.mjs:394` 把 `{{Hilite}}` 高亮抹掉的正则（仅清外层容器背景，绝不碰 `<mark>`），并修复 `cleanMd` 对 `{{Ruby|base|rt}}` 抽错字段的问题。
2. **Phase 1 — 依赖瘦身与构建修复（1–2 天）**：
   - 从 `package.json` 和 `src/` 剥离 `@tauri-apps/*`、`jspdf`、`html2canvas`、`highlight.js`、`@tiptap/extensions` 和 1.29 MB `icon.png`；
   - 补齐 `tailwind.config.ts` 与标准 Vite 构建（独立输出 KaTeX `.woff2` 字体和 content-hash 产物），移除 `src/global.css` 桌面污染。
3. **Phase 2 — 推倒重写 `Dashboard` 与 `WebContextMenu`（2–3 天）**：
   - 按 5.2 目录拆解 `dashboard.tsx`，把 `WebEditor` / `WebSourceEditor` 改为干净的 ref 句柄接口，统一顶栏与右键的命令与调色板。
4. **Phase 3 — 重写博客发布与 SSG 管线（2–3 天）**：
   - 抽离 `shared/tydora-format.ts` + `shared/render-html.ts`，让 `POST /api/publish` 和 `POST /api/rebuild` 直接从服务端 `.tydora` 源文件生成静态页并外链可缓存 CSS，彻底告别「2.8 MB 浏览器截屏上传 + 正则开刀」，同时把博客前台的标签筛选、统一字数和统一大纲一次补齐。
