# TydoraWeb 动态应用架构评估

> 评估日期：2026-12-11  
> 初次评估基线：`main` / `4924447c7d51d37a41a3c44cb82e7427ba8866e41da3097a544ea9997f10184b`，包含 P01–P04 的未提交 UX 改动。  
> 最终复验基线：`main` / `8a93140ce44d00b95e8190c6b67d541fdc36ceba6a337d1e2ee06606aeeda927`，包含全部未提交 UX 改动；P03 的 UX-014 修复不改变本文架构与发布边界结论，P05 最终探针已通过。  
> 范围：只评估公开博客及其与写作工作台、Vault、发布流程和部署的关系；不实施 SSR/SPA 迁移，不修改生产配置或数据。

## 1. 结论摘要

**建议继续采用 SSG + 轻量脚本 + 按需 React Islands，不建议当前迁移到全站 SSR 或完整 SPA。**

依据不是“静态站更简单”这一抽象偏好，而是当前真实需求与实现：

- 首页、归档、关于和普通文章主要是全量相同的公开内容；导航、标签、搜索、主题、目录和代码复制已经由 `server/ssg/scripts/blog.js` 完成，不需要请求时渲染。
- 论文笔记是局部高交互页面。静态 HTML 已包含可索引的笔记正文和元数据，只有 PDF 阅读器挂载为 React Island；P03 已验证双栏、搜索、Anchor、移动切换和状态恢复，没有超出 Island 能力边界的未完成需求。
- 保存与发布已经通过“当前 Vault”与“静态公开产物”分离。直接让 SSR 请求读取当前 Vault，反而会把已发布文章后续保存的草稿带公开，必须另建已发布快照与缓存失效机制。
- 公开模板是 `server/ssg/templates.mjs` 中的 HTML 字符串，不是可复用 React 组件。完整 SPA 需要重写这些页面、公开搜索和 SEO 数据层；工作台是 React 并不能显著降低这部分成本。
- 当前部署已经让 Nginx 直接提供静态公开页，HTML 使用 `no-cache`，带哈希的 Reader 与 PDF 可长期缓存。迁移会把原本由静态文件处理的请求转为 Node.js 常驻渲染和缓存一致性问题。

SSG 仍有明确限制：单篇发布会读取并渲染所有已发布文章；每页内嵌完整公开搜索索引；发布元数据与文件输出不是一个事务；公开 HTML 没有独立的 `publishedRevision`/release ID。这些是值得度量和渐进修正的工程问题，但都不构成现在重写成动态应用的充分理由。

## 2. 已核实的当前架构

### 2.1 模块与数据归属

| 模块 | 当前实现与证据 |
| --- | --- |
| 写作工作台 | React 19 SPA。Vite 同时构建工作台 `web/index.html` 与独立论文 Reader 入口，见 `vite.config.ts:48-58`。 |
| HTTP 服务 | Node.js 原生 `http.createServer`。入口依次处理 `/assets/`、`/api/*`、`/edit/` 和本地静态博客，见 `server/index.mjs:87-247`。 |
| API 路由 | `server/routes/system.mjs` 负责版本、鉴权状态、资源、搜索和重建；`notes.mjs` 负责 CRUD、发布、取消发布、置顶、保护及移动；`folders.mjs` 负责目录。 |
| 文档存储 | `root/vault/<slug>.tydora` 是 `.tydora` v1 JSON 信封，包含标题、正文、时间、`revision` 和可选 `docId`，见 `shared/tydora-format.ts:140-151,215-264`。 |
| 发布元数据 | `root/meta.json` 保存 `published`、`publishedAt`、`pinned` 等；与正文文件分离。 |
| 保存可靠性 | 文档写入使用原子替换、命名空间互斥锁、强乐观锁与 `.history` 写前快照，见 `server/vault.mjs:990-1195`。 |
| 普通公开页 | `server/ssg/builder.mjs` 从已发布 `.tydora` 生成完整静态 HTML；普通文章无 React 运行时，页脚标记为 `static · zero runtime framework`。 |
| 论文公开页 | 同一 SSG 管线生成笔记正文、论文元数据和 manifest；`paper-reader-entry.tsx` 仅在 `#paper-reader-root` 挂载 React，并安装 Anchor/分栏桥接。 |
| 公开搜索 | SSG 把已发布文章的 slug、标题、日期、摘要、标签和 URL 序列化为每页中的 `#blog-index` JSON，由 `blog.js` 在客户端匹配；不是正文全文搜索，见 `server/ssg/builder.mjs:127-139` 与 `server/ssg/templates.mjs:166-179`。 |
| 工作台搜索 | 另一个服务端增量全文索引读取全部 Vault 文档，支持正文、标题、标签和 Ruby 展开，带 generation 同步与损坏回退，见 `server/search-index.mjs:1-8,150-204`。两者不可混为一谈。 |
| 图片与 PDF | 图片写入静态 `assets/`；PDF 流式写入 `assets/papers/<paperId>/<sha256>.pdf`，文件名包含内容哈希。Node 本地服务支持 PDF Range；部署环境由 Nginx 静态处理器支持。 |

