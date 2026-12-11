# TydoraWeb YAML 文档元数据与标签体系统一计划

> **Status:** Completed
>
> **Created:** 2026-12-11
>
> **Last Updated:** 2026-12-12

---

## 1. Agent 工作规范

1. 本文档是本次开发任务唯一的正式记录，所有需求、计划、技术设计、执行报告和测试结果均整合在本文件中。
2. 本文档完全由 Agent 创建、填写和维护，用户只需提供自然语言需求。
3. 先分析需求、调查现有代码并制定实施计划，再开始开发。
4. 普通、可逆的开发任务默认自主执行，不必反复请求用户批准。
5. 遇到重大设计分歧、不可逆操作或关键需求缺失时，暂停相关操作并向用户确认。
6. 严格区分实施计划与实际执行结果，不得将计划描述为已完成。
7. 测试结果必须真实。未执行、失败和未验证的项目必须明确标记。
8. 每个 Phase 必须在本文件中拥有独立、完整的记录，内容长度不受限制。
9. 根据实际复杂度决定 Phase 数量，不得为了填充模板而人为拆分。
10. 开发过程中持续更新文档，不得覆盖或丢失已经完成的执行记录。

### 1.1 Markdown 标题规范

- H1（`#`）：仅用于文档标题。
- H2（`##`）：用于文档主要章节。
- H3（`###`）：用于各个 Phase。
- H4（`####`）：用于 Phase 内部章节。
- H5（`#####`）：用于具体实施步骤。
- 禁止跳过标题层级。
- 不得随意改变模板的标题结构。

---

## 2. 任务概览

<!-- AGENT-FILL:START | TASK-OVERVIEW -->

### 2.1 Background

TydoraWeb 目前已经具备 YAML Frontmatter 编辑能力，但三种文档模式的元数据结构和标签管理方式尚未统一。

当前代码调查发现：

**A. 标题来源存在两套体系**

- `shared/article-title.ts` 提供共享的 `resolveArticleTitle()`。
- 当前解析规则仍然是正文第一个有效 H1 优先，其次使用 `.tydora` 文档信封中的 `title`，再回退到 slug。
- 该实现明确不提升任意 YAML `title` 字段的优先级，现有 `tests/article-title.test.mjs` 也覆盖了这一旧约定。
- `web/features/toolbar/HeaderBar.tsx` 在顶部提供“备用标题”输入框，通过 `store.editTitle()` 修改 `.tydora` 信封中的 `title`。
- `web/features/composer/NewArticleView.tsx` 也有标题预览，并向用户解释正文 H1 优先于备用标题。

这导致标题元数据与正文标题的职责混在一起。用户需要在顶栏维护一个备用标题，而 YAML Frontmatter 中即使存在 `title`，也不会成为统一的正式文档名称。

**B. 三种文档模式没有统一的公共元数据入口**

- `shared/frontmatter-format.ts` 已经支持普通、Paper 和 Slides 三种 Frontmatter 类型，并提供通用标量字段、列表字段及字段增删改能力。
- 普通文档目前通常没有 YAML Frontmatter。`shared/paper-format.ts` 中的 `createInitialDocumentBody()` 仅为 Paper 文档插入 `paper` 元数据，Normal 文档直接返回模板正文。
- Slides 通过 `shared/slides-format.ts` 的 `createInitialSlideDeck()` 创建 Frontmatter，目前主要包含 `type`、`theme` 和 `aspectRatio`。
- `web/features/frontmatter/YamlDashboardView.tsx` 已能展示通用字段，但 `title` 和 `tags` 尚未作为所有文档模式的统一核心字段。
- Paper 模式中的 `paper.title` 表示原论文标题，不应该与笔记文档自身的 `title` 混用。

**C. 标签存在两种写入方式**

当前标签既可以存放在 YAML `tags` 字段中，也可以直接写在正文中：

- `shared/tydora-format.ts` 的 `extractTagsFromMarkdown()` 同时提取 Frontmatter `tags` 和正文 `#tag`。
- `src/Editor/extensions/tag.ts` 将正文 `#tag` 转换为特殊 Tag 节点，并提供输入规则、自动补全、点击和悬停事件。
- `src/tags/TagAutocomplete.tsx` 提供标签自动补全。
- `web/dashboard.tsx` 负责监听 `tag-trigger`、`tag-click` 事件，并通过 `toggleMarkdownTag()` 在正文中增删标签。
- `web/features/inspector/RightDrawer.tsx` 还提供独立的标签管理区域，可以直接向正文插入或移除 `#tag`。
- `src/tags/TagIndexService.ts` 负责标签索引，服务端 `server/search-index.mjs` 和 SSG 构建器也使用正文标签提取逻辑。

这使标签的真实存储位置不明确，也让正文编辑器承担了不必要的元数据管理职责。

**D. 现有标签搜索可以保留**

`web/features/inspector/GlobalSearchPanel.tsx` 和 `shared/vault-search.ts` 支持使用 `#标签` 查询标签范围。这属于搜索语法，不是正文标签写入功能。

本次应当移除正文 `#tag` 的创建、转换和提取，但不必因此删除已有的标签搜索、标签筛选和前台标签过滤功能。它们应改为读取 YAML `tags`。

**E. 标题与标签改造会影响全站数据流**

相关代码还包括：

- `server/vault.mjs`：`listNotes()` 读取文档并调用标题解析器。
- `server/routes/notes.mjs`：列表和详情 API 返回 `title`、`displayTitle`。
- `server/search-index.mjs`：建立展示标题、旧元数据标题、slug、正文和标签索引。
- `server/ssg/builder.mjs`：构建普通博客、论文笔记和 Slides 页面。
- `server/ssg/templates.mjs`：首页、归档、文章详情、论文笔记和 Slides 模板。
- `web/state/useNoteStore.ts`：维护 `.tydora` 信封标题、正文、自动保存及标签索引。

因此，本次不能只修改 `YamlDashboardView.tsx`，必须统一共享解析、编辑器、索引、API 和 SSG 的行为。

**与既有计划的关系**

本计划对以下旧规则作出明确调整：

1. 取代旧标题规范化方案中“H1 优先、禁止提升 YAML `title`”的决定。
2. 取代 Slides UX 计划中“正文真实 `#tag` 仍然可以提取”的要求。
3. 不重新设计 Slides 的视觉样式、播放模式或分页交互；这些仍由 Slides UX 计划负责。

### 2.2 Objectives

1. 为 Normal、Paper Notes 和 Slides 建立统一的文档级 YAML 元数据结构。
2. 将 YAML 顶层 `title` 确立为正式文档名称，正文 H1 只负责内容结构。
3. 将 YAML 顶层 `tags` 确立为唯一的文档标签来源。
4. 完全移除正文 `#tag` 的添加、自动补全、特殊节点和标签提取功能。
5. 将标签管理集中到 YAML Frontmatter 编辑界面。
6. 移除 HeaderBar 中的“备用标题”编辑区域，避免重复的标题设置入口。
7. 保留 Paper 原论文标题、Slides 页面配置等文档类型专属元数据。
8. 保留旧文档的标题和标签兼容能力，提供非破坏性的迁移路径。
9. 确保后台、搜索、前台、SEO 和 SSG 使用相同的标题及标签解析规则。

### 2.3 Requirements

| ID | Requirement | Expected Behavior | Priority |
|---|---|---|---|
| R1 | 统一公共元数据 | 三种模式均使用顶层 YAML `title` 和 `tags` | P0 |
| R2 | YAML 标题优先 | 非空 YAML `title` 是正式文档名称，优先于 H1 和 `.tydora` 信封标题 | P0 |
| R3 | H1 职责分离 | 正文 H1 只作为内容标题，不自动覆盖、修改或隐藏 | P0 |
| R4 | 旧标题兼容 | 无 YAML `title` 的旧文档继续按旧规则回退 | P0 |
| R5 | Paper 标题分离 | 顶层 `title` 表示笔记名称；`paper.title` 表示原论文名称 | P0 |
| R6 | Slides 元数据统一 | Slides 保留 `type`、`theme`、`aspectRatio`，同时使用公共 `title`、`tags` | P0 |
| R7 | Normal Frontmatter | 新建普通文档默认包含 YAML Frontmatter | P0 |
| R8 | 移除正文标签写入 | 不再支持输入 `#tag` 创建标签或弹出标签自动补全 | P0 |
| R9 | 移除 Tag 节点 | 正文 `#tag` 不再被转换为特殊节点、标签卡片或可点击标签 | P0 |
| R10 | YAML-only 标签索引 | 标签索引、SSG、首页过滤和标签统计只读取 YAML `tags` | P0 |
| R11 | YAML 标签编辑 | 在统一 Frontmatter 面板中添加、删除和修改标签 | P0 |
| R12 | 移除独立标签管理 | RightDrawer 不再提供通过正文增删标签的区域 | P0 |
| R13 | 移除顶栏备用标题 | HeaderBar 只展示解析后的文档名称，不再直接编辑 `.tydora` 标题 | P0 |
| R14 | 搜索兼容 | 保留 `#tag` 搜索查询语法，但搜索结果必须来自 YAML 标签索引 | P1 |
| R15 | 旧标签迁移 | 提供非破坏性的方式，将旧正文标签复制到 YAML `tags` | P1 |
| R16 | 数据保护 | 修改 Frontmatter 时保留未知字段、注释、换行符和原有 Paper / Slides 配置 | P0 |
| R17 | 全站一致 | 后台、前台、搜索、SEO、WikiLink 和 SSG 使用同一标题规则 | P0 |
| R18 | URL 稳定 | 修改 YAML `title` 不得自动修改 slug、文件路径或文章 URL | P0 |

#### 标题解析规则

正式规则如下：

1. 非空的 YAML 顶层 `title`。
2. 对没有有效 YAML `title` 的旧文档，使用当前兼容规则：正文第一个有效顶级 H1。
3. 仍无有效 H1 时，使用 `.tydora` 信封中的旧 `title`。
4. 仍为空时，使用 slug basename。
5. 最终回退为「未命名文章」。

`paper.title` 不参与普通文档标题解析。

**H1 的处理规则：**

- YAML `title` 存在时，正文 H1 必须保留在正文中，即使两者文本相同也不得自动隐藏。
- 不得在修改 YAML `title` 时同步修改正文 H1。
- 不得在修改正文 H1 时同步修改 YAML `title`。
- 对没有 YAML `title` 的历史文档，可以暂时保留旧 H1 标题去重行为，以避免升级前台展示时突然出现重复标题。该兼容行为不得应用到 YAML `title` 已生效的文档。

#### 统一 Frontmatter 示例

**Normal**

```yaml
---
title: "格密码学习笔记"
tags:
  - Cryptography
  - Mathematics
---
```

**Paper Notes**

```yaml
---
title: "zkAgent 论文阅读笔记"
tags:
  - Zero Knowledge
  - zkSNARK
paper: {"schema":1,"title":"zkAgent: Verifiable Agent Execution","authors":[],"year":null,"venue":"","doi":"","arxivId":"","pdfUrl":"","pdfHash":"","pageCount":null,"readingProgress":{"pageIndex":0,"offsetRatio":0,"viewMode":"continuous","scale":1,"scaleMode":"width","rotation":0}}
---
```

其中：

- 顶层 `title` 是用户的笔记文档名称。
- `paper.title` 是原论文标题。
- 两者必须独立编辑，互不覆盖。

**Slides**

```yaml
---
title: "zkAgent 技术介绍"
tags:
  - zkAgent
  - Presentation
type: slides
theme: auto
aspectRatio: "16:9"
---
```

其中：

- 顶层 `title` 是整套演示文稿的正式名称。
- 正文每张 Slide 的 H1 是该页的内容标题。
- `type`、`theme` 和 `aspectRatio` 继续保留。
- 单页 Frontmatter 中的 `layout`、`background` 和 `class` 不属于文档级元数据。

### 2.4 Scope

**In Scope**

- 共享 Frontmatter 元数据解析与更新能力。
- 统一标题解析优先级。
- Normal、Paper Notes 和 Slides 的公共 `title`、`tags` 字段。
- 普通文档新建时自动创建 YAML Frontmatter。
- Paper 和 Slides 初始 Frontmatter 补齐公共字段。
- YAML Dashboard 的公共元数据编辑体验。
- HeaderBar 移除备用标题编辑控件。
- NewArticleView 标题输入及预览规则调整。
- Paper `paper.title` 与文档 `title` 的 UI 和数据语义分离。
- 删除正文 `#tag` 编辑、自动补全、特殊节点和点击事件。
- 标签索引改为只读取 YAML `tags`。
- RightDrawer 移除独立标签增删区域。
- 保留标签搜索和前台标签过滤。
- 为旧文档提供一键添加 Frontmatter / 迁移旧标签的非破坏性入口。
- API、搜索索引、SSG、SEO 和 WikiLink 标题统一。
- 单元测试、API 测试、编辑器测试、SSG 测试和回归测试。

**Out of Scope**

- 不升级 `.tydora` v1 文件格式。
- 不删除 `.tydora` 信封中的旧 `title` 字段；该字段继续作为兼容数据保留。
- 不因 YAML `title` 改变 slug、文件路径或文章 URL。
- 不自动重命名文件或目录。
- 不修改正文 H1 的内容或层级。
- 不将 `paper.title` 自动复制到顶层 `title`。
- 不为每张 Slide 增加独立标签体系。
- 不修改 Slides 的播放模式、分页、动画或视觉设计。
- 不删除全局搜索中的 `#tag` 查询语法。
- 不批量删除历史正文中的 `#tag` 文本。
- 不在未经明确确认的情况下批量改写整个 Vault 的历史文档。
- 不引入新的 YAML 解析依赖；优先扩展现有 Frontmatter 解析能力。

