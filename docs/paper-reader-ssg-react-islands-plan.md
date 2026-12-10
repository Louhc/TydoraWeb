# TydoraWeb 前台架构升级计划书

## SSG + React Islands：构建动态论文阅读体验

- 日期：2026-12-10
- 项目仓库：https://github.com/Louhc/TydoraWeb
- 审查基线：`main` / `origin/main` / HEAD = `a2099c34534b18aa2eda65a9735d291e2208d3f17df4da82abfac8cf7f172e27`
- 当前状态：Phase 0、Phase 1、Phase 2、Phase 3、Phase 4、Phase 5、Phase 6 均已完成；代码已提交、推送并部署，Prod/Demo 公网验收通过
- 关联文档：`docs/paper-notes-plan.md` 记录后台论文笔记功能，本计划只覆盖公开前台架构升级

## 项目目标

在保留现有静态博客架构的基础上，引入 React 前台交互能力，实现完整的论文笔记阅读体验，并为未来的动态功能预留合理的扩展空间。

采用 **SSG + React Islands（局部 React 应用）混合架构**：

1. 文章内容仍由 SSG 在发布时生成。
2. 普通博客继续使用现有静态 HTML 和 JavaScript。
3. 论文笔记采用专门的静态页面模板。
4. 在论文笔记页面中挂载独立的 React 阅读器。
5. React 负责 PDF 渲染、分页、缩放、Anchor 定位和阅读交互。
6. 文章正文、标题、元数据及 PaperRef 在服务端生成完整 HTML。
7. 只有真正需要动态交互的区域才加载 React。

不迁移整个博客到 SPA，不引入全站 SSR，不重构现有文章管理系统。本升级是对现有架构的渐进式扩展。

## 阶段执行与汇报规则

严格按 Phase 0 → Phase 6 实施。每个阶段结束后，必须在本计划书对应阶段下新增或更新“完成记录”，如实报告：

1. 完成内容。
2. 修改文件。
3. 关键实现细节。
4. 测试结果。
5. 尚未解决的问题。
6. 下一阶段计划。

只有实际完成并验收的项目才能标记为完成；构建成功不能替代浏览器功能验收。未经当前阶段验收，不擅自把未完成工作标记为完成，也不提前实施后续阶段。无法验证的项目必须明确写出原因。

## 一、目标架构

### 1.1 整体架构

```text
                 Tydora Backend
                       |
                 .tydora Document
                       |
                       v
               Static Site Generator
                       |
             +---------+---------+
             |                   |
             v                   v
       Ordinary Article     Paper Article
             |                   |
             v                   v
        Existing HTML       Paper HTML Template
             |                   |
             v                   v
       Existing JS          React Reader Island
                                 |
                      +----------+----------+
                      |                     |
                      v                     v
                 Notes HTML             PDF.js Viewer
                      |                     |
                      +----------+----------+
                                 |
                                 v
                           Paper Assets
```

### 1.2 三层技术架构

| 层次 | 技术 | 职责 |
|---|---|---|
| 内容层 | `.tydora` + SSG | 文章内容、论文元数据、静态 HTML |
| 交互层 | React + PDF.js | 论文阅读器、定位、分页、缩放 |
| 服务层 | Node.js API | PDF Asset、Range Requests、必要的数据接口 |

普通博客不经过 React 初始化；论文笔记只加载专属 React 阅读器。

### 1.3 React Islands 实现原则

不要把整篇文章放进 React。推荐结构：

```html
<main class="paper-workspace">
  <section class="paper-notes">
    <!-- SSG 直接生成完整笔记正文和 PaperRef 定位链接 -->
  </section>
  <section class="paper-reader">
    <div id="paper-reader-root"></div>
  </section>
</main>
```

- 笔记正文由 SSG 生成，React 不重新请求或渲染整篇文章。
- PaperRef 通过稳定 Anchor ID 与阅读器通信。
- 只有论文笔记页面加载 `paper-reader.js`。
- 空挂载节点使用 `createRoot()`；只有服务端已生成与 React 完全匹配的组件 HTML 时才使用 `hydrateRoot()`。

## 二、Phase 0：代码架构审查

修改代码前检查 `main` 最新源码，重点范围：

- SSG：`server/ssg/builder.mjs`、`server/ssg/templates.mjs`、`server/ssg/assets.mjs`、`shared/render-html.ts`、`server/ssg/styles/blog.css`、`server/ssg/scripts/blog.js`。
- 论文笔记：`shared/paper-format.ts`、`src/Editor/extensions/paper-ref.ts`、`web/features/paper/PaperWorkspace.tsx`、`web/features/paper/PdfViewer.tsx`、`web/features/paper/PdfPageView.tsx`、`web/features/paper/paper.css`。
- 构建系统：`package.json`、Vite 配置、`scripts/build-all.mjs`、现有入口和构建产物管理逻辑。

审查任务：

1. 确认 PaperMeta 的实际数据结构。
2. 确认 PaperRef 的实际序列化格式。
3. 确认 PDF URL 和 Hash 的保存方式。
4. 确认 PDF Asset 的 Range 读取接口。
5. 确认 PDF.js 版本和 Worker 配置。
6. 检查现有 PdfViewer 的可复用性。
7. 检查独立 JS/CSS 资源的现有构建方式。
8. 检查 SSG 的文章模板选择方式。
9. 检查普通文章 TOC、阅读进度和主题切换实现。

交付：简短架构审查报告、复用模块清单、需要修改的文件、构建资源方案、主要风险，并回填到本阶段。必须阅读源码，不根据文件名推测实现。

### Phase 0 完成记录（2026-12-10）

**状态：已完成。** 本阶段只新增本计划书、阅读源码和执行基线检查，未修改 SSG、React、API、部署配置或用户笔记。

#### 1. 完成内容与源码核对

| 审查项 | 实际实现与计划对应关系 |
|---|---|
| PaperMeta | `shared/paper-format.ts:15` 定义 `schema/title/authors/year/venue/doi/arxivId/pdfUrl/pdfHash/pageCount/readingProgress`；`parsePaperMeta()` 从正文 YAML frontmatter 的 `paper: {…}` JSON flow scalar 读取，且只接受 `schema: 1`。SSG 可直接复用 `parsePaperMeta(entry.body)` 判断论文类型，无需新增标识。 |
| PaperRef | `shared/paper-format.ts:220` 的 Anchor 包含 `anchorId/label/kind/pageIndex/pdfHash/rects/quote/prefix/suffix`；序列化格式为 `[转义后的 label](paperref:<base64url-json>)`，见 `shared/paper-format.ts:253`、`shared/paper-format.ts:271`。实际 ID 是后台生成的 `paper-<uuid>`，不是示例中的 `anchor-008`。 |
| PDF URL / Hash | URL 与 SHA-256 同时存于 PaperMeta，每个 Anchor 也保存 `pdfHash`。服务端路径为 `/assets/papers/<paperId>/<sha256>.pdf`（`server/vault.mjs:2808`），上传响应有 `paperId`，但 PaperMeta 没有独立 `paperId` 字段；Manifest 应从既有 URL 推导 paperId，不改存储格式。Anchor 完整嵌在每处 PaperRef 中，没有独立 Anchor 数据库。 |
| PDF Range | Node 的 GET/HEAD `/assets/papers/...` 支持完整流式响应、单区间/开放/后缀 Range、206 与 416，见 `server/index.mjs:95` 和 `server/pdf-range.mjs:1`；不可变 PDF 响应带一年 immutable 缓存。生产 Nginx 在 `deploy/nginx/homepage.conf:49` 直接以静态目录接管 `/assets/`，不会经过 Node，因此最终必须在 Nginx 路径实测 Range 和缓存头。 |
| PDF.js / Worker | 版本为 `pdfjs-dist@4.10.38`，React/ReactDOM 为 19.2.7。`web/features/paper/PdfViewer.tsx:27` 使用 `pdfjs-dist`，通过 `pdfjs-dist/build/pdf.worker.min.mjs?url` 配置 `GlobalWorkerOptions.workerSrc`；Vite 在 `vite.config.ts:54` 将 Worker 输出为带 Hash 的 `assets/pdf.worker.min-[hash].js`。 |
| PdfViewer 复用 | 已具备加载进度/错误/重试、连续/单页、页码跳转、缩放、适应宽/页、旋转、缩略图、全文搜索、按需渲染、Anchor Hash 校验/等待渲染/滚动/多矩形高亮。缺少公开版所需的明确下载、全屏、本地阅读状态和 URL 深度链接。组件与上传、frontmatter 写回、选区创建、编辑器焦点和 Toast 回调耦合，需抽取共享底层而不是原样复制。 |
| 独立 JS/CSS 构建 | 当前只有 `web/index.html` 单入口；Vite 已能输出带 Hash 的 JS/CSS/Worker。`scripts/build-all.mjs` 先跑 Vite 再打 shared；`server/ssg/assets.mjs` 只同步手写 CSS/JS、KaTeX 和图标，尚未复制或发现 Vite Reader 产物。需要多入口 + manifest/产物映射，不能在模板中猜 Hash 文件名。 |
| SSG 模板选择 | `server/ssg/builder.mjs:75` 对全部已发布文档调用同一个 `renderTydoraMarkdown()`，`server/ssg/builder.mjs:129` 对全部文章调用 `renderArticlePage()`，目前没有论文分支。`renderShell()` 已统一承载 Header/Footer、搜索、主题、资源版本和 basePath，可作为新论文模板的外壳。 |
| 普通文章交互 | TOC 在 `renderArticlePage()` 中生成桌面右侧栏和移动端 `<details>`；`server/ssg/scripts/blog.js:268` 用 document 滚动驱动阅读进度、ScrollSpy、回顶和代码复制。阅读进度只是顶部可视化进度条，没有持久化。主题由 `theme-init.js` 预应用 `localStorage["blog-theme"]`，再由 `blog.js` 切换 `data-theme=white/black-yellow`。论文独立滚动区需要作用域适配，普通文章默认行为必须保持不变。 |

