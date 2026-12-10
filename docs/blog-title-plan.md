# TydoraWeb 博客标题规范化实施计划

> **Status:** Completed
>
> **Created:** 2026-12-11
>
> **Last Updated:** 2026-12-11

------------------------------------------------------------------------

## 1. Agent 工作规范

1.  本文档是本次开发任务唯一的正式记录，所有需求、计划、技术设计、执行报告和测试结果均整合在本文件中。
2.  本文档完全由 Agent 创建、填写和维护，用户只需提供自然语言需求。
3.  先分析需求、调查现有代码并制定实施计划，再开始开发。
4.  普通、可逆的开发任务默认自主执行，不必反复请求用户批准。
5.  遇到重大设计分歧、不可逆操作或关键需求缺失时，暂停相关操作并向用户确认。
6.  严格区分实施计划与实际执行结果，不得将计划描述为已完成。
7.  测试结果必须真实。未执行、失败和未验证的项目必须明确标记。
8.  每个 Phase 必须在本文件中拥有独立、完整的记录，内容长度不受限制。
9.  根据实际复杂度决定 Phase 数量，不得为了填充模板而人为拆分。
10. 开发过程中持续更新文档，不得覆盖或丢失已经完成的执行记录。

### 1.1 Markdown 标题规范

-   H1（`#`）：仅用于文档标题。
-   H2（`##`）：用于文档主要章节。
-   H3（`###`）：用于各个 Phase。
-   H4（`####`）：用于 Phase 内部章节。
-   H5（`#####`）：用于具体实施步骤。
-   禁止跳过标题层级。
-   不得随意改变模板的标题结构。

------------------------------------------------------------------------

## 2. 任务概览

```{=html}
<!-- AGENT-FILL:START | TASK-OVERVIEW -->
```
### 2.1 Background

用户发现博客标题的显示来源不统一：文件名、`.tydora` 文档元数据
`title`、正文第一个 H1 可能不一致，进而造成后台与前台显示冲突。

对当前 `main`
分支的代码调查发现，发布构建并非始终直接读取文件名，而是主要使用
`doc.title || slug`；后台列表、搜索索引也分别采用了类似的元数据标题回退逻辑。文件名通常在元数据缺失或元数据标题与文件名相同时表现为展示标题。因此，问题的根源是全站尚未定义统一的展示标题解析契约，而不是某一个页面单独读取了错误字段。

当前还存在两个相关问题：

1.  `shared/render-html.ts` 已有重复首 H1
    裁剪逻辑，但只在正文第一个顶级块是 H1
    且其文本与传入标题相同时才裁剪。若 H1
    前存在介绍段落，或者标题来源发生变化，正文可能重复显示文章标题。
2.  `server/ssg/templates.mjs` 的论文笔记页面目前使用
    `paper.title || post.title`
    作为页面标题来源，可能让原论文标题覆盖用户撰写的笔记标题。两者语义不同，应当分离。

本任务需要先统一标题规则，再同步后台
API、编辑器、搜索、静态博客页面和论文笔记页面。

### 2.2 Objectives

建立一套全站一致、可预测且向后兼容的文章展示标题机制：

1.  正文第一个有效 Markdown H1 是文章的首选展示标题。
2.  没有有效 H1 时，回退到 `.tydora` 文档信封中的 `title`。
3.  元数据标题也为空时，回退到文件路径的 basename。
4.  所有来源均为空时，使用固定兜底文本「未命名文章」。
5.  文件 slug 继续负责文档身份、存储路径和文章 URL，不因 H1
    改变而自动重命名。
6.  `.tydora` 中原有 `title` 继续作为元数据标题和备用标题，不因正文 H1
    变化而被自动覆盖。
7.  普通博客与论文笔记使用同一套文章展示标题规则；论文笔记中的原论文标题继续作为独立的论文元数据。
8.  后台、前台、搜索结果、WikiLink、SEO 和上下篇导航使用同一个展示标题。

### 2.3 Requirements

  -------------------------------------------------------------------------------------------------------------------------------
  ID                Requirement            Expected Behavior                                                    Priority
  ----------------- ---------------------- -------------------------------------------------------------------- -----------------
  R1                统一标题优先级         H1 \> `.tydora` 元数据 `title` \> slug basename \>「未命名文章」     P0

  R2                正确提取 H1            识别正文中第一个有效的顶级 Markdown H1，排除                         P0
                                           Frontmatter、代码块及引用块中的示例标题                              

  R3                标题文本规范化         正确处理 Markdown 行内格式、Tydora 模板、Ruby、链接和空白字符        P0

  R4                元数据与展示标题分离   保留现有 `.tydora` `title` 的持久化语义，不把派生展示标题写回元数据  P0

  R5                后台标题一致           文件列表、搜索结果、编辑器页面标题及新建页预览使用解析后的展示标题   P0

  R6                正文标题去重           仅隐藏被选作文章标题的第一个 H1，不删除原始 Markdown，也不误删后续   P0
                                           H1                                                                   

  R7                前台标题一致           首页、归档、搜索索引、文章页、上下篇导航及 SEO 使用展示标题          P0

  R8                论文笔记标题分离       笔记标题使用文章展示标题；`PaperMeta.title` 继续代表原论文标题       P0

  R9                搜索兼容               可以通过展示标题、旧元数据标题或 slug 找到文章；结果优先展示展示标题 P1

  R10               WikiLink 冲突处理      slug 始终是稳定标识；重复展示标题不得静默覆盖并指向错误文章          P1

  R11               新建体验说明           明确说明正文 H1 优先作为博客标题，输入标题是备用标题，slug 决定路径  P1

  R12               历史文档审计           提供只读检查能力，列出标题来源、冲突及重复标题，不自动改写历史文件   P1
  -------------------------------------------------------------------------------------------------------------------------------

### 2.4 Scope

**In Scope**

-   在共享代码层建立统一的标题解析函数。
-   让 H1 解析与项目实际使用的 Markdown 解析规则保持一致。
-   统一后台文档列表、详情数据、搜索索引和编辑器的展示标题。
-   保留现有元数据 `title`、自动保存、Revision、docId 和乐观锁语义。
-   统一 SSG 发布文章的数据流及所有前台标题展示位置。
-   修复普通博客正文 H1 重复显示的问题。
-   修复论文笔记标题与原论文标题混用的问题。
-   为新建文章页增加规则说明和标题预览。
-   增加只读历史文档标题审计。
-   增加单元测试、SSG 测试、API 测试和回归测试。

**Out of Scope**

-   不升级 `.tydora` v1 文档格式。
-   不新增独立的 YAML `title` 字段作为本次权威标题来源。
-   不批量重命名历史文档、文件夹或 slug。
-   不批量改写历史文章正文。
-   不自动向空白文档插入 H1。
-   不删除正文中除被选作文章标题的第一个 H1 以外的其他标题。
-   不修改文章 URL、canonical URL 的 slug 规则。
-   不重新设计整套博客视觉风格。
-   不涉及生产环境部署或服务器数据迁移。

### 2.5 Acceptance Criteria

-   [x] 全站采用同一标题优先级：第一个有效 H1 \> `.tydora` 元数据标题 \>
    slug basename \>「未命名文章」。
-   [x] H1 提取能够排除
    Frontmatter、围栏代码块、引用块中的示例标题，并支持常见 Markdown H1
    写法。
-   [x] 修改正文 H1 后，展示标题能够随文档保存和重新发布而更新。
-   [x] 修改或删除 H1 不会自动修改 `.tydora` 元数据 `title`。
-   [x] 修改 H1 不会自动修改 slug、文件路径或文章 URL。
-   [x] 后台列表、搜索、编辑器标题和新建页预览不存在标题来源冲突。
-   [x] 普通博客前台各页面及 SEO 使用相同的展示标题。
-   [x] 被选作文章标题的 H1 不在正文中重复出现，后续 H1 不受影响。
-   [x] 论文笔记页面使用笔记展示标题，原论文标题仍作为论文元数据保留。
-   [x] 搜索旧元数据标题和 slug 仍能找到文章。
-   [x] 重复展示标题不会导致 WikiLink 静默指向错误文章。
-   [x] 历史文档审计为只读操作，不修改任何 `.tydora` 文件。
-   [x] `npm run build:server`、`npm run typecheck`、`npm run build` 和
    `npm test` 全部通过。
-   [x] Demo 与 Prod 的 URL 前缀、静态资源路径和发布行为均通过回归验证。

### 2.6 Overall Technical Approach

新增共享标题解析能力，输入 `slug`、文档元数据标题和 Markdown
正文，输出展示标题及标题来源。H1 提取优先复用项目现有 MarkdownIt
解析能力，而不是再引入一套容易与实际渲染行为不一致的正则解析器。

标题解析结果至少包含：

-   `displayTitle`：最终展示标题。
-   `source`：`h1`、`metadata`、`slug` 或 `fallback`。
-   `headingLine`：标题来自 H1 时的源文件行号；无法可靠确定时允许为空。

API 中保留原有 `title` 字段的元数据语义，新增 `displayTitle`
字段供列表和界面展示。前端自动保存仍只提交元数据标题，不得将派生展示标题写回文档。

SSG
构建时统一解析展示标题，并将其传给普通文章模板、论文笔记模板、搜索索引、摘要和
WikiLink 映射。若标题来源为 H1，则只在渲染阶段隐藏该 H1，不修改源
Markdown。

------------------------------------------------------------------------

## 3. Phase 路线图

```{=html}
<!-- AGENT-FILL:START | PHASE-ROADMAP -->
```
  ----------------------------------------------------------------------------------------------------------------------------
  Phase          名称                           核心目标                                         依赖           状态
  -------------- ------------------------------ ------------------------------------------------ -------------- --------------
  P01            共享标题解析契约               实现统一标题解析函数及完整边界测试               无             Completed

  P02            后台 API、编辑器与搜索         后台展示标题统一，同时保护元数据和自动保存语义   P01            Completed

  P03            前台博客与论文笔记             SSG、正文去重、SEO、搜索索引及 WikiLink 统一     P01、P02       Completed

  P04            新建体验、历史审计与全量回归   补充用户提示、只读审计及端到端验收               P02、P03       Completed
  ----------------------------------------------------------------------------------------------------------------------------

**状态说明：**