### 2.5 Acceptance Criteria

- [ ] 新建 Normal 文档自动包含 YAML Frontmatter。
- [ ] 新建 Paper Notes 包含顶层 `title`、`tags` 和独立 `paper` 元数据。
- [ ] 新建 Slides 包含顶层 `title`、`tags`、`type`、`theme` 和 `aspectRatio`。
- [ ] 三种模式均能通过 YAML Dashboard 编辑文档标题和标签。
- [ ] YAML `title` 优先于正文 H1 和 `.tydora` 信封标题。
- [ ] YAML `title` 缺失时，旧文档继续使用 H1、信封标题、slug 的兼容回退规则。
- [ ] 修改 YAML `title` 不会修改正文 H1。
- [ ] 修改正文 H1 不会修改 YAML `title`。
- [ ] YAML `title` 生效时，正文 H1 不会被自动隐藏，即使两者文本相同。
- [ ] `paper.title` 继续表示原论文标题，不覆盖笔记文档名称。
- [ ] HeaderBar 不再显示“备用标题”输入框。
- [ ] 新建文章的标题输入会写入 YAML `title`，而不再作为备用标题。
- [ ] 正文输入 `#tag` 不会触发自动补全或生成特殊 Tag 节点。
- [ ] 正文中的旧 `#tag` 不再作为标签参与索引、文章标签和标签过滤。
- [ ] 正文中的 `#tag` 保留为普通 Markdown 文本，不被自动删除。
- [ ] YAML `tags` 是唯一的文档标签索引来源。
- [ ] RightDrawer 不再提供通过正文添加或删除标签的功能。
- [ ] 全局搜索仍能通过 `#标签` 查询 YAML 标签。
- [ ] 首页、归档、文章详情、Paper、Slides 和搜索结果的标签均来自 YAML `tags`。
- [ ] 旧文档可通过非破坏性入口添加 YAML Frontmatter，并迁移已有标签。
- [ ] Frontmatter 更新不会破坏注释、未知字段、CRLF、Paper 元数据或 Slides 配置。
- [ ] 只读文档不能通过 YAML Dashboard 或迁移入口修改元数据。
- [ ] 修改 YAML `title` 不改变 slug、canonical URL 或静态页面路径。
- [ ] `.tydora` v1、Revision、docId、ETag、自动保存和跨标签同步行为不回归。
- [ ] `npm run build:server`、`npm run typecheck`、`npm run build` 和 `npm test` 全部通过。
- [ ] Demo 与 Prod 的 API 前缀、静态资源路径和发布行为均通过回归验证。

### 2.6 Overall Technical Approach

采用 **YAML as the Metadata Source of Truth** 的策略。

**一、统一数据语义**

- YAML 顶层 `title`：正式文档名称。
- YAML 顶层 `tags`：文档标签列表。
- Markdown H1：正文内容标题。
- `.tydora` 信封 `title`：保留为旧文档兼容字段，不再作为新文档的主要标题编辑入口。
- `paper.title`：原论文标题。
- Slides `type`、`theme`、`aspectRatio`：演示文稿专属配置。
- Slide page Frontmatter：只负责单页布局、背景和样式。

**二、共享解析**

扩展 `shared/frontmatter-format.ts` 和 `shared/article-title.ts`：

- 通过统一的 Frontmatter 解析结果读取顶层 `title` 和 `tags`。
- 不通过简单正则在多个模块中重复解析 YAML。
- 标题解析器明确返回 `displayTitle`、`source` 和必要的行号信息。
- 标签提取只读取文档级 YAML `tags`。
- 保持模块依赖方向清晰，不让 `tydora-format.ts` 与 `frontmatter-format.ts` 形成循环依赖。

**三、前后台统一**

- 后台列表和编辑器展示 `displayTitle`。
- HeaderBar 只展示文档名称，不直接编辑标题元数据。
- Frontmatter Dashboard 成为标题和标签的唯一编辑入口。
- 搜索索引和 SSG 使用相同的标题、标签解析结果。
- `.tydora` 信封字段及旧 API 保持兼容。

**四、历史文档兼容**

- 不批量重写历史文档。
- 没有 YAML Frontmatter 的旧文档继续使用兼容标题规则。
- 提供一键添加 Frontmatter 的入口。
- 迁移时可将旧正文标签复制到 YAML `tags`，但不删除或改写正文中的原始 `#tag`。
- 对迁移结果进行去重，并保留原有正文内容、换行和其他 Frontmatter 字段。

**五、与 Slides UX 计划的协调**

本计划完成后，Slides UX 计划中的标签提取要求应统一改为：

- 文档标签只从文档级 YAML `tags` 读取。
- 单页 Frontmatter 不参与文档标签提取。
- 正文 `#tag` 不再作为标签。
- Slides 的 `title` 和 `tags` 使用公共元数据编辑界面。

<!-- AGENT-FILL:END | TASK-OVERVIEW -->

---

## 3. Phase 路线图

<!-- AGENT-FILL:START | PHASE-ROADMAP -->

| Phase | 名称 | 核心目标 | 依赖 | 状态 |
|---|---|---|---|---|
| P01 | 共享元数据契约与标题解析 | 建立公共字段、YAML 标题优先规则和 YAML-only 标签解析 | 无 | Completed |
| P02 | 编辑器与文档创建体验 | 统一三种模式的 Frontmatter Dashboard，移除顶栏备用标题 | P01 | Completed |
| P03 | 移除正文标签功能 | 删除 `#tag` 写入链路，改用 YAML 标签管理并提供旧标签迁移 | P01、P02 | Completed |
| P04 | API、搜索、SSG 与全量回归 | 统一全站标题和标签数据流，完成兼容及验收 | P01、P02、P03 | Completed |

**状态说明：**

- Not Started：尚未开始。
- In Progress：正在执行。
- Completed：已完成并通过阶段验收。
- Partially Completed：部分完成。
- Blocked：受到阻塞。
- Skipped：不再需要实施。

Phase 可以根据实际情况增加、拆分、合并或调整。调整时同步更新路线图，并在对应 Phase 中记录原因。

<!-- AGENT-FILL:END | PHASE-ROADMAP -->

---

## 4. Phase 详细记录

> 以下结构为重复模板。每个 Phase 都必须拥有独立的完整记录。
>
> 不同 Phase 可以有不同的内容长度和技术深度，但必须保留计划、执行报告和测试结果之间的明确区分。

<!-- AGENT-FILL:START | PHASE-DETAILS -->

### 4.1 Phase P01：共享元数据契约与标题解析

> **Status:** Completed
>
> **Dependencies:** None

#### 4.1.1 Objectives and Scope

建立三种文档模式共用的 YAML 元数据语义，并修改共享标题解析和标签提取能力。

本阶段包含：

- 明确顶层 `title`、`tags` 的解析和序列化规则。
- 将 YAML `title` 设置为正式文档名称。
- 保留旧文档标题回退规则。
- 将标签提取改为仅读取文档级 YAML `tags`。
- 为共享解析器补充边界测试。
- 为后续编辑器和 SSG 提供统一接口。

本阶段不修改 HeaderBar、RightDrawer 或 Frontmatter Dashboard UI。

#### 4.1.2 Investigation

**现有 Frontmatter 解析**

`shared/frontmatter-format.ts` 当前提供：

- `parseFrontmatter()`：识别 Normal、Paper、Slides 和 Invalid 类型。
- `GenericFrontmatterField`：支持标量、列表和复杂只读字段。
- `patchFrontmatterScalar()`、`patchFrontmatterList()`：更新字段。
- `addFrontmatterField()`、`removeFrontmatterField()`：增删字段。
- `extractRawFrontmatterBlock()`：提取文档级 Frontmatter。

当前通用字段能力已经足够承载 `title` 和 `tags`，但需要补充明确的公共元数据读取与更新接口，避免不同模块自行查找字段。

**现有标题解析**

`shared/article-title.ts` 当前：

- 使用 MarkdownIt 提取第一个有效顶级 H1。
- 通过 `resolveArticleTitle()` 选择 H1、`.tydora` 信封标题或 slug。
- 不读取 YAML 顶层 `title`。
- `tests/article-title.test.mjs` 明确验证 YAML `title` 不覆盖当前标题规则。

应在保留 H1 解析能力的基础上增加 YAML 标题来源。

**现有标签提取**

`shared/tydora-format.ts` 的 `extractTagsFromMarkdown()` 当前同时解析：

- Frontmatter `tags`。
- 正文 `#tag`。

`TagIndexService`、`server/search-index.mjs` 和 `server/ssg/builder.mjs` 依赖该行为。

本阶段需要改变标签提取的数据来源，但不能影响标签索引的数据结构和查询接口。

#### 4.1.3 Technical Design

**一、公共元数据读取接口**

在共享层提供语义明确的读取接口，建议返回：

```ts
interface DocumentMetadata {
  title: string;
  tags: string[];
}
```

接口名称可以按现有代码风格调整，但必须满足：

- 只读取文档级 Frontmatter。
- 只读取顶层 `title` 和 `tags`。
- 不把 `paper.title` 作为文档标题。
- 不把 Slide page Frontmatter 当作文档级元数据。
- 对不存在、空值和无效字段采取稳定处理。
- 不修改输入 Markdown。

**二、标题解析器**

扩展 `resolveArticleTitle()`，输入仍然包含 slug、旧 `.tydora` 信封标题和 Markdown 正文。

建议返回：

```ts
type ArticleTitleSource =
  | "frontmatter"
  | "h1"
  | "metadata"
  | "slug"
  | "fallback";

interface ArticleTitleResolution {
  displayTitle: string;
  source: ArticleTitleSource;
  headingLine: number | null;
}
```

解析顺序：

1. 从文档级 Frontmatter 读取非空顶层 `title`。
2. 如果不存在有效 YAML `title`，提取第一个有效顶级 Markdown H1。
3. 再回退到 `.tydora` 信封 `title`。
4. 再回退到 slug basename。
5. 最终使用「未命名文章」。

**标题来源与 H1 渲染必须分开判断：**

- `source === "frontmatter"`：不隐藏 H1。
- `source === "h1"`：可以保留旧文档当前的 H1 去重行为。
- 其他来源：不因标题文本偶然相同而删除正文标题。

不得再通过比较 YAML `title` 和 H1 文本是否相等来决定是否隐藏 H1。

**三、标签提取器**

建立统一的文档级 YAML 标签提取函数，例如 `extractFrontmatterTags()`。

要求：

- 只读取顶层 `tags` 字段。
- 支持现有 Frontmatter 解析器支持的行内列表和块列表。
- 支持引号、逗号、空列表和注释。
- 对标签进行 trim、去重和空值过滤。
- 不读取正文 `#tag`。
- 不读取 Slide page Frontmatter。
- 不改变 `TagIndexService` 的外部查询接口。

建议将该能力放在 `frontmatter-format.ts`，避免 `tydora-format.ts` 与 `frontmatter-format.ts` 相互导入造成循环依赖。

更新所有现有调用方，不再让旧的正文标签提取逻辑参与正式索引。

**四、旧文档回退**

- 旧文档没有 YAML `title` 时继续使用原有 H1 优先规则。
- `.tydora` 信封 `title` 继续保留，作为旧文档兼容字段。
- 新文档有 YAML `title` 时，信封标题不再覆盖 YAML 标题。
- `paper.title` 不参与文档标题回退。
- 不升级 `.tydora` v1。

#### 4.1.4 Implementation Plan

##### Step 1：建立公共 Frontmatter 元数据接口

**Objective**

为所有文档类型提供统一的 `title` 和 `tags` 读取能力。

**Implementation**

1. 检查 `shared/frontmatter-format.ts` 当前字段解析和序列化行为。
2. 增加读取文档级 `title` 和 `tags` 的共享接口。
3. 增加更新或确保公共字段存在的辅助函数。
4. 对缺失、空值、标量错误类型和无效列表进行明确处理。
5. 确保 `paper`、`type`、`theme`、`aspectRatio` 等专属字段不受影响。
6. 保留未知字段、注释、CRLF 和原有字段顺序。

**Expected Result**

Normal、Paper 和 Slides 都能通过同一套共享接口读取文档标题和标签。

**Completion Criteria**

- 三种 Frontmatter 类型均能正确读取顶层 `title` 和 `tags`。
- `paper.title` 不会被当成文档标题。
- 单页 Frontmatter 不会被当成文档级元数据。
- 字段更新不会破坏未知字段和原始格式。

##### Step 2：调整统一标题解析器

**Objective**

让 YAML `title` 成为正式文档名称，同时保留历史文档兼容性。

**Implementation**

1. 修改 `shared/article-title.ts`，读取顶层 YAML `title`。
2. 将 `frontmatter` 加入标题来源类型。
3. 调整 `resolveArticleTitle()` 的优先级。
4. 保留原有 MarkdownIt H1 提取能力。
5. 明确区分 YAML 标题来源与 H1 标题来源。
6. 更新 `shared/index.ts` 和服务端共享构建。
7. 更新旧标题测试，删除“YAML title 不应覆盖元数据标题”的旧断言。