补充确认：

- 当前 `shared/render-html.ts` 没有 PaperRef 规则；用真实序列化 Anchor 调用现有渲染器，输出为 `<p><a>第 8 页</a></p>`，URL 和 Anchor 信息均不可用。
- 当前 sanitizer 的链接协议只有 `http/https/mailto`，`<a>` 白名单也没有 `data-paper-anchor`。Phase 1 应在 Markdown token 渲染阶段先解析并转义 PaperRef，再让最终白名单精确放行必要属性，不开放通用 `data-*`。
- `server/ssg/templates.mjs:16` 已有 `safeJsonForScript()`，会转义 `<`、`>`、`&`、U+2028/U+2029，可直接用于 `type="application/json"` Manifest。
- 当前 `renderShell()` 只有 Title 和 Description，没有 Canonical、Open Graph 或结构化数据；Phase 1 是新增这些能力，而不是“保留已有 Canonical/OG 实现”。
- 公共博客 CSP 允许自身源外部 module script，现有 JSON 数据块模式也可复用；不需要 inline 可执行脚本或 `hydrateRoot()`。

#### 2. 复用模块清单

- **直接复用**：`parsePaperMeta()`、PaperRef 编解码/规范化、`pdfCoordinates.ts` 的 PDF 原始坐标转换、PDF Assets 与 Range API、`safeJsonForScript()`、`siteHref()` / `postHref()`、SSG `renderShell()`、tokens/prose/KaTeX、主题变量与 `blog-theme`。
- **抽取后复用**：`PdfViewer.tsx` 的文档加载、分页、缩放、搜索、可见页管理和 Anchor 导航；`PdfPageView.tsx` 的 Canvas/TextLayer 渲染。后台保留上传/创建 Anchor/frontmatter 适配，公开端使用只读/localStorage 适配。
- **样式复用但需拆分**：`paper.css` 中 PDF 页面、工具栏、高亮、缩略图等样式可共享；后台工作区、上传和选区工具样式不能整份无差别塞进公开页。
- **无需重建**：Vault、`.tydora` 顶层格式、PaperMeta/PaperRef 格式、PDF 文件管理、文章搜索索引和普通博客脚本。

#### 3. 预计需要修改或新增的文件

- Phase 1：`shared/render-html.ts`、`server/ssg/builder.mjs`、`server/ssg/templates.mjs`、`server/ssg/assets.mjs`；新增论文前台样式及 PaperRef/模板/Manifest/安全测试。只有确需纯函数复用时才改 `shared/paper-format.ts`，不改变字段或序列化格式。
- Phase 2/3：拆分 `web/features/paper/PdfViewer.tsx`、`PdfPageView.tsx` 和必要的 `paper.css`；新增 `reader/` 入口、只读组件、局部 PaperRef 事件桥和共享 PDF 模块；保留 `pdfCoordinates.ts` 为共同坐标边界。
- Phase 4/5：论文专用公开样式、`vite.config.ts`、必要的构建/资源同步脚本，以及 `deploy/nginx/homepage.conf` 的缓存/Range 验证或调整。
- 测试：优先扩充现有 `tests/paper-format.test.mjs`、`tests/pdf-assets.test.mjs`、`tests/paper-ui.test.mjs`、SSG/安全测试；浏览器验证沿用 `probes/paper-phase2.mjs`、`probes/paper-phase3.mjs` 的 Edge/Chrome 原生 CDP 模式，不新增 Playwright 等大型依赖。
- 当前预计不需要修改 `server/pdf-range.mjs` 或 PDF Vault 存储逻辑；若生产代理验证暴露问题，再单独说明。

#### 4. 构建资源方案

1. 在 Vite 增加独立 `paper-reader-entry.tsx` 输入并启用 build manifest，保持现有编辑器入口不变。
2. 由 `server/ssg/assets.mjs` 读取 manifest，复制 Reader 入口、依赖 chunk、CSS 和 Worker，保持相对 URL 关系；不把整个后台编辑器 bundle 复制为 Reader 依赖。
3. `syncBlogStaticAssets()` 把 Reader 产物纳入统一 `assetVersion`，模板通过 `siteHref(basePath, …)` 生成 Prod `/static/...` 与 Demo `/demo/static/...` URL。
4. 论文模板只输出自身需要的带 Hash module script/CSS；普通模板不增加 React/PDF.js 引用。公开 PDF URL 在 SSG 阶段按 basePath 解析后写入 Manifest 和降级链接，公开 Reader 不导入带鉴权状态的 `notesApi.ts`。
5. React/ReactDOM/PDF.js 沿用项目已安装版本；公开页与后台不在同一文档运行，因此不加载后台 bundle，也不为所谓共享运行时增加复杂 Module Federation。
6. Phase 5 验证直接静态服务与 Nginx 两条路径的 Worker MIME、CSP、缓存和 PDF 206；HTML 继续 no-cache，Hash 资源采用合理长缓存。

#### 5. 主要风险与处理决定

- **PdfViewer 耦合**：先抽共享能力，再提供后台与公开适配；公开端移除上传、文档写回、编辑器选区和 `window` 级 `paper-ref-click`，改用论文页根节点内事件委托。
- **Canvas 与网络资源**：当前不可见页只停止渲染并清空 viewport 状态，没有主动释放 Canvas/TextLayer；`disableAutoFetch:false` 也允许 PDF.js 后续拉取更多内容。Phase 2 必须用大型 PDF 检查内存、过期任务取消和真实 Range 行为，不能仅凭已有“按需可见页”判定达标。
- **Anchor 一致性**：同一 PaperRef 被复制会产生相同 ID。Manifest 构建须检测同 ID 不同内容并定义稳定行为；链接只携带 Anchor ID，完整坐标从本页 Manifest 获取。
- **XSS**：label、DOI/arXiv、URL、Manifest 都需分别做 HTML 属性转义、协议/路径约束和 JSON 脚本转义；不能为了 PaperRef 放宽整站 sanitizer 或 CSP。
- **布局/滚动**：现有普通文章 TOC/进度基于 document，论文两侧独立滚动需要局部监听；后台 CSS 的前台主题兼容性需在 Light/Dark 和移动端实测。
- **部署路径**：`notesApi.ts` 用 `/demo` 判断路径，不适合公开 Reader；统一以 SSG basePath 生成 URL。生产 PDF 被 Nginx 直接接管，Node Range 测试不能替代生产链路验收。
- **SEO 基线**：Canonical/OG 当前不存在，需在不改变普通页面正文布局的前提下补齐论文 SEO，并避免虚构出版信息。

#### 6. 测试结果与尚未解决的问题

- `npm test` 首次执行：107 项中 105 通过、2 失败；失败项为 `folder-recovery-hardening.test.mjs` 的 P0-2 和 `server-security-concurrency.test.mjs` 的 Prod SSG 测试，报错均为 `fetch failed`。
- 将上述两个文件单独复跑：8/8 通过。说明首次全量失败未在隔离复跑中重现；本阶段未修改这些无关测试或实现，后续完整回归仍需观察。
- 额外执行真实 PaperRef 渲染探针，确认当前公开 HTML 退化为无 `href` 的 `<a>`，与源码审查结论一致。
- 本阶段无 TypeScript 或生产代码改动，因此未把 `typecheck/build` 作为本阶段验收；未进行公开论文页浏览器测试，因为该页面尚未实现。
- 待后续验证而非 Phase 0 阻塞项：大型 PDF 的 Range/内存、Nginx 生产链路、重复 Anchor ID、公开搜索交互、全屏/下载、本地状态、Canonical 的最终站点 URL 配置来源。

#### 7. 下一阶段计划

Phase 1 仅实施：用 `parsePaperMeta()` 分流独立 `renderPaperArticlePage()`；在共享渲染器中安全输出带页码降级链接的 PaperRef 并收集 Anchor；生成安全 Manifest 和完整论文元数据/SEO；保持普通文章模板、脚本与资源加载不变。完成后补充静态契约、XSS、Prod/Demo URL 和普通文章回归测试，并在本计划书填写 Phase 1 完成记录。