-   Not Started：尚未开始。
-   In Progress：正在执行。
-   Completed：已完成并通过阶段验收。
-   Partially Completed：部分完成。
-   Blocked：受到阻塞。
-   Skipped：不再需要实施。

Phase
可以根据实际情况增加、拆分、合并或调整。调整时同步更新路线图，并在对应
Phase 中记录原因。

```{=html}
<!-- AGENT-FILL:END | PHASE-ROADMAP -->
```

------------------------------------------------------------------------

## 4. Phase 详细记录

> 以下结构为重复模板。每个 Phase 都必须拥有独立的完整记录。
>
> 不同 Phase
> 可以有不同的内容长度和技术深度，但必须保留计划、执行报告和测试结果之间的明确区分。

```{=html}
<!-- AGENT-FILL:START | PHASE-DETAILS -->
```
### 4.1 Phase P01：共享标题解析契约

> **Status:** Completed
>
> **Dependencies:** None

#### 4.1.1 Objectives and Scope

本阶段建立整个项目唯一的文章展示标题解析规则，为后台、搜索和 SSG
提供共享能力。

本阶段包含：

-   调查并确认现有 `.tydora` 元数据、Markdown 正文和标题渲染机制。
-   实现统一的 H1 提取和展示标题解析函数。
-   明确标题来源及回退规则。
-   处理 Markdown 格式、空标题、Frontmatter 和代码块等边界情况。
-   为解析函数建立独立测试。

本阶段不修改后台 UI、文章模板或历史文档。

#### 4.1.2 Investigation

**现有文档格式**

`shared/tydora-format.ts` 定义了 `.tydora` v1 文档结构，主要字段包括：

-   `title`：文档元数据标题。
-   `body`：Markdown 正文。
-   `created`、`updated`：创建和更新时间。
-   `revision`、`docId`：版本与文档生命周期信息。

本次应保留该数据结构，不把展示标题直接写入或替换 `title`。

**现有 Markdown 处理能力**

-   `shared/render-html.ts` 已使用 MarkdownIt 解析
    Markdown，并负责静态博客正文渲染。
-   `shared/tydora-format.ts` 已提供
    `splitFrontmatter()`、`normalizeHeadingText()`、`extractTocFromMarkdown()`
    等能力。
-   `normalizeHeadingText()` 已能处理部分 Markdown 行内格式和 Tydora
    模板文本。
-   当前 `extractTocFromMarkdown()`
    主要通过逐行规则提取标题，不应直接将其视为完整的 CommonMark H1
    解析器。
-   `shared/index.ts`
    是共享模块导出入口，`scripts/build-server-shared.mjs`
    会将共享代码构建到 `server/dist/shared.mjs`。

**现有标题重复处理**

`renderTydoraMarkdown()` 当前仅在正文第一个顶级块恰好是 H1，且 H1
文本与传入 `title` 相同时，才会删除对应渲染 token。因此，H1
前存在介绍段落时，标题仍可能重复。

#### 4.1.3 Technical Design

**一、统一解析接口**

建议新增 `shared/article-title.ts`，并从 `shared/index.ts` 导出。

建议接口：

``` ts
export type ArticleTitleSource =
  | "h1"
  | "metadata"
  | "slug"
  | "fallback";

export interface ArticleTitleResolution {
  displayTitle: string;
  source: ArticleTitleSource;
  headingLine: number | null;
}

export function resolveArticleTitle(input: {
  slug: string;
  metadataTitle?: string | null;
  body?: string | null;
}): ArticleTitleResolution;
```

具体命名允许 Agent 根据项目代码风格调整，但必须保持输入、输出语义清晰。

**二、标题优先级**

``` text
正文第一个有效顶级 Markdown H1
             │
       是否存在非空文本？
        ┌────┴────┐
       是         否
       │          │
   使用 H1     使用元数据 title
                  │
            是否存在非空文本？
             ┌────┴────┐
            是         否
            │          │
        使用元数据   使用 slug basename
                          │
                    是否存在文本？
                     ┌────┴────┐
                    是         否
                    │          │
                使用 basename  未命名文章
```

**三、H1 提取规则**

1.  先通过现有 `splitFrontmatter()` 排除文档开头的 Frontmatter。
2.  使用项目已经依赖的 MarkdownIt
    解析正文，避免通过简单正则误识别代码块中的 `#`。
3.  只接受 Markdown 解析器识别出的顶级 H1 块。
4.  支持 ATX 写法（`# 标题`）和 Setext H1 写法（标题下方使用 `===`）。
5.  忽略围栏代码块中的伪标题。
6.  忽略引用块、列表等嵌套内容中的示例标题，避免引用的论文标题或代码说明意外成为博客标题。
7.  忽略空标题或规范化后为空的标题，继续寻找后续有效顶级 H1。
8.  多个有效 H1 同时存在时，只取第一个；其他 H1 保留为正文内容。
9.  使用现有 `normalizeHeadingText()`
    规范化文本，正确处理加粗、斜体、行内代码、链接、WikiLink、Tydora
    模板及 Ruby。
10. 不把 HTML 原始标签 `<h1>` 自动视为 Markdown H1；本次遵循 MarkdownIt
    的 Markdown 标题语义。

**四、回退规则**

-   `metadataTitle` 使用 `.tydora` 信封中的 `title`，执行 `trim()`
    后判断是否为空。
-   slug 回退只使用最后一个路径组件，不包含父目录路径。
-   slug basename 为空时，使用「未命名文章」。
-   不把论文 Frontmatter 中的 `paper.title` 当成普通文档元数据标题。
-   不在本次自动读取或提升任意 YAML `title`
    字段的优先级，避免引入第二套元数据权威来源。若审计发现历史文档大量依赖该字段，应先报告，不得静默改变规则。

**五、正文去重**

当 `source === "h1"` 时：

-   在 Markdown 渲染阶段隐藏被选中的第一个顶级 H1。
-   不要求该 H1 必须位于正文第一个非空块。
-   只隐藏被选中的那一个 H1，不能删除后续 H1。
-   不修改 `.tydora` 原始 Markdown，不改变自动保存内容。
-   若 `source !== "h1"`，不因标题文本偶然相同而删除正文标题。

摘要生成也应识别并排除被选中的 H1，但保留 H1
前面的介绍段落及其他正文内容。

#### 4.1.4 Implementation Plan

##### Step 1：实现共享 H1 提取器

**Objective**

实现与博客 Markdown 渲染语义一致的第一个有效顶级 H1 提取能力。

**Implementation**

-   新增共享模块，优先复用 MarkdownIt。
-   使用 `splitFrontmatter()` 处理正文。
-   从 MarkdownIt token 中识别第一个顶级 `heading_open` 且
    `tag === "h1"` 的标题。
-   从对应 inline token 中提取并规范化文本。
-   记录源文件行号；若解析器无法提供可靠行号，则返回 `null`。
-   不要通过扫描所有以 `#`
    开头的字符串来实现，以免识别代码块、引用块中的伪标题。

**Expected Result**

可以稳定识别正文第一个有效顶级 Markdown H1，并正确处理常见标题语法。

**Completion Criteria**

-   ATX、Setext H1 测试通过。
-   Frontmatter、围栏代码、引用块和列表中的伪 H1 不会被误识别。
-   中文、英文、链接、行内格式和 Tydora 模板标题均能正确规范化。

##### Step 2：实现统一展示标题解析器

**Objective**

将 H1、元数据标题、slug 和兜底文本整合为一个共享解析函数。

**Implementation**

-   实现 `resolveArticleTitle()` 或语义等价函数。
-   明确返回 `displayTitle` 和 `source`。
-   按固定优先级选择标题。
-   不修改输入对象，不修改原始 Markdown。
-   对空字符串、纯空白字符串和缺失字段进行一致处理。

**Expected Result**

任意文档都能得到稳定、非空的展示标题，并可追溯标题来源。

**Completion Criteria**

-   四级优先级测试通过。
-   H1 为空、元数据为空、slug 为空等边界测试通过。
-   解析结果不修改原始文档数据。

##### Step 3：接入共享构建与建立单元测试

**Objective**

确保浏览器和服务端均可使用同一个标题解析实现。

**Implementation**

-   在 `shared/index.ts` 导出新模块。
-   确认 `scripts/build-server-shared.mjs` 可以正确构建新导出。
-   为标题来源、Markdown 解析边界、Unicode、模板语法和异常输入增加测试。
-   如需扩展渲染器选项，明确区分 `displayTitle` 与
    `source`，不要只依赖字符串相等推断标题来源。

**Expected Result**

前后端可以复用同一套解析逻辑，不存在两个实现逐渐分叉的问题。

**Completion Criteria**

-   `npm run build:server` 成功。
-   标题解析单元测试全部通过。
-   现有共享格式与论文格式测试不回归。

#### 4.1.5 Execution Report

> **Execution Status:** Completed
>
> 2026-12-11 已完成共享解析契约、独立测试及要求内的构建与回归验证。

##### Step 1：实现共享 H1 提取器

**Actual Changes**

新增 `extractFirstArticleH1()`。先通过 `splitFrontmatter()` 排除文档开头
Frontmatter，再使用与博客渲染器相同的基础 MarkdownIt 选项解析正文。仅接受
`heading_open`、`tag === "h1"` 且 `level === 0` 的顶级 token，通过对应 inline
token 和 `normalizeHeadingText()` 取得非空标题；空标题会继续查找。使用 token
`map` 与 `bodyStartLine` 返回包含 Frontmatter 的 1-based 原始行号。

**Modified Files**

-   `shared/article-title.ts`

**Result**

Verified。ATX、Setext、CRLF 行号、Frontmatter、围栏与缩进代码、引用块、列表、
原始 HTML H1、多个及空 H1、Markdown 行内格式、WikiLink、Unicode、Tydora 模板和
Ruby 均有独立断言并通过。

##### Step 2：实现统一展示标题解析器

**Actual Changes**

新增 `resolveArticleTitle()`，固定按 H1 → trim 后的元数据 `title` → trim 后的
slug 最后路径组件 →「未命名文章」解析，返回 `displayTitle`、`source` 和
`headingLine`。不读取或提升 YAML `title` / `paper.title`，不修改输入对象或原始
Markdown；非 H1 来源的 `headingLine` 始终为 `null`。

**Modified Files**

-   `shared/article-title.ts`

**Result**

Verified。四级优先级、空白字段、缺失字段、异常运行时可选值、slug basename、固定
兜底、YAML 字段隔离和输入不变性测试均通过。