**Expected Result**

新文档以 YAML `title` 为准，旧文档仍然可以按原有规则显示标题。

**Completion Criteria**

- YAML `title` 优先于 H1。
- 无 YAML `title` 时，H1 优先于旧信封标题。
- `paper.title` 不参与解析。
- 标题来源和 H1 行号正确。
- slug 和原始 Markdown 不会被修改。

##### Step 3：改为 YAML-only 标签提取

**Objective**

从共享层移除正文 `#tag` 的正式标签语义。

**Implementation**

1. 实现 `extractFrontmatterTags()` 或语义等价函数。
2. 更新 `TagIndexService` 的标签提取入口。
3. 更新服务端搜索索引和 SSG 构建器的标签提取入口。
4. 搜索仓库中所有 `extractTagsFromMarkdown()` 和正文标签解析调用。
5. 将正式标签提取统一到 YAML `tags`。
6. 暂时保留独立的旧标签迁移解析能力，供 P03 的非破坏性迁移使用；不得让它继续参与正常索引。

**Expected Result**

标签索引只反映 YAML `tags`，正文中的 `#tag` 不再成为文档标签。

**Completion Criteria**

- YAML 行内列表和块列表均能提取。
- 正文 `#tag` 不会进入标签索引。
- 代码块中的 `#tag` 不会进入标签索引。
- Slide page Frontmatter 不会进入文档标签。
- 原有标签索引查询接口保持兼容。

#### 4.1.5 Execution Report

> **Execution Status:** Completed（2026-12-11）。本地完成 P01 三个步骤，未提交、推送、部署或改写服务器笔记。

##### Step 1：建立公共 Frontmatter 元数据接口

**Actual Changes**

新增 `DocumentMetadata`、`readDocumentMetadata(md)`、`patchDocumentMetadata(md, patch)`。读取只扫描开头的文档围栏。损坏的围栏或无法解析的 YAML 返回空元数据。空值、重复键及类型不符的字段不参与解析，带引号的数字或布尔字面量按字符串处理。标签只接受字符串列表，按首次出现顺序去除两端空白、空项和重复项。

显式更新只改目标字段。原文无围栏时补建公共字段，已有围栏时按需补写缺失键。空标签写成 `[]`。对损坏围栏、重复目标键、复杂只读目标字段或非空标量标签，更新整体返回原文。保留其余字段、注释、原有分隔符、换行和正文。未新增依赖。

**Modified Files**

`shared/frontmatter-format.ts`、`tests/frontmatter-format.test.mjs`、`tests/document-metadata.test.mjs`。

**Result**

三种模式的共享读写测试通过。Paper 原始对象与 Slides 配置保持不变，未改动文档创建流程。

##### Step 2：调整统一标题解析器

**Actual Changes**

`resolveArticleTitle()` 优先返回有效的顶层 YAML 标题，来源为 `frontmatter`，`headingLine` 为 `null`。缺失时沿用 H1、旧信封标题、slug 末段、未命名文章的回退顺序。渲染器已有按来源裁剪 H1 的判断，同名正文标题无需特殊处理。新建预览只补齐新增来源的中文标签。

**Modified Files**

`shared/article-title.ts`、`shared/index.ts`、`web/features/composer/NewArticleView.tsx`、`tests/article-title.test.mjs`、`tests/article-title-ssg.test.mjs`、`probes/probe-p03-blog-titles.mjs`。

**Result**

标题优先级、H1 原始行号、同名 H1 保留、旧文档去重和 Paper 标题隔离通过。未更改 slug、信封结构及编辑器标题写入方式。

##### Step 3：改为 YAML-only 标签提取

**Actual Changes**

`extractFrontmatterTags()` 供客户端标签索引、服务端搜索索引及故障回退扫描、普通与 Paper 渲染、Slides 构建使用。服务端共享包保留旧函数名作为同一函数的别名。旧正文提取独立为 `extractLegacyBodyTags()`，仅供原有编辑入口、历史工具和后续迁移使用。历史脚本的读写校验已区分两种来源，本次未运行服务器脚本。

**Modified Files**

`shared/frontmatter-format.ts`、`shared/tydora-format.ts`、`shared/index.ts`、`shared/render-html.ts`、`src/tags/TagIndexService.ts`、`web/utils/markdownTagToggle.ts`、`server/search-index.mjs`、`server/ssg/builder.mjs`、`tests/document-metadata.test.mjs`、`tests/search-index-consistency.test.mjs`、`probes/make-tag-plan.mjs`、`probes/server/inspect-tags.mjs`、`probes/server/apply-tags.mjs`。

**Result**

客户端增量更新会移除过期标签。搜索 API 仍支持 `#tag` 查询，正文同名文本不会匹配标签筛选。页面配置、其他字段的列表及正文代码不进入文档标签。

**Additional Findings and Deviations**

- `frontmatter-format.ts` 经 Paper 模块间接依赖 `tydora-format.ts`，旧导出名放在共享入口以避免反向依赖。服务端构建脚本已自动打包共享入口。
- 扩展标题来源后，新建预览的来源表需要新增一项才能通过严格类型检查。HeaderBar、RightDrawer 和 Dashboard 均未改动。
- 默认 Chrome 启动超时。探针增加浏览器和临时目录选项，并等待目标网址加载完成。使用 Edge、独立临时目录和本地测试库复验。

**Unresolved Issues**

- 旧正文标签仍可通过已有编辑入口写入，但不会进入新索引。P03 负责移除入口并提供迁移。在此之前未迁移的正文标签不会出现在筛选中。
- Windows 环境创建目录联接时报 `EPERM`。改动前基线 184/185，改动后 193/194，唯一失败均为 `tests/folder-crash-recovery.test.mjs` 的 P1-C Test F symlink。单独更换临时目录复测仍失败，未跳过或修改该用例。

#### 4.1.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Normal Frontmatter 解析 | Passed | 读取、补建、无变化时原样返回 |
| Paper Frontmatter 解析 | Passed | 公共字段更新保留原论文 JSON |
| Slides Frontmatter 解析 | Passed | 保留 type、theme、aspectRatio |
| YAML 行内标签列表 | Passed | 去重、去空、尾逗号 |
| YAML 块标签列表 | Passed | 有无缩进、项间注释、行尾注释 |
| 引号与逗号 | Passed | 逗号、转义、英文撇号、引号内的井号 |
| 空标签列表 | Passed | 清空块列表后仍为显式空列表 |
| YAML title 优先级 | Passed | 不同名与同名 H1 均保留 |
| 旧文档标题回退 | Passed | H1 原行号、信封、slug、固定兜底 |
| Paper 标题隔离 | Passed | 原论文名不参与回退 |
| 正文 `#tag` 提取 | Passed | 正文、行内和围栏代码不进入索引 |
| Slide page Frontmatter | Passed | 文档级字段缺失时也不读单页字段 |
| CRLF 与注释保留 | Passed | 比较完整 Markdown 字符串 |
| 服务端共享构建 | Passed | `npm run build:server` |
| 类型检查与生产构建 | Passed | `npm run typecheck`、`npm run build` |
| 相关回归 | Passed | 90/90，覆盖元数据、标题、Frontmatter、标签切换、搜索、Paper 和 Slides |
| 本地 Edge CDP | Passed | `node probes/probe-p03-blog-titles.mjs`，设置 `BROWSER_PATH` 指向 Edge、`TYDORA_PROBE_TMP` 指向可写短路径。两种前缀均通过，未连接线上环境 |
| 全量 `npm test` | Failed | 193/194，唯一失败与基线一致，详见上文 |

#### 4.1.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** P01 共享读写接口、YAML 标题优先和文档级标签索引已通过阶段验收。
- **Remaining:** 全量测试的目录联接用例需在支持该操作的环境复验。P02 至 P04 尚未执行。
- **Handoff:** P02 复用共享读写接口，P03 仅在显式迁移时合并旧正文标签，P04 继续全站验收。

---

### 4.2 Phase P02：编辑器与文档创建体验统一

> **Status:** Completed
>
> **Dependencies:** P01

#### 4.2.1 Objectives and Scope

让三种文档模式在创建、编辑和查看元数据时采用统一的 Frontmatter 体验。

本阶段包含：

- 普通文档新建时自动生成 YAML Frontmatter。
- Paper 和 Slides 的初始 Frontmatter 增加公共字段。
- 将 `title` 和 `tags` 作为所有模式的公共 Dashboard 字段。
- 移除 HeaderBar 的“备用标题”输入。
- 调整 NewArticleView 的标题说明和预览。
- 将 Paper 的原论文标题与笔记文档标题分开呈现。
- 为没有 Frontmatter 的旧文档提供添加元数据入口。

本阶段不负责删除正文 `#tag` 的输入规则和自动补全，那部分由 P03 处理。

#### 4.2.2 Investigation

**新建文档**

`web/features/composer/NewArticleView.tsx`：

- 维护创建时的 `title`。
- 用标题生成默认 slug。
- 使用 `createInitialDocumentBody()` 创建 Normal / Paper 初始正文。
- 使用 `createInitialSlideDeck()` 创建 Slides 初始正文。
- 当前标题预览仍然采用 H1 优先规则，并显示“备用标题”来源说明。

**普通文档**

`shared/paper-format.ts` 的 `createInitialDocumentBody()` 当前对 Normal 文档直接返回模板正文，因此普通文档通常没有 YAML Frontmatter。

**Paper Notes**

Paper Frontmatter 当前将原论文信息放在顶层 `paper` JSON 对象中，其中 `paper.title` 是原论文标题。

`YamlDashboardView.tsx` 当前直接将 `paper.title` 作为 Paper Dashboard 的主要标题和“标题”编辑字段，需要明确改名和分区。

**Slides**

`createInitialSlideDeck()` 当前生成：

```yaml
---
type: slides
theme: auto
aspectRatio: "16:9"
---
```

公共 `title` 和 `tags` 尚未写入。

**顶栏标题**

`HeaderBar.tsx` 当前通过 `onTitleChange` 和 `store.editTitle()` 修改 `.tydora` 信封标题。该输入框应移除，但不能删除 `.tydora` v1 兼容字段和自动保存协议。

#### 4.2.3 Technical Design

**一、统一 Dashboard 结构**

为 Normal、Paper、Slides 建立一致的公共元数据区域：

```text
文档属性
├── 文档标题
│   └── YAML title
├── 标签
│   └── YAML tags
└── 模式专属属性
    ├── Normal：自定义 Frontmatter 字段
    ├── Paper：原论文标题、作者、年份、DOI、PDF 等
    └── Slides：主题、页面比例等
```

具体要求：

- `title` 和 `tags` 不再作为普通的未知字段重复显示。
- 公共字段由专用 UI 负责。
- `title` 不提供删除属性按钮；允许修改内容。
- `tags` 使用现有 `ChipEditor` 或等效组件。
- 缺少 `title` 或 `tags` 时允许通过 UI 补齐。
- 自定义字段仍然使用 `GenericFields`。
- 只读状态下所有编辑控件均不可修改。
- 公共字段保持紧凑，不应重新引入大面积设置卡片。

**二、Normal 初始文档**

新建普通文档默认包含：

```yaml
---
title: "文档名称"
tags: []
---
```

模板正文接在 Frontmatter 之后。

如果模板自身包含 Frontmatter，必须合并公共字段，不得嵌套或重复插入 YAML 块。

**三、Paper Notes 初始文档**

初始结构包含：

```yaml
---
title: "笔记文档名称"
tags: []
paper: {"schema":1,"title":"","authors":[],"year":null,"venue":"","doi":"","arxivId":"","pdfUrl":"","pdfHash":"","pageCount":null,"readingProgress":{"pageIndex":0,"offsetRatio":0,"viewMode":"continuous","scale":1,"scaleMode":"width","rotation":0}}
---
```

具体 `paper` JSON 结构继续遵循现有 `PaperMeta` schema，不得简化或丢失 PDF、hash、阅读进度和锚点相关字段。

UI 中：

- 顶层 `title` 显示为“笔记标题”或“文档标题”。
- `paper.title` 显示为“原论文标题”。
- 不允许用 `paper.title` 覆盖文档 `title`。

**四、Slides 初始文档**

初始结构包含：

```yaml
---
title: "演示文稿名称"
tags: []
type: slides
theme: auto
aspectRatio: "16:9"
---
```

首张 Slide 的 H1 可以默认与文档 `title` 相同，但两者是独立字段：

- 修改文档 `title` 不修改首张 Slide H1。
- 修改首张 Slide H1 不修改文档 `title`。
- 不为单页 Frontmatter 增加文档级 `title` 或 `tags`。

**五、HeaderBar 与新建页面**

- HeaderBar 只展示解析后的 `displayTitle`。
- 删除“备用标题”输入框及 `onTitleChange` 交互。
- 保留路径、保存状态、发布和预览操作。
- NewArticleView 的创建标题输入保留，用于生成初始 slug 和 YAML `title`。
- 将文案改为“文档标题”，明确它是正式文档名称。
- 移除 H1 优先于备用标题的说明和旧标题来源预览。
- 创建成功后，后续标题编辑统一在 YAML Dashboard 中完成。
- `.tydora` 信封 `title` 字段保留为兼容字段，不再作为第二个可编辑标题入口。

**六、旧文档 Frontmatter 入口**

对没有 Frontmatter 的旧文档：