## 三、Phase 1：静态页面生成改造

### 3.1 识别论文笔记

使用现有 PaperMeta 格式识别 `.tydora` 论文类型，不另造类型标识。普通文章继续使用现有 `renderArticlePage()`；论文笔记使用独立 `renderPaperArticlePage()`，不把两种页面强行合并为大量条件分支。

### 3.2 新增论文页面模板

在 `server/ssg/templates.mjs` 增加专门渲染函数，包含：

- 现有博客 Header 和返回文章列表入口。
- 论文标题、作者、年份、Venue 等元数据。
- 存在时的 DOI / arXiv 链接。
- 论文标签、笔记正文、PaperRef 定位链接。
- PDF 阅读器挂载区域和必要 SEO 信息。

保留现有字体、颜色、间距、导航与主题风格，不影响普通博客。

### 3.3 PaperRef 静态渲染

修改 `shared/render-html.ts`，按现有 PaperRef 序列化语法生成前台 HTML：

- 提取稳定 Anchor ID，保留用户 label 和论文关联。
- 生成可访问的链接或按钮，不当作普通外部链接。
- 防止 label 或引用数据 HTML 注入。
- 链接具有无 JS 降级行为，可打开对应 PDF 页码。
- 不把全部 Anchor 坐标直接拼入 HTML 属性。

推荐形式仅为参考，实际属性服从现有数据结构：

```html
<a href="PDF_URL#page=8" class="paper-ref" data-paper-anchor="anchor-008">
  定位到论文第 8 页
</a>
```

### 3.4 Paper Manifest

为 React 阅读器提供 `paperId`、`pdfUrl`、`pdfHash`、`pageCount`、`anchors` 和必要论文元数据。优先复用 PaperMeta 与 Anchor，不建立第二套 Anchor 数据库。使用安全序列化 JSON 数据块，特别处理 `</script>` 等提前结束脚本标签的内容，不把未转义 JSON 直接拼进 JavaScript 字符串。

交付：论文类型识别、独立模板、PaperRef 静态渲染、Paper Manifest、SEO。

验收：论文发布后生成完整静态双栏 HTML 框架。

### Phase 1 完成记录（2026-12-10）

**状态：已完成。** 论文笔记已使用独立 SSG 模板生成完整静态双栏框架；普通文章仍走原模板。此阶段没有引入 React、PDF.js 前台运行时或 PaperRef 点击联动。

#### 1. 完成内容

- `builder` 使用 `parsePaperMeta()` 识别论文；论文调用 `renderPaperArticlePage()`，普通文章继续调用 `renderArticlePage()`。
- 论文页包含现有 Header、返回列表/编辑入口、标题、作者、年份、Venue、DOI/arXiv、日期、字数、标签、完整笔记正文、目录、空 Reader 挂载点和原始 PDF 降级入口。
- 新增 PaperRef 专用 Markdown 行内规则，直接复用 `decodePaperRef()`；可见 label 经 HTML 转义，链接只携带 `data-paper-anchor`，不再把 Base64 载荷或坐标拼进 HTML 属性。
- 有效 PDF 的 PaperRef 输出 `PDF_URL#page=N`，可在无 JavaScript 时打开指定页；无有效 PDF 时保留不可点击的引用文本。非法 `paperref:` 载荷输出无效引用提示。
- Anchor 按正文首次出现顺序去重。相同 ID、不同内容时采用“首次出现优先”，并在 `paperAnchorConflicts` / Manifest `anchorConflicts` 中报告冲突 ID。
- Manifest 包含 `schema/paperId/pdfUrl/pdfHash/pageCount/paper/post/anchors/anchorConflicts`，通过 `safeJsonForScript()` 输出。`paperId` 从既有 Vault PDF URL 推导，未改 PaperMeta、PaperRef 或 Vault 存储格式。
- PDF 仅接受现有 `/assets/papers/<uuid>/<sha256>.pdf` 内部路径，并按 Prod/Demo basePath 重写；外部或危险 URL 不生成链接。
- 增加论文 Canonical、Open Graph 和 `ScholarlyArticle` JSON-LD。Canonical 默认基于 `https://louhc.cn`，可用 `BLOG_SITE_ORIGIN` 或服务启动参数 `siteOrigin` 覆盖。
- 新增仅论文页加载的 `paper.css`，提供本阶段所需的基础双栏、元数据、PaperRef、降级状态和窄屏单栏样式；其内容纳入统一 `assetVersion`。

#### 2. 修改文件

- `shared/render-html.ts`：PaperRef 行内解析、静态链接、Anchor 收集/冲突检测和精确 sanitizer 属性白名单。
- `server/ssg/builder.mjs`：论文识别、PDF URL 解析和独立模板分流。
- `server/ssg/templates.mjs`：论文模板、Manifest、SEO、DOI/arXiv/PDF 安全链接及站点绝对 URL。
- `server/ssg/assets.mjs`：同步 `paper.css` 并纳入资源版本。
- `server/ssg/styles/paper.css`：论文静态页基础样式。
- `server/index.mjs`：接入 `BLOG_SITE_ORIGIN` / `siteOrigin`。
- `tests/paper-ssg.test.mjs`：静态契约、XSS、重复 Anchor、SEO、Prod/Demo 与普通文章回归测试。
- `probes/paper-public-phase1.mjs`：独立临时 Prod/Demo 实例与真实 Edge/Chrome CDP 浏览器验收探针。
- `docs/paper-reader-ssg-react-islands-plan.md`：阶段状态与本完成记录。

#### 3. 关键实现细节

- PaperRef 在 MarkdownIt 普通 link 规则之前解析，label 以 Anchor 中规范化后的文本为准，避免 label 被二次解释成 Markdown。
- sanitizer 只新增 `a/span[data-paper-anchor]`，没有开放通用 `data-*` 或新的 URL 协议。
- Manifest 与 JSON-LD 都转义 `<`、`>`、`&`、U+2028/U+2029；测试覆盖了标题、引用中的 `</script><script>` 注入。
- `paper-reader-root` 保持为空，供 Phase 2 使用 `createRoot()`；直接 PDF 降级入口放在挂载点外。
- 普通文章没有 `paper.css`、Paper Manifest、Canonical 或 Reader 脚本引用；既有普通文章模板逻辑未改写。

#### 4. 测试结果

- `node --test tests/paper-ssg.test.mjs tests/paper-format.test.mjs tests/server-security-concurrency.test.mjs`：10/10 通过。
- `node probes/paper-public-phase1.mjs`：真实浏览器全部通过，包括：
  - Prod 论文页完整正文、元数据、双栏、Manifest 和 PaperRef 页码链接；
  - 禁用 JavaScript 后正文、原始 PDF 和指定页链接仍可用；
  - Demo 的 PDF、CSS、Canonical 路径前缀正确；
  - 普通文章目录、Ruby、主题切换正常且不加载论文资源；
  - 390px 视口单栏回退、无横向溢出、无浏览器异常。
- `npm test`：111/111 通过，0 失败。
- `npm run typecheck`：通过。
- `npm run build`：通过。仅保留现有 Vite 大 chunk 提示，本阶段未新增前台 Reader bundle。

#### 5. 尚未解决的问题

- 本阶段只有静态框架：React Reader、PDF 渲染、分页、缩放、搜索、下载和 Anchor 精确定位尚未实现，按计划属于 Phase 2/3。
- 当前样式只满足静态双栏框架和基础窄屏回退；独立滚动、分栏拖动、完整工具栏、移动端笔记/PDF 标签切换属于 Phase 4。
- 未部署服务器，也未进行生产 Nginx 的 PDF Range、Worker MIME 与缓存链路验收；这些保留到 Phase 5，不能以本地 Node 测试替代。
- 重复 Anchor 冲突已检测并采用首次出现优先，但公开 UI 的冲突提示留待 Reader 联动阶段处理。

#### 6. 下一阶段计划

Phase 2 抽取并复用后台 PDF 底层能力，新增只读 React Reader Island，实现 PDF 加载、连续分页、页码跳转、缩放、搜索、下载、加载/错误状态、Hash 校验和按需渲染；普通文章仍不得加载 React/PDF.js。PaperRef 点击联动和坐标高亮留到 Phase 3，不提前混入 Phase 2 验收。

## 四、Phase 2：React 前台阅读器

### 4.1 复用现有 PDF 阅读器

优先复用 `PdfViewer.tsx`、`PdfPageView.tsx`、PDF.js Worker、页面渲染和坐标转换逻辑。检查并剥离编辑器状态、上传控制、后台权限、笔记修改状态和编辑器专属事件。若 PdfViewer 与后台状态高度耦合，先抽取共享底层 PDF 能力，再提供后台/前台适配层；不复制完整 PDF.js 实现。

建议新增结构，可按项目约定调整：