##### Step 3：接入共享构建与建立单元测试

**Actual Changes**

从 `shared/index.ts` 导出新模块，新增 `tests/article-title.test.mjs` 的 15 项独立
测试。通过既有 `scripts/build-server-shared.mjs` 将其实际打包进
`server/dist/shared.mjs`，并从构建产物运行测试。

**Modified Files**

-   `shared/index.ts`
-   `tests/article-title.test.mjs`
-   `docs/blog-title-plan.md`

**Result**

Verified。`npm run build:server`、新增测试、共享格式与论文格式定向回归、
`npm run typecheck` 和全量 `npm test` 均通过。

**Additional Findings and Deviations**

首轮定向测试共 26 项，其中两项因测试夹具手工计算行号错误失败；实际标题提取与
嵌套排除结果正确。修正两处预期行号后重跑 26/26 通过，保留此记录以区分测试修正
与实现变更。本阶段未修改 `shared/render-html.ts`、后台 UI、SSG、文章模板或历史
文档；正文 H1 去重与摘要接入仍按计划由 P03 实施。

**Unresolved Issues**

None。

#### 4.1.6 Testing and Verification

  Test                    Result    Notes
  ----------------------- --------- ---------------------------------------------
  ATX H1 提取             Passed    支持引言后的 H1、行内格式与原始行号
  Setext H1 提取          Passed    `标题` + `===`，包含 CRLF 行号
  Frontmatter 排除        Passed    注释、YAML title、paper.title 均不误识别
  围栏代码排除            Passed    反引号、波浪号围栏及缩进代码均排除
  引用块与列表排除        Passed    ATX 与 Setext 嵌套示例均排除
  多个 H1                 Passed    只选择第一个有效顶级 H1
  空 H1                   Passed    忽略空标题并继续寻找
  Markdown 行内格式       Passed    链接、图片、WikiLink、加粗、斜体、代码
  Tydora 模板与 Ruby      Passed    嵌套模板解包，Ruby 保留本体
  Unicode 与异常输入      Passed    中文、日文、Café、Emoji、缺失及非字符串可选值
  回退规则                Passed    metadata、slug basename、未命名文章及输入不变性
  定向自动化测试          Passed    26/26：新增 15 项 + Frontmatter / 论文格式 11 项
  共享模块构建            Passed    `npm run build:server`
  TypeScript 严格检查     Passed    `npm run typecheck`
  全量自动化测试          Passed    `npm test`，131/131
  浏览器探针              Not Run   P01 无 UI 或浏览器行为变更，无对应探针要求

#### 4.1.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 已交付共享 H1 提取器、四级展示标题解析器、共享导出、15 项独立
    测试及完整边界验证；本阶段全部验收条件通过。
-   **Remaining:** P01 无遗留实现或失败测试。后台与搜索接入属于 P02；正文去重、
    摘要、SSG 与页面模板接入属于 P03。
-   **Handoff:** P02、P03 必须直接使用 `resolveArticleTitle()`；需要单独取得 H1
    文本或原文行号时使用 `extractFirstArticleH1()`，不得分别实现自己的 H1
    提取逻辑。P03 只能依据 `source === "h1"` 和对应首个顶级 H1 做渲染期去重，
    不得改写原始 Markdown。

------------------------------------------------------------------------

### 4.2 Phase P02：后台 API、编辑器与搜索标题统一

> **Status:** Completed
>
> **Dependencies:** P01

#### 4.2.1 Objectives and Scope

让后台所有用户可见的文章名称采用统一展示标题，同时严格保留 `.tydora`
元数据标题的原有持久化语义。

本阶段包含：

-   后台文档列表和搜索结果展示标题统一。
-   单篇文档 API 增加展示标题字段。
-   编辑器区分元数据标题与展示标题。
-   自动保存和跨标签同步不发生标题字段混写。
-   搜索索引同时支持展示标题、元数据标题和 slug。

不在本阶段修改公网博客 HTML 模板。

#### 4.2.2 Investigation

**后端列表**

`server/vault.mjs` 中的 `listNotes()` 当前以 `d.title || slug` 作为列表
`title`。

**Notes API**

`server/routes/notes.mjs` 当前：

-   `GET /api/notes` 返回 Vault 列表。
-   `GET /api/notes/:slug` 返回文档元数据 `title` 和 Markdown `md`。
-   创建和更新接口使用 `title` 保存 `.tydora` 元数据。
-   相关接口使用强 ETag、Revision 和 docId 保护并发更新。

**前端状态**

-   `web/api/notesApi.ts` 定义 API 类型。
-   `web/state/useNoteStore.ts` 维护 `title`、`md` 和自动保存状态。
-   `web/state/useAutoSave.ts` 将当前 `title` 和 `md` 交给保存控制器。
-   `web/dashboard.tsx` 将 `store.title` 传递给多个页面和组件。
-   `web/features/composer/NewArticleView.tsx` 使用输入标题生成默认
    slug，并将标题和初始 Markdown 一起提交。

因此，不能简单地把前端 `store.title` 全部替换成
H1。否则用户编辑正文时，派生展示标题可能被错误写入 `.tydora`
元数据，造成数据语义变化。

**搜索索引**

`server/search-index.mjs` 当前将 `doc.title`、slug
和正文分别建立检索字段。应扩展展示标题检索能力，同时保留旧元数据标题的可检索性。

#### 4.2.3 Technical Design

**一、API 字段兼容策略**

本次采用新增字段的兼容方式：

-   现有 `title` 字段继续表示 `.tydora` 持久化元数据标题。
-   新增 `displayTitle` 字段表示解析后的展示标题。
-   列表和搜索 UI 使用 `displayTitle`。
-   编辑器元数据输入和保存仍使用 `title`。
-   单篇详情接口也可返回 `displayTitle`，供顶部标题和预览使用。
-   不得将 `displayTitle` 作为自动保存的 `title` 发送。

这样可以避免同一个字段在列表接口、详情接口和保存接口之间发生语义漂移。

**二、前端状态**

-   `store.title` 继续表示持久化元数据标题。
-   `store.md` 继续表示原始 Markdown。
-   `displayTitle` 由共享解析函数根据 `activeSlug`、`store.title` 和
    `store.md` 派生。
-   派生标题不单独进入自动保存队列。
-   修改 H1
    后，界面展示标题应立即更新；保存成功后，后端列表和搜索索引同步更新。
-   离线、冲突或只读状态下，标题展示仍由当前本地内容计算，但不能绕过既有保存权限和
    Revision 校验。

**三、搜索字段**

建议索引同时保留：

-   `displayTitle`：用于搜索结果主标题。
-   `metadataTitle`：兼容旧标题检索。
-   `slug`：稳定文件标识和路径检索。
-   `body`：现有正文全文检索。

若现有索引结构不适合新增字段，可采用等价方式，但不能丢失旧元数据标题的搜索能力。

#### 4.2.4 Implementation Plan

##### Step 1：扩展 Vault 列表和 Notes API

**Objective**

向前端提供明确的展示标题字段，同时保持原有元数据字段兼容。

**Implementation**

-   在 `server/vault.mjs` 的 `listNotes()` 中读取文档正文，并通过 P01
    解析 `displayTitle`。
-   列表返回值保留 `title`，新增 `displayTitle`。
-   在 `server/routes/notes.mjs` 的单篇详情响应中新增 `displayTitle`。
-   创建和更新接口继续以 `title` 保存元数据，不改变请求体语义。
-   对读取失败、空文档和缺失元数据使用统一回退规则。
-   评估列表读取正文带来的额外开销；如有必要，复用已有索引或在一次读取中完成解析，不要引入重复磁盘读取。

**Expected Result**

后台可以同时获得元数据标题和展示标题，旧 API 字段含义不变。

**Completion Criteria**

-   列表和详情 API 返回正确的 `displayTitle`。
-   `title` 仍等于文档信封中的元数据标题。
-   Revision、docId、ETag、权限和只读保护行为不变。

##### Step 2：调整前端类型与标题展示

**Objective**

让后台列表、搜索结果和编辑器标题统一显示展示标题。

**Implementation**

-   更新 `web/api/notesApi.ts` 的类型定义。
-   检查 `Sidebar`、`dashboard.tsx`、搜索面板、标签索引及其他使用
    `NoteSummary.title` 的位置。
-   用户可见的文档名称优先使用 `displayTitle`，必要时回退到旧
    `title`，最后回退 slug basename。
-   编辑器元数据标题编辑入口应有明确标签或提示，避免用户误以为它必然是最终博客标题。
-   `store.title` 不改为派生标题；不要破坏
    `titleRef`、自动保存、跨标签广播和重命名流程。
-   检查复制、移动、重命名、发布、取消发布、置顶等操作的提示文案，确保展示名称和文件路径不混淆。

**Expected Result**

后台列表与编辑器显示的文章标题一致，元数据编辑和文件路径操作仍保持原有语义。

**Completion Criteria**

-   H1 与文件名不同时，后台列表显示 H1。
-   删除 H1 后，展示标题自动回退到元数据标题。
-   修改展示标题不会触发额外的元数据写入。
-   文件重命名仍只改变 slug 和文件路径，不意外覆盖正文 H1。

##### Step 3：更新搜索索引

**Objective**

保证用户使用新标题、旧标题或 slug 都能搜索到同一篇文章。

**Implementation**

-   在 `server/search-index.mjs` 中通过 P01 解析展示标题。
-   保留元数据标题与 slug 的检索字段。
-   搜索结果主标题使用 `displayTitle`。
-   修改文档正文 H1 后，确保现有增量索引更新机制能够刷新展示标题。
-   检查重建索引、增量 upsert、重命名和外部 generation 同步路径。
-   不改变现有正文检索、标签查询和有界缓存策略。

**Expected Result**

标题修改后搜索结果及时更新，旧标题仍可用于检索。

**Completion Criteria**

-   按 H1 搜索可以找到文章。
-   按旧元数据标题搜索仍可以找到文章。
-   按 slug 搜索仍可找到文章。
-   修改 H1、重命名文档和重建索引后结果一致。

#### 4.2.5 Execution Report