- 在 RightDrawer 的文档属性区域提供“添加 YAML 文档属性”入口。
- 默认以当前解析出的展示标题初始化 YAML `title`。
- 将当前可识别的旧标签合并到 YAML `tags`。
- 不删除正文中的 `#tag` 文本。
- 不修改 slug、文件名或 URL。
- 添加成功后由统一 Frontmatter Dashboard 接管元数据编辑。

#### 4.2.4 Implementation Plan

##### Step 1：统一三种模式的初始 Frontmatter

**Objective**

确保新建文档无论选择哪种模式，都有统一的公共元数据字段。

**Implementation**

1. 修改 `createInitialDocumentBody()`，让 Normal 文档也生成 Frontmatter。
2. 修改 Paper 初始化逻辑，加入顶层 `title` 和 `tags`。
3. 修改 Slides `createInitialSlideDeck()`，加入顶层 `title` 和 `tags`。
4. 保留 `paper` JSON schema 和 Slides 专属字段。
5. 处理模板自带 Frontmatter 的合并，防止重复 YAML 块。
6. 确保初始标题同时用于创建 slug，但之后两者独立。

**Expected Result**

新建的三种文档都具有相同的公共元数据结构。

**Completion Criteria**

- Normal、Paper、Slides 初始 Frontmatter 均包含 `title` 和 `tags`。
- Paper 与 Slides 专属字段完整保留。
- 自定义模板内容不丢失。
- 文档 slug 不受后续 YAML title 修改影响。

##### Step 2：重构 YamlDashboardView 公共字段

**Objective**

让三种模式通过同一 UI 管理文档标题和标签。

**Implementation**

1. 在 `YamlDashboardView.tsx` 中抽取公共元数据编辑区域。
2. 使用 `parseFrontmatter()` 读取顶层 `title` 和 `tags`。
3. 使用 `patchFrontmatterScalar()`、`patchFrontmatterList()` 或等价 helper 更新字段。
4. 字段缺失时使用 `addFrontmatterField()` 补齐。
5. 从 `GenericFields` 中排除公共字段，避免重复显示。
6. 将 Paper 的 `paper.title` 标签改为“原论文标题”。
7. 将 Slides 的公共字段与主题、页面比例分区展示。
8. 保留自定义字段、未知字段和只读行为。

**Expected Result**

所有文档模式拥有统一的标题和标签编辑入口，同时保留专属元数据。

**Completion Criteria**

- 三种模式都能编辑 YAML `title` 和 `tags`。
- 标题字段不可被 Dashboard 删除。
- Paper 原论文标题与笔记标题分开。
- Slides 专属设置正常。
- Frontmatter 注释和未知字段不丢失。

##### Step 3：移除 HeaderBar 备用标题编辑器

**Objective**

删除重复的标题编辑入口，让 YAML 成为唯一的标题编辑位置。

**Implementation**

1. 修改 `HeaderBar.tsx` 的 Props。
2. 删除 `title` 输入框、`onTitleChange` 和相关文案。
3. 保留 `displayTitle` 的展示。
4. 更新 `dashboard.tsx` 中 HeaderBar 的调用。
5. 检查 `useNoteStore.editTitle()` 是否还有其他调用；若无则清理死代码，但保留 `.tydora` envelope 字段及保存兼容逻辑。
6. 更新相关 UI 测试。

**Expected Result**

顶栏不再占用空间显示“备用标题”，只展示正式文档名称。

**Completion Criteria**

- HeaderBar 不存在备用标题输入。
- 文档名称仍能实时更新。
- YAML 标题修改后，顶栏显示同步更新。
- 保存状态、发布和预览功能不受影响。

##### Step 4：调整新建页面与旧文档入口

**Objective**

让新文档标题写入 YAML，并让旧文档可以逐步采用新结构。

**Implementation**

1. 将 NewArticleView 标题字段的说明改为正式文档标题。
2. 删除 H1 优先和备用标题预览逻辑。
3. 确保创建时标题写入初始 Frontmatter。
4. 为没有 Frontmatter 的旧文档增加“添加 YAML 文档属性”入口。
5. 使用当前展示标题和旧标签初始化公共字段。
6. 确保添加操作只在用户明确点击后执行。
7. 保留正文内容、行尾和现有 Markdown 格式。

**Expected Result**

新文档默认采用统一元数据结构，旧文档可以按需升级。

**Completion Criteria**

- 新建页面不再称标题为备用标题。
- 初始 YAML `title` 与创建输入一致。
- 旧文档可一键添加 Frontmatter。
- 添加 Frontmatter 不删除或重写正文。
- 只读文档不能执行迁移。

#### 4.2.5 Execution Report

> **Execution Status:** Completed（2026-12-12）。Step 1 至 Step 4 均已完成并通过阶段验收。未提交、未推送、未部署、未改写服务器笔记；浏览器验证仅使用本地临时 Vault，运行环境已自清。

##### Step 1：统一三种模式的初始 Frontmatter

**Actual Changes**

新建文档的三种模式现在都带顶层 `title` 与 `tags`。

- `createInitialDocumentBody()` 从 `shared/paper-format.ts` 迁移到 `shared/frontmatter-format.ts`，并改为先写公共字段再按需附加 `paper`。迁移原因是 `paper-format.ts` 不能反向依赖 `frontmatter-format.ts`，否则与既有依赖方向形成循环。
- Normal 文档现在生成 `title` + `tags: []` 围栏；空标题写入显式 `title: ""`，不省略字段。
- 模板自带围栏时按 `patchDocumentMetadata()` 合并公共字段，不产生嵌套或重复 YAML 块；模板已填的 `tags` 原样保留，不被空列表覆盖。
- 模板围栏损坏时整份保持原样，绝不另起一个 YAML 块包裹原文。
- Paper 的 `paper.title` 初始化为空字符串：顶层 `title` 表示笔记文档名称，`paper.title` 表示原论文标题，两者互不覆盖。`paper` JSON schema 与阅读进度默认值不变。
- Slides `createInitialSlideDeck()` 在 `type` / `theme` / `aspectRatio` 之前写入 `title` 与 `tags: []`，首张 Slide 的 H1 与文档 `title` 是独立字段。
- 新增 `mergeLegacyTags(md)`：旧正文 `#tag` 与已有 YAML `tags` 合并去重，供 P03 的显式迁移使用，不参与索引，不删除或改写正文。
- `NewArticleView.tsx` 的 `createInitialDocumentBody` 导入改指向 `@shared/frontmatter-format`。

**Modified Files**

`shared/frontmatter-format.ts`、`shared/paper-format.ts`、`shared/slides-format.ts`、`web/features/composer/NewArticleView.tsx`、`tests/paper-format.test.mjs`、`tests/slides-format.test.mjs`、`tests/document-metadata.test.mjs`。

**Result**

- Normal 空白：`---\ntitle: 文档\ntags: []\n---\n`
- Normal 带模板：`---\ntitle: 文档\ntags: []\n---\n## 正文`
- 模板自带围栏：`---\ntags: [a]\ncustom: keep\ntitle: 文档\n---\n\n## 正文\n`，`readDocumentMetadata` 读出 `{title:"文档", tags:["a"]}`
- 模板围栏损坏：原样返回
- Paper：`readDocumentMetadata` 为 `{title:"笔记", tags:[]}`，`parseFrontmatter().kind === "paper"`，`paper.title === ""`，仅一行 `paper:`
- Slides：`parseSlideDeck()` 无诊断、单页、首张 Slide markdown 与旧值一致

相关回归 52/52 通过；`npm run typecheck` 通过；`npm run build` 通过。全量 `npm test` 196/197，唯一失败见下方历史未决问题。

后续联调补充：空白 Normal 初始文档原先生成一个末尾换行，浏览器往返时该换行会被空正文序列化省略。最终实现让无正文的 `patchDocumentMetadata()` 不再附加换行，因此空白初始结果为 `---\ntitle: 文档\ntags: []\n---`，可在编辑器中逐字节往返；有正文时仍只在围栏与原文之间插入一个换行。上方空白结果是 Step 1 当时的历史记录，以本补充为最终行为。

##### Step 2：重构 YamlDashboardView 公共字段

**Actual Changes**

- 新增紧凑的 `CommonMetadata` 公共区域，三种模式统一显示“文档标题”和“标签”。读取现有标量/列表字段，更新统一走 `patchDocumentMetadata()`；字段缺失时由同一控件直接补齐，不另设重复入口。
- `title` 没有删除属性按钮，`tags` 使用现有 `ChipEditor`；自定义属性表单禁止绕过公共 UI 新建 `title` / `tags`。只读时标题按钮、标签输入及删除控件均不可用。
- 重复、复杂或类型不符的公共字段显示源码修复提示并停止该字段编辑，避免静默改写非法数据。
- Normal 的 `GenericFields` 排除公共字段，保留自定义属性增删。Paper 排除公共字段及已专用展示的 `paper` 对象，Slides 排除公共字段和既有 Slides 配置，均不重复显示。
- Paper 折叠标题使用顶层笔记 `title`，`paper.title` 独立标为“原论文标题”；Slides 公共区域与主题、页面比例分区，未知字段与只读行为保留。
- 新增公共区域样式，复用原有属性行与 Chip 布局，未引入大面积设置卡片。

**Modified Files**

`web/features/frontmatter/YamlDashboardView.tsx`、`web/features/frontmatter/frontmatter-dashboard.css`、`probes/probe-frontmatter-dashboard.mjs`。

**Result**

浏览器实测 Normal、Paper、Slides 标题和标签写回；缺失 `title` / `tags` 可补齐，标题无删除按钮，Paper 两个标题互不改写，Slides 主题/比例正常且首张 H1 不变。注释、自定义字段、Paper PDF/hash/阅读进度与 Slides 配置均保留；动态只读及窄屏回归通过。

##### Step 3：移除 HeaderBar 备用标题编辑器

**Actual Changes**

- 删除 HeaderBar 的 `title` / `onTitleChange` Props、备用标题输入框及旧优先级说明，保留解析后的 `displayTitle`、路径无障碍文本、保存状态、模式、预览和发布操作。
- 更新 `dashboard.tsx` 调用；确认 `useNoteStore.editTitle()` 无其他调用后删除该死代码。`.tydora` 信封 `title` 状态、服务端读写、自动保存 payload、跨标签同步与重命名兼容逻辑未删除。
- 更新 HeaderBar 和标题同步测试/探针，改为验证 YAML 标题优先、H1 独立及信封标题不参与第二次编辑。

**Modified Files**

`web/features/toolbar/HeaderBar.tsx`、`web/dashboard.tsx`、`web/state/useNoteStore.ts`、`tests/article-title-ui.test.mjs`、`tests/workspace-ux.test.mjs`、`probes/probe-p02-article-titles.mjs`。

**Result**

顶栏不再存在备用标题输入。Dashboard 修改 YAML `title` 后顶栏即时更新且 slug 不变；跨标签同步、自动保存、搜索、发布/预览和只读保护通过。保存请求继续携带旧信封 `title` 与 `md`，不发送 `displayTitle`。

##### Step 4：调整新建页面与旧文档入口

**Actual Changes**

- NewArticleView 改为“文档标题”，说明该值是写入 YAML `title` 的正式名称并用于默认 slug；预览只显示将写入的 YAML 标题，删除 H1 优先、备用标题和来源标签逻辑。创建后的标题编辑由 Dashboard 接管。
- `useNoteStore` 新增 `addFrontmatter()`：仅对没有文档围栏且不是损坏围栏的当前可写文档执行，以统一解析的展示标题和 `mergeLegacyTags()` 结果调用 `patchDocumentMetadata()`，再复用 `editMd()` 保存与同步。
- RightDrawer 文档属性区域新增“添加 YAML 文档属性”按钮，只有用户明确点击才执行；只读禁用，已有或损坏围栏不显示。操作不改 slug、文件名或 URL，不删除正文 `#tag`。
- 更新新建页和 RightDrawer SSR 测试及浏览器探针；实际选择带 Frontmatter 的模板创建，验证模板字段合并和正文保留。

**Modified Files**

`web/features/composer/NewArticleView.tsx`、`web/features/inspector/RightDrawer.tsx`、`web/state/useNoteStore.ts`、`web/dashboard.tsx`、`shared/frontmatter-format.ts`、`tests/article-title-ui.test.mjs`、`tests/workspace-ux.test.mjs`、`tests/paper-format.test.mjs`、`probes/probe-p04-new-article.mjs`、`probes/probe-frontmatter-dashboard.mjs`、`probes/probe-p02-article-titles.mjs`。

**Result**

创建输入与初始 YAML `title` 一致，模板 `tags` 与自定义字段保留且无重复围栏。旧文档点击后生成展示标题及合并旧标签的 YAML，临时 Vault 自动保存结果确认原始正文逐字节不变；只读不能迁移。仅 Frontmatter 的新空白文档通过 `getMarkdown()` 逐字节往返。

**Additional Findings and Deviations**