```text
web/features/paper/
  shared/
    pdf-document.ts
    pdf-coordinates.ts
    paper-anchor.ts
  reader/
    PaperReaderApp.tsx
    PaperReaderToolbar.tsx
    PaperReaderPanel.tsx
    PaperReaderMobileTabs.tsx
    PaperAnchorNavigator.ts
    paper-reader.css
    paper-reader-entry.tsx
```

### 4.2 阅读器功能

必须实现 PDF 加载、连续分页、页码显示、指定页跳转、上一页/下一页、缩放、适应宽度、适应页面、全文搜索、下载原始 PDF、加载进度、错误提示和 PDF 版本校验。优先复用已有功能。

### 4.3 性能要求

- 当前可见页优先，预加载相邻页，离开视口后合理释放 Canvas。
- 使用 IntersectionObserver 或现有等效机制，不一次渲染全部页面。
- 缩放时避免重复创建大量任务，正确取消过期渲染。
- 卸载时释放 PDFDocument、Canvas 和 Worker 相关资源。
- 继续使用 HTTP Range，不为前台重新下载整份 PDF 到内存。

### 4.4 资源加载策略

普通文章不加载 React Reader 或 PDF.js；论文页才加载专属入口。正确打包 PDF.js 和 Worker，优先复用现有 React 运行时，使用资源版本号或内容 Hash 防止旧缓存。

交付：独立 React 入口、PDF.js、分页缩放、搜索下载、按需渲染。

验收：公开论文页面可正常阅读 PDF。

### Phase 2 完成记录（2026-12-10）

**状态：已完成。** 公开论文页现已挂载独立只读 React Reader Island，可正常加载和阅读 PDF；普通文章仍不加载 React/PDF.js。PaperRef 点击联动、坐标高亮和完整前台布局改造仍严格留到后续阶段。

#### 1. 完成内容

- 新增独立 `paper-reader-entry.tsx`，从 Phase 1 的安全 JSON Manifest 创建只读 React 根节点；启动成功后移除静态降级面板，Manifest 无效时保留原始 PDF 入口。
- 实现连续滚动、当前页/总页数、指定页输入、上一页/下一页、放大/缩小、适应宽度、适应页面、全文搜索、命中高亮与结果切换、原始 PDF 下载。
- 实现加载进度、加载错误、真实重试、错误时原始 PDF 链接，以及发布页数与实际 PDF 页数不一致提示。
- Manifest 在加载前校验 schema、paperId UUID、64 位 SHA-256、同源内部路径和不可变 PDF 文件名；路径与 `pdfHash` 不一致时拒绝加载，不跳到可能错误的版本。
- PDF 页面按可见区域和当前页相邻窗口渲染，不一次渲染全部页面；离屏后释放 Canvas 位图和 TextLayer，同时保留页面占位尺寸，避免连续滚动跳动。
- Vite 输出独立 Reader 入口和 manifest；SSG 只复制 Reader 入口、其依赖 chunk、CSS 与 PDF Worker，并在论文模板中输出带 Hash 的 Prod/Demo URL。普通文章无 Reader 脚本或样式。

#### 2. 修改文件

- `web/features/paper/shared/usePdfDocument.ts`：前后台共享 PDF.js 文档加载、Worker、进度、错误、重试和销毁 Hook。
- `web/features/paper/PdfViewer.tsx`：后台改为使用共享加载 Hook，保留上传、Anchor、阅读进度等后台适配。
- `web/features/paper/PdfPageView.tsx`：前后台继续共用 Canvas/TextLayer 页面组件；增加过期任务取消、离屏/卸载资源释放和稳定占位。
- `web/features/paper/pdf-viewer.css`、`web/features/paper/paper.css`：抽取共享 PDF 样式，后台上传、选区和区域工具样式仍留在后台。
- `web/features/paper/reader/PaperReaderApp.tsx`：公开只读分页、缩放、适配、搜索和下载界面。
- `web/features/paper/reader/paperManifest.ts`：公开 Manifest 与 PDF 版本/路径校验。
- `web/features/paper/reader/paper-reader-entry.tsx`、`paper-reader.css`：独立入口、错误降级和公开 Reader 尺寸样式。
- `vite.config.ts`：新增 Reader 输入并启用构建 manifest。
- `server/ssg/assets.mjs`、`builder.mjs`、`templates.mjs`：复制 Reader 闭包资源、纳入资源版本并仅为有效论文 PDF 输出入口；论文页页脚改标为 React Reader Island。
- `tests/paper-ssg.test.mjs`、`tests/paper-ui.test.mjs`：Reader 资源模板、普通文章隔离和 Manifest 安全校验测试。
- `probes/paper-public-phase2.mjs`：公开端真实浏览器、Range、性能、下载和 Prod/Demo 验收探针。
- `docs/paper-reader-ssg-react-islands-plan.md`：阶段状态与本完成记录。

#### 3. 关键实现细节

- 公开 Reader 不导入 `notesApi`、上传控件、编辑器状态或后台权限逻辑；唯一输入是 SSG Manifest，PDF 与静态资源 URL 均由 SSG 按 basePath 生成。
- 共享加载层使用 64 KiB range chunk、`disableAutoFetch:true` 和 `disableStream:true`；大文件首请求用于探测 Range 能力后切换分块请求，避免为公开阅读主动拉取整份 PDF 到内存。
- 页面跳转和滚动当前页采用目标页前后最多两页的预加载窗口，IntersectionObserver 继续处理实际可见区域；缩放/旋转依赖变化会取消旧 render/text 任务。
- `usePdfDocument` 在 URL 变化、重试和卸载时销毁 loading task；已晚到的 Document 也会销毁。`PdfPageView` 清理 render task、TextLayer、Canvas 位图和文本节点。
- `syncPaperReaderAssets()` 递归读取 manifest imports，不猜测 Hash 文件名，也不复制后台编辑器 bundle；资源版本包含 Reader manifest 映射。

#### 4. 测试结果

- `node --test tests/paper-ssg.test.mjs tests/paper-ui.test.mjs tests/paper-format.test.mjs`：14/14 通过。
- `node probes/paper-public-phase2.mjs`：真实 Edge/Chrome CDP 全部通过，包括：
  - 独立 React Reader 与 Worker 加载；24 页初始仅渲染 2 页，连续跳转和搜索后保留 5 个活动 Canvas，首页离屏位图已释放；
  - 指定页、前后页、缩放、适应宽度/页面、全文搜索两处命中、高亮和结果切换；
  - 4 MiB 以上测试 PDF 的真实服务器请求含 `Range: bytes=...` 且响应 206；下载文件与原始 PDF 逐字节一致；
  - 普通文章无 Reader 请求，Ruby 正文正常；禁用 JavaScript 后正文和原始 PDF 入口仍可用；
  - Demo PDF/Reader/样式路径前缀正确；Hash 不匹配拒绝加载；404 错误提示、真实重试与降级链接正常；
  - 390px 视口可阅读、无页面级横向溢出，浏览器 Runtime 异常为 0。
- `node probes/paper-phase2.mjs`：后台工作区全部回归通过，包括分栏、分页、缩放、旋转、搜索、单页/连续模式、阅读进度写回、上传替换、移动端和错误重试。
- `npm test`：112/112 通过，0 失败。
- `npm run typecheck`：通过。
- `npm run build`：通过。仅保留现有大 chunk 提示；Reader 入口约 9 KiB，共享 React/PDF.js chunk 约 569 KiB，Worker 约 1.34 MiB，均为独立带 Hash 资源，普通文章不加载。

#### 5. 尚未解决的问题

- PaperRef 点击接管、Anchor Hash 校验、目标矩形定位/高亮和 URL 深度链接属于 Phase 3，本阶段未提前实现。
- 当前只完成可阅读的基础公开布局；两侧独立滚动、分栏拖动、全屏、缩略图侧栏和移动端笔记/PDF 标签切换属于 Phase 4。
- 未部署服务器，未验收生产 Nginx 的 Worker MIME、缓存与 Range 链路；本地 Node 证据不能替代 Phase 5 生产验收。
- 全文搜索会逐页提取文本，超大 PDF 的搜索耗时和更强性能压力测试留到 Phase 6；本阶段已验证不全量渲染和不积累 Canvas。

#### 6. 下一阶段计划

Phase 3 仅在现有 Reader 上增加论文页内部 PaperRef 事件桥：读取 Manifest Anchor、校验 PDF Hash、等待目标页渲染、按 PDF 原始坐标滚动与高亮，并处理 Anchor 缺失、版本不一致和可选 URL 深度链接；不改存储格式，不引入全局状态框架。

## 五、Phase 3：论文笔记与 PDF 联动

### 5.1 页面内事件桥接

SSG 笔记中的 PaperRef 是普通 HTML 链接，点击后由阅读器接管：

```text
PaperRef Link → Paper Reader Controller → PDF.js Navigation
→ Target Page Rendered → Scroll to Target Region → Highlight Anchor
```

事件通信限制在论文页面内部，不引入全局状态管理框架或不必要的全局变量。