> **Execution Status:** Completed
>
> 2026-12-11 开始实施；已确认 P01 共享解析器可用，并完成 Vault、Notes API、
> 前端保存/同步状态与搜索增量索引的现有路径调查。
>
> 2026-12-11 完成三个实施步骤、真实 HTTP/Vault 测试、前端组件测试、生产构建及
> 双标签 CDP 浏览器验收；本 Phase 验收条件全部通过。

##### Step 1：扩展 Vault 列表和 Notes API

**Actual Changes**

`listNotes()` 复用原有每篇一次 `readDoc()` 返回的正文与元数据调用
`resolveArticleTitle()`，保留 `title` 的元数据语义并新增 `displayTitle`；没有增加第二
次磁盘读取，也没有改变现有列表遍历方式。展示解析使用原始信封标题，不把 API 兼容回退
`title=slug` 当作元数据，因此嵌套旧文档也能正确回退 basename。读取失败时正文按空值
参与统一回退，空文档、缺失元数据与 slug basename 均由 P01 解析器处理。单篇 GET 响应同样新增
`displayTitle`，POST/PUT 请求体、保存字段、Revision、docId、ETag、权限和只读分支
未改。

**Modified Files**

-   `server/vault.mjs`
-   `server/routes/notes.mjs`
-   `tests/article-title-backend.test.mjs`

**Result**

Verified。真实 API 验证列表/详情的两个标题字段、原始 Markdown 与元数据持久化、强
ETag、旧 Revision 409、重命名和只读写入 403；相关定向回归全部通过。

##### Step 2：调整前端类型与标题展示

**Actual Changes**

API 类型新增可选 `displayTitle`（搜索项另含 `metadataTitle`）以兼容旧后端；新增
`getNoteDisplayTitle()` 统一执行 displayTitle → 旧 title → slug basename →「未命名文章」
回退。`useNoteStore` 新增由 activeSlug、元数据 title 和本地 md 派生的 `displayTitle`，
在本地编辑、保存完成及跨标签 doc-edit/doc-saved 时同步更新列表展示，但保存队列和广播
载荷仍只使用元数据 `title` 与原始 `md`。

侧栏树/过滤/排序、标签文章列表、全局搜索、发布/置顶/保护/删除等提示、卡片导出标题
均使用展示标题。顶部将 H1 派生展示标题与「备用标题（元数据）」输入明确分离，只读状态
仍禁止编辑。文件树重命名入口改为只编辑 slug basename，提交时不再把输入值作为元数据
标题；移动操作继续传递原元数据标题，正文 H1 不受影响。

**Modified Files**

-   `web/api/notesApi.ts`
-   `web/state/useNoteStore.ts`
-   `web/dashboard.tsx`
-   `web/features/toolbar/HeaderBar.tsx`
-   `web/features/sidebar/Sidebar.tsx`
-   `web/features/inspector/GlobalSearchPanel.tsx`
-   `web/features/inspector/RightDrawer.tsx`
-   `tests/article-title-ui.test.mjs`
-   `probes/probe-p02-article-titles.mjs`

**Result**

Verified。组件 SSR 断言和真实双标签浏览器验证通过：H1 与文件名不同则列表显示 H1，
删除 H1 立即回退备用标题，4 次自动保存 PUT 均不含 `displayTitle`，跨标签字段不混用，
F2 重命名只改路径，原始 Markdown 逐字保持，只读标题正常且写入仍被拒绝。

##### Step 3：更新搜索索引

**Actual Changes**

索引条目通过 P01 解析 `displayTitle`，分别折叠索引展示标题和原始
`metadataTitle`，保留 slug、正文、Ruby、标签、有界正文缓存及既有评分方式。搜索结果
同时返回 `displayTitle`、`metadataTitle`，并令兼容字段 `title` 等于展示标题；正常索引
与损坏回退全量扫描的返回结构一致。增量 upsert、单篇/目录重命名、invalidate 重建和
外部 generation 同步均复用同一条目构造函数。

**Modified Files**

-   `server/search-index.mjs`
-   `tests/article-title-backend.test.mjs`

**Result**

Verified。H1、旧元数据标题和 slug 均可独立检索；H1 增量更新后旧 H1 不再命中而旧元
数据仍可命中，重命名、全量重建、损坏回退和跨进程外部更新后的字段及结果一致。既有
搜索一致性回归亦通过。

**Additional Findings and Deviation**

列表原实现本来就逐篇读取完整 `.tydora`，因此在同一次读取结果上解析标题即可，未引入
新的 N+1 读取。搜索 API 的兼容字段 `title` 继续承担结果主标题，但现在明确等于
`displayTitle`；列表和详情 API 的 `title` 则始终保持元数据语义，前端不会交叉使用。

前端组件测试和首次浏览器探针曾因嵌套文件夹默认折叠、夹具文章未出现在侧栏而失败；
顶部标题断言已正常。将夹具调整为根目录文章后分别重跑通过，未通过修改实现规避测试。
浏览器探针最终多次完整通过，后续运行额外覆盖 F2 路径重命名；嵌套旧文档 basename
回退修正后，全量测试与浏览器探针再次通过。

本 Phase 未修改公网 SSG、HTML 模板、原始 Markdown、历史用户文档、orchestrator 脚本
或其测试，未执行 commit、push、部署或生产 Vault 操作。

**Unresolved Issues**

None。P03/P04 的计划内工作不视为本 Phase 遗留问题。

#### 4.2.6 Testing and Verification

  ------------------------------------------------------------------------------------
  Test                    Result    Notes
  ----------------------- --------- --------------------------------------------------
  列表 API 标题字段       Passed    `title` 元数据语义不变，嵌套缺失标题回退 basename

  详情 API 标题字段       Passed    返回元数据标题、展示标题及原始 Markdown

  自动保存                Passed    浏览器抓取 4 次 PUT：只含元数据 title/md，无
                                    displayTitle，磁盘正文逐字一致

  跨标签同步              Passed    双标签 doc-edit/doc-saved 标题及回退同步，不混用

  H1 即时修改             Passed    顶部和侧栏随本地编辑立即更新，保存后 API 同步

  只读文档                Passed    展示 H1、无元数据输入，PUT 仍返回 403

  Revision / ETag         Passed    强 ETag 正确，旧 Revision 返回 409，回归通过

  搜索新标题              Passed    正常索引、回退扫描及搜索 UI 均可按 H1 找到

  搜索旧标题              Passed    元数据独立索引，展示标题变化后仍可检索

  搜索 slug               Passed    slug 检索及重命名后新旧路径行为正确

  重建索引                Passed    upsert、重命名、重建、损坏回退和外部同步一致

  路径重命名              Passed    真实 F2 操作只改 slug，H1 与备用标题不变

  前端组件测试            Passed    新增 2 项及移动侧栏回归通过

  后端定向测试            Passed    新增 2 项及相关搜索/锁/权限回归共 9 项通过

  `npm run build:server`  Passed    共享解析器成功打包到服务端

  `npm run typecheck`     Passed    strict + noUnusedLocals 全部通过

  `npm run build`         Passed    最新生产前端与服务端共享构建成功

  `npm test`              Passed    135/135

  CDP 浏览器探针          Passed    最新代码 + 临时 Vault；完整通过并清理运行环境
  ------------------------------------------------------------------------------------

#### 4.2.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 已交付列表/详情 `displayTitle`、前端统一展示与实时派生、元数据编辑
    分离、路径专用重命名、双标题搜索索引及完整测试。自动保存、跨标签、Revision、
    docId、ETag、只读权限与原始 Markdown 均通过回归。
-   **Remaining:** 本 Phase 无未完成项或失败测试。公网 SSG、正文 H1 去重、SEO、
    WikiLink 冲突、新建页预览与历史审计分别属于 P03/P04，不在本阶段提前实施。
-   **Handoff:** P03 必须直接复用 P01 的 `resolveArticleTitle()` 和 P02 的
    `displayTitle` 语义，不得让前台 SSG 重新定义标题优先级。后台搜索结果的 `title`
    是展示标题兼容字段，`metadataTitle` 才是旧元数据；列表/详情的 `title` 仍是元数据。
    前端保存和跨标签消息不得新增或回写派生 `displayTitle`。

------------------------------------------------------------------------

### 4.3 Phase P03：前台博客与论文笔记标题统一

> **Status:** Completed
>
> **Dependencies:** P01、P02

#### 4.3.1 Objectives and Scope

统一所有已发布页面的标题、摘要、搜索索引和 SEO 元信息，并修复正文 H1
重复及论文笔记标题混用问题。

本阶段包含：

-   SSG 构建统一使用展示标题。
-   普通博客首页、归档、详情页和上下篇导航统一标题。
-   文章搜索索引使用展示标题。
-   文章正文只隐藏被选作展示标题的第一个 H1。
-   论文笔记页面标题与原论文标题分离。
-   WikiLink 标题别名冲突处理。
-   Demo 和 Prod 的部署前缀保持正确。

#### 4.3.2 Investigation

**SSG 构建器**

`server/ssg/builder.mjs` 中：

-   `loadPublishedEntries()` 遍历已发布文档。
-   当前文章标题使用 `doc.title || slug`。
-   `renderTydoraMarkdown()` 接收该标题，并生成正文
    HTML、摘要、目录、标签等。
-   `buildSearchIndex()` 使用文章对象的 `title`。
-   `writeArticleHtml()` 根据是否存在 `paperMeta`
    选择普通文章模板或论文笔记模板。

**普通博客模板**

`server/ssg/templates.mjs` 的普通文章模板使用 `post.title`
作为页面主标题，并用于页面 `<title>`
等元信息。首页、归档和上下篇卡片也依赖文章对象中的标题。

**论文笔记模板**

当前 `renderPaperArticlePage()` 使用：

``` js
const title = paper.title || post.title;
```

这会让原论文标题成为页面主标题。论文标题和笔记标题应是两个不同字段：

-   `post.title`：用户撰写的笔记文章标题，应遵循 H1 优先规则。
-   `paper.title`：被阅读和研究的原论文标题，继续作为论文元数据展示。

**WikiLink**

`loadPublishedEntries()` 构造 WikiLink 映射时会注册 slug、文章标题和
basename。标题别名发生重复时，现有 Map
写入方式可能让后一个条目覆盖前一个条目。标题规范化后应明确处理歧义。

#### 4.3.3 Technical Design

**一、SSG 文章对象**

在 `loadPublishedEntries()` 中调用共享解析函数，建议文章对象明确区分：