- `paper.title` 不再由创建流程写入。此前新建 Paper 笔记会把创建标题复制到 `paper.title`，与 R5「两者必须独立编辑」冲突，本次改为留空。这是行为变更，现有 Paper 笔记不受影响。
- `mergeLegacyTags()` 提前在 Step 1 落地（原计划属 P03 Step 4）。它是纯函数且不参与任何索引链路，Step 4 的显式单文档入口复用了该函数；未实现 P03 的“已有 Frontmatter 单独迁移”或任何批量迁移。
- Step 1 调查时沙箱环境曾因 esbuild 子进程 `spawn EPERM` 无法运行全量测试，msys git 也曾报 `couldn't create signal pipe, Win32 error 5`。最终执行环境未复现：全量测试、git status 与 `git diff --check` 均正常完成。
- 首轮浏览器联调发现空白初始文档的末尾换行不能往返，已通过不生成该换行修正；另修正两个探针自身的比较方式：`.tydora` JSON 不能直接按未转义多行 Markdown 搜索，旧正文保存保护应读取临时 Vault 而非依赖编辑器对旧 Tag 节点的规范化 `getMarkdown()`。
- P03 交接观察：旧正文 `#old` 在 WYSIWYM 的既有 Tag 节点序列化中可能规范化为 ` #old`。本阶段迁移写入及自动保存已验证正文不变；P03 删除 Tag 节点后必须复验其作为普通 Markdown 文本的源码/所见即所得往返。本阶段未提前修改标签扩展。
- 调查阶段创建的两个临时验证脚本已删除；本轮探针使用临时目录并在 finally 中关闭浏览器、服务和删除 Vault，未遗留探针截图或测试文档。

**Unresolved Issues**

P02 范围内无未决问题。以下 Step 1 历史问题均已在最终联调解决：

- 旧 `article-title-ui` 的备用标题/H1 优先级断言已替换，相关 SSR 测试通过；全量 `npm test` 最终 199/199，通过目录联接用例，不再复现此前 Windows EPERM。
- 仅 Frontmatter 文档已用真实浏览器验证逐字节往返，空白初始文档的末尾换行问题已修正。
- 带 Frontmatter 模板已在新建页实际选择并创建，公共字段合并且模板内容保留。
- P03/P04 尚未实施不属于 P02 未决项；上述旧 Tag 序列化观察已明确交接 P03。

#### 4.2.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Normal 新建 Frontmatter | Passed | title + tags，含空标题与带模板；空白最终无末尾换行 |
| Paper 新建 Frontmatter | Passed | title + tags + 完整 paper，paper.title 为空 |
| Slides 新建 Frontmatter | Passed | title + tags + Slides config |
| 模板 Frontmatter 合并 | Passed | 单元测试及真实创建均不产生嵌套/重复 YAML，保留模板 tags 与 custom |
| 模板围栏损坏 | Passed | 整份原样返回，RightDrawer 不提供迁移 |
| 旧标签合并 | Passed | `mergeLegacyTags` 去重，临时 Vault 确认正文不变 |
| 服务端共享构建 | Passed | `npm run build:server`，亦包含于 build/test |
| 类型检查 | Passed | `npm run typecheck` |
| 生产构建 | Passed | `npm run build` |
| 相关回归 | Passed | 最终联调 48/48；Step 1 历史记录 52/52 |
| 全量 `npm test` | Passed | 199/199，0 failed / 0 skipped |
| Normal Dashboard | Passed | 标题、标签、自定义字段增删、注释与复杂字段 |
| Paper Dashboard | Passed | 笔记标题与原论文标题独立，PDF/阅读进度不回归 |
| Slides Dashboard | Passed | 公共字段与主题/比例共存，首张 H1 独立 |
| 缺失公共字段补齐 | Passed | 已有 YAML 无 title/tags 时由公共 UI 直接补齐 |
| 标题字段保护 | Passed | 无删除 title/tags 属性按钮，非法结构提示源码修复 |
| 标签增删 | Passed | Normal 与 Slides 浏览器写回；ChipEditor 去重 |
| 未知字段与注释 | Passed | 双模式及刷新后保留，CRLF 由共享测试覆盖 |
| HeaderBar | Passed | 无备用标题输入；YAML 修改后顶栏同步，slug 不变 |
| NewArticleView | Passed | 正式标题文案、YAML 预览、模板创建及移动布局 |
| 旧文档添加 Frontmatter | Passed | 明确点击后迁移，标题/旧标签正确，正文逐字节保存 |
| 只读文档 | Passed | Dashboard 控件不可改，迁移按钮禁用，服务端仍拒绝写入 |
| 浏览器往返 | Passed | 仅 Frontmatter 的新空白文档 `getMarkdown()` 逐字节一致 |
| 标题同步与保存协议 | Passed | `probe-p02-article-titles.mjs`，跨标签、搜索、重命名、autosave 通过 |
| Dashboard CDP | Passed | `probe-frontmatter-dashboard.mjs` 全场景通过，临时环境自清 |
| 新建流程 CDP | Passed | `probe-p04-new-article.mjs` 全场景通过，Revision 与发布回归通过 |

#### 4.2.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 三种模式初始 Frontmatter、统一公共 Dashboard、Paper 双标题分离、HeaderBar 单标题入口、新建页正式 YAML 标题及旧文档显式迁移全部完成。类型检查、构建、199 项全量测试和三条本地浏览器探针通过，满足 P02 验收条件。
- **Remaining:** P02 无剩余实现或未通过验收项。正文 `#tag` 输入规则、自动补全、Tag 节点和 RightDrawer 独立标签增删仍按范围留给 P03；全站 API/SSG/Demo/Prod 联合验收留给 P04。
- **Handoff:** P03 可直接移除正文标签链路，YAML Dashboard 已成为公共标题/标签编辑入口；迁移 helper 已存在，但“已有 Frontmatter 单独迁移旧标签”仍属 P03 Step 4。删除 Tag 节点后需复验旧 `#tag` 普通文本往返，重点检查本阶段记录的既有前导空格规范化。`createInitialDocumentBody` 从 `@shared/frontmatter-format` 导出，Paper 的 `paper.title` 不再预填，空白 Normal 初始文档无末尾换行。

---

### 4.3 Phase P03：移除正文标签功能与 YAML 标签管理

> **Status:** Completed
>
> **Dependencies:** P01、P02

#### 4.3.1 Objectives and Scope

彻底移除正文 `#tag` 的标签写入和特殊解析功能，将标签管理集中到 YAML Frontmatter。

本阶段包含：

- 删除 Tag 编辑器扩展及特殊节点。
- 删除正文标签自动补全和事件桥接。
- 删除 RightDrawer 中独立的正文标签管理区域。
- 保留 TagIndexService，但将其数据来源限定为 YAML `tags`。
- 保留标签搜索和标签过滤。
- 提供旧标签迁移能力。

本阶段不删除正文中的 `#tag` 字符串，也不修改普通 Markdown 标题语法。

#### 4.3.2 Investigation

**编辑器扩展**

`src/Editor/extensions/tag.ts` 当前包含：

- `Tag` inline node。
- `#tag` 输入规则。
- 标签自动补全触发事件。
- `tag-click`、`tag-hover` 和 `tag-hover-end` 事件。
- Markdown `#tag` 序列化与解析规则。

`web/web-editor.tsx` 在 `buildWebExtensions()` 中注册 `Tag`，并在剪贴板序列化中专门处理 `tag` 节点。

**自动补全与事件桥接**

- `src/tags/TagAutocomplete.tsx` 提供自动补全 UI。
- `web/dashboard.tsx` 维护 `ac.kind === "tag"` 状态。
- Dashboard 监听 `tag-trigger` 和 `tag-click`。
- `handleAcSelect()` 能插入 Tag 节点。
- `toggleMarkdownTag()` 能在正文或 Frontmatter 中切换标签。

**独立标签管理 UI**

`RightDrawer.tsx` 当前包含：

- 当前文档标签列表。
- 全库标签列表。
- 点击标签添加或移除。
- 标签关联文档列表。
- 跳转标签搜索。

其中添加、移除和关联文档列表属于正文标签管理链路；全库标签查询和搜索快捷入口可以保留在搜索面板中。

**标签索引**

`TagIndexService.ts` 当前维护：

- `fileTags`
- `tagFiles`
- `tagCount`

这些数据结构仍然有价值，不需要删除服务本身。

#### 4.3.3 Technical Design

**一、彻底移除正文 Tag 节点**

移除或清理：

- `src/Editor/extensions/tag.ts`
- `src/tags/TagAutocomplete.tsx`
- `src/tags/TagAutocomplete.css`
- `src/tags/Tag.css`
- `web/utils/markdownTagToggle.ts`
- `tests/markdown-tag-toggle.test.mjs`

如果 `Tag.css` 或相关文件仍被其他功能使用，必须先检查引用，不能只凭文件名删除。

**二、编辑器行为**

- `web-editor.tsx` 不再注册 `Tag` 扩展。
- 删除剪贴板中的 `tag` 节点特殊处理。
- 不再解析正文 `#tag` 为特殊 HTML 或节点。
- 不再序列化特殊 Tag 节点。
- 删除标签输入规则及自动补全事件。
- 正文中的 `#tag` 作为普通 Markdown 文本保留。
- Markdown 标题 `# Heading`、`## Heading` 等语法完全不受影响。

**三、Dashboard 与 RightDrawer**

从 `dashboard.tsx` 移除：

- TagAutocomplete 导入和渲染。
- `ac.kind === "tag"` 分支。
- `tag-trigger`、`tag-click` 事件监听。
- `handleToggleTag()`。
- `handleSearchTag()` 中仅为 RightDrawer 标签区域服务的调用链。
- `toggleMarkdownTag` 导入。

从 `RightDrawer.tsx` 移除：

- 当前文档标签增删区域。
- 全库标签添加 / 移除按钮。
- 通过标签打开关联文档的独立区域。
- `selectedTag`、`onSelectTag`、`onToggleTag` 等仅服务于该区域的 Props。

**四、保留标签搜索**

继续保留：

- `TagIndexService.getAllTags()`。
- 全局搜索中的 `#标签` 查询语法。
- `GlobalSearchPanel` 的快捷标签筛选。
- 首页和归档的标签过滤。
- 标签统计和文章标签展示。

但所有这些功能都只能读取 YAML `tags`。

搜索输入中的 `#tag` 是查询语法，不得重新连接到编辑器正文输入规则。

**五、旧标签迁移**

为历史文档提供非破坏性迁移：

1. 在添加 YAML Frontmatter 时，读取旧文档中可识别的正文标签。
2. 将这些标签与已有 YAML `tags` 合并、去重。
3. 写入顶层 YAML `tags`。
4. 保留原始正文中的 `#tag` 文本，不做删除或替换。
5. 迁移后标签索引只读取 YAML `tags`。
6. 迁移逻辑只用于显式迁移，不参与日常标签索引和正文编辑。

不提供自动批量删除正文标签的功能。若需要批量迁移整个 Vault，必须先执行只读审计，列出受影响文档和标签数量；未经明确确认不得批量写入。

#### 4.3.4 Implementation Plan

##### Step 1：移除 Tag 编辑器扩展和自动补全

**Objective**

确保输入正文 `#tag` 不再触发特殊标签行为。

**Implementation**

1. 从 `web-editor.tsx` 的 `buildWebExtensions()` 中移除 `Tag`。
2. 删除 Tag 节点的 Markdown 解析、序列化和剪贴板分支。
3. 移除 `TagAutocomplete` 组件及 CSS。
4. 移除 Dashboard 中的标签自动补全状态和事件桥接。
5. 清理 `tag-click`、`tag-trigger`、`tag-hover` 相关事件。
6. 搜索仓库中所有 Tag 扩展引用，清除失效依赖。

**Expected Result**

正文中的 `#tag` 只作为普通文本，不再出现标签节点或自动补全菜单。

**Completion Criteria**

- 输入 `#AI` 不触发标签自动补全。
- 输入 `#AI` 不生成 Tag 节点。
- 复制、粘贴和 Markdown 序列化不再处理 Tag 节点。
- Markdown H1 语法正常。
- WikiLink 自动补全不受影响。

##### Step 2：移除独立标签增删 UI

**Objective**

确保标签只能通过 YAML Frontmatter 管理。

**Implementation**

1. 从 `RightDrawer.tsx` 删除标签增删和当前标签管理区域。
2. 删除相关 Props、状态和事件回调。
3. 保留 `GlobalSearchPanel` 使用的全库标签列表。
4. 移除 `toggleMarkdownTag()` 的正式写入调用。
5. 删除不再使用的 `markdownTagToggle.ts` 和对应测试。
6. 检查 RightDrawer 的文档属性区域是否仍有合理的信息层次。

**Expected Result**

用户不再能从 RightDrawer 或正文中直接插入 `#tag`。

**Completion Criteria**

- RightDrawer 不存在正文标签添加 / 删除按钮。
- YAML Dashboard 是唯一标签编辑入口。
- 搜索面板仍可查看和筛选 YAML 标签。
- 不存在失效的 `onToggleTag`、`selectedTag` 等 Props。

##### Step 3：统一 YAML 标签索引与搜索

**Objective**

让所有标签查询都只依赖 YAML `tags`。

**Implementation**

1. 更新 `TagIndexService` 的解析入口。
2. 删除日常索引中的正文标签解析逻辑。
3. 更新搜索索引和 SSG 的标签提取。
4. 检查首页标签统计、文章标签、归档和搜索筛选。
5. 保留 `#tag` 查询语法，但明确它只作用于 YAML 标签索引。
6. 更新 UI 提示，避免让用户误以为正文输入 `#tag` 会创建标签。

**Expected Result**

所有标签列表和过滤结果都与 YAML `tags` 一致。

**Completion Criteria**