### 2.2 当前部署图

```mermaid
flowchart LR
  Visitor[公开访客] --> Caddy[Caddy :443\nTLS 与反向代理]
  Author[作者 / Demo 用户] --> Caddy
  Caddy --> Nginx[Nginx 127.0.0.1:3081]

  Nginx -->|Prod /, 静态 HTML/CSS/JS/PDF| ProdStatic[/var/www/blog]
  Nginx -->|Demo /demo/, 独立静态目录| DemoStatic[/var/www/demo/blog]
  Nginx -->|Prod /edit/ 与 Demo /demo/edit/| WebDist[/opt/TydoraWeb/web/dist]
  Nginx -->|/api/*| ProdNode[Node 127.0.0.1:3082]
  Nginx -->|/demo/api/*| DemoNode[Node 127.0.0.1:3083]

  ProdNode --> ProdVault[/root/blog/vault + meta.json]
  DemoNode --> DemoVault[/root/blog-demo/vault + meta.json]
  ProdNode -->|发布 / 重建| ProdStatic
  DemoNode -->|发布 / 重建| DemoStatic
```

Caddy 只负责 TLS 与到 Nginx 的反向代理，见 `deploy/caddy/Caddyfile`。Nginx 的 `location` 顺序把 Reader 静态闭包、PDF、图片、编辑器、API 和公开 HTML 分开；Prod 与 Demo 的资源和 API 均隔离，见 `deploy/nginx/homepage.conf:50-169`。

| 维度 | Prod | Demo |
| --- | --- | --- |
| Node 服务 | `tydora-blog.service`，3082 | `tydora-blog-demo.service`，3083 |
| 路由 | `/`、`/edit/`、`/api/` | `/demo/`、`/demo/edit/`、`/demo/api/` |
| 数据 | `/root/blog` | `/root/blog-demo` |
| 静态输出 | `/var/www/blog` | `/var/www/demo/blog` |
| 默认鉴权 | 单用户 Token/Session | `BLOG_NO_AUTH=1`，签名访客与既有 Demo 权限规则 |
| 代码 | `/opt/TydoraWeb` 的同一 `main` 构建 | 同左 |

`deploy/deploy-remote.sh` 的顺序为更新同一代码克隆、按需安装依赖、`npm run build`、同时重启两个服务、分别调用 Prod/Demo `/api/rebuild`，再检查四条页面路由和鉴权状态。部署脚本不是公开发布机制本身：部署触发全量重建；单篇文章是否公开仍由 `meta.json` 的 `published` 决定。

### 2.3 当前页面请求流程