``` js
{
  slug,
  title: displayTitle,
  displayTitle,
  metadataTitle,
  titleSource,
  // 其他现有字段保持不变
}
```

如果为了兼容现有模板保留 `title` 作为展示标题，应同时明确
`metadataTitle` 的含义，避免后续代码误将展示标题写回文档。

**二、正文 H1 去重**

-   标题来源为 H1 时，在 `renderTydoraMarkdown()` 的 token
    阶段定位并隐藏对应 H1。
-   不依赖 H1 是否是正文第一个非空块。
-   不通过字符串全局替换 HTML 的方式删除标题。
-   只处理第一个被选中的顶级 H1，后续 H1 正常渲染。
-   摘要应排除该 H1，但保留 H1 前的引言。
-   不改变原始 Markdown、TOC 中其他标题的 ID 和锚点。

**三、普通文章页面**

以下位置统一使用 `displayTitle`：

-   首页文章卡片。
-   归档列表。
-   搜索索引及搜索结果。
-   文章详情页主标题。
-   页面 `<title>`。
-   description 的标题回退值。
-   上一篇 / 下一篇卡片。
-   其他使用文章标题的导航和元信息。

文章 URL、编辑链接、canonical URL 仍使用 slug，不随展示标题变化。

**四、论文笔记页面**

-   页面主标题和 HTML `<title>` 使用笔记 `displayTitle`。
-   原论文 `paper.title` 继续展示在论文信息区域，不能丢失。
-   `paper.title` 不再覆盖笔记标题。
-   若笔记没有 H1，则按统一回退规则使用元数据标题或 slug。
-   PDF URL、PaperRef 锚点、论文元数据、阅读进度和 PDF 阅读器 Manifest
    不受标题调整影响。

**五、WikiLink 标题冲突**

-   slug 映射始终保留，作为唯一稳定的文档标识。
-   统计展示标题和 basename 的重复情况。
-   只有唯一的展示标题别名才允许映射到文章。
-   若展示标题存在歧义，不得让 Map
    静默覆盖；应让该标题别名不解析，或使用项目已有的明确歧义反馈方式。
-   不得改变现有 `[[slug]]` 的解析结果。
-   对重复 basename 采用相同的歧义处理原则。

#### 4.3.4 Implementation Plan

##### Step 1：统一 SSG 文章数据

**Objective**

确保发布构建只使用 P01 的统一解析结果。

**Implementation**

-   修改 `server/ssg/builder.mjs` 的 `loadPublishedEntries()`。
-   对每篇文章解析 `displayTitle`、`titleSource` 和 `metadataTitle`。
-   将展示标题传入 Markdown 渲染、摘要、搜索索引和页面模板。
-   保持文章排序、置顶、更新时间、标签和阅读统计逻辑不变。
-   不改变 `postHref()` 和 slug 编码逻辑。

**Expected Result**

所有 SSG 页面模板接收一致的文章展示标题。

**Completion Criteria**

-   普通文章和论文笔记的 SSG 数据均包含正确展示标题。
-   slug 和 URL 不因 H1 改变。
-   置顶和上下篇排序不回归。

##### Step 2：修复正文 H1 去重与摘要

**Objective**

避免文章标题在页面头部和正文中重复，同时保留其他正文标题。

**Implementation**

-   修改 `shared/render-html.ts` 的重复标题处理。
-   根据标题解析结果明确传递标题来源。
-   只隐藏被选中的第一个顶级 H1。
-   支持 H1 前有段落、图片或其他正文块的情况。
-   调整摘要提取，使其跳过选中的 H1，而不是只检查正文第一行。
-   不修改源 Markdown。

**Expected Result**

文章页主标题只出现一次，正文其余标题与内容保持完整。

**Completion Criteria**

-   H1 位于正文首块时不重复。
-   H1 前有引言时不重复，且引言仍保留。
-   后续 H1 不被误删。
-   无 H1 的文档不会误删任何正文标题。

##### Step 3：统一普通博客模板和 SEO

**Objective**

让普通博客的全部标题展示位置使用同一展示标题。

**Implementation**

-   检查 `server/ssg/templates.mjs` 的首页、归档和文章详情模板。
-   检查搜索索引、上一篇/下一篇卡片和页面 `<title>`。
-   检查 description、Open Graph 或其他现有 SEO 字段。
-   对所有 HTML 文本和属性继续使用现有转义函数。
-   不修改 canonical URL 的 slug 规则。

**Expected Result**

普通博客页面、搜索和 SEO 的文章标题完全一致。

**Completion Criteria**

-   同一文章在首页、归档、详情页、上下篇卡片和搜索中显示相同标题。
-   HTML `<title>` 与页面主标题一致。
-   Demo 和 Prod 的 canonical URL 与资源路径正确。

##### Step 4：修复论文笔记标题语义

**Objective**

分离笔记文章标题和原论文标题。

**Implementation**

-   修改 `renderPaperArticlePage()`。
-   主标题与 SEO 标题使用笔记 `displayTitle`。
-   原论文 `paper.title` 保留在论文元数据区域。
-   检查论文信息卡片、PDF 阅读器 Manifest 和移动端面板是否误用
    `paper.title` 作为文章标题。
-   保留 PDF 文件 URL、PaperRef 锚点、论文阅读进度及 PDF 定位行为。

**Expected Result**

论文笔记文章标题不再被原论文标题覆盖，原论文信息仍完整。

**Completion Criteria**

-   笔记 H1 与原论文标题不同时，页面主标题显示笔记 H1。
-   原论文标题仍可在论文信息区域看到。
-   普通文章模板不受论文笔记修改影响。

##### Step 5：处理 WikiLink 标题别名冲突

**Objective**

避免文章标题重复时 WikiLink 指向错误文章。

**Implementation**

-   构建 slug、displayTitle 和 basename 的候选映射。
-   对唯一别名建立映射。
-   对重复别名标记歧义，不允许后写入覆盖先写入。
-   保留 slug 精确链接。
-   为唯一标题、重复标题和重复 basename 增加测试。

**Expected Result**

WikiLink 不会因为展示标题重名而静默跳转到错误文章。

**Completion Criteria**

-   slug 双链保持稳定。
-   唯一标题双链正常。
-   重复标题不会静默覆盖。
-   普通无冲突 WikiLink 不回归。

#### 4.3.5 Execution Report

> **Execution Status:** Completed
>
> 2026-12-11 开始实施；已完整审计 P01/P02 交接与工作区，确认 P03 尚无中断实现痕迹，
> 后续只修改本阶段范围内的发布构建、共享渲染、模板、测试及探针。
>
> 2026-12-11 续作审计发现工作区实际已有未提交的 P03 实现与新增测试，与上述初始记录不一致。
> 按要求保留并逐项审计现有改动，未重复或回退已完成工作；首轮共享构建及 24 项定向测试通过后，
> 补齐前台旧元数据标题搜索、真实浏览器验证与本执行记录，最终完成本 Phase 全部验收。

##### Step 1：统一 SSG 文章数据

**Actual Changes**

`loadPublishedEntries()` 直接复用 P01 的 `resolveArticleTitle()`，文章对象同时保留展示标题兼容字段
`title`、明确的 `displayTitle`、原始 `metadataTitle`、`titleSource` 与 `headingLine`。展示标题及来源传入
共享渲染器，首页、归档、详情、上下篇和搜索使用同一文章对象。slug、`postHref()`、URL 编码、排序、置顶、
更新时间、标签、字数及阅读统计逻辑未改。

**Modified Files**

-   `server/ssg/builder.mjs`
-   `tests/article-title-ssg.test.mjs`

**Result**

Verified。普通文章与论文笔记均按 H1 → 元数据 → slug 解析；真实 SSG 输出保持嵌套 slug、置顶优先及
上下篇顺序，源文档对象在构建前后逐字段一致。Prod 与 Demo 两种前缀的定向测试均通过。

##### Step 2：修复正文 H1 去重与摘要

**Actual Changes**

`renderTydoraMarkdown()` 新增显式 `titleSource` 与 `headingLine` 选项，仅在来源为 H1 时于 MarkdownIt
token 阶段裁剪匹配原始行号的第一个有效顶级 H1，不再依赖首块位置或标题字符串偶然相等。摘要按同一
token 的源行范围排除选中 H1，保留其前面的段落、图片及后续正文；Setext H1 同样适用。源 Markdown、
后续 H1、H2/H3 TOC ID 与锚点不变，非 H1 标题来源不会触发裁剪。

**Modified Files**

-   `shared/render-html.ts`
-   `tests/article-title-ssg.test.mjs`

**Result**

Verified。首块 H1、引言和图片后的 H1、Setext H1 均不重复；摘要保留引言并排除选中标题，后续 H1
完整保留。无 H1 文档的 H2/H3 与 TOC 不变，元数据标题与正文 H1 文本相同时也不会误删正文。

##### Step 3：统一普通博客模板和 SEO

**Actual Changes**

普通模板通过统一辅助函数读取 `displayTitle`（旧调用保留 `title` 回退），覆盖首页卡片、归档、详情主标题、
HTML `<title>`、description 回退及上下篇卡片。SSG 搜索索引以展示标题作为 `title` / `displayTitle`，并保留
`metadataTitle`；公网搜索脚本同时检索展示标题、旧元数据标题、摘要、标签和 slug，结果仍只展示展示标题。
所有文本与属性继续使用既有转义，slug、编辑链接与资源路径规则未改。

**Modified Files**

-   `server/ssg/builder.mjs`
-   `server/ssg/scripts/blog.js`
-   `server/ssg/templates.mjs`
-   `tests/article-title-ssg.test.mjs`
-   `probes/probe-p03-blog-titles.mjs`

**Result**

Verified。真实 SSG 与浏览器确认首页、归档、详情和搜索标题一致，HTML `<title>` 与 description 正确；
通过新 H1、旧元数据标题和 slug 均只命中同一文章并显示 H1。Prod 根路径和 Demo `/demo` 的文章 URL、
编辑链接、搜索链接及静态资源路径均正确。

##### Step 4：修复论文笔记标题语义

**Actual Changes**

`renderPaperArticlePage()` 的页面主标题、HTML `<title>`、description、Open Graph、结构化数据及阅读器
Manifest 的 `post.title` 统一使用笔记展示标题，不再由 `paper.title` 覆盖。原论文标题作为独立「原论文」
行保留在论文元数据区域，Manifest 的 `paper.title` 语义不变。PDF URL、PaperRef 锚点、阅读进度字段、
移动端笔记/PDF 面板与普通文章模板未改。