### 5.2 点击 PaperRef 的完整行为

1. 阻止默认跳转并读取 Anchor ID。
2. 检查 Anchor 存在性和 PDF Hash。
3. 加载目标页并等待渲染完成。
4. 滚动到目标坐标，短暂高亮目标区域。
5. 更新当前页码和选中状态。

### 5.3 坐标转换与版本校验

复用后台 PDF 原始坐标系统，禁止保存或使用浏览器屏幕绝对坐标。支持不同缩放、窗口变化、页面旋转、多行选区、多矩形和连续滚动。Hash 不匹配时明确提示版本不一致；找不到矩形时至少定位到正确页码。

### 5.4 浏览器地址

可选支持 `/crypto/railgun.html#paperref=anchor-008`。带 Anchor URL 初始化后加载 PDF、定位并高亮。实现成本较高时可后续优化，不阻塞核心定位。

交付：PaperRef 点击、精确页面跳转、矩形定位、高亮、Hash 校验、可选 URL 深度链接。

验收：后台创建的定位引用在公开页面正确工作。

### Phase 3 完成记录（2026-12-10）

**状态：已完成。** 公开论文页现已接管 PaperRef 点击，可校验 Anchor 与 PDF 版本、等待目标页渲染、滚动到原始 PDF 坐标并高亮全部矩形；同时支持 URL 初始化直达和 hashchange。未实施 Phase 4 的布局改造。

#### 1. 完成内容

- 在论文工作区内委托 PaperRef 点击，阻止默认新标签跳转，并通过 `paper-reader-root` 上的局部 CustomEvent 与 React Reader 通信；不引入全局状态框架或编辑器事件/API。
- Manifest 解析时规范化完整 Anchor 列表，拒绝损坏数据；重复 ID 保持首次出现优先，冲突 ID 在成功定位后给出明确提示。
- 定位前检查 Anchor 是否存在、PDF SHA-256 是否一致、目标页是否越界。错误时显示原因且不执行错误跳转；PDF 尚未加载时保留请求并在加载完成后继续定位。
- 复用 `pdfRectToOverlay()` 与 `anchorScrollTop()`，按当前缩放 viewport 换算页内坐标；Page Anchor 定位页首，Text/Region Anchor 定位目标区域并短暂高亮全部矩形。
- 支持 `/paper.html#paperref=<Anchor ID>` 初始化直达、后续 hashchange 和点击后的 URL 更新；当前引用在静态笔记中显示选中态与 `aria-current="location"`。
- 修复公开 Reader 页元素注册被文档初始化清空、适应宽度重算导致旧 viewport 竞态、普通跳页帧覆盖 Anchor 精确滚动的问题；离屏仍释放 Canvas/TextLayer，只保留轻量 viewport 元数据。
- 修复后台 `jumpToAnchor()` 未设置待滚动保护而被滚动监听恢复旧页的问题，后台现在复用 `goToPage()` 的滚动与渲染协调机制。

#### 2. 修改文件

- `web/features/paper/reader/PaperReaderApp.tsx`：Anchor 状态、Hash/页码校验、渲染等待、坐标滚动、多矩形高亮、URL 直达、选中态和快速导航取消。
- `web/features/paper/reader/PaperAnchorNavigator.ts`：页面局部点击事件桥、导航事件契约与 Anchor URL Hash 编解码。
- `web/features/paper/reader/paperManifest.ts`：Anchor 规范化、重复 ID 和冲突清单校验。
- `web/features/paper/reader/paper-reader-entry.tsx`：安装论文工作区事件桥并传入局部挂载节点。
- `web/features/paper/reader/paper-reader.css`、`server/ssg/styles/paper.css`：定位状态、错误和 PaperRef 选中样式。
- `web/features/paper/PdfViewer.tsx`：后台 Anchor 跳转的滚动竞态修复。
- `tests/paper-ui.test.mjs`：Manifest Anchor 与 URL Hash 契约测试。
- `probes/paper-public-phase3.mjs`：公开端真实浏览器 Anchor 验收探针。
- `docs/paper-reader-ssg-react-islands-plan.md`：阶段状态与本完成记录。

#### 3. 关键实现细节

- 每次导航递增代次；异步等待期间发生新点击时，旧导航在恢复后立即退出，不会覆盖最终页、高亮或 URL。
- 定位期间保留目标页的可见渲染状态，等待与当前 scale 匹配的 viewport；状态条引起阅读区 Resize 并重新适应宽度时继续等待新 viewport，而不是误判失败。
- Anchor 滚动前取消普通跳页的待执行帧；无矩形 Page Anchor 与普通跳页统一保留 16px 顶部留白，有矩形时以首个矩形垂直中心计算滚动位置。
- 点击事件只接受未带修饰键的主键点击，保留用户通过 Ctrl/Cmd 等方式使用原始 PDF 降级链接的能力。
- Canvas 和 TextLayer 的离屏释放策略不变；viewport 坐标元数据可安全保留并随重渲染更新，不持有位图或 PDF 页面渲染任务。

#### 4. 测试结果

- `node probes/paper-public-phase3.mjs`：真实 Edge/Chrome CDP 全部通过，包括：
  - Page Anchor 从首页跨到末页页首；Text Anchor 多矩形和 Region Anchor 单矩形页内定位；
  - 高亮坐标随缩放重新计算；同 ID 静态引用同步选中，冲突采用首次出现并提示；
  - Hash 不匹配、目标页不存在、Anchor 缺失均明确提示且不跳转；
  - 带 Anchor URL 初始化等待 PDF 后直达、hashchange 导航、快速连续点击取消过期定位；
  - 浏览器 Runtime 异常为 0。
- `node probes/paper-public-phase2.mjs`：公开 Reader 全部回归通过，包括分页、缩放、搜索、Range、下载、Demo、无 JS 降级、按需渲染和 390px 视口。
- `node probes/paper-phase3.mjs`：后台真实选区创建与 Anchor 定位全部通过，包括多行/多矩形、旋转、缩放、分栏 resize、单页跨页、Hash 失效、移动端和刷新恢复。
- `npm test`：113/113 通过，0 失败。
- `npm run typecheck`：通过。
- `npm run build`：通过；仅保留现有大 chunk 提示。

#### 5. 尚未解决的问题

- 桌面分栏拖动、两侧独立滚动、全屏、缩略图、移动端笔记/PDF 标签与完整主题适配仍属于 Phase 4，本阶段未提前实施。
- 公开 Reader 没有旋转控件；后台旋转坐标已回归，公开端窗口变化和更多 Anchor 边界场景按计划留到 Phase 6 综合验收。
- 未部署服务器，生产 Nginx 的 Range、Worker MIME 和缓存链路仍留到 Phase 5。

#### 6. 下一阶段计划

Phase 4 仅实施前台 UI/UX：桌面 44%/56% 可拖动双栏与独立滚动、左栏紧凑目录、PDF sticky 工具栏/全屏/默认折叠缩略图、移动端笔记/PDF 标签与 PaperRef 自动切换，以及 Light/Dark 和常见尺寸浏览器验收；不改变本阶段 Anchor 数据与通信契约。

## 六、Phase 4：前台 UI/UX

### 6.1 桌面布局

- 左右分栏初始参考：笔记 44%，PDF 56%。
- 最大宽度约 1500px；笔记最小约 440px；PDF 最小约 560px。
- 阅读区约 75～80vh；分隔线可拖动；两侧独立滚动；PDF 工具栏 sticky。
- 数值仅为参考，须结合现有容器与常见屏幕测试，不能造成溢出。

### 6.2 笔记区域

保留 Markdown、数学公式、代码块、表格、图片和目录能力。普通博客 TOC 在右侧，论文页应把目录移入左侧笔记区域，采用可展开按钮或紧凑面板；目录跳转只影响左侧滚动。

### 6.3  PDF 区域

工具栏至少包括当前页/总页数、前后页、缩放比例、放大缩小、适应宽度、搜索、下载和全屏。缩略图侧栏默认折叠。

### 6.4 移动端

采用 `[笔记] [PDF]` 标签切换，不强制左右分栏：

- 默认笔记，点击 PaperRef 自动切换 PDF。
- 定位后高亮，两侧各自保留滚动位置。
- 提供明显返回笔记入口，支持触摸缩放，不允许页面横向溢出。

### 6.5 主题

兼容 Light/Dark Mode。PaperRef、高亮、工具栏、分隔线和加载状态使用现有主题变量，不另建不一致的配色体系。

交付：桌面双栏、移动端标签、目录调整、分栏拖动、Light/Dark Mode。

验收：常见桌面与手机尺寸下布局正常。

### Phase 4 完成记录（2026-12-10）

**状态：已完成。** 公开论文页现已具备桌面可拖动双栏、两侧独立滚动、左栏紧凑目录、PDF sticky 工具栏、默认折叠缩略图、全屏/沉浸式阅读、移动端笔记/PDF 标签和 Light/Dark 适配；页码、缩放与分栏比例可在刷新后恢复。未改变 PaperMeta、PaperRef 或 Anchor 通信数据契约。