```mermaid
sequenceDiagram
  participant B as 浏览器
  participant C as Caddy
  participant N as Nginx
  participant S as 静态目录
  participant R as React Reader Island

  B->>C: GET /slug.html 或 /demo/slug.html
  C->>N: HTTPS 终止后反代
  N->>S: try_files 读取已生成 HTML
  S-->>B: 完整 HTML + 外链资源 + 公开搜索索引
  B->>N: 请求带 assetVersion 的 CSS/JS
  alt 论文页面
    B->>N: 请求带内容哈希的 Reader 闭包
    B->>N: Range GET 内容哈希 PDF
    R->>R: 本地渲染、搜索、Anchor 与阅读状态持久化
  else 普通文章
    Note over B: 仅轻量 blog.js；无 React 启动成本
  end
```

本地独立运行时，`server/index.mjs:225-247` 也能直接提供相同静态文件；生产链路的公开页面访问不需要调用 Node。Nginx 对 HTML 使用 `Cache-Control: no-cache`，允许缓存但每次重新验证；普通静态资源约 1 小时，带哈希的 Reader/PDF 为一年 `immutable`。`assetVersion` 查询参数来自 CSS、JS、KaTeX、图标和 Reader 清单的内容哈希，见 `server/ssg/assets.mjs:129-132`。

## 3. 保存、发布与资源边界

### 3.1 普通文章完整流程

```mermaid
sequenceDiagram
  participant U as 作者
  participant W as React 工作台
  participant A as Node API
  participant V as 当前 Vault
  participant G as SSG Builder
  participant P as 公开静态目录

  U->>W: 新建或编辑文章
  W->>A: POST /api/notes 或 PUT /api/notes/:slug\n携带 revision + docId
  A->>V: 原子写入 .tydora，增加 revision\n更新工作台全文索引
  Note over P: 不调用 SSG；现有公开 HTML 不变

  U->>W: 点击正式发布
  W->>W: flushSave()，保存失败则停止发布
  W->>A: POST /api/publish {slug}
  A->>V: meta[slug] = published:true, publishedAt
  A->>G: publishPost(slug)
  G->>V: 读取当前所有 published 文档
  G->>P: 写当前文章、相邻文章及首页/归档/关于/404
  Note over P: 静态 HTML 是发布时的内容快照\n后续自动保存不会改它

  U->>A: POST /api/unpublish/:slug
  A->>V: published:false
  A->>P: 删除 slug.html，重建索引页
```

关键边界由代码直接保证：`PUT /api/notes/:slug` 只更新文档与全文索引，不调用 `ssg`；发布路由才设置 `published` 并调用 `publishPost()`，见 `server/routes/notes.mjs:175-325,515-546`。工作台的 `publishNoteDocument()` 先等待 `flushSave()`，失败则不发送发布请求。

**版本语义：** `.tydora` 的 `revision` 能标识当前源文档版本，静态 HTML 则固定了某次发布渲染结果；`publishedAt` 记录发布时间，静态资源另有 `assetVersion`。但是当前 `meta.json` 没有记录本次发布对应的 `publishedRevision` 或独立 release ID，HTML 也未输出源 revision。因此“已发布产物是快照”成立，“可从公开产物直接反查精确源 revision”并不成立。

**一致性限制：** 发布路由先写 `published:true` 再生成文件，二者不是事务；若生成失败，元数据可能已经变更。取消发布/删除会移除目标 HTML 并更新索引页，但 `removePostStatic()` 不像 `publishPost()` 那样重建相邻文章，相邻页的旧上一篇/下一篇链接可能要等下一次相关发布或全量重建才消失。这是当前实现限制，不是本次 UX 阶段新引入的回归；P05 不借此改变发布机制。

### 3.2 论文笔记与 PDF 完整流程