**Modified Files**

-   `server/ssg/templates.mjs`
-   `tests/article-title-ssg.test.mjs`
-   `tests/paper-ssg.test.mjs`
-   `probes/probe-p03-blog-titles.mjs`

**Result**

Verified。笔记 H1 与原论文标题不同时分别显示在文章头部和论文信息区；OG、canonical、JSON-LD 及
Manifest 字段正确，原论文标题的脚本注入转义回归通过。移动端论文笔记标题与元数据区域可见，既有
PaperRef、PDF URL 和 Prod/Demo 阅读器资源测试全部通过。

##### Step 5：处理 WikiLink 标题别名冲突

**Actual Changes**

SSG 先为每篇文章建立稳定 slug 映射，再统计展示标题与 basename 的所属文章。只有全局唯一的别名才注册；
重复别名标记为歧义并保持不解析，不允许后写入覆盖先写入。别名与 slug 同名时 slug 精确链接始终优先，
同一文章的标题与 basename 相同不会被误判为冲突。

**Modified Files**

-   `server/ssg/builder.mjs`
-   `tests/article-title-ssg.test.mjs`

**Result**

Verified。精确 slug、唯一标题及无冲突链接正常；重复标题和重复 basename 渲染为未解析 WikiLink，不静默
跳转。标题与另一文章 slug 冲突时仍保留精确 slug 目标，嵌套完整 slug 的解析结果不变。

**Additional Findings and Deviations**

续作时确认了已有中断实现，实际审计与验证范围因此包括已有代码和测试，而非覆盖重写。审计另发现公网
搜索脚本原本不读取 `metadataTitle`；若只将索引标题替换为 H1，会破坏全局 R9 的旧标题搜索兼容，故在本
Phase 搜索范围内补充该字段及过滤条件，并由真实浏览器分别验证三种查询。

本 Phase 未修改原始 Markdown、历史用户文档、生产 Vault、orchestrator 脚本或其测试，未提前实施 P04，
未执行 commit、push 或部署。临时 Vault、静态目录与浏览器配置均由探针自动清理。

**Unresolved Issues**

None。P04 的新建页提示、历史审计和最终全站回归属于后续计划，不视为本 Phase 遗留问题。

#### 4.3.6 Testing and Verification

  Test                       Result    Notes
  -------------------------- --------- -----------------------------------------------
  SSG 普通文章标题           Passed    H1 优先，元数据与 slug 回退正确
  首页与归档标题             Passed    SSG 与真实浏览器均与详情页一致
  上下篇标题                 Passed    使用展示标题，置顶与排序未回归
  搜索索引标题               Passed    展示标题用于结果，保留 metadataTitle
  搜索新旧标题与 slug        Passed    三种查询均命中并只显示展示标题
  HTML title / description   Passed    SEO 使用展示标题，摘要排除选中 H1
  H1 前有引言                Passed    隐藏 H1，引言、图片和正文保留
  后续 H1                    Passed    不误删，H2/H3 TOC 与锚点不变
  无 H1 文档                 Passed    不删除正文标题，元数据同名 H1 亦保留
  论文笔记标题               Passed    页面、OG、JSON-LD、Manifest 使用笔记标题
  原论文标题                 Passed    保留在论文元数据区域及 paper.title
  WikiLink 唯一标题          Passed    正常解析，精确 slug 优先且稳定
  WikiLink 重复标题          Passed    未解析，不发生静默覆盖
  WikiLink 重复 basename     Passed    未解析，完整嵌套 slug 不受影响
  Demo URL                   Passed    `/demo` 文章、搜索、canonical 与资源前缀正确
  Prod URL                   Passed    根路径文章、搜索、canonical 与资源路径正确
  移动端论文笔记             Passed    390px 视口下标题与原论文元数据可见
  定向自动化测试             Passed    首轮 24/24；补充后 SSG/论文 9/9
  `npm run build:server`     Passed    共享渲染与标题解析构建成功
  `npm run typecheck`        Passed    strict + noUnusedLocals 全部通过
  `npm run build`            Passed    最新生产前端与服务端共享构建成功
  `npm test`                 Passed    145/145
  CDP 浏览器探针             Passed    Prod/Demo 均通过；最终构建后复验通过并清理环境

#### 4.3.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 已完成 SSG 展示标题数据流、正文 H1 与摘要去重、普通博客及 SEO 统一、
    公网新旧标题搜索、论文笔记标题分离、WikiLink 歧义保护和 Prod/Demo 浏览器验收。
    类型检查、生产构建、145 项全量自动化及最终 CDP 复验全部通过。
-   **Remaining:** 本 Phase 无未完成项或失败测试。P04 新建体验、历史只读审计及最终全站回归未提前实施。
-   **Handoff:** P04 应继续复用 `displayTitle` / `metadataTitle` 语义和共享标题解析器；公网搜索索引中的
    `title` 是展示标题，`metadataTitle` 仅用于兼容检索。正文去重依赖 `titleSource === "h1"` 与
    `headingLine`，不得改写原始 Markdown；WikiLink 重名保持未解析，slug 精确链接不可被别名覆盖。

------------------------------------------------------------------------

### 4.4 Phase P04：新建体验、历史审计与全量回归

> **Status:** Completed
>
> **Dependencies:** P02、P03

#### 4.4.1 Objectives and Scope

本阶段完善用户对标题规则的理解，并检查历史文章是否存在潜在标题冲突，最后完成全项目构建、自动化测试和
UI 回归。

本阶段包含：

-   新建文章页标题规则说明。
-   根据输入标题和模板正文实时展示预计博客标题。
-   明确元数据备用标题与 slug 的不同作用。
-   增加只读历史文档标题审计。
-   完成后台、普通博客、论文笔记和 Demo/Prod 回归。

本阶段不自动修复历史文章，也不执行生产部署。

#### 4.4.2 Investigation

`web/features/composer/NewArticleView.tsx` 当前提供标题输入、slug
联动、模板选择和文档类型选择。标题输入既参与默认 slug
生成，也作为创建文档时的元数据标题。

需要在保留现有操作习惯的前提下，解释标题输入框与正文 H1 的优先关系。

项目已有测试命令：

-   `npm run build:server`
-   `npm run typecheck`
-   `npm run build`
-   `npm test`

历史文档审计应复用正式标题解析器，不能另写一套不同规则的扫描逻辑。

#### 4.4.3 Technical Design

**一、新建文章页提示**

建议在标题输入框附近增加简短说明：

> 正文第一个一级标题（H1）将作为博客展示标题；如果正文没有
> H1，则使用这里填写的标题。文件路径只决定文章 URL。

如果模板正文包含 H1，则新建页实时预览：

-   博客展示标题。
-   标题来源（正文 H1 / 备用标题 / 文件名）。

如果模板没有 H1，则预览自动回退到输入标题。

**二、编辑器提示**

在元数据标题编辑位置增加简短提示：

> 这是备用标题。正文存在 H1 时，博客优先显示 H1。

不要把页面变成复杂的标题管理表单，也不要增加多余的必填字段。

**三、历史文档审计**

建议提供只读脚本，例如 `scripts/audit-blog-titles.mjs`。

报告字段：

  字段                    含义
  ----------------------- ---------------------------------
  slug                    文档路径标识
  metadataTitle           `.tydora` 元数据标题
  h1Title                 第一个有效顶级 H1
  displayTitle            按统一规则解析的展示标题
  titleSource             H1 / metadata / slug / fallback
  h1Count                 正文有效顶级 H1 数量
  duplicateDisplayTitle   是否存在重复展示标题
  potentialConflict       是否存在值得人工检查的标题冲突

脚本必须只读，不得修改文档、索引、meta.json
或发布文件。默认输出终端报告；如需导出文件，应使用明确的输出参数，避免意外覆盖。

**四、历史数据处理原则**

-   不批量改写旧文档。
-   不自动把 H1 写入 `.tydora` 元数据。
-   不自动重命名 slug。
-   对标题来源为 `slug` 或 `fallback` 的文章进行提示。
-   对重复展示标题进行提示，但不自动修改标题。
-   用户可以在后续编辑中自行补充 H1。

#### 4.4.4 Implementation Plan

##### Step 1：优化新建文章页提示与预览

**Objective**

让用户在创建文章时就理解展示标题的优先级。

**Implementation**

-   修改 `NewArticleView.tsx`。
-   保留现有标题输入、默认 slug 联动和模板选择行为。
-   根据当前模板 Markdown 和备用标题调用共享解析器。
-   实时显示最终博客标题及来源。
-   文案简洁，不引入新的必填步骤。

**Expected Result**

用户在新建文章时可以提前知道发布后的实际标题。

**Completion Criteria**

-   正文有 H1 时预览 H1。
-   正文无 H1 时预览备用标题。
-   备用标题为空时预览 slug basename。
-   更换模板或修改标题时预览即时更新。
-   原有新建流程不回归。

##### Step 2：优化编辑器标题语义提示

**Objective**

减少用户误把元数据标题当作唯一展示标题的情况。

**Implementation**

-   检查编辑器顶部标题、元数据编辑入口和相关 Tooltip。
-   根据现有 UI 结构增加简洁说明。
-   让用户可见的主标题使用 displayTitle。
-   元数据标题编辑仍操作 `store.title`。
-   不增加不必要的独立设置页。

**Expected Result**

编辑器能够清晰区分展示标题和备用元数据标题。

**Completion Criteria**

-   用户能辨认当前博客展示标题。
-   修改备用标题不会覆盖正文 H1。
-   修改正文 H1 不会自动写回备用标题。

##### Step 3：增加只读历史标题审计

**Objective**

识别已有文章的标题来源和潜在冲突，为用户提供可检查的清单。

**Implementation**

-   新增只读审计脚本。
-   扫描 Vault 中的 `.tydora` 文档。
-   使用 P01 的统一解析函数。
-   汇总重复标题、缺少 H1、回退到 slug 的文章。
-   不执行任何写操作。
-   对读取失败的文档单独报告，不静默当作空文档。

**Expected Result**

用户可以在不改变任何历史数据的情况下了解现有标题状态。

**Completion Criteria**

-   报告字段完整。
-   相同输入多次执行结果稳定。
-   脚本不修改任何 Vault 文件。
-   读取失败和解析异常可见。