- 只有 YAML `tags` 会进入标签索引。
- 正文 `#tag` 不会产生标签。
- 搜索 `#tag` 能命中 YAML 中对应的标签。
- 标签数量和文章关联正确。
- 修改 YAML 标签后索引及时更新。

##### Step 4：实现旧标签迁移

**Objective**

为已有正文标签提供安全的迁移路径。

**Implementation**

1. 保留一个独立的旧标签识别函数，仅用于迁移。
2. 在“添加 YAML 文档属性”动作中读取旧标签。
3. 与已有 YAML `tags` 合并去重。
4. 将结果写入顶层 `tags`。
5. 保留原始正文，不删除 `#tag` 文本。
6. 对已有 Frontmatter 的文档也支持单独迁移标签。
7. 对只读文档禁用迁移。
8. 如需批量迁移，先实现只读 dry-run 报告，不直接批量写入。

**Expected Result**

旧文档可以在不丢失标签索引信息、不修改正文的情况下迁移到 YAML 标签体系。

**Completion Criteria**

- 迁移后 YAML `tags` 包含旧标签。
- 标签去重正确。
- 正文内容逐字节保持不变（只允许 Frontmatter 区域发生变化）。
- 重复执行迁移不会产生重复标签。
- 只读文档无法迁移。

#### 4.3.5 Execution Report

> **Execution Status:** Completed（2026-12-12）。Step 1 至 Step 4 均已完成并通过阶段验收。未提交、未推送、未部署，未操作生产 Vault，未批量改写历史文档；浏览器验证仅使用本地临时数据，运行环境已自清。

##### Step 1：移除 Tag 编辑器扩展和自动补全

**Actual Changes**

- `web-editor.tsx` 不再注册 `Tag`，schema 中不再有 `tag` 节点；剪贴板序列化删除 `tag` 特判，WikiLink、PaperRef、数学等原有文本通道保持不变。
- Dashboard 的自动补全状态收窄为 WikiLink，删除标签补全 UI、`tag-trigger` / `tag-click` 监听和 Tag 节点插入分支；WikiLink 触发、选择和插入链路保留。
- 删除 `tag.ts`、`TagAutocomplete.tsx`、两份标签 CSS 及入口样式引用。`html-tag-guard.ts` 仅供已删除的 Tag 解析器使用，随之一并删除；Ruby 注释不再引用该文件。
- 共享前台渲染器不再把正文 `#tag` 转成 `.md-tag` 链接，只保留 WikiLink token 转换；编辑器、博客和小红书导出中的旧 `.md-tag` 样式同步清理。正文源字符串不被该渲染流程修改。

**Modified Files**

`web/web-editor.tsx`、`web/dashboard.tsx`、`web/entry.tsx`、`src/Editor/extensions/ruby.ts`、`shared/render-html.ts`、`server/ssg/styles/prose.css`、`src/export/xiaohongshu/render.ts`；删除 `src/Editor/extensions/tag.ts`、`src/Editor/extensions/html-tag-guard.ts`、`src/tags/TagAutocomplete.tsx`、`src/tags/TagAutocomplete.css`、`src/tags/Tag.css`。删除旧 `probes/probe-tag-ac.mjs`，新增 `probes/probe-p03-yaml-tags.mjs`，并更新 `probes/probe-edge-audit.mjs`、`probes/probe-feat3.mjs`、`probes/probe-inline-audit.mjs` 的旧标签预期。

**Result**

真实键盘输入 `#AI` 不出现补全、事件或特殊 DOM，schema 无 `tag` 节点；复制结果为普通 `prefix #AI` 文本。`# H1` / `## H2` 正常生成标题，WikiLink 自动补全可命中并插入 Target Note。普通文章和 Slides 发布 HTML 中的旧 `#tag` 均为普通文本。

##### Step 2：移除独立标签增删 UI

**Actual Changes**

- 删除 RightDrawer 当前标签、全库标签增删、关联文章和选中标签区域，以及 `selectedTag`、`onSelectTag`、`onToggleTag`、`onSearchTag` 等 Props 与 Dashboard 回调。
- 全库标签仍由 `TagIndexService.getAllTags()` 提供给 `GlobalSearchPanel`；搜索面板的快捷筛选只写查询条件，不写文档。
- 删除 `toggleMarkdownTag()` 正式写入链路、工具和对应旧测试，更新 RightDrawer SSR 测试及既有工作台探针。
- 文档栏保留文章属性、只读保护、文档操作和显式 YAML 迁移入口，信息层次调整为“文章属性 / YAML 文档属性 / 文档操作”。

**Modified Files**

`web/features/inspector/RightDrawer.tsx`、`web/dashboard.tsx`、`web/features/inspector/GlobalSearchPanel.tsx`、`tests/workspace-ux.test.mjs`、`probes/probe-workspace-five-features.mjs`；删除 `web/utils/markdownTagToggle.ts`、`tests/markdown-tag-toggle.test.mjs`。

**Result**

RightDrawer 不存在正文标签添加、删除或关联文章管理控件；YAML Dashboard 与源码中的 YAML 是唯一元数据编辑路径。搜索面板仍展示 YAML 快捷标签并可通过 `#标签` 检索。

##### Step 3：统一 YAML 标签索引与搜索

**Actual Changes**

- 复核并复用 P01 已完成的 `TagIndexService`、服务端搜索索引和 SSG `extractFrontmatterTags()` 调用链，不重复改写这些已完成实现；日常索引没有正文标签扫描入口。
- 共享渲染器仅转换 WikiLink，标签统计、文章标签和首页筛选继续消费构建器提供的文档级 YAML `tags`。
- 搜索面板和共享搜索注释明确 `#tag` 是 YAML 标签查询语法，不连接编辑器输入规则。
- 增加正文标签、Slide 单页 Frontmatter 标签的负向断言，以及 YAML 修改后的索引、首页数量与关联结果验证。

**Modified Files**

`shared/render-html.ts`、`shared/vault-search.ts`、`web/features/inspector/GlobalSearchPanel.tsx`、`server/ssg/styles/prose.css`、`src/export/xiaohongshu/render.ts`、`tests/article-title-ssg.test.mjs`、`tests/slides-ssg.test.mjs`、`probes/probe-p03-yaml-tags.mjs`。

**Result**

客户端索引增量更新和 stale tag 清理通过。浏览器/API 实测正文 `#AI` 的标签查询为 0，`#yaml-only` 命中对应文档；Dashboard 新增 `search-two` 后索引及时更新。首页实际点击 `yaml-only` 后仅显示 P03 Editor，计数为 1 篇；正文和 Slide 单页标签均未进入首页或文章标签。

##### Step 4：实现旧标签迁移

**Actual Changes**

- 复用 P02 的 `mergeLegacyTags()` 与 `patchDocumentMetadata()`，旧正文识别函数仍仅供显式迁移和历史审计，不参与索引。
- `useNoteStore` 新增 `migrateLegacyTags()`：只处理已有 Frontmatter 的当前文档，合并去重后仅写顶层 `tags`；只读、版本过期和冲突状态直接拒绝，结果无变化时不写。
- RightDrawer 计算尚未迁移的旧标签，提供“迁移 N 个旧正文标签到 YAML”明确按钮；无遗漏标签时不显示，YAML `tags` 结构不安全时禁用并提示源码修复。无 Frontmatter 文档继续使用“添加 YAML 文档属性”入口。
- 保留注释、未知字段和正文；未实现或执行任何批量写入、自动删除正文标签功能。

**Modified Files**

`web/state/useNoteStore.ts`、`web/features/inspector/RightDrawer.tsx`、`web/dashboard.tsx`、`shared/tydora-format.ts`（注释）、`tests/document-metadata.test.mjs`、`tests/workspace-ux.test.mjs`、`probes/probe-p03-yaml-tags.mjs`、`probes/probe-frontmatter-dashboard.mjs`（刷新后等待编辑器挂载）。

**Result**

已有 YAML 的 `[yaml]` 与正文 `#legacy #yaml` 合并为 `[yaml, legacy]`，重复执行无重复项且按钮消失；临时 Vault 中 `#legacy\n\n#yaml\n` 正文逐字节不变。无 YAML 文档仍生成展示标题与 `[old]` 并保留 `#old`。只读按钮禁用，强制写入由服务端返回 403。共享测试同时覆盖 CRLF、重复执行和正文保护。

**Additional Findings and Deviations**

- P01 已将正式索引和 SSG 标签提取改为 YAML-only，因此本阶段没有重复修改 `TagIndexService.ts`、`server/search-index.mjs` 或 `server/ssg/builder.mjs`；通过审计、单元/API 测试和浏览器发布验证确认其调用链。
- 调查发现共享前台渲染器仍有独立的正文 `#tag` → `.md-tag` 链接转换，计划中的“特殊 HTML”清理需要覆盖该处，已在本阶段完成，而非留给 P04。
- 探针联调修正了复制选区同步、标签输入焦点及刷新后编辑器挂载等待三处探针自身问题，未跳过产品断言。所见即所得对围栏后空行和文档末尾换行仍有既有通用规范化，本阶段未改通用段落序列化；P03 分别验证旧 `#tag` 无前导空格、迁移前后临时 Vault 正文逐字节一致，避免把该通用行为误判为 Tag 残留。
- `src/`、`web/`、`shared/`、`tests/` 中无旧 Tag 扩展、自动补全、事件、切换工具或失效 Props 引用；`archive/` 与历史计划原文保留为历史记录。

**Unresolved Issues**

P03 范围内无未决问题。P04 的全站 API、搜索、SSG、Demo/Prod 联合验收仍按路线图执行；上述通用换行规范化观察交接后续全量回归，不影响本阶段迁移正文保护结论。

#### 4.3.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 正文输入 `#tag` | Passed | 真实键盘输入 `#AI`，无自动补全、点击或悬停事件 |
| 正文 Tag 节点 | Passed | schema 无 `tag`，DOM 无 `.md-tag` / `span[data-tag]`，Markdown 保留普通文本 |
| Markdown 标题 | Passed | 真实键盘生成 `# H1` / `## H2` |
| WikiLink 自动补全 | Passed | 输入 `[[Tar` 弹出并选中 Target Note，未受标签功能移除影响 |
| RightDrawer 标签管理 | Passed | SSR 与浏览器均无增删、全库添加或关联文章管理 UI |
| YAML 标签编辑 | Passed | Dashboard 新增 `search-two`，写回并触发索引更新；无其他正文写入入口 |
| 标签索引 | Passed | 客户端增量、stale 清理及 API 均为 YAML-only |
| 全局 `#tag` 搜索 | Passed | `#yaml-only` 命中，正文 `#AI` 查询为 0，快捷筛选保留 |
| 首页标签过滤 | Passed | 实际点击 YAML 标签，仅关联文章显示，计数 1 篇；正文标签无 pill |
| Slides 标签 | Passed | 文档级 `deck-yaml` 保留，正文 `body-only` 与单页 `page-only` 均排除 |
| 旧标签迁移 | Passed | 已有/无 Frontmatter 两种入口，合并、去重、重复执行正确 |
| 迁移正文保护 | Passed | 共享测试与临时 Vault 逐字节比较通过，旧 `#tag` 不删除、不增加前导空格 |
| 只读迁移保护 | Passed | UI 禁用且服务端 PUT 返回 403 |
| 死代码引用检查 | Passed | Tag 扩展、CSS、事件、工具函数及失效 Props 无活动代码引用 |
| 相关自动化回归 | Passed | 27/27，覆盖元数据、RightDrawer、搜索、Normal/Slides SSG |
| P03 浏览器 CDP | Passed | `node probes/probe-p03-yaml-tags.mjs`，临时环境自清 |
| Frontmatter Dashboard CDP | Passed | `node probes/probe-frontmatter-dashboard.mjs`，三种模式及旧文档入口全通过 |
| `npm run typecheck` | Passed | strict + noUnusedLocals |
| `npm run build:server` | Passed | 独立执行及 build/test 内均通过 |
| `npm run build` | Passed | 最新生产 bundle 用于浏览器探针 |
| `npm test` | Passed | 199/199，0 failed / 0 skipped |
| 差异检查 | Passed | `git diff --check` 无错误 |

#### 4.3.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 正文 Tag 节点、输入规则、自动补全、事件桥接、RightDrawer 独立管理及共享渲染特殊链接全部移除；标签搜索、筛选、统计和文章展示统一为 YAML-only；无/已有 Frontmatter 的非破坏性单文档迁移、幂等和只读保护均通过验收。类型检查、构建、199 项全量测试及两条本地浏览器探针通过。
- **Remaining:** P03 无剩余实现或未通过验收项。P04 继续全站 API、搜索、SSG、SEO、WikiLink 和 Demo/Prod 联合验收，并关注已记录的通用换行规范化观察。
- **Handoff:** P04 必须继续只消费文档级 YAML `tags`，不得重新引入正文标签提取或 `.md-tag` 渲染。旧正文识别仅限 `mergeLegacyTags()` 的显式迁移路径；`useNoteStore.migrateLegacyTags()` 处理已有 Frontmatter，`addFrontmatter()` 处理无 Frontmatter 文档，不得扩展为未经确认的 Vault 批量写入。

---

### 4.4 Phase P04：API、搜索、SSG 与全量回归

> **Status:** Completed
>
> **Dependencies:** P01、P02、P03

#### 4.4.1 Objectives and Scope