#### 1. 完成内容

- 桌面工作区最大宽度保持 1500px，初始笔记/PDF 为 44%/56%，阅读区约 78vh；桌面最小栏宽分别约 440px/560px，中间分隔条支持 Pointer 拖动、左右方向键和 Home 重置。
- 笔记与 PDF 各自独立滚动；目录移入左栏紧凑 `<details>` 面板，目录点击只滚动笔记容器。Markdown、数学公式、代码块和表格保持 SSG 渲染。
- PDF 工具栏固定在阅读器顶部，新增默认折叠的缩略图侧栏和全屏按钮。缩略图抽取为前后台共享 `PdfThumbnail`，保留 IntersectionObserver 就近渲染，并在清理时取消任务和释放 Canvas。
- 原生 Fullscreen API 不可用时自动切换固定视口的沉浸式全屏，锁定背景滚动，支持按钮退出与 Escape；原生 API 可用时仍优先使用。
- 900px 以下启用 `[笔记] [PDF]` 标签，默认显示笔记；PaperRef 点击或 Anchor URL 导航自动切到 PDF，返回笔记入口明显。切换前保存两侧滚动位置，重新显示后恢复，避免 `display:none` 将滚动位置清零。
- PDF 区域支持双指触摸缩放，390px 竖屏和 844px 横屏均无页面级横向溢出。移动标签仅在 React 启动成功后生效，无 JS 时仍同时保留完整笔记和原始 PDF 降级入口。
- 本地阅读状态键包含 `paperId` 与 `pdfHash`，保存当前页、缩放值、缩放模式和分栏比例；损坏数据与禁用 localStorage 均安全回退，不影响阅读。
- 修复布局 Resize 在缩放值未变化时仍触发普通跳页、覆盖 PaperRef 精确位置的问题；无实际缩放变化时不再重设滚动位置。

#### 2. 修改文件

- `server/ssg/templates.mjs`：移动标签、分栏分隔条、返回笔记按钮和工作区静态语义。
- `server/ssg/styles/paper.css`：桌面双栏/独立滚动、分隔条、移动标签、主题变量与无 JS 渐进增强样式。
- `web/features/paper/reader/PaperReaderApp.tsx`：缩略图、全屏/沉浸式降级、触摸缩放、状态恢复和 Anchor 滚动竞态修复。
- `web/features/paper/reader/paperWorkspace.ts`：分栏拖动/键盘控制、目录局部滚动、移动标签与滚动位置保存。
- `web/features/paper/reader/paperReaderState.ts`：版本隔离的本地状态读取、校验和合并写入。
- `web/features/paper/reader/PaperAnchorNavigator.ts`、`paper-reader-entry.tsx`、`paper-reader.css`：工作区控制接入、PaperRef 自动切换和 Reader 尺寸/全屏样式。
- `web/features/paper/PdfThumbnail.tsx`、`PdfViewer.tsx`：抽取共享缩略图组件，后台继续复用同一实现。
- `tests/paper-ssg.test.mjs`、`tests/paper-ui.test.mjs`：工作区静态契约和本地状态安全测试。
- `probes/paper-public-phase4.mjs`：Phase 4 真实 Edge/Chrome CDP 验收探针。
- `probes/paper-public-phase2.mjs`、`paper-public-phase3.mjs`：适配移动标签和本地状态恢复后的回归断言。
- `docs/paper-reader-ssg-react-islands-plan.md`：阶段状态与本完成记录。

#### 3. 关键实现细节

- 工作区增强仍由唯一 Reader Island 入口安装，SSG 正文不交给 React；普通文章不增加任何 Reader 资源或工作区脚本。
- 分栏比例使用 CSS 自定义属性和桌面最小宽度约束，拖动状态不写入文章或服务端；移动布局不强制套用桌面最小栏宽。
- 面板滚动位置使用页面内 `WeakMap` 保存，PaperRef 切换后先恢复 PDF 视口，再由既有 Anchor 导航执行目标页和矩形定位。
- 本地状态仅保存在浏览器，不引入匿名账户、阅读进度 API 或新的服务端状态。

#### 4. 测试结果

- `node --test tests/paper-ssg.test.mjs tests/paper-ui.test.mjs tests/paper-format.test.mjs`：16/16 通过。
- `node probes/paper-public-phase4.mjs`：真实浏览器全部通过，包括：
  - 1440px 桌面 44%/56% 双栏、78vh、最小栏宽、独立滚动、目录局部跳转和富文本；
  - 分隔条真实拖动、键盘调整、刷新后比例恢复；缩略图默认折叠、渲染和跳页；
  - 页码/缩放/分栏本地恢复、Light/Dark、全屏进入与退出；
  - 390px 竖屏和 844px 横屏标签、PaperRef 自动切换、返回入口、双侧滚动恢复、双指缩放和无横向溢出；
  - 禁用 JavaScript 后正文与 PDF 降级链接可用；全部场景 Runtime 异常为 0。
- `node probes/paper-public-phase2.mjs`、`paper-public-phase3.mjs`：公开 Reader、Range、下载、Demo、无 JS、Anchor 坐标/版本/URL 等回归全部通过。
- `node probes/paper-phase2.mjs`、`paper-phase3.mjs`：后台分页、缩放、旋转、共享缩略图、阅读进度、上传、真实选区与 Anchor 定位全部通过。
- `npm test`：114/114 通过，0 失败。
- `npm run typecheck`：通过。
- `npm run build`：通过；仅保留现有大 chunk 提示，Reader 入口约 21.5 KiB，共享 React/PDF.js chunk 约 590 KiB，Worker 约 1.34 MiB。

#### 5. 尚未解决的问题

- 当前自动化 Edge 与 Chrome 环境的原生 Fullscreen API 均返回 `not granted`，因此浏览器验收实际覆盖的是固定视口沉浸式降级路径；原生 API 成功路径已实现但未能在此环境验收，需在 Phase 5 部署环境复核。
- 未部署服务器，生产 Nginx 的 Range、Worker MIME 和缓存链路仍属于 Phase 5，本阶段没有以本地结果替代生产验收。
- 公开 Reader 的旋转控件及更全面的 Anchor 边界/性能压力测试仍按计划留到 Phase 6。

#### 6. 下一阶段计划

Phase 5 仅处理构建与资源部署验收：检查独立 Reader 闭包、Worker、Prod/Demo 资源路径、HTML 与 Hash 资源缓存策略，并在生产 Nginx 链路实测 PDF Range、Worker MIME 和页面访问；不提前实施 Phase 6 的综合压力测试。

## 七、Phase 5：构建与资源部署

1. 新增独立 Paper Reader 构建入口及 JS/CSS。
2. 正确处理 React 依赖和 PDF.js Worker。
3. 资源同步至现有 SSG 静态资源目录。
4. 处理生产资源 URL、Demo/Prod 部署路径、缓存和版本更新。
5. 普通博客不加载 Paper Reader。
6. 不硬编码 `/assets/`、`/js/` 等路径，遵循现有 Demo/Prod 路径解析；产物不依赖开发服务器路径。

交付：JS/CSS 构建、Worker 配置、Demo/Prod 路径适配、缓存策略。

验收：生产环境可正常部署和访问。

### Phase 5 完成记录（2026-12-10）

**状态：已完成。** 功能提交 `66bcb8c2` 已推送 `origin/main` 并部署到服务器；Prod/Demo 静态重建、Nginx 安装、公网 HTTPS Reader/Worker/PDF Range 与缓存验收全部通过。临时验收论文和 PDF 已清理。

#### 1. 完成内容

- 核对真实 Vite 构建：Reader 闭包由带 Hash 的入口、共享 React/PDF.js chunk、CSS 和 PDF Worker 组成，不包含后台 `main` 入口、KaTeX 字体或其他编辑器专属资源。
- 直连 Node 静态服务对 `static/paper-reader/` 下带 Hash 的产物返回 `Cache-Control: public, max-age=31536000, immutable`；HTML 继续 `no-cache`，其他非 Hash 静态资源继续 1 小时缓存。
- Nginx 为 Prod/Demo Reader 闭包和论文 PDF 增加独立 location。Reader JS/CSS/Worker 与内容寻址 PDF 均使用一年 immutable 缓存；PDF 保留沙盒 CSP 与 `nosniff`，并由 Nginx 静态文件处理器提供 Range。
- 新增 Phase 5 自清理探针，覆盖构建 manifest 依赖闭包、逐字节复制、稳定资源版本、Prod/Demo URL、开发服务器路径隔离、普通文章隔离、JS/CSS/Worker MIME、HTML/Hash 资源缓存及 PDF HEAD/206。

#### 2. 修改文件