##### Step 4：执行全量构建、自动化和 UI 回归

**Objective**

确保标题调整没有破坏已有编辑、发布、搜索及论文阅读功能。

**Implementation**

执行：

``` bash
npm run build:server
npm run typecheck
npm run build
npm test
```

并对以下页面进行人工或浏览器自动化验证：

-   后台文档列表与搜索。
-   新建文章页。
-   普通博客首页、归档、详情页。
-   论文笔记详情页。
-   Demo 与 Prod 路径。
-   移动端文章标题和论文笔记布局。

重点检查自动保存、Revision、只读权限、重命名、发布、取消发布和 PDF
锚点跳转。

**Expected Result**

构建和测试通过，主要用户流程不回归。

**Completion Criteria**

-   四条命令全部通过。
-   关键 UI 页面无标题错位、溢出或重复显示。
-   论文 PDF 阅读和锚点跳转不受影响。
-   Demo / Prod 路径正确。

#### 4.4.5 Execution Report

> **Execution Status:** Completed
>
> 2026-12-11 已完整审阅 P01–P03 交接及工作区。续作审计发现实际已有未提交的 P04 新建页、
> 编辑器提示、审计脚本、测试与探针实现，与此前“尚无中断实现痕迹”的初始记录不一致；按要求保留并
> 逐项审计现有改动，未重复或回退已完成工作。
>
> 2026-12-11 已完成全部实现审计、探针修正与补充、四条完整构建/测试命令及隔离 Prod/Demo、
> 移动端和真实 PDF 浏览器回归，本 Phase 验收条件全部通过。

##### Step 1：优化新建文章页提示与预览

**Actual Changes**

新建页直接调用共享 `resolveArticleTitle()`，输入为当前 slug、原始备用标题和经既有
`renderTemplateContent()` / `createInitialDocumentBody()` 生成的初始正文，因此预览与真实创建、
论文 Frontmatter 及正式标题解析使用同一数据流。标题输入附近明确说明 H1 优先、备用标题回退和
路径只决定 URL；预览同时显示预计博客标题与“正文 H1 / 备用标题 / 文件名 / 固定兜底”来源。
标题输入、默认 slug 联动、自定义路径、模板切换、文档类型和创建载荷保持原有行为，派生展示标题
不会作为元数据提交。

**Modified Files**

-   `web/features/composer/NewArticleView.tsx`
-   `tests/article-title-ui.test.mjs`
-   `probes/probe-p04-new-article.mjs`

**Result**

Verified。真实浏览器依次验证空白固定兜底、H1 模板、无 H1 模板备用标题、修改备用标题即时更新、
清空标题后的 slug basename 回退及再次切换 H1 模板；创建后 API 元数据标题、原始 Markdown、
Revision 和展示标题均正确。390px 新建页无横向溢出，原有创建流程通过。

##### Step 2：优化编辑器标题语义提示

**Actual Changes**

编辑器顶部把当前 `displayTitle` 明确标为“博客”展示标题，下方独立保留“备用标题”输入；输入仍只
操作 `store.title`。Tooltip 明确“这是备用标题。正文存在 H1 时，博客优先显示 H1”，并同时显示文档
路径。只读文档只显示派生展示标题，不出现可编辑元数据输入，不改变权限行为。

**Modified Files**

-   `web/features/toolbar/HeaderBar.tsx`
-   `tests/article-title-ui.test.mjs`
-   `probes/probe-p04-new-article.mjs`

**Result**

Verified。组件测试及真实双标签浏览器确认 H1 与备用标题可辨认；修改 H1 不写回备用标题，删除 H1
回退备用标题，修改备用标题不覆盖正文 H1。4 次自动保存载荷均无 `displayTitle`，跨标签同步、
路径专用重命名和只读写入 403 均通过；390px 后台编辑器展示标题可见且没有横向溢出。

##### Step 3：增加只读历史标题审计

**Actual Changes**

共享解析模块新增 `extractArticleH1s()`，与 `extractFirstArticleH1()` 共用同一个 MarkdownIt
顶级 H1 解析实现，用于统计有效 H1 数量，没有另建扫描规则。新增
`scripts/audit-blog-titles.mjs`：递归、排序扫描指定 Vault 的 `.tydora`，通过正式
`parseTydoraDocument()` 和 `resolveArticleTitle()` 生成全部约定字段；标记重复展示标题、多 H1、
H1 与元数据不一致、slug/fixed fallback，并汇总无 H1 和各来源数量。目录/文件读取及解析异常按 slug
单独进入 `errors`，不会当作空文档。默认输出终端，支持 `--json`；只有显式 `--output` 才以 `wx`
写入新报告文件，已有文件拒绝覆盖。审计本身不写文档、索引、`meta.json` 或发布文件。

**Modified Files**

-   `shared/article-title.ts`
-   `scripts/audit-blog-titles.mjs`
-   `tests/article-title.test.mjs`
-   `tests/article-title-audit.test.mjs`

**Result**

Verified。临时 Vault 中相同输入连续审计结果完全一致，执行前后 Vault 与相邻 `meta.json` 快照逐字
一致；5 篇夹具正确识别重复标题、无 H1、metadata/slug/fixed fallback、多 H1 和 H1/元数据不一致。
模拟 EACCES 与损坏文档均可见且不计入正常文档，CLI 以非零状态提示异常；显式导出成功，重复导出
拒绝覆盖且原报告不变。未扫描或修改生产 Vault，因此生产历史数据实际规模不在本次记录中。

##### Step 4：执行全量构建、自动化和 UI 回归

**Actual Changes**

执行全部规定命令，并在最新生产前端与共享构建上运行 P02、P03、P04 和论文公开阅读器自清理
CDP 探针。P04 探针补充真实新建入口、正确取消发布路由及移动端后台标题断言；P03 回归探针补充
普通文章 390px 标题边界与横向溢出断言。未修改产品保存、发布或 PDF 实现来规避验证。

**Modified Files**

-   `probes/probe-p04-new-article.mjs`
-   `probes/probe-p03-blog-titles.mjs`
-   `docs/blog-title-plan.md`

**Result**

Verified。`npm run build:server`、`npm run typecheck`、`npm run build` 和 `npm test` 全部通过，
全量自动化 151/151。P04 覆盖新建、创建、自动保存、搜索、旧 Revision 409、发布/取消发布及移动端；
P02 覆盖后台列表/搜索、双标签、重命名和只读；P03 覆盖隔离 Prod/Demo 首页、归档、详情、SEO、
普通/论文标题和移动端；`paper-public-phase4` 使用真实临时 PDF 验证桌面/移动端阅读、PaperRef
自动切换与高亮定位、缩略图、缩放、阅读状态、全屏、无 JS 降级和零 Runtime 异常。所有临时服务、
浏览器配置和 Vault 均由探针清理。

**Additional Findings and Deviations**

首次 P04 探针未进入功能断言：空库 `/edit/` 需要点击真实“新建文章”入口，探针却直接等待表单；
修正前置操作后，又发现探针把取消发布误写为 `POST /api/unpublish` 加请求体，而正式路由是
`POST /api/unpublish/:slug`。两处均为探针错误，分别修正后完整通过，未因此修改产品行为。
最终补充移动端后台与普通公网文章标题断言后再次通过。

生产构建仅有现存的大 chunk 和 Lucide `use client` 警告，无构建错误。本 Phase 未批量改写历史文档、
未操作生产 Vault、未执行 commit、push 或部署，未修改 orchestrator 脚本或其测试。

**Unresolved Issues**

None。生产历史文章的冲突规模需用户在明确选择的 Vault 上自行运行只读审计确认；本 Phase 按范围
不主动扫描生产数据，这不影响脚本能力与阶段验收。

#### 4.4.6 Testing and Verification

  Test                     Result    Notes
  ------------------------ --------- ----------------------------------------------------------
  新建页 H1 预览           Passed    H1 模板显示“模板展示标题”，来源为 h1
  新建页备用标题回退       Passed    无 H1 模板及标题编辑即时更新，来源为 metadata
  新建页 slug 回退         Passed    标题为空时显示 p04-created，来源为 slug
  新建页固定兜底           Passed    空白初始状态显示“未命名文章”，来源为 fallback
  标题提示文案             Passed    新建页与编辑器均准确区分 H1、备用标题和路径
  历史文档审计             Passed    连续结果稳定，Vault/meta.json 前后逐字一致
  审计重复标题             Passed    重复组与涉及文档均标记 potentialConflict
  审计读取异常             Passed    EACCES、解析错误按 slug 可见，CLI 非零提示
  审计显式导出             Passed    `--output` 仅创建新文件，重复执行拒绝覆盖
  `npm run build:server`   Passed    共享构建成功
  `npm run typecheck`      Passed    strict + noUnusedLocals 全部通过
  `npm run build`          Passed    最新生产前端与共享构建成功，仅有既有体积警告
  `npm test`               Passed    151/151
  新建流程                 Passed    模板切换、创建、元数据/Markdown/Revision 正确
  自动保存与 Revision      Passed    3 次 P04 PUT 无 displayTitle；旧 Revision 返回 409
  跨标签与搜索             Passed    P02 双标签同步，H1/旧元数据/slug 检索一致
  重命名与只读权限         Passed    路径专用重命名不改标题；只读 PUT 403
  发布与取消发布           Passed    静态详情生成、H1 去重，取消后详情 404
  后台桌面端               Passed    列表、编辑器展示标题、备用标题和搜索一致
  后台移动端               Passed    390px 新建页与编辑器无横向溢出，标题可见
  普通博客页面             Passed    Prod/Demo 首页、归档、详情、SEO 与搜索一致
  普通文章移动端           Passed    Prod/Demo 390px 标题在视口内且无横向溢出
  论文笔记页面             Passed    笔记 H1 与原论文标题分离，Manifest/SEO 正确
  PDF 与 PaperRef          Passed    真实 PDF 桌面/移动阅读、自动切换、高亮定位通过
  Demo / Prod              Passed    两种隔离实例的文章、资源、搜索和 canonical 前缀正确
  WikiLink / 发布导航      Passed    全量 SSG 测试覆盖歧义保护、置顶和上下篇
  浏览器运行异常           Passed    P02/P03/P04 与论文公开阅读器均为 0