将新的标题和标签语义贯穿后台 API、搜索索引、SSG 和前台展示，完成跨模式回归。

本阶段包含：

- 后台列表和详情 API 使用统一展示标题。
- 搜索索引同时保留展示标题、旧信封标题和 slug 检索能力。
- SSG 所有页面使用 YAML 标题。
- Paper 页面使用笔记文档标题，不再让原论文标题覆盖。
- Slides 页面使用文档级 YAML 标题。
- 首页、归档、文章详情和 SEO 使用 YAML 标签。
- WikiLink 别名使用统一展示标题。
- 更新既有标题、Frontmatter、标签和 SSG 测试。

#### 4.4.2 Investigation

**后台 API**

`server/vault.mjs` 的 `listNotes()` 当前通过 `resolveArticleTitle()` 生成 `displayTitle`，同时保留 `.tydora` 信封标题。

`server/routes/notes.mjs` 的详情接口也返回 `title` 和 `displayTitle`。

应保持：

- `title`：旧 `.tydora` 信封字段，兼容旧 API 和存储结构。
- `displayTitle`：由统一解析器生成的正式展示名称。

不得将 `displayTitle` 误写回旧信封字段。

**搜索索引**

`server/search-index.mjs` 当前保存：

- `displayTitle`
- `metadataTitle`
- `slug`
- 正文
- `tags`

应调整标题来源和标签提取，同时保留旧标题检索兼容。

**SSG**

`server/ssg/builder.mjs` 当前使用共享标题解析器，并通过 `extractFrontmatterTags()` 获取文档级 YAML 标签。

普通文章、Paper 和 Slides 页面都依赖 builder 输出的数据。

**Paper 模板**

`server/ssg/templates.mjs` 的 Paper 页面必须使用笔记文档的 `displayTitle` 作为页面名称。`paper.title` 只能作为原论文元信息展示。

**Slides 模板**

Slides 页面标题、文章标签和 SEO 字段必须使用文档级 YAML `title`、`tags`，不能从单页 Frontmatter 或正文 `#tag` 推断。

#### 4.4.3 Technical Design

**一、API 字段语义**

保持现有 API 兼容：

- `title` 继续表示 `.tydora` 信封旧字段。
- `displayTitle` 表示统一解析后的正式文档名称。
- 列表、侧栏和搜索结果显示 `displayTitle`。
- HeaderBar 只显示 `displayTitle`。
- YAML `title` 不写入 slug 或文件路径。
- 不改变 Revision、docId、ETag 和并发更新机制。

**二、搜索索引**

索引字段应继续支持：

- YAML `title` 对应的展示标题。
- 旧 `.tydora` 信封标题。
- slug。
- 正文全文。
- YAML `tags`。

当 YAML `title` 修改时，增量索引必须及时更新。

**三、SSG 和 SEO**

所有前台文档类型统一使用 `displayTitle`：

- 首页文章卡片。
- 归档列表。
- 文章详情页主标题。
- 浏览器 `<title>`。
- description 标题回退。
- Open Graph 标题。
- 上一篇 / 下一篇。
- Slides 页面标题。
- Paper 页面标题。

标签来源统一使用文档级 YAML `tags`。

**四、Paper Notes**

- 页面主标题使用笔记 `displayTitle`。
- 原论文 `paper.title` 继续显示在论文信息区域。
- PDF URL、PDF hash、PaperRef 锚点、阅读进度和 Manifest 不受影响。

**五、Slides**

- 页面标题使用文档级 YAML `title`。
- 标签使用文档级 YAML `tags`。
- Slide H1 保留为内容标题。
- Slide page Frontmatter 不参与文档级标签提取。
- 不修改 Slides 的分页、布局、背景和播放功能。

#### 4.4.4 Implementation Plan

##### Step 1：统一后台 API 和列表标题

**Objective**

确保后台所有文档入口使用正式展示标题。

**Implementation**

1. 检查 `server/vault.mjs` 的 `listNotes()`。
2. 检查 `server/routes/notes.mjs` 的列表和详情响应。
3. 确认所有响应均通过共享 `resolveArticleTitle()` 生成 `displayTitle`。
4. 保留 `title` 的旧信封语义。
5. 检查 `web/api/notesApi.ts`、`getNoteDisplayTitle()` 和 Sidebar。
6. 不修改 API 自动保存和并发保护协议。

**Expected Result**

后台文档名称统一使用 YAML 标题，旧 API 字段仍保持兼容。

**Completion Criteria**

- 列表和详情 `displayTitle` 正确。
- YAML title 修改后列表同步更新。
- 旧信封标题仍可兼容检索。
- slug 和文件路径不改变。

##### Step 2：统一搜索索引

**Objective**

让标题和标签索引采用新的元数据来源。

**Implementation**

1. 修改 `server/search-index.mjs` 的 `makeEntry()`。
2. 使用共享标题解析器生成展示标题。
3. 使用 YAML-only 标签提取函数。
4. 保留旧信封标题和 slug 检索字段。
5. 检查增量 upsert、重建索引和跨进程 generation 同步。
6. 检查 `matchesTagQuery()` 和 `parseTagSearchQuery()`，确保 `#tag` 搜索仍然有效。

**Expected Result**

搜索结果展示 YAML 标题，标签查询只匹配 YAML `tags`。

**Completion Criteria**

- YAML 标题可搜索。
- 旧信封标题仍可搜索。
- slug 仍可搜索。
- 正文 `#tag` 不再参与标签筛选。
- YAML 标签修改后索引及时更新。

##### Step 3：统一 SSG 和前台模板

**Objective**

让所有发布页面使用统一的标题与标签元数据。

**Implementation**

1. 修改 `server/ssg/builder.mjs` 的文章数据构建。
2. 所有文档模式使用共享标题解析结果。
3. 所有标签使用 YAML-only 提取结果。
4. 检查 `server/ssg/templates.mjs` 的普通博客、Paper 和 Slides 模板。
5. 修复 Paper 页面标题和 `paper.title` 的职责混用。
6. 检查首页、归档、上下篇、搜索索引、SEO 和 Open Graph。
7. 保留 canonical URL 和 slug 路由规则。

**Expected Result**

前台所有位置显示同一正式文档名称和 YAML 标签。

**Completion Criteria**

- Normal 页面标题正确。
- Paper 页面显示笔记标题，原论文标题仍保留。
- Slides 页面显示演示文稿 YAML 标题。
- 所有标签只来自 YAML。
- URL、资源路径和发布行为不变。

##### Step 4：全量回归与文档状态核对

**Objective**

确认新元数据体系不会破坏既有功能和数据。

**Implementation**

1. 更新标题解析测试和 UI 测试。
2. 更新 Frontmatter parser / editor 测试。
3. 替换旧 `markdown-tag-toggle` 测试为 YAML-only 标签测试。
4. 更新搜索索引一致性测试。
5. 更新 Paper、Slides 和 SSG 测试。
6. 执行 `npm run build:server`。
7. 执行 `npm run typecheck`。
8. 执行 `npm run build`。
9. 执行 `npm test`。
10. 对 Demo 和 Prod 路径进行浏览器回归。
11. 检查旧标题规范化计划和 Slides UX 计划中的冲突规则，并记录已调整的要求。

**Expected Result**

新旧文档均能稳定使用，所有标题和标签数据流保持一致。

**Completion Criteria**

- 构建和测试全部通过。
- Normal、Paper、Slides 均通过浏览器验收。
- 搜索、标签过滤、WikiLink、SEO 和 SSG 正常。
- 没有遗留正文 Tag 节点或自动补全事件。
- 没有未经批准的批量历史文档改写。

#### 4.4.5 Execution Report

> **Execution Status:** Completed（2026-12-12）。Step 1 至 Step 4 均已完成并通过阶段验收；未提交、未推送、未部署、未操作生产 Vault，临时浏览器与测试数据已自清。

##### Step 1：统一后台 API 和列表标题

**Actual Changes**

审计确认 `listNotes()` 与详情路由均调用共享 `resolveArticleTitle()`，`title` 继续保留旧信封值，Sidebar、HeaderBar 与搜索结果消费 `displayTitle`；自动保存、Revision、docId、ETag 和 slug 协议无需修改。新增 Prod/Demo 两种前缀的 YAML 标题 API 回归，覆盖列表/详情同步、正文 H1 独立、伪造 `displayTitle` 不持久化及旧信封兼容。

**Modified Files**

`tests/article-title-backend.test.mjs`。

**Result**

Passed。YAML 标题修改后列表与详情即时更新，原始 Markdown、旧信封标题、slug、docId/ETag 语义保持不变。

##### Step 2：统一搜索索引

**Actual Changes**

复核 P01 已完成的 `makeEntry()`、故障回退扫描、增量 upsert 与 generation 同步：展示标题来自共享解析器，标签来自 `extractFrontmatterTags()`，旧信封标题和 slug 仍有独立折叠检索字段，无需重复改写。新增 YAML 标题/标签增量更新、旧值清除、正文 `#tag` 负向筛选以及索引损坏回退测试。

**Modified Files**

`tests/article-title-backend.test.mjs`；复用并执行前置阶段已更新的 `tests/search-index-consistency.test.mjs`。

**Result**

Passed。YAML 展示标题、旧信封标题和 slug 均可搜索；YAML 标签更新无需全量重建即可生效，正文 `#tag` 在索引与回退路径均不参与标签匹配。

##### Step 3：统一 SSG 和前台模板

**Actual Changes**

- 复核并复用 builder 已有的共享标题解析、文档级 YAML 标签、唯一展示标题 WikiLink 别名和 slug 路由，不重复改写 P01 已完成逻辑。普通文章与 Paper 测试改为 YAML 标题优先于不同正文 H1；Slides 增加文档 `title`，验证首张 H1 仍保留为内容标题。
- 新增三模式共用的 `renderDocumentSeo()`：Normal、Paper、Slides 均从 `displayTitle` 输出 canonical、Open Graph 标题/描述/URL，从 `post.tags` 输出 `article:tag`。Paper 的 ScholarlyArticle JSON-LD、Manifest、原论文 `paper.title`、PDF/hash/anchors 保持独立；slug canonical 规则不变。
- 修复浏览器编辑器 WikiLink 仍读取旧信封标题的缺口。列表水合、打开、编辑、创建、复制、重命名、跨标签同步和延迟水合均以共享解析后的展示标题更新 LinkIndexService；旧别名会清理，存在性判断与点击跳转使用 `displayTitle`。SSG 端继续只为唯一别名生成链接。

**Modified Files**

`server/ssg/templates.mjs`、`src/wikilink/LinkIndexService.ts`、`web/state/useNoteStore.ts`、`web/web-editor.tsx`、`web/dashboard.tsx`、`tests/article-title-ssg.test.mjs`、`tests/paper-ssg.test.mjs`、`tests/slides-ssg.test.mjs`、`tests/article-title-ui.test.mjs`。

**Result**

Passed。首页、归档、详情、上下篇、公开搜索索引、SEO、Paper Manifest 和 Slides 标题均使用 YAML 展示标题；标签只来自文档级 YAML。真实浏览器确认 WikiLink 改名后旧补全消失、新标题可补全/插入/跳转，slug 与正文 H1 不变。

##### Step 4：全量回归与文档状态核对

**Actual Changes**

- 新增 `probe-p04-yaml-metadata.mjs`，在本地临时 Vault 分别启动带鉴权的 Prod 路径实例与免登录 Demo 路径实例。实际创建并发布 Normal、Paper、Slides 和 WikiLink 目标，覆盖 API、搜索、标签过滤、归档、三种页面 SEO、资源前缀、PDF Range、PaperRef 定位、PDF 进度恢复、Slides 翻页/播放/退出及编辑器 WikiLink 改名链路。
- 更新标题、API/搜索、Paper 和 Slides 测试，并执行前置阶段已更新的 Frontmatter 与标签测试；保留旧文档 H1/信封/slug 回退测试。执行独立共享构建、严格类型检查、生产构建、201 项全量测试及三条浏览器探针。
- 核对旧 `blog-title-plan.md`：其 H1 优先、禁止提升 YAML `title`、备用标题新建说明已由本计划明确取代；H1/信封/slug 仅作为无 YAML 标题旧文档的兼容回退，slug 稳定、搜索旧信封及 H1 渲染去重规则继续保留。
- 核对当前 `slides-ux-plan.md`：其责任边界已明确文档级 `title` / `tags`、索引和迁移归属本计划，Slides UX 只消费上游结果且不得重新引入正文 `#tag`，无剩余冲突，无需修改该计划或提前执行其 Phase。

**Modified Files**

`tests/article-title-backend.test.mjs`、`tests/article-title-ssg.test.mjs`、`tests/article-title-ui.test.mjs`、`tests/paper-ssg.test.mjs`、`tests/slides-ssg.test.mjs`、`probes/probe-p04-yaml-metadata.mjs`、`docs/yaml-metadata-plan.md`；同时执行前置阶段更新的 Frontmatter、搜索和标签测试/探针。

**Result**

Passed。`npm run build:server`、`npm run typecheck`、`npm run build` 全部通过；`npm test` 201/201，0 failed / 0 skipped。P04 双实例浏览器探针通过，P03 正文标签与旧标题/移动布局探针复验通过，`git diff --check` 无错误。

**Additional Findings and Deviations**