1. 新建论文时先创建普通 `.tydora` 文档；PDF 通过 `POST /api/assets/paper` 流式上传。服务端验证后计算 SHA-256，将文件放到 `assets/papers/<paperId>/<sha256>.pdf`，再把 URL/hash 写回论文 Frontmatter。
2. 保存论文与保存普通文章相同，只更新当前 Vault 和工作台索引。替换 PDF、修改 Anchor 或修改笔记均不会因“保存”而重写公开 HTML。
3. 发布时 `parsePaperMeta()` 与 `renderTydoraMarkdown()` 生成笔记正文、论文元数据、Anchor manifest 和 ScholarlyArticle 结构化数据；`renderPaperArticlePage()` 输出 canonical、Open Graph、PDF 回退链接及 Reader 挂载点。
4. `syncPaperReaderAssets()` 从 Vite manifest 收集 Reader 入口、依赖 chunk、CSS 和 PDF Worker 的完整闭包，拷入 `static/paper-reader/`。部署后的全量重建会同步最新 Reader；只重新发布文章使用当前已同步闭包。
5. 访客拿到静态笔记和 manifest 后才启动 React Island。PDF URL 与 `pdfHash` 一起进入 Reader，Anchor 继续按 hash 校验，阅读状态按论文及版本隔离。

PDF 和图片的公开访问由资源 URL 与 Nginx/Node 静态分支决定，不随文章 HTML 的删除而自动删除。内容哈希 PDF 可长期缓存，旧 PDF 直链仍可能存在；取消发布保证的是公开页面和索引失效，不等于销毁已上传资源。任何未来架构都必须明确保留这一既有规则，若要改成随发布回收资源，应另立数据生命周期任务。

## 4. 三种方案

### 4.1 方案 A：继续 SSG + React Islands

```mermaid
flowchart LR
  Edit[工作台保存] --> Vault[当前 .tydora + meta.json]
  Vault -->|显式发布 / 运维重建| Build[SSG Builder]
  Build --> Html[完整静态 HTML]
  Build --> Index[内嵌公开搜索索引]
  Assets[Vite / CSS / PDF] --> Static[静态目录]
  Html --> Static
  Static --> Nginx[Nginx 直接响应]
  Nginx --> Browser[浏览器]
  Browser -->|仅论文等复杂区域| Island[React Island]
  Browser -->|导航/搜索/主题/目录| Script[轻量 blog.js]
```

**优势**

- 首屏主体无需等待 API、React hydrate 或服务器读取 Vault。普通文章只加载所需 CSS 和 `blog.js`，数学字体和论文 Reader 按页面加载。
- 完整正文、标题和 description 已在 HTML；论文另有 canonical、Open Graph 和 ScholarlyArticle。无 JS 时普通文章仍可读，论文仍保留原始 PDF 回退。
- 公开请求不占用 Node 渲染资源，静态托管、缓存和回滚都简单。
- 与当前发布语义天然匹配：生成文件即公开快照，保存草稿没有写入公开目录的副作用。
- P02–P04 的实际需求均已在此架构内完成，未出现必须依赖全站客户端路由或服务端个性化才能实现的交互。

**局限与改进点**

- `publishPost()` 每次调用 `loadPublishedEntries()`，会读取并渲染所有已发布文档，再只写目标及相邻文章；文章增多后发布耗时和 I/O 会增长。
- 每页都内嵌完整公开索引，文章数和摘要总量增加会重复放大 HTML；可改为独立版本化公开索引文件或按需 API，而不必改 SPA。
- 单篇发布、取消发布、移动、置顶和全量重建的依赖更新规则分散，需要契约测试与更明确的发布事务/版本记录。
- 新 Island 与静态模板通过 DOM、manifest 和事件桥接，复杂交互增加时必须维护接口；应优先抽取共享数据契约，而不是默认扩大为全站 SPA。

### 4.2 方案 B：Node.js SSR + React Islands

```mermaid
flowchart LR
  Edit[工作台保存] --> Draft[当前 Vault\n仅作者可见]
  Draft -->|发布事务| Snapshot[已发布快照\nslug + publishedRevision + releaseId]
  Snapshot --> CacheWrite[使对应页面/索引缓存失效]
  Request[公开请求] --> Nginx[Nginx]
  Nginx --> Node[Node 页面路由 + SSR]
  Node --> Cache{有效发布缓存?}
  Cache -->|命中| Html[公开 HTML]
  Cache -->|未命中| Snapshot
  Snapshot --> Render[模板渲染 + Island manifest]
  Render --> Html
  Html --> Browser[浏览器 + Islands]
```