- `server/http-utils.mjs`：直连静态服务的 Reader Hash 资源缓存策略。
- `deploy/nginx/homepage.conf`：Prod/Demo Reader 与论文 PDF 的 immutable 缓存及资产沙盒配置。
- `probes/paper-public-phase5.mjs`：构建与部署资源契约探针。
- `probes/server/paper-production-acceptance.mjs`：固定 slug、自清理的 Prod/Demo 临时论文与 PDF 公网验收夹具。
- `docs/paper-reader-ssg-react-islands-plan.md`：状态与本记录。

#### 3. 关键实现细节

- 入口与依赖文件名完全来自 `.vite/manifest.json`，模板和 Nginx 不猜测 Hash，也不引用 `/@vite/`、`node_modules` 或 `web/dist` 开发路径。
- Reader 使用 `^~` 独立 location，避免 Prod 被通用静态文件正则降为 1 小时缓存，也避免 Demo 继承整个 `/demo/` 的 HTML `no-cache` 策略。
- 论文 PDF 从通用 `/assets/` 图片规则中分离；路径仍由 SSG 按 basePath 生成，Prod 为 `/assets/papers/...`，Demo 为 `/demo/assets/papers/...`，物理目录保持隔离。
- HTML 不被 immutable 缓存；发布重建会生成新入口/chunk URL，普通非 Hash CSS/JS 继续使用统一 `assetVersion` 查询参数。

#### 4. 测试结果

- `node probes/paper-public-phase5.mjs`：通过。Prod 与 Demo 的入口、CSS、Worker 均返回正确 MIME 和一年 immutable 缓存；PDF HEAD 为 200、单区间为真实 206 且响应体逐字节正确；普通文章无 Reader/Manifest。
- Reader manifest 闭包与实际复制文件集合完全一致，所有复制产物与 `web/dist` 逐字节一致；重复同步得到相同资源版本。
- 将候选 `homepage.conf` 上传到服务器 `/tmp`，通过临时主配置执行真实 `nginx/1.18.0` 的 `nginx -t`：语法与配置测试成功；随后删除临时文件，未安装配置或 reload Nginx。
- `node probes/paper-public-phase2.mjs`：真实浏览器 Prod/Demo Reader、Worker、Range、下载、无 JS 和普通文章隔离回归全部通过。
- 标准 bundle 部署执行 `deploy-remote.sh` 成功：服务器 HEAD 为 `66bcb8c2`，生产构建通过；Prod 重建 44 篇、Demo 重建 6 篇，`/`、`/edit/`、`/demo/`、`/demo/edit/` 均为 200，重定向与鉴权状态正常。
- `apply-nginx-fix.sh` 最终全部通过，3081 仅监听 `127.0.0.1` 与 `::1`。首次 reload 后旧 master 仍保留通配 socket；确认有效配置只有回环 listen 后正常重启 Nginx，再复跑全部断言通过。
- 公网 HTTPS 自动检查：Prod/Demo 论文 HTML 为 200/no-cache 且 CSP 正确；入口、CSS、Worker 均为 200、正确 MIME 和一年 immutable；PDF HEAD 为 200、`Accept-Ranges: bytes`，`bytes=0-1023` 返回真实 206、正确 Content-Range 与 1024 字节；普通首页无 Reader。
- Kimi Code 内置真实浏览器打开公网 Prod：完整静态正文和 PDF 首页正常，PaperRef 点击更新 `#paperref=production-acceptance-anchor` 并跳到第 2 页，顺时针旋转后第 2 页横向显示正常。Demo 公网页面也成功渲染 PDF 与工具栏。
- 临时夹具清理后，Prod/Demo 测试页面和 PDF 公网均为 404；递归检查两套静态 HTML 无测试 slug 引用，随后分别全量重建索引。

#### 5. 尚未解决的问题

- 原生 Fullscreen API 在内置浏览器中触发站点权限提示，未要求用户额外授权，因此仍未把原生成功路径标为已验收；沉浸式降级路径已在 Phase 4 真实浏览器中通过，不阻塞本次 SSG/Reader 部署交付。
- 公开旋转不持久化，刷新后恢复为 0；页码、缩放和分栏恢复不受影响。

#### 6. 下一阶段计划

Phase 5 与 Phase 6 均已完成并上线。后续若需单独验收原生 Fullscreen，可在用户明确允许站点全屏权限的浏览器中复测；其他已知本地与生产验收项均已关闭。

## 八、SEO、渐进增强与状态边界

### 8.1 SEO 与渐进增强

论文 HTML 在 JavaScript 执行前必须包含标题、作者、日期、论文元数据、完整正文、章节标题和 PaperRef 链接。

- 搜索引擎可直接读取正文。
- 保留正确 Title、Description、Canonical 和现有 Open Graph 机制。
- 可使用合适的 Article 结构化数据，但不虚构论文出版信息。
- JS 失败时正文可读；PDF 阅读器不可用时显示直接打开/下载链接。
- PaperRef 无 JS 时仍能打开对应 PDF 页码。
- 不为 React 把正文改为纯客户端请求。

### 8.2 阅读状态与 API 边界

第一版不为匿名阅读引入服务端状态系统：

- 笔记阅读进度沿用现有博客机制。
- PDF 当前页码、缩放、分栏宽度保存在浏览器本地。
- 当前 Anchor 可由 URL Hash 表示（如实现）。
- 本地状态键包含 paperId 和 pdfHash，避免替换 PDF 后恢复旧位置。
- 未来确有跨设备同步需求时再考虑账户和进度 API，不提前建设复杂接口。

## 九、Phase 6：测试与验收

必须真实浏览器测试，不能只依赖 Build 和 TypeScript。

### 9.1 普通博客回归

验证布局、目录、主题、图片、数学公式、代码块、文章搜索、阅读进度不变；不加载 React Reader 或 PDF.js。

### 9.2 论文页面

验证标题元数据、完整正文、PaperRef、PDF 加载、分页、搜索、缩放、下载、独立滚动、分栏拖动和目录。

### 9.3 Anchor

至少覆盖页首/中/底、多行、多矩形、不同缩放、旋转、窗口变化、PDF 延迟加载、Hash 不匹配、Anchor 不存在、带 Anchor URL 直达、PDF 加载失败。

### 9.4 移动端

至少覆盖手机竖屏/横屏、笔记/PDF 切换、引用自动切换、保留笔记位置、触摸缩放和无横向溢出。

### 9.5 性能

检查普通文章无额外 React；论文页只加载一次 Reader；Worker 正常；大型 PDF 不全量渲染；翻页不积累无用 Canvas；快速连续点击无过期定位；缓存策略正常。

### 9.6 自动化

```bash
npm test
npm run typecheck
npm run build
```

结合已有浏览器测试工具补充必要 E2E。若尚无框架，先检查可用工具，不为少量测试盲目引入大型基础设施。

交付：自动化测试、浏览器测试、普通博客回归报告、性能检查、最终实施报告。

### Phase 6 完成记录（2026-12-10）

**状态：已完成。** 本地自动化、真实浏览器综合回归、性能验收及生产公网复核均已通过；功能随 `66bcb8c2` 部署，临时生产夹具已清理。

#### 1. 完成内容

- 公开 Reader 新增顺时针旋转控件，复用共享 `PdfPageView` 的 PDF.js rotation viewport，不复制坐标或页面渲染逻辑。
- 页渲染缓存、普通跳页、适应宽度、等待目标页和 Anchor 定位现在同时校验 scale 与 rotation；过期旋转视口不会用于高亮或滚动计算。
- 坐标单元测试扩展到 0/90/180/270 度、0.5/1/1.75/4 倍缩放和非零页面偏移，并按 PDF.js 实际 `PageViewport` 矩阵校验正反变换。
- 新增 Phase 6 综合浏览器探针，补齐普通博客文章搜索/复制/阅读进度、页首/中/底 Anchor、公开旋转、窗口变化、PDF 延迟与失败加载、大型 PDF Range 和 Canvas 释放。
- 复跑 Phase 2–5 公开端与后台 Phase 2–3 探针，覆盖既有分页、全文搜索、下载、移动端、全屏降级、本地状态、真实选区和后台旋转回归。

#### 2. 修改文件

- `web/features/paper/reader/PaperReaderApp.tsx`：公开旋转状态、工具栏按钮及 scale/rotation 视口一致性校验。
- `tests/paper-ui.test.mjs`：四种旋转与多档缩放坐标测试。
- `probes/paper-public-phase6.mjs`：最终综合浏览器与性能探针。
- `docs/paper-reader-ssg-react-islands-plan.md`：状态、测试报告与最终架构说明。

#### 3. 关键实现细节

- 旋转仍使用 PDF 原始坐标；`pdfRectToOverlay()` 从当前 PDF.js viewport 换算矩形，未保存任何浏览器屏幕绝对坐标。
- `pendingScrollRef` 和 `pageViewportsRef` 记录 rotation；目标页只有在 scale、rotation 都与最新状态匹配时才完成 Anchor 等待。
- 延迟加载探针先清空缓存并使用新文档 URL，再通过探针服务器的文件 `stat` 关卡暂停真实 PDF 响应，确认 URL Anchor 在文档加载前保留、加载后继续定位。
- 性能探针使用 48 页、4 MiB 以上 PDF，检查真实 206、初始按需渲染和六次大幅跨页后的活动 Canvas 上限，不仅依赖构建或单元测试。