- P01 已提前完成搜索索引与 builder 的 YAML-only 数据流，本阶段仅审计和补测，没有重复修改 `server/search-index.mjs` 或 `server/ssg/builder.mjs`。
- 调查发现 Paper 已有 canonical/OG，而 Normal 与 Slides 没有；本次提取共用 SEO 输出并补齐 `article:tag`，不改变既有 Paper JSON-LD 或任何 URL。
- 调查发现 SSG WikiLink 已使用展示标题，但浏览器编辑器的 LinkIndexService、存在性判断和点击匹配仍使用旧信封标题；该跨端不一致已在本阶段修复。
- P04 探针首轮联调分别暴露折叠文件树不可直接断言 `.tree-name`、在正文 H1 末尾输入 `[[` 不是独立段落、探针误要求 WikiLink 跳转必须改写查询参数三处探针问题。分别改为实际筛选 Sidebar、新建段落输入、按活动文档标题和路径确认跳转；未删除产品断言或修改通用导航行为。最终同一探针完整通过。
- 浏览器验收使用最新本地构建和临时数据，Prod 实例验证 401 鉴权及 Bearer API，Demo 实例验证免登录和前缀；未部署、未连接线上 Vault、未批量迁移历史文档。

**Unresolved Issues**

P04 范围内无未决问题。线上部署后的复验由编排器统一提交、推送和部署后执行，不属于本次允许的操作范围。

#### 4.4.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Notes 列表 API | Passed | Prod/Demo 均返回 YAML displayTitle，旧信封 title 保留 |
| Notes 详情 API | Passed | Markdown、ETag、Revision、docId 与 title 兼容 |
| YAML 标题修改 | Passed | 列表、详情、HeaderBar、Sidebar 即时同步，slug 不变 |
| 旧信封标题搜索 | Passed | 服务端索引、故障回退及公开搜索均可命中，结果显示 YAML 标题 |
| slug 搜索 | Passed | 服务端与公开搜索均兼容，URL 不变 |
| YAML 标签搜索 | Passed | `#tag` 查询、增量更新及公开标签搜索通过 |
| 正文 `#tag` 搜索 | Passed | 索引和回退路径均不作为标签匹配，正文保留普通文本 |
| 普通博客 SSG | Passed | YAML 标题优先于不同 H1，正文 H1 保留，标签/SEO/canonical 正确 |
| Paper SSG | Passed | 笔记 YAML 标题与原论文标题、Manifest、JSON-LD 分离 |
| Slides SSG | Passed | 文档级 YAML 标题与标签，Slide H1 和单页 Frontmatter 独立 |
| 首页 / 归档 | Passed | YAML 标题、标签统计与实际点击过滤通过，正文/单页标签排除 |
| WikiLink | Passed | SSG 唯一别名及编辑器改名后的补全、插入、跳转通过，旧别名清除 |
| canonical URL | Passed | 三模式 Prod/Demo 均按原 slug 和 basePath 生成 |
| Paper PDF / PaperRef | Passed | 真实 PDF 文本层、Range 206、页锚定位、hash 与刷新后进度恢复通过 |
| Slides 分页 / 播放 | Passed | 三页、背景、播放、下一页/上一页、进度与 Escape 退出通过 |
| Demo 路径 | Passed | 本地临时 `/demo` 实例 API、Assets、编辑器和公开页面通过 |
| Prod 路径 | Passed | 本地临时根路径实例 401/Bearer 鉴权、API、Assets 和公开页面通过 |
| `npm run build:server` | Passed | 独立执行及 build/test 内均通过 |
| `npm run typecheck` | Passed | strict + noUnusedLocals |
| `npm run build` | Passed | 最新生产 bundle 用于浏览器探针 |
| `npm test` | Passed | 201/201，0 failed / 0 skipped |
| 相关自动化回归 | Passed | 43/43，覆盖元数据、标题、API、搜索、Frontmatter、Paper、Slides |
| P04 浏览器 CDP | Passed | `node probes/probe-p04-yaml-metadata.mjs`，Prod/Demo 全场景通过并自清 |
| P03 标签浏览器复验 | Passed | `node probes/probe-p03-yaml-tags.mjs`，无 Tag 节点/事件，迁移与只读保护通过 |
| 旧标题与移动布局复验 | Passed | `node probes/probe-p03-blog-titles.mjs`，Prod/Demo 与移动 Normal/Paper 通过 |
| 差异检查 | Passed | `git diff --check` 无错误 |

#### 4.4.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 后台 API、搜索、SSG、SEO、WikiLink 和三种文档模式已统一消费 YAML 展示标题与文档级标签；旧信封搜索、旧文档标题回退、slug、Paper PDF/ anchors 和 Slides 播放保持兼容。构建、201 项全量测试及本地 Prod/Demo 浏览器验收全部通过。
- **Remaining:** P04 无剩余实现或未通过验收项；未执行部署或任何历史 Vault 批量改写。
- **Handoff:** 本计划四个 Phase 均已完成。编排器可统一提交、推送和部署，并在部署后复验线上 Prod/Demo；YAML 顶层 `title` 与 `tags` 已成为正式元数据来源，旧 `.tydora` 信封标题仅保留兼容语义。

<!-- AGENT-FILL:END | PHASE-DETAILS -->

---

## 5. 全局测试与集成验证

<!-- AGENT-FILL:START | GLOBAL-VERIFICATION -->

### 5.1 Integration Testing

以下内容需要跨 Phase 联合验证：

1. 创建 Normal 文档，确认 Frontmatter 自动生成，并能修改 `title` 和 `tags`。
2. 创建 Paper Notes，确认笔记标题和原论文标题独立。
3. 创建 Slides，确认文档标题、标签和 Slides 配置共存。
4. 修改 YAML `title`，确认 HeaderBar、Sidebar、搜索结果和前台标题同步。
5. 修改正文 H1，确认 YAML `title` 不受影响。
6. 在正文输入 `#tag`，确认不会创建标签节点或触发自动补全。
7. 修改 YAML `tags`，确认 TagIndexService、全局搜索和前台过滤同步。
8. 对旧文档执行添加 Frontmatter，确认正文保持不变。
9. 验证只读、Revision、ETag、自动保存和跨标签同步。
10. 验证 Demo 与 Prod 的 URL 前缀、资源路径和发布流程。

### 5.2 Regression Testing

重点检查：

- Markdown H1-H6 解析和大纲。
- WikiLink 自动补全、跳转和缺失链接。
- 普通博客模板和自定义模板。
- Paper PDF 阅读器、阅读进度、PaperRef 锚点和 PDF Manifest。
- Slides 分页、单页 Frontmatter、主题、背景和播放模式。
- 代码块、行内代码、HTML、Ruby、数学公式和表格。
- 标签索引增量更新、全量重建和跨进程同步。
- 首页标签过滤、归档、搜索和 SEO。
- 只读保护、自动保存、Revision、docId 和 ETag。
- 文件重命名、移动、删除、发布和取消发布。
- Demo 与 Prod。

### 5.3 Overall Acceptance

| Acceptance Criteria | Result | Notes |
|---|---|---|
| 三种模式统一 YAML title / tags | Passed | P02 创建/Dashboard 与 P04 三模式 SSG/浏览器验证 |
| YAML title 优先于 H1 | Passed | 共享单元、API 和不同名/同名 H1 浏览器验证 |
| H1 与文档标题职责分离 | Passed | 标题修改不改 H1，YAML 生效时正文 H1 保留 |
| Paper title 语义分离 | Passed | 页面、SEO、Manifest 使用笔记标题，原论文标题独立展示 |
| Slides 公共元数据 | Passed | 文档标题/标签与页面配置、单页 Frontmatter、H1 共存 |
| HeaderBar 移除备用标题 | Passed | P02 SSR/浏览器及 P04 改名同步复验 |
| 正文 Tag 功能彻底移除 | Passed | P03 真实键盘、DOM/schema/事件与公开 HTML 复验通过 |
| 标签索引 YAML-only | Passed | 客户端、服务端、回退、SSG 和首页过滤均排除正文/单页标签 |
| RightDrawer 标签增删 UI 移除 | Passed | P03 SSR 与浏览器复验，仅保留显式 YAML 迁移入口 |
| `#tag` 搜索语法保留 | Passed | YAML 标签命中、正文同名文本不命中，增量更新及时 |
| 旧文档迁移不破坏正文 | Passed | 无/已有 Frontmatter、幂等、只读和临时 Vault 字节比较通过 |
| API / Search / SSG 一致 | Passed | P04 双前缀 API、索引/回退、公开搜索及三模式页面一致 |
| Paper / Slides 回归 | Passed | PDF Range/阅读/锚点/进度与 Slides 分页/背景/播放通过 |
| Demo / Prod 回归 | Passed | 最新本地构建的临时双实例通过；未部署线上 |
| 构建与全量测试 | Passed | build:server、typecheck、build、201/201 tests 全通过 |

### 5.4 Verification Conclusion

**Verification Status:** Passed（2026-12-12）。

P01 至 P04 均已完成，全局验收依据为真实共享/服务端/UI 测试、201 项全量测试以及本地临时 Prod/Demo 浏览器交互，不仅依据 Phase 状态。P04 探针覆盖三种已发布文档、搜索、SEO、WikiLink、PDF 和 Slides；P03 探针复验正文标签移除、迁移和只读保护。所有临时服务、浏览器和 Vault 已清理，未操作生产数据。

本结论不声称已验证线上部署版本；提交、推送、部署及部署后复验由编排器统一执行。

<!-- AGENT-FILL:END | GLOBAL-VERIFICATION -->

---

## 6. 最终交付报告

<!-- AGENT-FILL:START | FINAL-DELIVERY -->

### 6.1 Delivery Summary

已交付 Normal、Paper Notes、Slides 统一的文档级 YAML `title` / `tags`：新建与 Dashboard 编辑、旧文档显式迁移、正文标签功能移除、客户端/服务端索引、搜索、WikiLink、SSG、SEO、Paper 和 Slides 公开页面均遵循同一契约。旧 `.tydora` 信封、slug 与并发协议保持兼容。

### 6.2 Technical Changes

- 共享层提供公共元数据读写、YAML 标题优先解析和 YAML-only 标签提取；旧正文标签识别仅供显式迁移。
- 三种模式初始化公共 Frontmatter，Dashboard 集中管理标题/标签，HeaderBar 移除备用标题编辑，RightDrawer 移除正文标签管理。
- 删除正文 Tag 节点、输入规则、补全、事件和特殊渲染；保留 `#tag` 查询语法与非破坏性单文档迁移。
- Notes API 保留旧 `title` 并返回正式 `displayTitle`；搜索同时索引展示标题、旧信封、slug、正文和 YAML 标签。
- SSG 三模式统一展示标题、YAML 标签、canonical/Open Graph/`article:tag`；Paper 双标题和 PDF 数据分离，Slides 文档元数据与单页配置分离。
- WikiLink 的 SSG 与编辑器别名均使用展示标题，并在 YAML 改名后清理旧别名；slug 仍是稳定路由标识。

### 6.3 Known Issues

本计划范围内无未通过测试或未完成实现。没有 YAML 标题的旧文档继续按 H1、旧信封、slug 回退；未显式迁移的历史正文 `#tag` 仅保留普通文本，不进入标签索引。未执行任何 Vault 批量迁移。P03 已记录的所见即所得通用空行/末尾换行规范化观察不属于本次元数据写入，专项迁移与自动保存的正文逐字节断言均通过。

### 6.4 Deployment Notes

本次未提交、推送、部署或调整服务器配置，未操作生产/演示线上 Vault，也未执行历史文档批量迁移。浏览器验收仅使用本地临时 Prod/Demo 实例、临时 PDF 和临时文档，结束后全部删除。编排器统一发布后应复验线上四路由、鉴权、静态重建及三种文档页面。

仅在涉及部署、配置调整或数据迁移时记录必要说明。

如果执行了历史文档迁移，必须记录：

- 迁移范围。
- 迁移前后文档数量。
- 新增或合并的标签数量。
- 失败或跳过的文档。
- 是否修改了正文。
- 备份和恢复方式。

### 6.5 Final Status

**Overall Status:** Completed

**Completion Summary:**

P01、P02、P03、P04 均已完成。共享 YAML 元数据契约、三模式创建与编辑、正文标签移除和显式迁移、API/搜索/SSG/SEO/WikiLink 全站统一均已落地。最终 `npm run build:server`、`npm run typecheck`、`npm run build` 通过，`npm test` 201/201；P04 本地 Prod/Demo 三模式浏览器探针及 P03 标签、旧标题/移动布局探针通过。

**Remaining Work:**

本计划范围内无剩余实现。线上提交、推送、部署与部署后复验由编排器执行；独立 `slides-ux-plan.md` 的后续 UX Phase 不在本次交付范围内。

**Final Conclusion:**

YAML 顶层 `title` 和 `tags` 已成为 Normal、Paper Notes、Slides 的正式公共元数据来源。旧文档兼容、旧信封检索、slug/URL、Revision/docId/ETag、Paper PDF 与 Slides 播放均通过回归；全局验收在最新本地构建和临时数据上通过，未对线上状态作未经验证的声明。

<!-- AGENT-FILL:END | FINAL-DELIVERY -->

---

> **最终维护要求：** 本文档必须准确反映任务的实际状态。新增 Phase 时直接追加到第四章；修改计划时保留必要的变更说明；完成阶段后同步更新路线图。所有计划、实施记录和测试报告均由 Agent 负责维护。