**可行性与优势**

- Node 服务、Markdown 渲染器、Vault 和 React 已存在，技术上可以逐步增加页面路由，不需要更换语言。
- 对确需请求时数据的首页、个性化页面或权限感知页面，SSR 仍能输出可索引 HTML，并复用 Island 处理 PDF 等交互。
- 可按路由引入，保留普通文章 SSG，形成混合架构，而不是一次性全站替换。

**必要改造与代价**

- 新增公开页面路由、请求级数据加载、错误页、流式/缓冲响应、超时和资源水位管理；Nginx 的公开 `try_files` 需调整。
- **不得直接读取当前 Vault 作为公开数据源。** 已发布文章后续保存会改变当前文档，直接 SSR 会泄露未重新发布的修改。应建立独立已发布快照，至少记录 slug、源 `revision`、`docId`、发布时间、release ID 和资源版本。
- 发布、取消发布、重命名、置顶、目录批量操作和部署都要定义失效集合。缓存键至少包含实例（Prod/Demo）、basePath、slug、release ID 和 assetVersion；HTML 不可按 PDF 的一年 immutable 策略缓存。
- 快照写入、公开状态与缓存失效应形成可恢复事务；失败时保留上一版本，不能让“发布 API 失败”产生半公开状态。
- 每个公开请求都会增加 Node 可用性依赖。即使使用短时 HTML 缓存，也要监控 TTFB、并发渲染、内存和缓存命中率；当前没有证明这些成本能换来必要能力。

**适用范围**

只在未来出现明确的请求时内容需求时，对对应路由采用 SSR。普通文章、关于和论文正文可继续保持 SSG；不建议把 SSR 作为默认替换层。

### 4.3 方案 C：完整 React SPA

```mermaid
flowchart LR
  Request[公开请求] --> Static[静态 SPA Shell]
  Static --> JS[下载并启动完整公开 React Bundle]
  JS --> Router[客户端路由]
  Router --> API[公开内容 API]
  API --> Published[已发布快照 / 公开数据服务]
  Published --> API
  API --> Router
  Router --> View[首页/归档/文章/论文组件]
  View --> Browser[客户端渲染]
```

**优势**

- 客户端路由可保留跨页状态，减少传统整页导航的重复初始化；复杂应用状态可以集中管理。
- 若公开前台未来变成持续操作的客户端知识应用，共享 React 组件和状态模型会更有价值。

**代价与不适配点**

- 当前公开模板不是 React 组件，首页、归档、关于、404、文章、论文头部与页脚都要重写；`blog.js` 的搜索、焦点圈定、ScrollSpy、目录、主题、复制和标签行为也要迁移或重新适配。
- 必须新增只暴露已发布内容的 API 与数据模型。让 SPA 直接复用当前工作台 `/api/notes` 不合适，因为后者覆盖当前 Vault 和全部文档，并有鉴权/编辑语义。
- 首次文章正文依赖 JS 与 API 后才能出现；错误、慢网络和 JS 禁用时需要额外回退。现有静态 SEO、论文结构化数据和无 JS PDF 回退不会自动保留。
- 为补救 SEO/首屏而加入预渲染或 SSR，会重新引入构建或服务端渲染层，使“完整 SPA 简化架构”的前提消失。
- 公开 shell、JS、API 与 PDF 分别需要缓存策略；发布后还必须失效内容 API，而不只是替换 HTML。
- 页面切换更灵活是当前少数明确收益，但现有页面规模和交互需求没有证明其收益高于模板重写、包体、SEO 和测试成本。

**结论：** 当前不推荐。若未来确实需要 SPA，也应先建立公开快照 API 与 SEO 方案，不能把编辑器 SPA 的入口直接复用为公开博客。