#### 4.4.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 已交付新建页规则说明与实时标题来源预览、编辑器展示/备用标题语义提示、
    共享全量 H1 枚举、只读历史审计及测试；四条命令、151 项自动化和全部要求的后台、公网、
    Demo/Prod、移动端、PDF/PaperRef 浏览器回归均通过。
-   **Remaining:** 本 Phase 无未完成实现或失败测试。生产历史数据未被扫描或改写；部署和历史文章
    是否人工补充 H1 均不属于本 Phase。
-   **Handoff:** 全局实现与验收已完成，可由编排器统一提交、推送和部署。历史审计命令为
    `node scripts/audit-blog-titles.mjs <vault-dir>`，可选 `--json` 或显式
    `--output <new-file>`；不得把审计报告导出参数误解为自动修复能力。

```{=html}
<!-- AGENT-FILL:END | PHASE-DETAILS -->
```

------------------------------------------------------------------------

## 5. 全局测试与集成验证

```{=html}
<!-- AGENT-FILL:START | GLOBAL-VERIFICATION -->
```
### 5.1 Integration Testing

以下为全局集成验证清单。P03 已覆盖公网站点的新旧标题、论文笔记、WikiLink 与隔离
Prod/Demo 验证；涉及后台修改、新建流程和最终组合的验证仍随 P04 执行：

1.  新建文档时输入备用标题，正文模板包含不同 H1，验证后台和前台均显示
    H1。
2.  修改 H1
    并自动保存，验证后台列表、搜索索引和重新发布后的博客标题同步更新。
3.  删除 H1，验证标题回退到 `.tydora` 元数据 `title`。
4.  清空元数据标题且无 H1，验证标题回退到 slug basename。
5.  论文笔记的 H1 与 `PaperMeta.title`
    不同时，验证页面主标题和原论文标题各自显示在正确位置。
6.  通过 WikiLink 分别使用 slug、唯一标题和重复标题，验证链接解析正确。
7.  在 Demo 和 Prod 环境分别验证页面路径、静态资源和 canonical URL。

### 5.2 Regression Testing

重点回归：

-   `.tydora` v1 读写和历史文档兼容。
-   自动保存、手动保存和保存冲突处理。
-   Revision、docId、强 ETag 和跨标签同步。
-   文档重命名、移动、复制和删除。
-   只读保护与 Demo 权限。
-   Markdown 渲染、TOC、摘要、标签和 WikiLink。
-   普通博客发布、取消发布、置顶和上下篇。
-   论文 PDF 读取、阅读进度、PaperRef 定位和移动端阅读器。
-   搜索索引增量更新与全量重建。

### 5.3 Overall Acceptance

  Acceptance Criteria    Result       Notes
  ---------------------- ------------ ----------
  统一标题优先级         Verified     P01 契约、P02 后台及 P03 前台均通过
  H1 解析边界正确        Verified     P01 独立测试通过
  元数据标题不被覆盖     Verified     P02 API、自动保存及 P03 SSG 源文档不变验证通过
  后台展示标题一致       Verified     P02 列表、编辑器、标签和搜索统一；P04 新建预览通过
  搜索新旧标题兼容       Verified     P02 后台及 P03/P04 公网新 H1、旧元数据和 slug 检索通过
  普通博客页面标题一致   Verified     P03 SSG 与 P04 Prod/Demo 真实浏览器复验通过
  正文 H1 不重复         Verified     P03 首块、引言后、Setext 与后续 H1 测试及 P04 发布复验通过
  论文笔记标题分离       Verified     P03 页面、SEO、Manifest 与 P04 移动端/PDF 复验通过
  WikiLink 冲突处理      Verified     P03 唯一/重复标题、重复 basename 与 slug 测试通过
  新建页标题预览         Verified     P04 H1/metadata/slug/fallback、模板切换与真实创建通过
  历史审计只读           Verified     P04 稳定性、异常、重复标题、禁止覆盖及快照不变测试通过
  全量构建与测试         Verified     P04 四条命令全部通过，npm test 151/151
  Demo / Prod 回归       Verified     P04 隔离实例页面、资源、canonical、移动端与发布路径通过

### 5.4 Verification Conclusion

P01 已完成共享标题解析实现与验证。P02 已完成后台 API、编辑器、双标签同步和搜索接入，
其四条构建/测试命令、当时全量 `npm test`（135/135）及隔离 Demo CDP 探针均通过。
P03 已完成公网 SSG、正文去重、论文模板、WikiLink 和公网搜索兼容，四条构建/测试命令、
当时全量 `npm test`（145/145）及隔离 Prod/Demo CDP 探针均通过。

P04 已完成新建页实时预览与提示、编辑器备用标题语义、共享全量 H1 枚举和只读历史审计。
最终 `npm run build:server`、`npm run typecheck`、`npm run build`、`npm test` 全部通过，
全量自动化 151/151；P02/P03/P04 自清理浏览器探针及真实 PDF `paper-public-phase4` 均通过。
后台桌面/移动端、新建与创建、自动保存、Revision、跨标签、只读、重命名、发布/取消发布、
普通博客、论文笔记、PaperRef、Demo/Prod 与移动布局均完成实际复验。全局验收项目均为 Verified。

生产 Vault 按任务约束未被扫描或修改，历史审计仅以临时 Vault 验证；这意味着生产历史冲突数量
仍应由用户在选定 Vault 上运行只读脚本获取，而不是在本计划中虚构统计。部署仍由后续统一流程执行。

```{=html}
<!-- AGENT-FILL:END | GLOBAL-VERIFICATION -->
```

------------------------------------------------------------------------

## 6. 最终交付报告

```{=html}
<!-- AGENT-FILL:START | FINAL-DELIVERY -->
```
### 6.1 Delivery Summary

当前已完成 P01 共享标题解析契约、P02 后台 API/编辑器/搜索标题统一、P03 前台博客与
论文笔记标题统一及 P04 新建体验、编辑器提示、历史只读审计和最终回归，包括实现、独立测试、
真实 SSG/API/浏览器验证和执行记录。全部 Phase 与全局验收均已完成。

所有阶段均未修改历史文档或生产 Vault，未执行部署。P04 仅在临时 Vault 验证审计只读性，
生产历史冲突实际数量未作无依据统计。

### 6.2 Technical Changes

P01/P02/P03 已交付的核心技术变化：

-   新增 `extractFirstArticleH1()` 与 `resolveArticleTitle()` 共享实现。
-   从共享入口导出并通过服务端构建，建立 15 项独立标题解析测试。
-   列表/详情 API 增加 `displayTitle`，保留现有 `title` 元数据语义。
-   后台展示、编辑器实时派生、跨标签同步和双标题搜索索引统一，保存载荷不混入展示标题。
-   新增 P02 后端、前端组件及自清理双标签 CDP 验证。
-   SSG 文章对象、页面、SEO 和搜索统一展示标题，公网保留旧元数据标题与 slug 检索。
-   渲染期按标题来源和原始行号隐藏选中 H1，摘要同步排除且不修改源 Markdown。
-   论文笔记标题与原论文元数据分离，WikiLink 重名别名不再静默覆盖。
-   新增 P03 SSG 自动化及自清理 Prod/Demo CDP 验证。

P04 已交付的核心技术变化：

-   新建页复用统一解析器和真实初始正文数据流，实时预览展示标题及 H1/metadata/slug/fallback 来源。
-   编辑器明确区分博客展示标题与备用元数据标题，保存语义和只读行为不变。
-   共享新增 `extractArticleH1s()`，历史审计复用正式文档与标题解析器。
-   新增稳定、只读的历史标题报告，覆盖重复标题、冲突、回退、读取异常与显式不可覆盖导出。
-   新增 P04 组件/审计测试和自清理浏览器探针，最终四条命令、151 项自动化及 PDF/PaperRef 回归通过。

以上均为已实现且已验证内容，不再包含未实施的计划项目。

### 6.3 Known Issues

当前已知问题与待确认事项：

1.  现有 `extractTocFromMarkdown()` 采用逐行规则，H1
    提取已使用与渲染一致的 MarkdownIt 解析语义；P03 去重也复用该解析结果。
2.  P04 已提供并通过临时 Vault 验证只读审计，可识别没有 H1、依赖元数据标题或 slug、重复标题及
    其他潜在冲突；按任务约束未扫描生产 Vault，生产实际规模需用户指定 Vault 后运行脚本获取。
3.  若历史文档大量使用 YAML `title` 字段，Agent
    应先报告样本和影响，不得自行将其提升为新的标题权威来源。

### 6.4 Deployment Notes

-   当前不涉及生产部署。
-   不涉及数据库迁移。
-   不涉及 `.tydora` 格式升级。
-   不需要批量改写历史文档。
-   代码完成后需按项目既有 Demo / Prod 发布流程部署；本计划不授权 Agent
    自动操作生产服务器。

### 6.5 Final Status

**Overall Status:** Completed

**Completion Summary:**

P01 已完成统一标题解析契约、共享导出和测试。P02 已完成后台 API、编辑器与搜索接入。
P03 已完成 SSG、正文去重、公网搜索、SEO、论文笔记与 WikiLink。P04 已完成新建页实时预览、
编辑器提示、共享全量 H1 枚举、历史只读审计及最终全站集成回归。最终严格类型检查、生产构建、
全量 151 项自动化测试及隔离 Prod/Demo、移动端、真实 PDF/PaperRef 浏览器验收全部通过。

**Remaining Work:**

本任务范围内无剩余实现或失败验证。生产 Vault 未按约束主动扫描；若需要生产历史统计，由用户
明确选择 Vault 运行只读审计。提交、推送与部署由编排器后续统一执行，不属于本 Phase 自动操作。

**Final Conclusion:**

P01 → P02 → P03 → P04 已按依赖顺序全部完成。统一规则始终为第一个有效 H1 → `.tydora`
元数据备用标题 → slug basename →「未命名文章」；原始 Markdown、元数据、slug、Revision、
docId 和权限语义保持兼容。历史审计只提供检查报告，不自动修复。任务已达到全局验收条件。

```{=html}
<!-- AGENT-FILL:END | FINAL-DELIVERY -->
```

------------------------------------------------------------------------

> **最终维护要求：** 本文档必须准确反映任务的实际状态。新增 Phase
> 时直接追加到第四章；修改计划时保留必要的变更说明；完成阶段后同步更新路线图。所有计划、实施记录和测试报告均由
> Agent 负责维护。