#### 4. 测试结果

- `node probes/paper-public-phase6.mjs`：全部通过：
  - 普通文章布局、桌面/移动目录、主题、图片、数学公式、代码块、代码复制、首页文章搜索与阅读进度正常，Reader/Worker 网络请求均为 0；
  - 48 页 PDF 初始仅 2 个活动 Canvas，Reader 入口和 Worker 各加载一次；
  - 页首、页中多行多矩形、页底定位正确，缩放及顺时针 90° 后坐标误差在 0.25px 内；
  - 1200×800 窗口变化并重新适应宽度后定位正常；连续跳转 9/17/33/48/12/40 页，活动 Canvas 始终不超过 8，首页位图释放；
  - PDF 延迟加载后 Anchor 自动继续，404 时显示错误与原始 PDF 链接且不执行错误定位；Runtime 异常为 0。
- `node probes/paper-public-phase2.mjs`：分页、缩放、适应、全文搜索、下载逐字节一致、真实 Range、Demo、无 JS、错误重试、普通文章隔离和手机视口全部通过。
- `node probes/paper-public-phase3.mjs`：Page/Text/Region Anchor、多矩形、Hash/页码错误、URL 直达、hashchange、冲突与快速连续点击全部通过。
- `node probes/paper-public-phase4.mjs`：桌面分栏/独立滚动/目录、拖动与键盘调整、缩略图、本地恢复、Light/Dark、全屏降级、390px 竖屏与 844px 横屏、触摸缩放及无 JS 全部通过。
- `node probes/paper-public-phase5.mjs`：构建闭包、Prod/Demo 路径、MIME、缓存与 Range 全部通过。
- `node probes/paper-phase2.mjs`、`paper-phase3.mjs`：后台共享 PDF 加载、缩略图、旋转、阅读进度、上传替换、真实文本/区域选区与 Anchor 全部通过。
- `npm test`：最终 114/114 通过，0 失败。首次全量运行暴露新增 270° 逆变换测试公式错误，修正后隔离测试与完整套件均通过；未修改无关实现或测试。
- `npm run typecheck`：通过。
- `npm run build`：通过；Reader 入口约 22.15 KiB，共享 React/PDF.js chunk 约 590.45 KiB，Worker 约 1.34 MiB，仅有既有大 chunk 警告。
- 生产公网复核：Prod/Demo HTTPS 页面、React Reader、PDF Worker、PaperRef 第 2 页定位、公开旋转、MIME、一年 immutable 和真实 PDF 206 全部通过；测试内容清理与全站引用扫描通过。详见 Phase 5 测试记录。

#### 5. 尚未解决的问题

- 原生 Fullscreen 成功路径在内置浏览器中需要用户批准站点权限，本次未额外请求授权；已验收的沉浸式降级路径不受影响。
- 公开旋转不写入本地阅读状态；刷新后恢复页码、缩放和分栏，但旋转重置为 0。这是当前明确行为，不影响 Anchor 坐标正确性。

#### 6. 下一阶段计划

全部计划阶段已完成并部署。后续仅按实际产品需求迭代；原生 Fullscreen 可在用户授权站点权限后单独补测。

#### 7. 最终实施报告

**最终架构：**

```text
.tydora / PaperMeta / PaperRef
              |
              v
       SSG Builder + 共享 Markdown Renderer
         |                         |
         | 普通文章                | 论文文章
         v                         v
 renderArticlePage          renderPaperArticlePage
 blog.css / blog.js          完整正文 + TOC + Manifest + 空挂载点
                                   |
                                   v
                       paper-reader-entry.tsx（唯一 Island）
                                   |
                  +----------------+----------------+
                  |                                 |
        页内 PaperRef CustomEvent           usePdfDocument / PdfPageView
        Hash 校验 + URL Hash                共享 PDF.js + Worker + Range
                  |                                 |
                  +--------> Anchor 定位/高亮 <------+
                                   |
                         /assets/papers/<id>/<hash>.pdf
                         Node 直连或 Nginx 静态 Range
```

**React 入口与构建：** `vite.config.ts` 保留后台 `index.html` 并新增 `paper-reader-entry.tsx` 输入，启用 build manifest。`server/ssg/assets.mjs` 递归收集入口 imports/CSS/assets，仅复制 Reader 闭包到 `static/paper-reader/`；`templates.mjs` 按 Prod/Demo basePath 输出带 Hash URL。普通文章没有该入口。

**PDF.js 复用：** 前后台共享 `usePdfDocument.ts`、`PdfPageView.tsx`、`PdfThumbnail.tsx`、`pdf-viewer.css` 与 `pdfCoordinates.ts`。后台保留上传、文档写回、选区和阅读进度适配；公开端只读，使用 64 KiB Range chunk、可见页渲染、离屏位图释放和卸载销毁，不包含 `notesApi` 或编辑器状态。

**PaperRef 通信：** SSG 链接只携带 Anchor ID；`PaperAnchorNavigator.ts` 在论文工作区内委托点击，并向本页挂载节点发送局部 CustomEvent。Reader 从安全 Manifest 读取完整 Anchor，校验 PDF Hash/页码，等待匹配 scale/rotation 的 viewport 后换算矩形、滚动和高亮；URL 使用 `#paperref=<id>`，无 JS 时保留 `PDF#page=N`。

**SSG 模板：** 普通文章继续 `renderArticlePage()`；论文由 `parsePaperMeta()` 分流到 `renderPaperArticlePage()`。标题、作者、出版元数据、标签、目录和完整正文均在 HTML 中，另含 Canonical/OG/ScholarlyArticle、原始 PDF 降级和安全 JSON Manifest，不使用客户端正文请求或全站 SSR。

**API 与 Asset：** 未新增匿名阅读状态 API 或 Paper 数据库。PDF 沿用 Vault 内容寻址资产与 `/assets/papers/...`；Node 提供 GET/HEAD、200/206/416 和一年 immutable 缓存，生产 Nginx 配置使用静态 Range。阅读页码、缩放和分栏仅存 localStorage，键包含 paperId/pdfHash。

**性能结论：** 普通博客 React/PDF.js 请求为 0；论文页仅一个 Reader 入口和一个 Worker；24 页回归初始 2 页、搜索跳转后 5 个活动 Canvas，48 页压力场景初始 2 个且多次跨页不超过 8，离屏首页 Canvas 宽度归零；大型 PDF 真实使用 HTTP 206。

**桌面/移动与普通博客：** 1440px/1200px 桌面双栏、窗口 resize、分栏拖动、独立滚动、主题、搜索、下载和旋转通过；390px 竖屏、844px 横屏、标签切换、滚动恢复和双指缩放通过；普通博客布局、TOC、主题、图片、数学、代码、复制、搜索和阅读进度通过。

**已知限制：** 功能已上线并完成 Prod/Demo 公网验收。唯一保留的验收限制是内置浏览器的原生 Fullscreen 需要用户批准站点权限；沉浸式降级已通过。公开旋转按设计不持久化。

## 十、架构复杂度约束

禁止：

- 将整个博客迁移为 SPA，为普通文章引入 React，或引入全站 SSR。
- 建立独立 Paper 数据库，重建 PDF 文件管理，重复实现 PDF.js 阅读逻辑。
- 引入 Redis，为匿名阅读增加不必要服务端状态或复杂阅读进度 API。
- 复制后台编辑器作为前台阅读器，改变普通文章现有存储格式。

优先复用 `.tydora`、PaperMeta、PaperRef、Anchor、PDF Assets、PDF.js、现有 Vault、SSG、博客主题和样式变量。若现有实现不适合复用，先说明具体原因，再选择最简单替代方案。

## 十一、最终验收标准

1. 普通博客仍由 SSG 生成，布局和功能不受影响。
2. 论文笔记使用独立 SSG 模板，正文完整存在于 HTML。
3. 论文页面仅在需要时加载 React，阅读器可正常显示 PDF。
4. 后台和前台尽可能共享 PDF 底层阅读逻辑。
5. PaperRef 精确定位 PDF 页面及区域，不受缩放和窗口变化影响。
6. 桌面左右分栏，移动端笔记/PDF 切换，主题切换正常。
7. SEO 不退化，PDF Range 正常，Demo/Prod 资源均可访问。
8. 普通文章不产生额外 React/PDF.js 加载成本。
9. 自动化测试、类型检查和生产构建全部通过。

最终报告必须包含：最终架构图、新增及修改文件、React 入口和构建说明、PDF.js 复用方案、PaperRef 事件通信机制、SSG 模板说明、API 与 Asset 使用说明、性能测试、桌面/移动端测试、普通博客回归结果和已知限制。

最终产品定位：Tydora 仍是以静态内容发布为基础的个人知识博客，通过 React Islands 获得动态阅读能力；论文笔记成为笔记与原文深度联动的研究阅读工作区。