## 5. 规定维度对比

下表的“低/中/高”指相对成本或负担，不是脱离实现的性能评分。

| 维度 | SSG + Islands | SSR + Islands | React SPA |
| --- | --- | --- | --- |
| 首屏性能 | **当前最合适。** Nginx 直接返回完整 HTML；普通文章无 React，论文仅局部加载 Reader。风险是内嵌公开索引随文章数增大。 | 完整 HTML 有利于可交互前可见性，但缓存未命中时增加 Vault/快照读取、模板渲染和 Node TTFB；需实测才能量化。 | Shell 很快不等于正文很快；还需下载 JS、启动路由、请求内容 API。代码拆分和预渲染可缓解，但增加系统层。 |
| SEO | 正文和元数据直接存在；论文有 canonical/Open Graph/结构化数据及 PDF 回退。普通文章可继续补齐 canonical 等，但不需要换架构。 | 可保持同等 SEO，前提是发布快照、状态码、canonical 和结构化数据全部迁移且缓存不产生陈旧页面。 | 默认只返回 shell 时最弱；依赖爬虫执行 JS，或额外做预渲染/SSR。现有 SSG SEO 成果需逐项复刻。 |
| 页面切换 | 整页导航，但静态响应和浏览器缓存简单；当前规模下不是已知瓶颈。 | 默认仍是整页导航，可另加客户端增强，但又会增加状态层。 | 客户端路由和共享状态最强，适合持续应用式操作；当前博客主要是阅读与跳转，收益有限。 |
| 动态数据 | 公开静态内容合适；个性化需新增专用 API/Island。公开搜索目前纯客户端且只含已发布条目。 | 请求时数据、个性化和权限感知最自然，但必须严格区分草稿与公开快照。 | API 驱动灵活，但公开数据模型、加载/错误状态和缓存都要新建；动态能力本身不是当前需求。 |
| 缓存复杂度 | **最低。** HTML 重新验证；版本化 CSS/JS 与内容哈希 Reader/PDF 长缓存。发布主要替换文件。 | **最高之一。** 页面、数据、Island manifest 与多实例缓存需统一失效；可设短时共享缓存但仍有陈旧窗口。 | Shell/JS 可长缓存，内容 API 仍需按发布失效；首屏数据与页面导航缓存增加一层。 |
| 服务器负担 | 公开读流量主要由 Nginx 和磁盘承担；构建成本集中在发布/重建。 | 常驻承担公开读流量；需要容量、超时、故障降级与缓存监控。 | 静态 shell 负担低，但内容 API 承担读流量；Node 不负责模板渲染，CPU 通常低于 SSR。 |
| 开发成本 | 继续使用现有模板、渲染器、脚本和 Island；优先做索引拆分或发布事务等局部改造。 | 中等至较高：公开路由、快照、release、缓存、部署与回归均需新增；可逐页实施。 | 最高：字符串模板和交互需组件化重写，另建公开 API、路由、加载态与 SEO/预渲染策略。 |
| 维护成本 | 构建依赖与 Island 桥接需要维护，但当前团队已有完整测试和探针。 | 同时维护 SSG/SSR 路径时可能出现模板和发布语义分叉；还需线上渲染运维。 | 长期维护路由、API 版本、客户端状态、包体和多页面等价行为；与工作台共享代码有限。 |
| 发布流程兼容性 | 当前已把保存与静态公开产物分离；需补强发布版本记录与失败恢复，而非改变语义。 | 只有引入独立已发布快照、release ID 和精确失效才兼容。直接 SSR 当前 Vault 明确不兼容。 | 公开 API 必须只读快照，并按发布/取消发布失效；不能把当前 Vault 或工作台搜索 API 暴露为公开内容源。 |
| 现有代码复用 | **最高。** 直接复用全部模板、Markdown 渲染、CSS、`blog.js`、Reader 和部署。 | 可复用 Markdown 渲染、CSS 和 Islands；模板可迁移为 SSR 函数，但数据读取、路由和缓存需改。 | 可复用 Markdown 渲染逻辑、部分类型和 PDF React 组件；公开字符串模板、脚本与静态请求路径复用低。 |

## 6. 发布与缓存契约

无论未来采用哪种方案，都应把下列行为写成跨实现的契约测试：

1. 新建草稿后公开 URL 为 404，首页、归档和公开搜索不包含它。
2. 已发布文章保存新 revision 后，公开 HTML、首页摘要和公开搜索仍保持上一次发布内容。
3. 正式发布必须先成功保存；发布产物记录源 `revision`、`docId`、发布时间和 release ID，资源清单记录 assetVersion。
4. 重复发布同一 revision 应可安全重试；失败时继续提供上一个完整公开版本，不留下半篇新 HTML 或错误公开状态。
5. 发布更新目标文章、所有受影响的上下篇、首页、归档、关于/404 内嵌索引及对应公开搜索数据。
6. 取消发布和删除使目标公开 URL 失效，并移除所有列表、搜索及上下篇引用；重命名和目录批量移动执行等价失效。
7. 缓存键和失效包含 Prod/Demo 实例与 basePath，两个环境不能共享公开内容缓存。
8. PDF 继续按 `paperId + sha256` 提供 Range 与长期缓存，Anchor 继续校验 `pdfHash`；取消发布页面的资源语义不被无意改变。
9. 普通文章无 JS 仍可读，论文至少保留静态笔记和原始 PDF 回退；主题仍可在客户端切换，不制造按主题的服务端缓存变体。
10. 部署全量重建只重建已发布快照，不能把未发布草稿或已发布文章的新草稿 revision 自动公开。

对 SSR 的具体建议是：**先建立独立快照存储，再做 SSR，而不是先让 Node 读 Vault 再补权限判断。** 发布时生成不可变快照和 release；公开缓存只接受已成功提交的 release。取消发布通过公开指针撤回或切换到“无发布版本”，再失效相关缓存。Prod/Demo 使用各自命名空间，部署时资源版本变化只触发必要的页面失效。

## 7. 关键模块改造范围

| 模块 | 保持 SSG 的渐进工作 | 若引入 SSR | 若改完整 SPA |
| --- | --- | --- | --- |
| `server/vault.mjs` / 存储 | 记录 publishedRevision/release，增强发布失败恢复；不改草稿保存语义 | 新增独立快照读写与发布事务 | 同 SSR，并新增公开只读查询 |
| `server/ssg/builder.mjs` | 缓存渲染结果、避免每次读取/渲染全部文章、集中依赖失效 | 抽取页面数据加载和渲染共享层；保留构建回退 | 可保留为预渲染工具，否则公开构建不再是主链路 |
| `server/ssg/templates.mjs` | 持续复用并补 SEO/版本元数据 | 迁入请求渲染，统一 404/500 与 canonical | 需重写为 React 组件，字符串模板复用有限 |
| `server/ssg/scripts/blog.js` | 继续维护；大索引可改独立 JSON/公开 API | 可直接复用，注意 SSR 数据与脚本状态一致 | 需迁移为 React 状态、路由和组件行为 |
| Reader / PDF | 保持 Island、manifest、hash 与本地状态 | 复用 Island 和静态资源闭包 | 可复用较多 PDF 组件，但需接入新路由和数据层 |
| `server/index.mjs` / 路由 | 继续把公开静态服务与编辑 API 分开 | 新增公开 SSR 路由、超时和缓存；不把编辑 API 当公开 API | 新增公开内容 API、SPA fallback 和状态码策略 |
| Nginx / Caddy | 保持现有静态分流，按需要补版本化索引缓存 | 指定 SSR 路由反代，保留静态 SSG 路由与回退 | shell/静态资源/CDN 与 API 反代重配 |
| 测试与探针 | 扩展发布矩阵、规模基准和跨 Phase 回归 | 增加缓存陈旧、发布失败、并发与 SSR 可用性测试 | 另加 JS 禁用、慢 API、路由深链、SEO 和包体预算 |

## 8. 推荐与不推荐

### 当前推荐

1. 保留 SSG + React Islands 作为公开博客主架构。
2. 把近期工程重点放在发布契约、快照版本可追踪性、构建依赖和规模性能，而非更换渲染范式。
3. 当公开索引体积成为实测问题时，优先拆成独立版本化 JSON 或只读公开搜索 API；这是一种局部数据优化，不要求 SPA。
4. 当单篇发布耗时成为实测问题时，优先缓存已发布文档的解析/渲染结果，并集中维护受影响页面集合。
5. 继续让公开博客、论文 Island 和工作台共享格式契约与必要的渲染模块，而不是强行共享整个应用运行时。

### 当前不推荐

- **不推荐全量 SSR：** 当前公开内容无请求级差异，直接 SSR 会破坏草稿边界；补快照、缓存、事务和运维的成本没有对应需求收益。
- **不推荐完整 SPA：** 主要收益是客户端切换与集中状态，而当前需求是内容阅读与局部 PDF 交互；重写模板、公开 API 和 SEO 的成本过高。
- **不推荐因为 Node 已存在就动态化：** 当前 Node 是编辑 API 与构建协调器，并不意味着公开读请求也应由它承担。

## 9. 未来迁移触发条件与顺序

### 值得重新评估 SSR 的条件

- 出现真实的首页/文章个性化、按请求展示不同公开内容、A/B 内容或服务端权限感知需求。
- 发布频率或内容规模使全量/关联静态构建无法在目标时间内完成，并且渲染缓存、增量 SSG 等局部优化仍不足。
- 已建立已发布快照和 release 模型，有可量化的 TTFB、构建耗时、缓存命中率与运维预算。
- 需要服务器在请求时整合外部数据，并要求首屏与 SEO 同时保持完整 HTML。

### 才值得考虑完整 SPA 的条件

- 公开前台的主要任务从“阅读独立内容”变为长时间、多视图、强共享状态的客户端知识应用。
- 大量跨页实时协作、复杂离线状态或应用式导航已成为已验证需求，而非单纯追求无刷新。
- 已接受重写成本，并有明确的 SEO/预渲染、包体预算、公开 API 和无 JS/失败回退方案。

### 若未来迁移，建议阶段

1. **契约与测量：** 固定第 6 节发布矩阵；记录文章数、索引大小、构建耗时、TTFB、LCP/INP 和公开流量，不以主观体验决定迁移。
2. **发布模型先行：** 增加不可变已发布快照、publishedRevision/release ID、失败回滚和完整依赖失效；保留 SSG 输出验证新模型。
3. **局部 SSR 试点：** 只选择确有动态需求的页面，在 Demo 路径启用；共享 Markdown/Island，普通文章继续 SSG。
4. **缓存与故障验证：** 覆盖发布、取消、移动、置顶、部署、并发和 Node 不可用；验证 Prod/Demo 隔离、上一版本保留和静态回退。
5. **对照验收后灰度：** 比较真实 SEO、首屏、资源消耗和维护工作量；达到预设收益才扩大路由，不满足则保留局部试点或回退。
6. **SPA 单独立项：** 只有客户端应用需求成立时才评估；先建公开 API 与 React 组件迁移，再决定预渲染/SSR，不作为 SSR 的自然下一步。

## 10. 验证边界

本报告的架构判断来自当前代码、构建脚本和部署配置的静态审查，以及 P05 对本地临时 Prod/Demo 实例、保存/发布流程和真实浏览器页面的验证。最终复验中，P05 的 17 张截图、14 组测量及全部发布边界断言通过，`regressions` 和浏览器异常均为 0；它不声称已迁移或压力测试任何动态方案。

线上生产环境未因本报告被修改或部署。真机 Safari/Firefox、真实移动软键盘、原生全屏和大规模内容性能不在本次实测覆盖内；未来迁移决策需要相应环境数据。
