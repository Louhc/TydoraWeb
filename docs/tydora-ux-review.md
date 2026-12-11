# TydoraWeb 用户体验优化与动态应用架构评估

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
11. 本次任务以用户体验为核心，不进行安全审计，不修改鉴权、权限、Cookie、CSP、限流等安全相关模块。
12. 不得依赖已经清理的历史网站截图进行视觉分析。必须基于最新代码重新启动项目并生成浏览器截图。
13. 优先复用现有架构和组件，避免为了视觉优化而引入不必要的技术依赖或大规模重构。
14. 动态应用架构评估与实际 UX
    改造相互独立。不得因为完成架构评估就自动开始迁移。
15. 不得擅自部署生产环境或修改生产数据。
16. 开始工作前先确认当前 Git
    分支、HEAD、工作区状态及远端最新提交。不得覆盖用户尚未提交的修改。
17. 每个阶段完成后及时更新本文件中的路线图、执行记录和测试结果。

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

TydoraWeb 是一个围绕 `.tydora`
文档格式构建的个人知识管理与博客系统，包含公开博客、React
写作工作台、Node.js 服务端以及论文笔记阅读功能。

目前项目已经具备较为完整的功能体系，但随着功能不断增加，部分页面的交互复杂度、信息层级和视觉一致性仍有进一步改善的空间。

本次任务主要关注以下方面：

1.  公开博客的导航、文章列表、文章阅读和搜索体验。
2.  论文笔记的 PDF 阅读、双栏布局、工具栏及移动端体验。
3.  写作工作台的工具栏、文件树、侧边栏和新建文章流程。
4.  不同页面、主题和设备之间的视觉及交互一致性。
5.  当前静态生成架构是否仍然适合网站未来的发展。

目前公开博客主要采用 SSG（Static Site Generation），写作工作台采用 React
SPA，服务端已经具备 Node.js API 能力，论文阅读器则通过 React Island
嵌入公开页面。

因此，本次还需要评估是否有必要进一步向动态应用架构演进。

注意：用户已经清理过时的网站截图。所有视觉判断必须基于最新代码及重新生成的浏览器截图，不得将历史截图作为当前设计依据。当前无法直接访问线上网站时，应以最新仓库代码和本地运行结果为主要依据，并明确记录线上环境未验证。

### 2.2 Objectives

本次任务有两个核心目标。

**目标一：改善网站整体用户体验。**

-   优化公开博客的视觉层级、阅读体验和导航。
-   优化搜索、文章列表及页面交互。
-   改善论文笔记阅读器的使用体验。
-   优化写作工作台的操作效率。
-   统一不同设备和主题下的视觉表现。
-   保留现有功能，避免因界面调整引入功能退化。

**目标二：评估动态应用架构的可行性。**

-   分析当前 SSG + React Islands 架构。
-   比较 SSG、SSR 和 SPA 三种方案。
-   评估服务器动态渲染能力。
-   分析 SEO、性能、缓存、发布机制及维护成本。
-   给出合理的长期技术路线。

本次只进行架构评估，不直接执行 SSG 到 SSR 或 SPA 的迁移。

### 2.3 Requirements

用户提出的具体要求：

1.  以网页设计师和用户体验设计师的标准审视网站。
2.  主动发现不合理的页面布局、交互和视觉设计。
3.  不局限于已有截图，应结合最新代码和真实浏览器表现进行判断。
4.  针对发现的问题制定清晰、可执行的优化方案。
5.  输出可以直接交给 Codex 或其他开发 Agent 执行的实施计划。
6.  评估公开博客改为动态应用的可能性，分析其收益、成本和风险。
7.  不需要在本次任务中处理安全问题，安全相关工作由其他流程负责。

### 2.4 Scope

**In Scope**

-   最新代码和项目结构调查。
-   公开博客 UX 审计与优化。
-   普通文章阅读体验优化。
-   搜索和导航交互优化。
-   论文笔记阅读器 UX 优化。
-   TydoraWeb 写作工作台 UX 优化。
-   响应式布局和无障碍体验检查。
-   深色与浅色主题的一致性检查。
-   动态应用架构可行性评估。
-   自动化测试、浏览器验证和修改前后截图。
-   在本文档中持续记录实施计划和实际结果。

**Out of Scope**

-   安全审计及安全模块修改。
-   鉴权、权限、Cookie、CSP、限流等安全相关改动。
-   未经确认的生产部署。
-   SSG 到 SSR 或 SPA 的实际迁移。
-   重写现有 Markdown、Frontmatter、`.tydora` 或论文 Anchor 数据格式。
-   为了视觉效果而删除已有功能。
-   引入与本次目标无直接关系的新功能。
-   大规模更换前端框架或 UI 组件库。

### 2.5 Acceptance Criteria

-   [x] 已基于最新 Git 代码和实际运行页面完成 UX 审计。
-   [x] 已重新生成当前版本的浏览器截图，不依赖已清理的历史截图。
-   [x] 公开博客首页、导航、搜索和文章阅读体验完成必要优化。
-   [x] 论文笔记桌面端双栏布局及 PDF 工具栏完成必要优化。
-   [x] 论文笔记移动端体验得到验证，Anchor 精准定位机制保持正常。
-   [x]
    写作工作台的顶部工具栏、格式工具栏、文件树和新建文章流程完成必要优化。
-   [x] 深色与浅色主题均通过视觉检查（P03/P05 复验后，公开 Reader 与工作台移动 PDF 均恢复正确页并完成最终截图目检）。
-   [x] 常见桌面、平板和手机视口没有明显布局破坏或横向溢出（最终代码覆盖 320–1440px；P05 代表性视口均无页面级溢出）。
-   [x] 原有核心功能通过回归测试（166 项自动化与 P02–P05 真实浏览器探针全部通过；UX-014 已复验关闭）。
-   [x] 已完成 Prod 和 Demo 行为一致性验收（本地双实例及公开线上首页一致；线上 API/编辑/发布完整回归仍明确记为 Not Run）。
-   [x] 已完成 SSG、SSR、SPA 三种架构方案的对比评估。
-   [x] 已形成明确的架构建议，但没有擅自实施架构迁移。
-   [x] 所有测试结果均真实记录，未执行的测试明确标记为 Not Run。
-   [x] 本文档中的 Phase 状态、执行记录和最终交付报告与实际工作一致。

### 2.6 Overall Technical Approach

采用渐进式 UX 改造，不进行一次性重写。

首先建立最新版本的页面基线和问题清单，再按照用户体验影响程度处理公开博客、论文阅读器和写作工作台。尽量复用现有组件、CSS
Variables、React Islands 和服务端模板。

动态应用架构作为独立研究阶段处理。重点判断现有 SSG
是否已经满足需求，以及哪些真实需求可能需要 SSR
或客户端动态交互。除非后续获得明确授权，否则不改变现有架构。

当前已知架构基线（Agent 开始执行时必须重新核实）：

  模块             当前实现
  ---------------- ------------------------------
  写作工作台       React 19 SPA
  服务端           Node.js HTTP 服务及 REST API
  文档存储         `.tydora` 文件与 Vault
  普通公开博客     SSG 静态 HTML
  论文笔记阅读器   SSG + React Island
  静态资源         独立 CSS、JS、PDF 等资源
  部署             Caddy、Nginx 与 Node.js

重要技术约束：

-   保存草稿与正式发布是两个不同操作。
-   不得让未发布的文档修改自动出现在公开页面。
-   保留现有发布边界、文章 URL 和资源引用兼容性。
-   不得破坏论文 PDF 版本校验、Anchor 持久化及原文定位机制。
-   新建文章默认使用空白模板；仅保留用户自定义模板，不重新引入多个预设模板。

```{=html}
<!-- AGENT-FILL:END | TASK-OVERVIEW -->
```

------------------------------------------------------------------------

## 3. Phase 路线图

```{=html}
<!-- AGENT-FILL:START | PHASE-ROADMAP -->
```
  -----------------------------------------------------------------------------------------------------------------------
  Phase          名称                         核心目标                                     依赖            状态
  -------------- ---------------------------- -------------------------------------------- --------------- --------------
  P01            项目基线与 UX 审计           调查最新代码、建立视觉基线、整理问题清单     无              Completed

  P02            公开博客 UX 优化             优化导航、首页、文章阅读、搜索及响应式体验   P01             Completed

  P03            论文笔记阅读体验优化         优化 PDF 工具栏、双栏阅读和移动端交互        P01             Completed

  P04            写作工作台 UX 优化           优化工具栏、文件树、侧边栏和新建文章流程     P01             Completed

  P05            动态应用架构评估与整体验收   比较 SSG、SSR、SPA，完成集成测试和交付       P02、P03、P04   Completed
  -----------------------------------------------------------------------------------------------------------------------

> P03 于 2026-12-11 完成 UX-014 回归修复；P05 随后在同一最终工作区重跑整体集成、全部阶段探针、166 项自动化、类型检查、构建与最终视觉对照，全部规定验收项已完成，故转为 Completed。线上完整 API/编辑/发布、真机和其他浏览器仍按实际覆盖记为 Not Run。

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
### 4.1 Phase P01：项目基线与 UX 审计

> **Status:** Completed
>
> **Dependencies:** None

#### 4.1.1 Objectives and Scope

本阶段建立本次优化的客观基线，确认最新代码状态、运行方式、页面组成和现有交互。

**包含：**

-   检查最新 Git 分支、提交和工作区状态。
-   检查项目目录、前端入口、SSG 模板、CSS 和交互脚本。
-   启动本地项目并重新生成浏览器截图。
-   检查公开博客、论文笔记和写作工作台。
-   建立按影响程度排序的 UX 问题清单。

**不包含：**

-   本阶段不进行大规模视觉改造。
-   不修改业务数据格式。
-   不执行架构迁移。

#### 4.1.2 Investigation

优先调查以下文件和模块，并根据最新仓库结构补充实际路径：

  模块             重点文件
  ---------------- ------------------------------------------------
  SSG 页面模板     `server/ssg/templates.mjs`
  博客样式         `server/ssg/styles/blog.css`
  正文样式         `server/ssg/styles/prose.css`
  博客交互         `server/ssg/scripts/blog.js`
  SSG 构建         `server/ssg/builder.mjs`
  服务端入口       `server/index.mjs`
  写作工作台入口   `web/dashboard.tsx`
  顶部工具栏       `web/features/toolbar/HeaderBar.tsx`
  格式工具栏       `web/features/toolbar/FormatToolbar.tsx`
  文件树           `web/features/sidebar/Sidebar.tsx`
  右侧工作栏       `web/features/inspector/RightDrawer.tsx`
  新建文章         `web/features/composer/NewArticleView.tsx`
  论文工作区       `web/features/paper/PaperWorkspace.tsx`
  PDF 阅读器       `web/features/paper/reader/PaperReaderApp.tsx`
  PDF 阅读器样式   `web/features/paper/reader/paper-reader.css`

审计时必须实际观察页面，不得只根据代码推测视觉效果。

检查范围：

1.  页面结构和信息层级。
2.  视觉一致性。
3.  操作可发现性。
4.  操作步骤和效率。
5.  页面反馈和错误状态。
6.  响应式布局。
7.  键盘与无障碍体验。
8.  深色和浅色主题。

每个问题至少记录：

-   问题编号。
-   所属页面。
-   具体问题。
-   复现方式。
-   对用户的影响。
-   优先级。
-   建议方案。
-   是否需要架构调整。

优先级定义：

  优先级   含义
  -------- ------------------------------------------
  P0       严重影响核心任务完成或导致关键功能不可用
  P1       明显降低核心体验，应优先处理
  P2       一般体验问题，可以随主要改造处理
  P3       细节优化，收益较小或不影响主要任务

#### 4.1.3 Technical Design

建立统一的 UX 审计记录和浏览器验证基线。

建议至少覆盖：

  页面         检查内容
  ------------ ------------------------------------------
  博客首页     导航、标题、文章列表、标签筛选、空状态
  归档页面     时间线、年份分组、文章入口
  关于页面     内容层级、链接和页脚
  普通文章     标题、正文、目录、代码块、文末导航
  搜索弹窗     键盘交互、焦点、结果和无结果状态
  论文笔记     双栏布局、PDF 工具栏、Anchor、移动端切换
  写作工作台   顶部工具栏、格式工具、文件树、右侧面板
  新建文章     标题、路径、类型、模板和 PDF 上传

视口检查范围：

-   320px
-   360px
-   375px
-   390px
-   430px
-   768px
-   1024px
-   1280px
-   1440px
-   1920px

不要求每个页面都在所有视口进行完整人工操作，但必须覆盖代表性的手机、平板和桌面场景，并对关键断点进行验证。

#### 4.1.4 Implementation Plan

##### Step 1：确认代码基线

**Objective**

确认审计依据为最新代码，避免在过时版本上进行设计。

**Implementation**

-   获取最新远端代码信息。
-   检查当前分支、HEAD 和工作区状态。
-   检查用户尚未提交的修改。
-   阅读项目运行、构建和测试说明。
-   不覆盖或清理用户现有文件。

**Expected Result**

形成可复现的代码基线。

**Completion Criteria**

已记录 commit SHA、分支、工作区状态和运行命令。

##### Step 2：启动项目并生成当前截图

**Objective**

建立真实页面视觉基线。

**Implementation**

-   按项目现有方式启动服务。
-   使用浏览器访问本地页面。
-   分别检查浅色和深色主题。
-   为主要页面和代表性视口生成截图。
-   不使用已经清理的历史截图替代当前截图。

**Expected Result**

获得能够反映当前代码状态的截图和问题记录。

**Completion Criteria**

公开博客、论文笔记和写作工作台均有当前版本的视觉记录。

##### Step 3：完成 UX 审计

**Objective**

识别影响用户体验的问题并确定实施优先级。

**Implementation**

逐项检查本阶段规定的页面和交互，建立问题清单。

**Expected Result**

形成按 P0 至 P3 排序的 UX 审计结果。

**Completion Criteria**

每个高优先级问题都有明确的复现方式、影响分析和建议方案。

#### 4.1.5 Execution Report

##### Step 1：确认代码基线

**Actual Changes**

- 审计分支为 `main`，本地 HEAD 为 `4d2f6410471fbed11b2670ccdeb5bf139ccfbd221ff15a0969a0bb7bd81fd334`。
- 命令行 SSH fetch 失败、HTTPS `ls-remote` 超时后，通过 [GitHub 公共 API](https://api.github.com/repos/Louhc/TydoraWeb/commits/main) 核对远端 `main` 为 `3777f311e1e8017b2c7352f893af90b7a982fd2b0b9d6ed228f799268deb5b43`。本地历史包含该提交，并额外包含 `af2131f`、`9a5715e`、`4d2f641` 三个提交，因此本地审计代码未落后于远端。
- 开始前工作区已有 `AGENTS.md` 修改、四份历史计划删除以及 `docs/template.md`、本评审文档新增。上述用户改动均保留，未清理、覆盖或回退。
- 阅读 `README.md`、`package.json`、服务入口、SSG 模板与脚本、公开样式、工作台组件和论文阅读器实现。
- `npm run typecheck` 与 `npm run build` 均通过。构建仅有既有大 chunk 警告。
- `npm test` 完成 114/114，通过 114、失败 0、跳过 0。

**Modified Files**

- `docs/tydora-ux-review.md`：记录真实基线与执行状态。

**Result**

Passed。代码、运行命令和既有工作区状态均已记录；远端核对使用 GitHub API，而非失败的 Git 命令行网络路径。

##### Step 2：启动项目并生成当前截图

**Actual Changes**

- 新增自清理 CDP 审计探针，使用临时 Vault、4 篇示例文档和 3 页示例 PDF，以 `BLOG_NO_AUTH` 等价的本地 `noAuth` 配置启动最新服务；未读取或修改生产 Vault。
- 首页覆盖 320、360、375、390、430、768、1024、1280、1440、1920px；文章覆盖 320、390、768、1280、1920px；论文页另覆盖 390、768、1024、1440px。
- 对首页、普通文章、搜索、归档、关于、公开论文、工作台、新建文章及工作台论文生成 23 张当前代码截图，并记录布局尺寸、横向溢出、触控目标、搜索焦点、标签筛选、Anchor 和移动面板切换结果。
- 截图及原始测量保存在 `archive/shots/p01-2026-12-11/`；截图均为本次重新生成，没有使用历史截图。

**Modified Files**

- `probes/probe-p01-ux-audit.mjs`：新增可重复运行的本地 UX 审计探针。
- `archive/shots/p01-2026-12-11/*.png`：当前版本视觉基线。
- `archive/shots/p01-2026-12-11/audit-results.json`：原始布局与交互测量。

**Result**

Passed。最终探针完成全部页面与交互流程，浏览器 `Runtime.exceptionThrown` 为 0。早期探针运行曾暴露 Windows 临时目录清理竞争、DOM 等待条件和 PDF hash 导航问题，均在探针内修正后重跑；这些失败不代表产品测试失败。

##### Step 3：完成 UX 审计

**Actual Changes**

形成以下按优先级排序的问题清单。除特别说明外，复现证据均来自本阶段截图与 `audit-results.json`，不是仅凭代码推测。

| 编号 | 页面 | 具体问题与复现方式 | 用户影响 | 优先级 | 建议方案 | 需要架构调整 |
| --- | --- | --- | --- | --- | --- | --- |
| UX-001 | 全局导航 | 在 320–390px 打开首页、文章或论文页，品牌与“文章/归档/关于”被挤压成两行乃至逐字竖排；见 `04-home-mobile-320-light.png`、`07-article-mobile-390-light.png`。 | 导航难以扫描，品牌与入口争夺首屏，部分按钮仅约 25–36px 宽、32px 高。 | P1 | 为窄屏单独组织品牌与导航，保持文字单行；将低频入口收入菜单并保证触控目标，而非继续缩小文字。 | 否 |
| UX-002 | 搜索弹窗 | 打开搜索后 Tab 到结果，再按 Escape；弹窗隐藏后 `activeElement` 仍是已隐藏的 `.search-item`，没有返回搜索触发按钮。重新打开后从输入框按 Shift+Tab，焦点直接进入后台 `.post-tag-chip`，`insideDialog=false`。 | 键盘用户既可跳出弹窗，又会在关闭后失去可见焦点，下一次 Tab 的位置不可预测。 | P1 | 保存并恢复触发元素焦点，圈定弹窗 Tab 顺序，补充结果选中态的无障碍语义。 | 否 |
| UX-003 | 新建文章 | 桌面保持左右侧栏展开，进入新建文章后切到 390px；两个抽屉覆盖表单，中央只剩狭窄条带，右侧标签被压到约 8px 宽；见 `20-composer-mobile-390.png`。 | 标题、路径、类型和创建按钮难以阅读或点击，核心创建流程受阻。 | P1 | 移动端采用互斥抽屉；进入新建页时默认收起辅助面板，提供遮罩与明确关闭入口，让表单独占可用宽度。 | 否 |
| UX-004 | 工作台顶栏 | 390px 打开普通文章，已保存状态只剩一个小圆点；实测可见文本中没有“已保存”，见 `18-editor-mobile-390.png`。 | 用户无法可靠区分已保存、保存中、未保存与失败。 | P1 | 窄屏保留简短状态文本或可展开状态说明，失败时继续提供明显重试入口。 | 否 |
| UX-005 | PDF 工具栏 | 手机切换到公开 PDF 面板，工具栏可视宽 356px、内容宽 414px，下载和全屏依赖横向滚动才能发现，按钮为 26×26px；见 `15-paper-public-mobile-pdf.png`。 | 高频工具难点，低频工具不可发现，横向滚动没有明显提示。 | P1 | 按导航、缩放、搜索、更多操作分组，移动端增大触控目标并提供溢出提示；保留全部原有能力。 | 否 |
| UX-013 | 工作台移动 PDF | 390px 切换到工作台 PDF，默认缩放为 100%，页面与工具内容均被右侧裁切，需额外横向滚动才能读完；见 `23-editor-paper-mobile-pdf.png`。 | 手机逐行阅读 PDF 受阻，用户容易误以为内容丢失。 | P1 | 小屏首次打开默认适应宽度，保留用户已有缩放偏好，并清楚提示可横向浏览的状态。 | 否 |
| UX-006 | 公开论文 1024px | 1024px 时笔记高约 1209px，PDF 从页面 y=1373px 才开始，且此宽度没有移动面板切换；见 `paper-public-1024` 测量。 | 常见小屏笔记本首屏无法对照笔记与 PDF，需要滚过整篇笔记。 | P2 | 重新评估双栏断点；空间不足时在平板也提供面板切换或 sticky PDF 入口。 | 否 |
| UX-007 | 移动论文切换 | 390px 笔记/PDF 标签的非活动项呈灰色底和低对比文字，视觉上近似禁用；见 `14-paper-public-mobile-notes.png`。 | 用户可能误以为 PDF 或笔记不可切换。 | P2 | 提高非活动标签对比度，统一选中、悬停和禁用状态，不只依赖底色差异。 | 否 |
| UX-008 | 工作台与文件树 | 390px 下多个顶栏、树操作和格式按钮为 22–34px；桌面也大量使用 22–28px 控件。 | 触摸误操作风险高，密集图标增加识别成本。 | P2 | 移动端扩大实际点击区域并保持视觉密度；低频树操作可合并，不改变现有功能。 | 否 |
| UX-009 | 首页与搜索摘要 | 示例文章摘要混入后续标题和正文，标题与前段之间缺少自然分隔；首页和搜索共用该摘要，见 `01-home-desktop-light.png`、`08-search-desktop-light.png`。 | 摘要不像独立内容概述，扫描与搜索判断效率下降。 | P2 | 优先使用明确摘要或首个正文段落，块级文本拼接时保留合理分隔，不批量改写已有文章。 | 否 |
| UX-010 | 工作台格式工具栏 | 桌面主区域实测约 35 个按钮连续排列；手机依赖横向滚动，缺少明显的后续工具提示。 | 常用与低频功能层级不清，增加查找成本。 | P2 | 按频率分组并保留现有操作、快捷键和选中态，为窄屏提供溢出 affordance。 | 否 |
| UX-011 | 工作台论文分栏 | 工作台 `.paper-splitter` 实测 `tabIndex=-1`，公开 Reader 分栏则为 0。 | 键盘用户无法在工作台调整笔记/PDF 宽度。 | P2 | 为工作台分栏补齐键盘焦点、方向键调整和当前比例语义，保持公开 Reader 行为。 | 否 |
| UX-012 | 首页置顶文章 | 置顶分组标题与卡片内部“置顶”徽标同时重复出现。 | 重复标记占用标题空间，视觉层级略显冗余。 | P3 | 保留一个主要置顶标识，简化卡片内部重复信息。 | 否 |

本阶段未发现 P0 问题。正向基线：所测首页、文章、论文与工作台页面均未出现文档级横向溢出；普通文章正文与目录层级清楚；标签筛选及无结果状态正确；公开 Page Anchor 可切到第 2 页；移动论文可切换 PDF 并显示返回笔记入口；新建文章默认空白模板。

**Modified Files**

- `docs/tydora-ux-review.md`：记录 13 项问题、复现方式、影响、优先级与建议。

**Result**

Passed。所有 P1/P2 问题均有真实页面或测量依据，均可通过现有模板、CSS 和组件渐进修复，不需要 SSR、SPA 或数据格式迁移。

**Additional Findings and Deviations**

- 线上 Prod/Demo 未访问；本阶段结论仅针对本地最新代码与临时示例内容。
- 320px CDP mobile 测量中布局 `innerWidth` 为 327px，但截图物理宽度为 320px；问题判断同时使用截图与相对尺寸，不把该模拟差值误记为页面横向溢出。
- 示例 PDF 的 canvas 正常显示文本，但本探针记录 `.textLayer span=0`；本阶段未据此判定文本层回归，PDF 搜索、文本 Anchor 和选区回归留待 P03 使用专门探针验证。

**Unresolved Issues**

- UX-001 至 UX-013 分别交由 P02、P03、P04 处理，本阶段不提前实施。
- 手机虚拟键盘、真实 iOS/Android 设备、Safari/Firefox、原生全屏与完整 Prod/Demo 回归未在本阶段执行。

#### 4.1.6 Testing and Verification

  Test               Result    Notes
  ------------------ --------- -----------------------------
  Git 基线确认       Passed    本地 HEAD 比 GitHub API 核对的远端 main 多 3 个提交；保留既有脏工作区
  本地项目启动       Passed    临时 Vault、示例文章与 PDF；未接触生产数据
  公开博客页面检查   Passed    首页 10 个宽度，文章 5 个宽度，另查归档、关于、搜索和标签
  写作工作台检查     Passed    普通文章、论文工作区、新建页及移动端真实渲染
  论文笔记页面检查   Passed    公开/工作台双栏、390px 切换、Page Anchor 第 2 页
  深色主题检查       Passed    首页、文章、公开论文和工作台截图
  浅色主题检查       Passed    首页、文章、搜索、归档、关于、公开论文和工作台截图
  搜索键盘与焦点     Passed    自动聚焦、Tab、Shift+Tab、Escape、无结果已实测；焦点问题已记 UX-002
  布局溢出测量       Passed    所测页面无文档级横向溢出；局部拥挤已分别记录
  类型检查           Passed    `npm run typecheck`
  项目构建           Passed    `npm run build`；仅有既有大 chunk 警告
  服务端自动化基线   Passed    `npm test`：114/114，失败 0
  完整功能回归       Not Run   留待 P02–P05，不以本阶段渲染检查替代完整回归
  真机与虚拟键盘     Not Run   未验证真实 iOS/Android、Safari/Firefox 和软键盘
  Prod/Demo 线上检查 Not Run   本阶段只验证本地最新代码

#### 4.1.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 最新 Git 基线、真实本地服务、23 张当前截图、13 项 UX 问题清单、类型检查、构建及 114 项自动化基线。
-   **Remaining:** 本阶段无未完成审计项；UX 修复属于后续 Phase。真机、虚拟键盘和线上 Prod/Demo 验证限制已如实记录。
-   **Handoff:** P02 优先 UX-001、UX-002、UX-009、UX-012；P03 优先 UX-005、UX-006、UX-007、UX-013；P04 优先 UX-003、UX-004、UX-008、UX-010，并与 P03 协调 UX-011。

------------------------------------------------------------------------

### 4.2 Phase P02：公开博客 UX 优化

> **Status:** Completed
>
> **Dependencies:** P01

#### 4.2.1 Objectives and Scope

改善 louhc.cn
公开博客的整体浏览和阅读体验，重点处理导航、首页文章列表、普通文章阅读、搜索及响应式布局。

保持现有极简、学术、技术博客的设计定位，不进行无意义的视觉装饰。

**包含：**

-   全局导航。
-   首页文章列表。
-   置顶文章。
-   标签筛选。
-   普通文章阅读。
-   文章目录。
-   搜索弹窗。
-   归档、关于和错误页面。
-   深色与浅色主题。
-   移动端适配。

**不包含：**

-   改变博客数据存储格式。
-   将公开博客迁移为 SPA。
-   改变文章正式发布机制。
-   将当前搜索宣传为全文搜索，除非实际实现全文索引。

#### 4.2.2 Investigation

重点检查：

-   `server/ssg/templates.mjs`
-   `server/ssg/styles/blog.css`
-   `server/ssg/styles/prose.css`
-   `server/ssg/scripts/blog.js`
-   `server/ssg/builder.mjs`

已知实现特点（Agent 必须重新核实）：

-   首页由 `renderHomePage()` 生成。
-   文章列表包含标题、日期、摘要、字数、阅读时间和标签。
-   首页支持置顶文章和年份分组。
-   搜索弹窗位于全局页面外壳中。
-   普通文章已经具备目录、阅读进度、代码复制和上一篇/下一篇等功能。
-   当前公开搜索依据已有文章索引进行匹配，不应误称为全文搜索。

重点检查以下潜在问题：

1.  导航区域是否拥挤，页面激活状态是否清晰。
2.  首页文章标题、摘要和元数据是否容易区分。
3.  置顶文章是否与普通文章形成合理层级。
4.  标签筛选器是否容易理解和操作。
5.  文章正文宽度、行高、段落间距是否适合长文。
6.  右侧目录是否清楚显示当前章节。
7.  搜索弹窗是否正确处理焦点和键盘操作。
8.  手机屏幕下是否出现导航拥挤、弹窗溢出或点击区域过小。
9.  标题来源是否一致，避免文件名与正文 H1 产生冲突。

#### 4.2.3 Technical Design

**A. 全局导航**

-   明确 Logo、主导航、搜索、主题切换和写作入口之间的层级。
-   统一按钮高度、图标尺寸、间距和状态反馈。
-   清楚表达当前页面的导航激活状态。
-   移动端优先保证主要入口容易发现和操作。
-   不得仅通过缩小所有按钮来解决空间不足。

**B. 首页文章列表**

-   保持简洁、易扫描的文章列表风格。
-   优化标题、日期、摘要、字数、阅读时间和标签的视觉层级。
-   合理区分置顶文章与普通文章。
-   检查标题的有效点击区域。
-   标签按钮必须保留独立的筛选行为，不得与文章链接发生点击冲突。
-   处理长标题、无摘要和大量标签的情况。
-   优化空列表及筛选无结果状态。

**C. 普通文章阅读**

-   正文宽度应适合长文阅读。
-   建立清晰的 H1、H2、H3 层级。
-   优化标题、日期、标签与正文的间距。
-   优化目录当前章节指示和移动端折叠行为。
-   保留代码复制反馈、数学公式、图片和表格的可用性。
-   优化文末上一篇/下一篇入口。
-   宽表格应在窄屏下具有合理的横向滚动方式。
-   长代码行不得破坏页面整体宽度。

**D. 搜索弹窗**

-   打开后自动聚焦输入框。
-   关闭后恢复此前的焦点。
-   支持 Escape、Enter、上下方向键和合理的 Tab 顺序。
-   明确显示当前选中的搜索结果。
-   提供清晰的无结果状态。
-   移动端应适配虚拟键盘弹出后的可视区域。
-   保留 `Ctrl+K / Cmd+K` 快捷键。
-   搜索结果应明确区分标题、摘要、标签等信息。

**E. 标题一致性**

检查文件名、Frontmatter、首个
H1、首页标题、搜索结果和浏览器标题之间的关系。

建立明确且一致的标题优先级规则。不得让不同页面因采用不同标题来源而出现冲突。

修改前必须检查现有数据兼容性，不得批量改写文章文件名或 Frontmatter。

**F. 其他页面**

-   归档页面应保持年份和文章关系清楚。
-   关于页面应有合理的信息层级。
-   页脚应避免过度抢占注意力。
-   不存在文章时提供统一的错误和返回入口。
-   如需新增 404 页面，应保持现有站点视觉风格。

#### 4.2.4 Implementation Plan

##### Step 1：优化全局导航

**Objective**

提高页面入口的可发现性和导航一致性。

**Implementation**

-   根据 P01 的审计结果调整导航布局。
-   统一按钮和图标尺寸。
-   优化当前页面状态。
-   验证桌面端和移动端表现。

**Expected Result**

导航更清晰，主要操作容易找到。

**Completion Criteria**

各主要页面导航一致，移动端没有明显拥挤或入口丢失。

##### Step 2：首页文章列表与筛选优化

**Objective**

提高文章浏览和内容发现效率。

**Implementation**

-   调整文章列表的视觉层级。
-   优化置顶文章。
-   调整标签筛选器和文章元数据。
-   完善空状态和无匹配状态。
-   验证长标题、无摘要和多标签情况。

**Expected Result**

用户能够更快识别文章主题和相关信息。

**Completion Criteria**

文章列表在不同内容长度和屏幕尺寸下均保持稳定。

##### Step 3：普通文章阅读优化

**Objective**

提高长文章阅读舒适度。

**Implementation**

-   调整正文宽度和排版节奏。
-   优化标题层级和目录。
-   检查代码块、图片、数学公式和表格。
-   优化文末导航。
-   验证深色与浅色主题。

**Expected Result**

长文阅读更舒适，目录和辅助功能更容易使用。

**Completion Criteria**

主要文章元素没有重叠、溢出或明显视觉层级问题，原有阅读功能正常。

##### Step 4：搜索和其他页面优化

**Objective**

改善搜索交互和辅助页面体验。

**Implementation**

-   修复焦点管理。
-   完善键盘操作。
-   优化无结果状态。
-   检查归档、关于和错误页面。

**Expected Result**

搜索操作更连贯，辅助页面风格一致。

**Completion Criteria**

键盘操作和鼠标操作均可完成主要搜索流程。

##### Step 5：响应式与视觉回归

**Objective**

确保优化没有破坏不同设备上的布局。

**Implementation**

在代表性视口下检查首页、文章、搜索和归档页面，并生成修改后截图。

**Expected Result**

桌面、平板和手机布局稳定。

**Completion Criteria**

无明显横向溢出、元素重叠或不可操作的控件。

#### 4.2.5 Execution Report

> 本阶段已于 2026-12-11 完成实施与本地验收。执行基线为 `main` / `418ae79d70ae4787d1a28196bc043362fc0c9419a8a7c4854bd7d4f9219a701a`；GitHub API 核对的远端 `main` 仍为 `3777f311`，且是本地 HEAD 的祖先。保留了 AGENTS.md、历史文档增删和 `docs/template.md` 等既有工作区改动，未提交、推送、部署或接触生产 Vault。

##### Step 1：优化全局导航

**Actual Changes**

- 将品牌、主导航与搜索/主题/写作操作拆成语义独立的区域；桌面保持单行，≤640px 改为“品牌与操作 / 三入口主导航”两行布局。
- 当前页面增加 `aria-current="page"` 与底部激活线；移动端主要按钮和导航入口保持至少 44px 触控目标，不再压缩品牌或把导航文字逐字换行。
- 统一按钮高度、图标尺寸、焦点可见样式与页脚密度；提高深浅主题的第三级文字对比度。

**Modified Files**

- `server/ssg/templates.mjs`
- `server/ssg/styles/blog.css`
- `server/ssg/scripts/blog.js`

**Result**

Passed。首页、文章、归档、关于和 404 使用同一外壳；320–640px 实测品牌单行、导航独立成行且无入口丢失，320–1920px 无文档级横向溢出。

##### Step 2：首页文章列表与筛选优化

**Actual Changes**

- 调整标题、日期、摘要、字数/阅读时间和标签的层级与间距；长标题可自然换行，标签保留独立按钮与点击区域，无摘要文章不占据伪摘要空间。
- 移除置顶卡片内重复的“置顶”徽标，保留置顶分组标识与轻量背景层级。
- 标签筛选增加 `aria-pressed`、结果计数 live region、工具栏方向键/Home/End 焦点移动；无匹配状态增加清除筛选按钮并恢复“全部文章”焦点，空站点提供明确说明。
- 摘要纯文本中的章节标题增加小节分隔标记，避免标题与前后正文直接拼接；没有改写文章 Markdown、文件名或 Frontmatter。

**Modified Files**

- `server/ssg/templates.mjs`
- `server/ssg/styles/blog.css`
- `server/ssg/scripts/blog.js`
- `shared/tydora-format.ts`

**Result**

Passed。临时数据覆盖长置顶标题、无摘要、6 个标签、普通文章和空站点；卡片标签不触发文章导航，深链筛选、无结果、清除筛选及焦点恢复正常。

##### Step 3：普通文章阅读优化

**Actual Changes**

- 正文采用约 740px 阅读栏与更稳定的行高、段落和 H1/H2/H3 节奏；文章标题与元数据间距、移动目录折叠标记和上下篇长标题显示得到调整。
- 目录当前项增加边线、背景和 `aria-current="location"`；移动目录点击后先折叠，再滚动并聚焦目标标题。修复移动端 122px `scroll-margin-top` 与 ScrollSpy 120px 阈值不一致导致当前章节不激活的问题。
- 长代码只在代码容器内横向滚动；表格按内容宽度布局并保留局部滚动，滚动容器支持键盘焦点和区域说明；图片、KaTeX 与阅读进度均做真实渲染检查。
- 剪贴板 API 拒绝或长时间未 settle 时增加 `execCommand` 回退与“复制失败”反馈，避免复制按钮无响应。

**Modified Files**

- `server/ssg/styles/blog.css`
- `server/ssg/styles/prose.css`
- `server/ssg/scripts/blog.js`
- `shared/render-html.ts`

**Result**

Passed。320、390、768、1280、1920px 文章布局无页面级溢出；长代码和宽表只在局部滚动，公式与图片正常，目录、移动折叠与当前章节、阅读进度、文末导航及真实 Clipboard“已复制”反馈通过。

##### Step 4：搜索和其他页面优化

**Actual Changes**

- 搜索打开后自动聚焦输入框，记录并恢复原焦点；Tab/Shift+Tab 圈定在弹窗内，支持 Escape、Enter、上下方向键和关闭按钮键盘操作。
- 使用 combobox/listbox/option 语义、`aria-activedescendant` 与 `aria-selected` 同步唯一选中项；结果区分标题、日期、摘要和标签，无结果时显示查询词与修改建议。
- 保留 Ctrl+K/Cmd+K；弹窗使用动态视口高度并监听 `visualViewport`，小视口内输入框、结果和底部提示均可达。
- 明确提示仅匹配标题、摘要、标签与文件名，没有宣传为正文全文搜索。
- 归档使用稳定的日期/标题网格，关于特性标题改为 H2；新增同风格 SSG `404.html`、返回首页与归档入口，本地静态服务以真实 404 状态返回，Nginx 参考配置分别映射 Prod/Demo 404。

**Modified Files**

- `server/ssg/templates.mjs`
- `server/ssg/styles/blog.css`
- `server/ssg/scripts/blog.js`
- `server/ssg/builder.mjs`
- `server/index.mjs`
- `server/http-utils.mjs`
- `deploy/nginx/homepage.conf`

**Result**

Passed。快捷键、Shift+Tab/Tab 循环、Escape 焦点恢复、方向键选中、Enter 打开结果、关闭按钮 Enter、无结果和 390×500 小视口均通过；不存在文章返回 404 HTML 且可返回首页，API 404 仍为 JSON。

##### Step 5：响应式与视觉回归

**Actual Changes**

- 新增 `probes/probe-p02-blog-ux.mjs` 自清理 CDP 探针，使用临时 Vault 与 4 篇临时文章，不读取或修改生产数据；结束后关闭服务和浏览器并删除临时目录。
- 首页实测 320、360、390、430、768、1024、1280、1440、1920px；文章实测 320、390、768、1280、1920px，另查搜索、归档、关于、空列表与 404。
- 在 `archive/shots/p02-2026-12-11/` 生成 21 张修改后截图及 `verification-results.json`，最终浏览器 `Runtime.exceptionThrown` 为 0。
- 新增 `tests/blog-public-ux.test.mjs`，覆盖模板语义、摘要/表格、Markdown 不变性、Prod/Demo Nginx 404 契约与本地真实 404。
- 最终 `npm run typecheck`、`npm run build` 通过；`npm test` 为 157/157，通过 157、失败 0、跳过 0。构建只有既有大 chunk 警告。

**Modified Files**

- `probes/probe-p02-blog-ux.mjs`
- `tests/blog-public-ux.test.mjs`
- `archive/shots/p02-2026-12-11/*.png`
- `archive/shots/p02-2026-12-11/verification-results.json`
- `docs/tydora-ux-review.md`

**Result**

Passed。最终完整探针输出 21 张截图、9 个首页视口、5 个文章视口、0 浏览器异常；所有 P02 本地验收项完成。

**Additional Findings and Deviations**

- 标题一致性沿用并复核现有规则：正文首个有效 H1 → 文档元数据标题 → slug 最后一段 →“未命名文章”。首页、归档、文章 H1、浏览器标题、搜索结果和上下篇共用 `displayTitle`；`metadataTitle` 仅作备用检索，不覆盖 H1。Prod 与 `/demo` 的既有标题 SSG 测试均通过，本阶段未改标题数据。
- 探针最终禁用 Edge 自动扩展与同步，并只连接 `about:blank`/本地 target。本机 Edge 会在临时 profile 自动打开扩展欢迎页并抢占焦点，早期复制/懒加载等待因此不稳定；最终真实 Clipboard 已成功，截图和测量来自修正后的隔离环境。
- 本机没有 `nginx` 可执行文件，无法运行真实 `nginx -t`；配置映射由自动化文本契约测试覆盖，未将该项伪记为通过。
- 未执行线上 Prod/Demo、真实 iOS/Android 软键盘、Safari/Firefox 验证；这些不阻塞本地 P02 验收，留待 P05 的整体环境回归。

**Unresolved Issues**

- 本阶段范围内无未解决的功能问题。上述真机、浏览器和线上环境验证限制保留。

#### 4.2.6 Testing and Verification

  Test               Result    Notes
  ------------------ --------- ----------------------------
  首页桌面布局       Passed    768–1920px；导航、长标题、多标签、置顶与普通列表稳定
  首页移动端布局     Passed    320/360/390/430px；两行导航、标签筛选、空状态与清除筛选
  普通文章阅读       Passed    320–1920px；正文、目录、移动折叠、阅读进度与文末导航
  数学公式与代码块   Passed    KaTeX、图片、长代码局部滚动、宽表键盘区域及真实“已复制”
  搜索键盘交互       Passed    Ctrl+K、Tab/Shift+Tab、Escape、Enter、方向键、焦点恢复与无结果
  搜索移动端布局     Passed    390×844 与 390×500；输入框和结果可见，真实软键盘 Not Run
  深色主题           Passed    首页和文章截图、状态及提高后的文字对比度
  浅色主题           Passed    首页、文章、搜索、归档、关于和 404 截图
  文章标题一致性     Passed    H1 优先于元数据；首页、文章、搜索、归档与浏览器标题一致
  类型检查           Passed    `npm run typecheck`
  项目构建           Passed    `npm run build`；仅既有大 chunk 警告
  自动化测试         Passed    `npm test`：157/157，失败 0
  浏览器探针         Passed    21 张截图、9 个首页视口、5 个文章视口、0 运行时异常
  Nginx 语法         Not Run   本机无 `nginx`；仅运行 Prod/Demo 配置契约测试
  真机与其他浏览器   Not Run   未验证真实软键盘、iOS/Android、Safari/Firefox
  线上 Prod/Demo     Not Run   本阶段未部署，仅验证本地 SSG、Demo basePath 与配置契约

#### 4.2.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 全局导航、文章列表与置顶层级、标签筛选、摘要分隔、正文与目录、复杂内容滚动、搜索焦点与键盘操作、归档/关于/404、深浅主题及代表性响应式视口；新增 5 项 P02 自动化测试、1 个自清理浏览器探针和 21 张当前截图，最终 157 项测试、类型检查与构建通过。
-   **Remaining:** 本阶段无未完成实施项。真实移动软键盘、Safari/Firefox、Nginx 可执行文件语法检查和线上 Prod/Demo 回归未执行，交由 P05 按环境条件补验。
-   **Handoff:** 保持 SSG、现有 URL、标题优先级、搜索索引范围和正式发布机制不变。P03 继续处理论文阅读器，不提前在本阶段实施；P05 负责跨模块与部署环境整体回归。

------------------------------------------------------------------------

### 4.3 Phase P03：论文笔记阅读体验优化

> **Status:** Completed（含 2026-12-11 UX-014 回归修复与移动控件校准）
>
> **Dependencies:** P01

#### 4.3.1 Objectives and Scope

论文笔记是 TydoraWeb 的重要特色。本阶段重点改善桌面端 PDF
与笔记双栏阅读、PDF 工具栏、Anchor 定位反馈及移动端阅读体验。

保留现有 PDF
阅读、笔记编辑、引用插入和精准定位能力，不以视觉简化为理由删除功能。

**包含：**

-   桌面双栏布局。
-   分栏拖动。
-   PDF 工具栏。
-   PDF 搜索。
-   页面导航和缩放。
-   PDF 全屏。
-   Anchor 定位反馈。
-   移动端笔记/PDF 切换。
-   阅读状态持久化。
-   不同主题下的阅读体验。

**不包含：**

-   重写 PDF 渲染引擎。
-   改变 Anchor 数据结构。
-   改变 PDF 版本哈希校验。
-   改变论文笔记存储格式。
-   引入不必要的第三方 PDF 阅读器。

#### 4.3.2 Investigation

重点检查：

-   `server/ssg/templates.mjs`
-   `server/ssg/styles/paper.css`
-   `web/features/paper/PaperWorkspace.tsx`
-   `web/features/paper/reader/PaperReaderApp.tsx`
-   `web/features/paper/reader/paper-reader.css`
-   `web/features/paper/reader/paperWorkspace.ts`
-   `web/features/paper/reader/paperReaderState.ts`
-   `web/features/paper/reader/PaperAnchorNavigator.ts`
-   PDF Viewer 相关组件和样式。

已知实现特点（必须重新核实）：

-   桌面端支持笔记和 PDF 双栏。
-   支持分栏拖动及宽度限制。
-   移动端支持笔记/PDF 面板切换。
-   支持 PDF 搜索、页码跳转、缩放、页面适配和旋转。
-   支持 PDF 全屏或沉浸式全屏。
-   支持 PDF Anchor 定位。
-   阅读状态使用浏览器本地存储。
-   PDF 版本哈希用于防止旧版本引用错误定位。

重点问题：

1.  PDF 工具栏图标数量较多，功能分组不够明显。
2.  部分按钮的点击区域可能偏小。
3.  移动端工具栏依赖横向滚动，功能可发现性需要检查。
4.  双栏比例、分栏拖动和最小宽度需要实际验证。
5.  Anchor 定位后的状态反馈需要清楚。
6.  移动端切换面板后必须正确恢复滚动位置。
7.  搜索、缩放、页码输入和全屏操作需要有清晰的状态反馈。

#### 4.3.3 Technical Design

**A. 桌面双栏布局**

-   保持笔记与 PDF 同时可见。
-   提供合理的默认宽度比例。
-   保留分栏拖动。
-   保留最小宽度限制。
-   避免分栏过窄导致正文或 PDF 无法阅读。
-   确保两个区域的滚动行为互不干扰。
-   评估是否需要提供恢复默认布局的入口。
-   如果用户已经调整过比例，应继续保留其偏好。

**B. PDF 工具栏分组**

建议按照功能划分：

1.  页面导航：上一页、页码、总页数、下一页。
2.  缩放与适配：缩小、放大、适应宽度、适应页面。
3.  阅读辅助：缩略图、全文搜索、旋转。
4.  文件和显示：下载、全屏及低频显示选项。

具体分组应以现有组件能力为基础。

要求：

-   高频操作优先展示。
-   低频操作可以放入更多菜单。
-   图标必须有明确 Tooltip 和 aria-label。
-   保持合理的按钮尺寸。
-   当前激活状态应清晰。
-   不得隐藏用户经常使用的功能。
-   移动端应优先考虑操作可发现性，而不是单纯追求工具栏紧凑。

**C. Anchor 定位反馈**

-   点击笔记中的引用后，应切换至 PDF 面板（移动端）。
-   PDF 未加载时应有明确等待反馈。
-   定位成功后应突出显示目标区域。
-   定位失败时应说明原因。
-   旧版 PDF 的 Anchor 必须继续经过哈希校验。
-   不得因界面重构而改变 Anchor ID 或引用数据结构。

**D. 移动端体验**

-   笔记/PDF 切换入口应容易发现。
-   切换后正确恢复各自滚动位置。
-   PDF 工具栏不能遮挡主要阅读区域。
-   PDF 页面应适配手机屏幕。
-   搜索输入和结果区域应适配虚拟键盘。
-   触摸缩放和滚动不能互相干扰。
-   从笔记引用跳转 PDF 后，应有明确的返回笔记入口。

**E. 状态持久化**

保留现有阅读状态持久化机制。

检查并保证：

-   页码状态合理。
-   缩放比例有效。
-   页面适配模式有效。
-   双栏比例有效。
-   不同 PDF 版本的状态不会错误混用。
-   存储不可用或数据损坏时能够回退到默认状态。

#### 4.3.4 Implementation Plan

##### Step 1：优化桌面双栏布局

**Objective**

提高论文笔记桌面端的阅读效率。

**Implementation**

-   观察不同视口下的双栏比例。
-   调整必要的间距和最小宽度。
-   优化分栏拖动手感。
-   检查独立滚动。
-   检查布局状态持久化。

**Expected Result**

笔记和 PDF 均具有足够阅读空间。

**Completion Criteria**

分栏调整稳定，不出现明显重叠、裁切或滚动冲突。

##### Step 2：重新组织 PDF 工具栏

**Objective**

提高 PDF 操作的可发现性和操作效率。

**Implementation**

-   对工具进行功能分组。
-   调整按钮尺寸和间距。
-   评估低频功能是否适合放入更多菜单。
-   优化 Tooltip 和激活状态。
-   验证窄屏工具栏。

**Expected Result**

用户更容易找到常用 PDF 操作。

**Completion Criteria**

所有原有功能仍然可用，桌面和移动端操作均合理。

##### Step 3：优化 Anchor 定位反馈

**Objective**

使笔记引用与 PDF 原文之间的跳转更直观。

**Implementation**

-   检查定位过程的状态提示。
-   优化成功和失败反馈。
-   检查 PDF 加载完成后的延迟定位。
-   检查旧版本 PDF 的错误处理。
-   保留目标区域高亮。

**Expected Result**

用户能够清楚理解定位是否成功及其原因。

**Completion Criteria**

有效 Anchor 能够正确定位，失效 Anchor 能够给出明确反馈。

##### Step 4：优化移动端论文阅读

**Objective**

改善手机上的笔记和 PDF 阅读体验。

**Implementation**

-   优化面板切换。
-   检查滚动位置恢复。
-   优化工具栏布局。
-   检查 PDF 搜索和缩放。
-   优化返回笔记入口。
-   验证不同屏幕宽度。

**Expected Result**

手机上能够顺畅完成笔记阅读、引用跳转和 PDF 阅读。

**Completion Criteria**

切换、滚动和定位均正常，不存在明显遮挡和横向溢出。

##### Step 5：论文阅读回归测试

**Objective**

确保 UI 改动没有破坏现有阅读功能。

**Implementation**

测试页面跳转、缩放、搜索、旋转、全屏、Anchor、状态恢复和 PDF 版本校验。

**Expected Result**

所有核心阅读功能保持正常。

**Completion Criteria**

所有关键测试均有真实执行结果。

#### 4.3.5 Execution Report

> 本阶段已于 2026-12-11 完成实施与本地验收。执行基线为 `main` / `4924447c7d51d37a41a3c44cb82e7427ba8866e41da3097a544ea9997f10184b`；命令行 `git ls-remote` 失败后，通过 [GitHub 公共 API](https://api.github.com/repos/Louhc/TydoraWeb/commits/main) 核对远端 `main` 为 `418ae79d70ae4787d1a28196bc043362fc0c9419a8a7c4854bd7d4f9219a701a`，且为本地 HEAD 的祖先。保留了 P01/P02 改动、文档增删及中断期间出现的 `docs/slides-mode-plan.md`，未提交、推送、部署或接触生产 Vault。

##### Step 1：优化桌面双栏布局

**Actual Changes**

- 公开论文从 900px 起保持笔记/PDF 双栏，修复 1024px 上下堆叠；900–1099px 最小宽度为笔记 320px、PDF 420px，较宽桌面为 360px/480px，默认比例保持 44%。
- 两套分栏均支持拖动、方向键微调、双击或 Home 恢复默认；工作台分栏补齐键盘焦点、比例语义和按 `paperId + pdfHash` 隔离的本地持久化。视口变化只临时约束实际宽度，不覆盖用户原始偏好。
- 笔记与 PDF 保持独立滚动；修正不可见 PDF 页在缩放后保留旧尺寸所造成的局部横向溢出，仍不渲染不可见页的 Canvas/文本层。

**Modified Files**

- `server/ssg/styles/paper.css`
- `server/ssg/templates.mjs`
- `web/features/paper/PaperWorkspace.tsx`
- `web/features/paper/PdfPageView.tsx`
- `web/features/paper/paper.css`
- `web/features/paper/reader/paperWorkspace.ts`

**Result**

Passed。1024px 与 1440px 双栏、最小宽度、拖动、键盘、双击/Home、独立滚动和刷新恢复均经真实浏览器验证；1024px 适应宽度时 PDF `scrollWidth <= clientWidth`。

##### Step 2：重新组织 PDF 工具栏

**Actual Changes**

- 公开 Reader 与工作台统一为页面导航、缩放/适配、阅读/显示、更多工具四个语义分组；桌面保留全部功能，≤760px 以“更多”展开缩略图、旋转、下载及工作台的单页/连续、页引用、区域引用和替换 PDF。
- 移除窄屏横向滚动依赖，按钮保持固有宽度并自然换行；桌面按钮 32px，移动端工具与面板切换至少 44px。补齐 Tooltip、`aria-label`、`aria-pressed`/`aria-expanded` 和可见焦点。
- 缩放比例、适配模式、全屏状态均有明确反馈；非法页码显示有效范围。搜索显示等待、进度、命中页/总处数、无结果和错误，不再在手机端隐藏结果状态。

**Modified Files**

- `web/features/paper/PdfViewer.tsx`
- `web/features/paper/reader/PaperReaderApp.tsx`
- `web/features/paper/pdf-viewer.css`
- `web/features/paper/reader/paper-reader.css`

**Result**

Passed。翻页、页码输入、缩放、两种适配、搜索及命中跳转、旋转、缩略图、下载、全屏/退出、工作台引用插入和替换入口均真实执行；320–768px 无工具栏或页面级横向溢出，所有可见 PDF 控件位于视口内。

##### Step 3：优化 Anchor 定位反馈

**Actual Changes**

- 公开 Reader 保留既有加载中暂存，并增加“正在定位 / 已成功 / 失败原因”的可关闭反馈；成功后文本/区域高亮 2.4 秒，页锚增加整页轮廓，笔记引用继续标记 `aria-current="location"`。
- 工作台 Anchor 同样支持 PDF 加载中暂存、加载后自动定位、成功提示和页/区域高亮；加载失败、旧版哈希、越界页与渲染失败分别给出原因。
- 修复工作台延迟 Anchor 与初始阅读进度之间的真实竞态：文档加载时先同步页数，有待定位 Anchor 时不写入旧页码或执行延迟进度恢复。
- Anchor ID、引用字段、坐标结构及 `pdfHash` 比较逻辑均未改变。

**Modified Files**

- `web/features/paper/PdfViewer.tsx`
- `web/features/paper/PdfPageView.tsx`
- `web/features/paper/reader/PaperReaderApp.tsx`
- `web/features/paper/pdf-viewer.css`
- `web/features/paper/reader/paper-reader.css`

**Result**

Passed。公开页页锚、双矩形文本和页底区域均精准定位；公开页与工作台的延迟加载 Anchor 均自动完成。旧版 PDF 哈希和不存在页均被阻止并明确提示，工作台页引用与真实文本选区引用插入正常。

##### Step 4：优化移动端论文阅读

**Actual Changes**

- 提高笔记/PDF 标签的对比度与触控面积，支持方向键/Home/End；保留公开页返回笔记按钮，引用点击后自动切换 PDF。
- 两套阅读器分别保存笔记和 PDF 滚动位置。首次打开 PDF 不再把“无历史位置”当成 0 覆盖持久化页码；后续切换通过 Viewer 内部恢复接口清除旧滚动任务并瞬时恢复，避免初始定位、用户滚动与面板恢复互相覆盖。
- 隐藏面板零尺寸不参与适配计算；适应宽度值未变化时不重排滚动。新建论文默认 `scaleMode: "width"`，schema、已有文档字段和已有自定义缩放偏好不变。
- 搜索打开及 `visualViewport`/窗口高度变化时，将完整搜索区移入可视范围；采用动态视口高度、16px 手机输入框和安全区间距。

**Modified Files**

- `shared/paper-format.ts`
- `web/features/paper/PaperWorkspace.tsx`
- `web/features/paper/PdfViewer.tsx`
- `web/features/paper/reader/PaperReaderApp.tsx`
- `web/features/paper/reader/paperWorkspace.ts`
- `web/features/paper/reader/paper-reader.css`
- `web/features/paper/paper.css`
- `web/features/paper/pdf-viewer.css`
- `server/ssg/styles/paper.css`

**Result**

Passed。320、390、768px 及 390×500 短视口已检查；公开页笔记 260px/PDF 340px、工作台笔记 280px/PDF 360px 均在往返切换后恢复。手机 PDF 适应当前页宽度，搜索、旋转、更多工具和返回入口可用；公开 Reader 与工作台均完成深浅主题截图检查。

##### Step 5：论文阅读回归测试

**Actual Changes**

- 新增 `probes/probe-p03-paper-ux.mjs` 自清理 CDP 探针，使用临时 Vault、5 页临时 PDF 和本地免登录服务；覆盖公开 Reader 与工作台，结束后关闭浏览器/服务并删除临时目录。
- 在 `archive/shots/p03-2026-12-11/` 生成 14 张当前截图及 `verification-results.json`，包含 13 组布局测量、17 组交互记录；最终 `Runtime.exceptionThrown` 为 0。
- 新增分栏边界/默认值、存储拒绝回退和新论文适应宽度默认值的自动化契约；最终 `npm test` 为 159/159，通过 159、失败 0、跳过 0。
- 最终 `npm run typecheck` 与 `npm run build` 通过；构建仅有既有大 chunk 警告。

**Modified Files**

- `probes/probe-p03-paper-ux.mjs`
- `tests/paper-format.test.mjs`
- `tests/paper-ui.test.mjs`
- `archive/shots/p03-2026-12-11/*.png`
- `archive/shots/p03-2026-12-11/verification-results.json`
- `docs/tydora-ux-review.md`

**Result**

Passed。本阶段列出的关键阅读功能均有真实执行结果，截图来自最终代码并经过目检。

##### UX-014 回归修复与移动控件校准（2026-12-11 重开）

**Actual Changes**

- 本轮从已有两轮探针的中断现场继续，执行基线为 `main` / `8a93140ce44d00b95e8190c6b67d541fdc36ceba6a337d1e2ee06606aeeda927`；命令行 `git ls-remote` 失败后，通过 [GitHub 公共 API](https://api.github.com/repos/Louhc/TydoraWeb/commits/main) 核对远端 `main` 为 `4924447c7d51d37a41a3c44cb82e7427ba8866e41da3097a544ea9997f10184b`，且为本地 HEAD 的祖先。未重做或回退既有修复。
- 仅处理 P05 交接的移动重载恢复回归：两套 Viewer 在 PDF 面板隐藏或尺寸为 0 时不再消费 pending 滚动；现有 `ResizeObserver` 在面板恢复可见后重新执行目标页恢复。工作台同时把目标页加入可见渲染集合，公开 Reader 统一由可检查是否成功的 `flushPendingScroll` 清除任务，避免页码已恢复但滚动和 Canvas/文本层仍停在首页。
- 增强 `probe-p03-paper-ux.mjs`：新增公开 Reader 手机深浅主题重载第 3 页、工作台浅色重载第 2 页和深色重载第 3 页断言，要求页码、目标对齐、文本层和 Canvas 同时正确；工作台重载前通过临时 API 确认进度已经真实保存。
- 按追加反馈校准移动控件：返回笔记、非活动笔记/PDF 标签和定位反馈关闭按钮不再显示浏览器默认灰底/厚边框；非活动标签使用 0 宽透明边框与透明背景，选中标签保留 1px 激活边框，并维持 44px 触控目标和焦点样式。手机 PDF 图标统一为 18px，页码输入为 16px，总页数与缩放比例为 14px，并使用等宽数字；没有改变工具分组、功能或 Anchor 数据。
- 保留此前全部 P01–P05 工作区改动及用户已有文件；未提交、推送、部署或接触生产 Vault，未修改 orchestrator 脚本或其测试。

**Modified Files**

- `web/features/paper/PdfViewer.tsx`
- `web/features/paper/reader/PaperReaderApp.tsx`
- `web/features/paper/pdf-viewer.css`
- `web/features/paper/reader/paper-reader.css`
- `server/ssg/styles/paper.css`
- `probes/probe-p03-paper-ux.mjs`
- `archive/shots/p03-2026-12-11/*.png`
- `archive/shots/p03-2026-12-11/verification-results.json`
- `docs/tydora-ux-review.md`

**Result**

Passed。增强探针在未修复代码上真实复现工作台深色重载第 3 页超时，目标仍从第 1 页显示；修复后连续两轮完整通过。移动控件样式调整后再次完整通过，最终为 14 张截图、18 组测量、20 组交互、0 浏览器异常。最终恢复测量：公开深/浅色第 3 页均为 `scrollTop=837`、`targetTop=837`、29 个文本 span、Canvas 宽 308；工作台浅色第 2 页为 487/487、深色第 3 页为 967/967，均有 29 个文本 span、Canvas 宽 358。深浅截图已目检。最终 `npm run typecheck`、`npm run build` 通过，`npm test` 为 165/165，失败 0、跳过 0；构建仅有既有大 chunk 警告。

**Additional Findings and Deviations**

- 本阶段从中断现场继续，未重做或回退已完成工作。早期探针曾出现选择器引号、临时 PDF 对象编号及 DOM 等待返回值问题，均属于探针/fixture 修正；最终结果为干净探针完整重跑，不把中途失败记为产品通过。
- 浏览器实测发现并修复了工作台延迟 Anchor 被旧进度覆盖、隐藏面板适配重排、不可见页旧尺寸、移动工具按钮收缩和首次 PDF 面板覆盖持久化位置等问题。
- 本机 Headless Edge 拒绝原生 Fullscreen 请求后，沉浸式回退的进入/退出已验证；原生全屏仅确认发起请求，未伪记为真实原生全屏通过。真实 iOS/Android 软键盘、Safari/Firefox 和线上 Prod/Demo 未执行；完整套件中的 Prod/Demo SSG 契约测试通过。
- 所有文档与 PDF 均为临时测试数据；未批量修改历史用户文档。界面改动不改变原始 Markdown，只有明确测试“插入引用”时在临时文档中执行了预期编辑。
- UX-014 重开调查中，原 P03 探针曾在未修复代码上偶然通过一次，说明原有首次面板恢复断言存在时序空档，未据此判定问题消失。增强探针早期还出现 API 响应字段、鼠标 hover 背景和透明边框的夹具/断言错误，均修正后重跑；最终通过不依赖这些中途失败。
- 本次只重跑 P03 探针，没有执行或改写 P05；P05 的整体探针与最终状态须在 P05 自身复验后更新。

**Unresolved Issues**

- P03 范围内无已知未解决功能问题。真实软键盘、原生全屏、其他浏览器和线上环境验证限制交由 P05 按环境条件补验；P05 整体探针本次 Not Run。

#### 4.3.6 Testing and Verification

  Test                    Result    Notes
  ----------------------- --------- ------------------------------------------------------------
  桌面双栏布局            Passed    1024/1440px 并排、最小宽度与独立滚动；1024px 无局部横向溢出
  分栏拖动                Passed    鼠标拖动、左边界、方向键、双击/Home 与偏好恢复
  PDF 页面导航            Passed    上一页/下一页、页码输入、缩略图跳页及非法页码反馈
  PDF 缩放与适配          Passed    放大、自定义状态、适应页面/宽度、旋转及当前页真实尺寸
  PDF 搜索                Passed    全文搜索、文本高亮、命中页/总处数、结果循环与关闭
  PDF 全屏                Passed    Headless Edge 原生请求被拒后，沉浸式回退进入/退出与按钮状态正常
  Anchor 精准定位         Passed    页锚、双矩形文本、页底区域、移动切换、延迟加载及成功反馈
  PDF 版本校验            Passed    公开/工作台旧版哈希阻止定位；越界页提示；存储键按哈希隔离
  移动端面板切换          Passed    公开 260/340px、工作台 280/360px 滚动恢复；首次打开不覆盖进度
  UX-014 移动重载恢复     Passed    公开深浅第 3 页、工作台浅第 2/深第 3 页均对齐且有文本层/Canvas
  移动端 PDF 操作         Passed    320/390/768px、44px 触控目标、更多工具、搜索、旋转与适配
  移动控件视觉一致性      Passed    返回/标签/关闭无默认灰底厚框；18px 图标、16/14px 数字及透明边框实测
  小视口搜索              Passed    390×500 模拟可视区收缩后完整搜索区可见；真实软键盘 Not Run
  阅读状态持久化          Passed    桌面刷新恢复第 3 页、自定义缩放和 46% 分栏；手机重载真实滚动/渲染恢复；损坏/拒绝存储回退默认
  深色与浅色主题          Passed    公开桌面/移动及工作台移动深浅主题截图和布局检查
  引用插入                Passed    工作台页 Anchor 与真实文本选区 Anchor 均插入临时笔记成功
  类型检查                Passed    `npm run typecheck`
  项目构建                Passed    `npm run build`；仅既有大 chunk 警告
  自动化测试              Passed    `npm test`：165/165，失败 0，跳过 0
  浏览器探针              Passed    UX-014 修复后两轮及最终样式轮均通过；14 张截图、18 组测量、20 组交互、0 异常
  真机与其他浏览器        Not Run   未验证真实 iOS/Android 软键盘、Safari/Firefox 和原生全屏
  线上 Prod/Demo          Not Run   未部署；仅通过本地测试及 Prod/Demo SSG 契约

#### 4.3.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 桌面双栏与分栏持久化、分组 PDF 工具栏、完整窄屏操作、Anchor 等待/成功/失败反馈、页/区域高亮、移动滚动恢复、首启进度保护、搜索短视口适配、状态校验与回退；重开后修复 UX-014 隐藏面板消费滚动任务问题，并校准返回、标签、关闭、图标和数字样式。最终 165 项测试、类型检查、构建及 14 张截图/18 组测量/20 组交互的浏览器验收通过。
-   **Remaining:** P03 无未完成实施项。真实软键盘、原生全屏、Safari/Firefox、线上 Prod/Demo 及 P05 整体探针本次未执行，留待 P05 自身复验。
-   **Handoff:** Anchor 数据结构、PDF 哈希校验、版本隔离存储键及论文存储 schema 均保持不变。UX-014 已在 P03 真实浏览器范围通过；P05 随后独立重跑集成探针并确认修复，整体验收已转为 Completed。

------------------------------------------------------------------------

### 4.4 Phase P04：写作工作台 UX 优化

> **Status:** Completed
>
> **Dependencies:** P01

#### 4.4.1 Objectives and Scope

改善 TydoraWeb
写作工作台的日常使用效率，重点关注顶部工具栏、格式工具栏、文件树、右侧工作栏和新建文章流程。

写作工作台已经具备较多功能，本阶段的重点不是增加功能，而是让已有功能更容易发现、更容易理解、更容易操作。

**包含：**

-   顶部工具栏。
-   保存状态反馈。
-   编辑模式切换。
-   格式工具栏。
-   文件树。
-   右侧搜索、大纲和文档属性面板。
-   新建文章流程。
-   普通文章与论文笔记类型选择。
-   自定义模板管理入口。
-   桌面和移动端布局。

**不包含：**

-   重写编辑器。
-   改变 `.tydora` 文档格式。
-   删除现有编辑能力。
-   改变自动保存机制的业务语义。
-   重新引入多个预设模板。
-   修改安全鉴权流程。

#### 4.4.2 Investigation

重点检查：

-   `web/dashboard.tsx`
-   `web/features/toolbar/HeaderBar.tsx`
-   `web/features/toolbar/FormatToolbar.tsx`
-   `web/features/sidebar/Sidebar.tsx`
-   `web/features/inspector/RightDrawer.tsx`
-   `web/features/composer/NewArticleView.tsx`
-   `web/features/settings/SettingsModal.tsx`
-   `web/features/paper/PaperWorkspace.tsx`
-   相关 CSS、布局 Hook 和状态管理模块。

重点审计：

1.  保存状态是否容易理解。
2.  标题编辑入口是否容易发现。
3.  预览、源码模式和编辑模式是否容易区分。
4.  发布操作是否具有合理的视觉优先级。
5.  格式工具栏是否过于拥挤。
6.  低频功能是否占据过多空间。
7.  文件树的当前选中状态是否清楚。
8.  搜索、大纲和文档属性是否容易找到。
9.  新建文章流程是否存在不必要的操作步骤。
10. 移动端是否存在过小的点击区域或拥挤的工具栏。

#### 4.4.3 Technical Design

**A. 顶部工具栏**

-   清楚表达当前文档和编辑状态。
-   保存中、未保存、保存失败和已保存状态必须可区分。
-   保存失败时应提供明确的重试入口。
-   标题编辑应容易发现。
-   编辑模式切换应具有清晰的当前状态。
-   预览入口与正式发布入口应有合理区分。
-   移动端不能仅依靠小圆点表达保存状态。

**B. 格式工具栏**

按照使用频率和功能关系进行整理。

建议优先展示：

-   加粗、斜体等常用行内格式。
-   标题。
-   列表。
-   引用。
-   代码。
-   链接。

其他功能可根据实际使用频率分组或放入下拉菜单。

要求：

-   保留现有格式能力。
-   保留快捷键。
-   保留当前选中格式的状态反馈。
-   Tooltip 统一。
-   Popover 不应超出屏幕或遮挡重要编辑内容。
-   窄屏下应有合理的工具布局。

**C. 文件树**

-   当前选中文档必须明显。
-   文件夹层级应易于理解。
-   文件和文件夹操作入口应合理分布。
-   搜索、排序、置顶和上下文菜单应保持一致。
-   空文件夹应有清楚提示。
-   移动端应避免文件树操作与编辑区域冲突。
-   不应把所有操作都隐藏在右键菜单中。

**D. 右侧工作栏**

检查搜索、大纲和文档属性三个主要区域：

-   标签切换清晰。
-   当前活动标签明显。
-   搜索结果容易浏览。
-   大纲跳转反馈清楚。
-   文档属性布局合理。
-   面板收起和恢复行为一致。
-   移动端关闭入口明显。

**E. 新建文章流程**

默认使用空白模板，只提供用户自定义模板。

普通文章和论文笔记的类型选择应清晰。

新建流程应处理：

-   标题输入。
-   slug 自动生成。
-   文件夹选择。
-   自定义目录创建。
-   普通文章/论文笔记类型。
-   自定义模板选择。
-   论文 PDF 上传。
-   创建失败反馈。
-   取消与返回。

要求：

-   不要让用户在创建文章前面对大量无关设置。
-   标题与 slug 的关系应容易理解。
-   修改标题时，不应意外覆盖用户已经手动编辑的 slug。
-   论文笔记类型和 PDF 上传要求应清晰。
-   创建完成后应顺畅进入编辑状态。

#### 4.4.4 Implementation Plan

##### Step 1：优化顶部工具栏

**Objective**

提高保存状态、编辑状态和主要操作的可理解性。

**Implementation**

-   调整工具栏布局和层级。
-   优化保存状态展示。
-   优化标题编辑入口。
-   优化预览与发布入口。
-   检查不同宽度下的布局。

**Expected Result**

用户可以快速判断当前文档状态并找到主要操作。

**Completion Criteria**

各保存状态清晰，主要操作入口可发现。

##### Step 2：优化格式工具栏

**Objective**

降低工具栏的认知负担。

**Implementation**

-   按使用频率重新组织工具。
-   统一按钮尺寸和 Tooltip。
-   优化下拉菜单和 Popover。
-   保留全部现有格式操作。

**Expected Result**

常用操作更容易找到，低频操作不会过度占据空间。

**Completion Criteria**

现有格式功能均可使用，工具栏在窄屏下仍可操作。

##### Step 3：优化文件树和右侧工作栏

**Objective**

提高文档导航和辅助面板的操作效率。

**Implementation**

-   优化当前选中状态。
-   调整文件夹和文档操作入口。
-   优化搜索、大纲和属性标签。
-   完善空状态和移动端布局。

**Expected Result**

用户能够更容易找到文档并使用辅助面板。

**Completion Criteria**

主要操作入口清楚，文件树和面板状态一致。

##### Step 4：优化新建文章流程

**Objective**

降低创建文章的操作成本。

**Implementation**

-   检查普通文章和论文笔记创建流程。
-   优化标题、slug 和目录输入。
-   保持空白模板为默认选项。
-   仅显示用户自定义模板。
-   优化 PDF 上传和错误反馈。
-   检查创建成功后的编辑器切换。

**Expected Result**

用户能够快速创建普通文章或论文笔记。

**Completion Criteria**

新建流程清楚、步骤合理，默认空白模板行为符合要求。

##### Step 5：工作台回归测试

**Objective**

确保界面改动没有影响原有编辑能力。

**Implementation**

测试自动保存、手动保存、编辑模式切换、格式工具、文件树、搜索、大纲、模板和文章创建。

**Expected Result**

主要写作流程正常。

**Completion Criteria**

关键操作均通过真实测试。

#### 4.4.5 Execution Report

> 本阶段于 2026-12-11 完成实施与本地验收。执行基线为 `main` / `4924447c7d51d37a41a3c44cb82e7427ba8866e41da3097a544ea9997f10184b`；命令行 `git ls-remote` 失败后，通过 [GitHub 公共 API](https://api.github.com/repos/Louhc/TydoraWeb/commits/main) 核对远端 `main` 为 `418ae79d70ae4787d1a28196bc043362fc0c9419a8a7c4854bd7d4f9219a701a`，且为本地 HEAD 的祖先。P04 目标文件在开始前均无未提交修改；保留了 P01–P03 及其他既有工作区改动，未提交、推送、部署或接触生产 Vault。

##### Step 1：优化顶部工具栏

**Actual Changes**

- 顶栏按侧栏开关、保存状态、当前文档和主要操作重新分区。保存中、已保存、未保存、保存失败均始终显示文字与不同图标，不再在手机端退化为小圆点；未保存可立即保存，失败状态显示“保存失败 · 重试”。
- 当前 H1 派生标题与备用标题输入分层展示，输入前增加可见编辑图标和标签，保留“H1 优先、此处不改路径”的说明。即时/源码按钮始终保留文字，补齐 `aria-pressed`、禁用态和侧栏 `aria-expanded`。
- 预览使用描边次级按钮，正式发布使用强调色主按钮；未发布时预览进入博客首页，已发布时进入当前公开文章。发布中、重新发布和只读禁用状态均明确。
- 修复手动保存无论服务端结果如何都提示“已保存”的反馈错误；现在只有 `flushSave()` 成功才提示成功，失败会提示使用顶部重试。自动保存状态机、防抖和写回语义未改。
- 桌面使用单行四区网格；900px 以下使用抽屉布局，手机顶栏两行，≤380px 将主要操作独立成行并禁止文字竖排。

**Modified Files**

- `web/features/toolbar/HeaderBar.tsx`
- `web/dashboard.tsx`
- `web/state/useSidebarLayout.ts`
- `web/web.css`

**Result**

Passed。四种保存状态、标题编辑、模式选中、预览与发布均经 SSR 契约或真实浏览器验证；320、390、768、1280、1440px 无页面级或顶栏横向溢出，320px 的文字竖排已在最终截图中消除。

##### Step 2：优化格式工具栏

**Actual Changes**

- 主工具栏保留 12 个直接入口：加粗、斜体、删除线、行内代码、标题、三种列表、引用、代码块、超链接和“更多格式”。
- 图片、表格、行内/块级公式、下划线、文字颜色、高亮和 Ruby 注音全部移入“更多格式”，没有删除命令、快捷键或激活状态追踪。
- 统一按钮尺寸、Tooltip、焦点样式及下拉 `aria-expanded`；桌面按钮 32px，手机主要工具 40px。工具栏在所有宽度自然换行，不再依靠无提示的横向滚动。
- Popover 使用 Portal，并按实际尺寸夹取水平/垂直位置；空间不足时优先翻转到触发器上方，设置动态视口最大高度和内部滚动。Tooltip 同步限制在可视区内。

**Modified Files**

- `web/features/toolbar/FormatToolbar.tsx`
- `probes/probe-toolbar-active.mjs`：让既有激活态探针覆盖更多菜单内的低频格式。

**Result**

Passed。真实浏览器逐项执行全部主工具与更多菜单命令，包括真实图片上传和各对话框确认；既有探针另验证加粗、斜体、标题、代码、颜色、高亮、下划线、列表和引用随光标正确点亮。

##### Step 3：优化文件树和右侧工作栏

**Actual Changes**

- 当前文章使用强调色背景、左侧竖条、`data-active` 和 `aria-current="page"`，与普通多选态分离；文件夹保留层级引导线、数量、展开语义和明确空目录提示。
- 文章筛选增加标签、清空按钮和更明确占位文案；保留排序、定位、展开/折叠、批量操作和右键能力。手机端文章“更多”实际点击区域至少 44px，文件夹新增可见的新建与更多按钮，并提供菜单关闭后的焦点归还。
- 文件树/右栏在 900px 以下默认收起且互斥，遮罩、明显关闭按钮和 Escape 行为一致；进入新建页继续收起辅助面板，避免覆盖表单。
- 右侧搜索/大纲/文档标签补齐关联 ID、tabpanel、roving tabindex 和方向键/Home/End；搜索计数增加 live region，命中行扩大点击区域。大纲点击后显示 `aria-current="location"` 与强调样式。
- 为右栏标签外部存储补充同值 server snapshot，便于契约渲染验证，不改变客户端标签索引行为。

**Modified Files**

- `web/features/sidebar/Sidebar.tsx`
- `web/features/inspector/RightDrawer.tsx`
- `web/features/inspector/GlobalSearchPanel.tsx`
- `web/state/useSidebarLayout.ts`
- `web/dashboard.tsx`
- `web/web.css`

**Result**

Passed。文件树筛选、A→Z/Z→A、空文件夹、当前选择、右键置顶/取消置顶均真实执行并核对 API；右栏键盘切标签、搜索命中、大纲定位和文档属性通过。手机左右抽屉不会同时覆盖编辑区，关闭入口至少 44px。

##### Step 4：优化新建文章流程

**Actual Changes**

- 默认普通文档与空白模板增加明确选中态；仅列出用户自定义模板，保留模板预览、内联新建和“管理模板”入口，没有重新引入预设模板。
- 标题增加可见字段标签，保留 H1/备用标题/文件名优先级预览。标题自动生成 slug，手动编辑后不会被后续标题覆盖，“恢复跟随标题”可显式恢复联动。
- 修复从 `notes` 进入 `notes/deep` 时下拉值被拼成 `notes/notes/deep` 的实际路径错误；目录行支持窄屏换行，自定义目录增加非法路径内联错误，支持多层目录创建。
- 论文/PDF 区域明确可选及稍后上传能力，非法扩展名或 MIME 给出 `role="alert"`；已选文件显示名称和大小并可移除。
- 创建请求失败时保留全部输入，在表单内显示可重试错误，不再只依赖短暂 Toast；提交中防止重复创建，成功后沿用自动聚焦正文的切换流程。

**Modified Files**

- `web/features/composer/NewArticleView.tsx`
- `web/dashboard.tsx`

**Result**

Passed。普通空白、自定义 H1 模板、slug 手动保护/恢复、模板管理、失败重试、嵌套目录、自定义多层目录和论文 PDF 创建均通过真实 API 与编辑器切换验证；论文最终包含 PDF URL/hash 并进入双栏工作区。

##### Step 5：工作台回归测试

**Actual Changes**

- 新增 `tests/workspace-ux.test.mjs` 5 项契约，覆盖顶部四状态、格式分组、移动树、右栏标签和新建目录/空白默认；相关既有 UI、移动无障碍、论文与浮层测试均通过。
- 新增 `probes/probe-p04-workspace-ux.mjs` 自清理 CDP 探针，使用临时 Vault、临时管理员凭据、模板、图片和 PDF；最终输出 14 张当前代码截图、11 组布局测量、13 组交互记录，浏览器 `Runtime.exceptionThrown` 为 0。
- 主探针覆盖保存失败与重试、自动/手动保存、模式往返 Markdown/Revision 不变、全部格式、文件树、右栏、普通/论文创建、发布/预览、320–1440px 和深浅主题；同一份临时数据还启动 `/demo` 复核默认新建行为。
- 既有 `probes/probe-p04-new-article.mjs` 再次通过，覆盖标题来源、模板、自动保存、Revision 防覆写、搜索及发布/取消发布；更新后的 `probe-toolbar-active.mjs` 通过 10 组光标场景。
- 最终 `npm run typecheck`、`npm run build` 通过；`npm test` 为 164/164，通过 164、失败 0、跳过 0。构建仅有既有大 chunk 警告。

**Modified Files**

- `tests/workspace-ux.test.mjs`
- `probes/probe-p04-workspace-ux.mjs`
- `probes/probe-toolbar-active.mjs`
- `archive/shots/p04-2026-12-11/*.png`
- `archive/shots/p04-2026-12-11/verification-results.json`
- `docs/tydora-ux-review.md`

**Result**

Passed。本 Phase 要求的关键写作流程均有真实执行结果，最终截图经过目检；测试服务、浏览器和临时 Vault 均由探针关闭/删除。

**Additional Findings and Deviations**

- 修复了 P01 未单独识别的嵌套目录下拉重复拼接和手动保存假成功反馈；未修改自动保存业务语义、原始 Markdown 序列化、`.tydora` schema、发布边界或鉴权模块。
- 早期综合探针把本地 `noAuth` 访客当作可上传 PDF 的管理员，真实服务端按既有 Demo 规则返回 403。最终主流程使用临时管理员凭据完成 PDF 测试，另以 `/demo` 访客实例验证界面一致性；没有为通过测试而修改权限规则。
- 早期探针运行出现 DOM 等待返回值、CodeMirror 多行文本、复合按钮文案和 URL 编码等夹具/选择器问题，均修正后完整重跑。早期双扩展名截图已删除，正式结果只保留 `.png`。
- 论文创建的早期探索运行曾间歇出现一次 Revision 409；最终连续三次完整流程未再出现，其中最后两次加入“任何 409 即失败”的明确断言并通过。未把早期日志伪记为已通过，也未在无法复现时擅自改动保存机制。

**Unresolved Issues**

- 本阶段范围内无已知未解决功能问题。真实 iOS/Android 软键盘、Safari/Firefox 和线上 Prod/Demo 未执行，交由 P05 按环境条件补验；本地 Prod 根路径与 Demo `/demo` 路径已验证。

#### 4.4.6 Testing and Verification

  Test             Result    Notes
  ---------------- --------- ------------------------------------------------------------
  顶部工具栏布局   Passed    桌面及 320/390px 手机；900px 以下互斥抽屉，无横向溢出或文字竖排
  保存状态         Passed    保存中、未保存、失败、成功均有文字；失败未落盘，重试后真实写回
  编辑模式切换     Passed    即时/源码当前态清晰；往返后 Markdown 与 Revision 逐值不变
  格式工具栏       Passed    12 个直接入口与 8 项更多格式全部执行；激活态、Tooltip、Popover 边界通过
  文件树操作       Passed    当前项、筛选、双向排序、空目录、置顶/取消、上下文菜单及触控目标
  右侧工作栏       Passed    键盘标签切换、全文搜索、大纲定位反馈、文档属性、收起与移动关闭
  普通文章创建     Passed    空白默认、自定义模板、slug 保护/恢复、目录、失败重试及编辑切换
  论文笔记创建     Passed    类型选择、非法 PDF 提示、真实上传、URL/hash 写回及论文工作区
  移动端工作台     Passed    320/390/768px、新建页、格式换行、更多浮层、文件树和右栏深浅主题
  Prod/Demo 行为   Passed    同一临时数据下根路径与 `/demo` 本地实例一致；线上环境 Not Run
  类型检查         Passed    `npm run typecheck`
  项目构建         Passed    `npm run build`；仅既有大 chunk 警告
  自动化测试       Passed    `npm test`：164/164，失败 0，跳过 0
  浏览器探针       Passed    14 张截图、11 组测量、13 组交互、0 运行时异常；另有既有新建和激活态探针
  真机与其他浏览器 Not Run   未验证真实软键盘、iOS/Android、Safari/Firefox
  线上 Prod/Demo   Not Run   未部署、未访问生产 Vault；仅验证本地两种 basePath 和既有测试契约

#### 4.4.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 顶部状态与操作层级、全宽可读保存反馈、标题编辑、模式切换、预览/发布、格式分组与浮层、文件树和右栏、移动/平板互斥布局、新建普通/论文流程；新增 5 项自动化测试和自清理综合探针，最终 164 项测试、类型检查、构建及真实浏览器验收通过。
-   **Remaining:** 本阶段无未完成实施项。真实移动软键盘、Safari/Firefox 和线上 Prod/Demo 回归留待 P05；早期未复现的间歇 409 风险及最终断言结果已如实记录。
-   **Handoff:** 保留全部编辑能力、快捷键、自动保存状态机、原始 Markdown、文档格式、模板机制和发布边界。P05 继续做架构评估、跨模块与部署环境整体验收，不在本阶段提前实施。

------------------------------------------------------------------------

### 4.5 Phase P05：动态应用架构评估与整体验收

> **Status:** Completed
>
> **Dependencies:** P02、P03、P04

#### 4.5.1 Objectives and Scope

本阶段完成两项工作：

1.  对当前公开博客架构进行技术评估，判断是否值得改为动态应用。
2.  对前面各阶段的修改进行集成测试、回归测试和最终验收。

动态架构评估只形成报告，不执行架构迁移。

**包含：**

-   SSG + React Islands 架构分析。
-   Node.js SSR + React Islands 可行性分析。
-   完整 React SPA 可行性分析。
-   SEO、性能、缓存、发布机制和维护成本比较。
-   现有部署结构分析。
-   整体功能回归。
-   浏览器截图对比。
-   最终交付报告。

**不包含：**

-   直接将公开博客改造成 SSR。
-   直接将公开博客改造成 SPA。
-   未经确认修改生产部署配置。
-   改变正式发布机制。

#### 4.5.2 Investigation

当前已知架构基线（必须重新核实）：

  模块             当前实现
  ---------------- ------------------------------
  写作工作台       React 19 SPA
  服务端           Node.js HTTP 服务及 REST API
  文档存储         `.tydora` 文件与 Vault
  普通公开博客     SSG 静态 HTML
  论文笔记阅读器   SSG + React Island
  静态资源         独立 CSS、JS、PDF 等资源
  部署             Caddy、Nginx 与 Node.js

需要进一步确认：

-   `server/index.mjs` 的实际路由组织。
-   SSG 构建和发布调用关系。
-   `.tydora` 文档的读取和保存机制。
-   正式发布时静态页面如何生成。
-   Nginx 和 Caddy 的路由与静态资源配置。
-   Demo 和 Prod 的部署差异。
-   搜索索引的生成方式。
-   论文笔记页面及 PDF 资源的发布方式。

重点分析保存草稿与正式发布的边界。

当前系统中保存文档和正式发布是两个不同操作。动态化方案必须保留这一语义，不能让未发布的修改自动对公开访客可见。

#### 4.5.3 Technical Design

##### A. 方案 A：继续使用 SSG + React Islands

**基本方案**

继续由服务端生成公开页面 HTML，复杂交互通过独立 React Island
或轻量脚本实现。

**优点**

-   静态 HTML 首屏加载快。
-   SEO 友好。
-   部署和缓存简单。
-   普通文章不需要加载完整 React 应用。
-   当前实现已经具备基础。
-   改造成本低。

**局限**

-   页面内容更新需要重新构建或更新静态资源。
-   实时个性化数据需要额外 API。
-   复杂页面交互需要维护 Island 与静态模板之间的接口。

**评估重点**

判断当前交互需求是否真的超出了 SSG + Islands 的能力范围。

##### B. 方案 B：Node.js SSR + React Islands

**基本方案**

由 Node.js 根据请求实时生成 HTML，复杂交互继续使用 React Islands。

**优点**

-   可根据请求生成不同内容。
-   可以支持动态数据和个性化页面。
-   SEO 仍然可以保持良好。
-   可以逐步引入，而不必一次性重写所有页面。

**局限**

-   需要增加服务端页面路由和渲染能力。
-   需要设计缓存和失效策略。
-   增加服务端运行和维护负担。
-   需要严格处理草稿与正式发布的内容边界。
-   可能增加首屏响应时间和服务器资源消耗。

**评估重点**

判断哪些页面确实需要请求时动态生成，以及是否可以仅对特定页面采用 SSR。

##### C. 方案 C：完整 React SPA

**基本方案**

公开博客也采用完整 React 客户端应用，页面数据通过 API 获取。

**优点**

-   页面切换和状态管理更加灵活。
-   复杂交互更容易集中实现。
-   可以构建更接近知识管理软件的交互体验。

**局限**

-   需要重写公开前台的大量模板和组件。
-   JavaScript 资源体积可能增加。
-   首屏加载和 SEO 需要额外处理。
-   需要设计 API 驱动的页面数据模型。
-   静态内容缓存和部署方式会发生变化。
-   改造成本较高。

**评估重点**

判断公开博客是否真的需要完整 SPA 的交互能力，还是仅需局部动态组件。

##### D. 必须比较的维度

  维度             SSG + Islands   SSR + Islands   React SPA
  ---------------- --------------- --------------- -----------
  首屏性能         评估            评估            评估
  SEO              评估            评估            评估
  页面切换         评估            评估            评估
  动态数据         评估            评估            评估
  缓存复杂度       评估            评估            评估
  服务器负担       评估            评估            评估
  开发成本         评估            评估            评估
  维护成本         评估            评估            评估
  发布流程兼容性   评估            评估            评估
  现有代码复用     评估            评估            评估

不得只给出主观评分。每项判断必须结合当前项目实现和实际需求解释。

##### E. 发布机制约束

无论最终推荐哪种架构，都必须保留：

1.  保存草稿与正式发布的明确区分。
2.  未发布文档不得自动暴露。
3.  正式发布后公开内容应具有明确版本。
4.  缓存只能在符合发布语义时更新。
5.  取消发布后公开页面应正确失效。
6.  PDF 和其他资源的公开访问规则保持一致。
7.  Prod 和 Demo 的既有行为不能被无意改变。

如果采用
SSR，应明确是否使用独立的已发布内容快照，以及如何进行缓存和失效。

##### F. 最终架构建议

形成报告 `docs/ux-dynamic-architecture-evaluation.md`，至少包括：

-   当前架构图。
-   当前页面请求与发布流程。
-   三种方案的架构图或流程图。
-   技术优缺点。
-   关键模块改造范围。
-   性能和 SEO 分析。
-   缓存策略分析。
-   发布机制兼容性分析。
-   改造成本与维护成本。
-   推荐方案。
-   不推荐方案及理由。
-   未来何种需求出现时值得迁移。
-   如果未来迁移，建议的阶段和顺序。

不得将"服务器可以运行动态应用"直接等同于"网站应该改为动态应用"。

#### 4.5.4 Implementation Plan

##### Step 1：分析当前架构与发布机制

**Objective**

准确理解当前 SSG、API、Vault 和正式发布流程。

**Implementation**

-   追踪页面生成和访问路径。
-   追踪保存与发布操作。
-   检查 Nginx、Caddy 和 Node.js 配置。
-   检查 Demo 和 Prod 的差异。
-   绘制当前架构和数据流。

**Expected Result**

形成可靠的当前架构说明。

**Completion Criteria**

能够清楚说明普通文章和论文笔记从保存到公开访问的完整流程。

##### Step 2：比较三种架构方案

**Objective**

判断是否需要从 SSG 向动态应用演进。

**Implementation**

-   分析 SSG + Islands。
-   分析 SSR + Islands。
-   分析完整 SPA。
-   对比性能、SEO、成本、缓存和发布机制。
-   根据实际需求给出推荐。

**Expected Result**

形成完整的动态架构评估报告。

**Completion Criteria**

报告覆盖全部规定维度，结论有项目代码和实际需求作为依据。

##### Step 3：整体集成测试

**Objective**

验证各 UX 改造阶段之间没有冲突。

**Implementation**

-   检查公开博客。
-   检查论文笔记。
-   检查写作工作台。
-   检查 Prod 和 Demo。
-   检查深色与浅色主题。
-   检查主要响应式断点。

**Expected Result**

各模块协同正常。

**Completion Criteria**

没有未解决的高优先级回归问题。

##### Step 4：最终视觉验收

**Objective**

确认实际视觉效果符合设计目标。

**Implementation**

-   重新生成关键页面截图。
-   与 P01 基线进行对比。
-   检查桌面、平板和手机。
-   检查主要交互状态。
-   记录尚未解决的问题。

**Expected Result**

形成完整的修改前后视觉对比。

**Completion Criteria**

截图真实反映最终代码，所有重要视觉问题均有处理结论。

##### Step 5：更新最终交付报告

**Objective**

完整记录本次任务实际交付内容。

**Implementation**

-   更新每个 Phase 的状态。
-   补充实际修改文件。
-   补充测试结果。
-   记录架构评估报告。
-   整理遗留问题。

**Expected Result**

本文档完整反映实际工作。

**Completion Criteria**

计划、执行记录、测试结果和最终状态一致。

#### 4.5.5 Execution Report

> 本阶段于 2026-12-11 执行。初次基线为 `main` / `4924447c7d51d37a41a3c44cb82e7427ba8866e41da3097a544ea9997f10184b` 加 P01–P04 的未提交改动；保留了所有既有工作区修改，未提交、推送、部署或接触生产 Vault。架构评估与大部分回归当时已完成，但 UX-014 使整体验收未通过，因此当时状态为 Blocked。
>
> **UX-014 修复后复验：** 本轮从既有中断现场继续，基线为 `main` / `8a93140ce44d00b95e8190c6b67d541fdc36ceba6a337d1e2ee06606aeeda927`；命令行 `git ls-remote` 失败后，通过 GitHub 公共 API 核对远端 `main` 与本地 HEAD 一致。审计 P03 修复后，重新执行 P05、P02、P03、P04 及辅助探针，并重跑类型检查、构建、166 项自动化和全部 17 张 P05 截图目检。UX-014 的三组独立恢复断言均已通过，未发现新的高优先级回归，最终状态转为 Completed。以下初次失败记录保留为历史证据。

##### Step 1：分析当前架构与发布机制

**Actual Changes**

- 追踪了 `server/index.mjs` 的资产、API、编辑器和本地静态文件分发，以及 `routes/system.mjs`、`routes/notes.mjs`、`vault.mjs`、`ssg/builder.mjs` 的真实调用关系。
- 核实保存只写当前 `.tydora`、递增 revision/docId 乐观锁版本并更新工作台全文索引，不调用 SSG；正式发布先由工作台 `flushSave()`，再由 `POST /api/publish` 设置 `published` 并写公开静态产物。
- 核实单篇发布会写目标文章、相邻文章与索引页；取消发布删除目标 HTML 并重建索引页。普通文章使用完整静态 HTML，论文页通过 manifest 挂载独立 React Reader Island。
- 区分了两种搜索：公开页使用 SSG 内嵌的已发布标题/摘要/标签索引；工作台使用服务端全 Vault 增量全文索引。
- 核实 PDF 以 `paperId + sha256` 存储，Node 本地分支支持 Range，部署由 Nginx 静态处理；Caddy → Nginx → 静态目录/双 Node 实例以及 Prod/Demo 的目录、basePath 和鉴权差异均已记录。

**Modified Files**

- `docs/ux-dynamic-architecture-evaluation.md`
- `docs/tydora-ux-review.md`

**Result**

Passed。报告包含当前架构图、页面请求流程、普通文章与论文从保存到公开访问的完整链路，以及发布版本和资源边界。

##### Step 2：比较三种架构方案

**Actual Changes**

- 形成 SSG + Islands、Node.js SSR + Islands、完整 React SPA 三种架构/流程图，并逐项比较首屏、SEO、页面切换、动态数据、缓存、服务器负担、开发/维护成本、发布兼容性和代码复用。
- 明确 SSR 不得直接读取当前 Vault；未来若采用，应先建立独立已发布快照、publishedRevision/release ID 和按发布事件失效的缓存。
- 当前推荐继续 SSG + React Islands；不推荐为阅读型公开博客直接改全量 SSR 或 SPA。列出实际迁移触发条件、关键模块改造范围和未来分阶段顺序。
- 记录当前实现的架构限制：发布元数据与文件输出非事务、没有 publishedRevision/release ID、单篇发布仍读取并渲染全部已发布文章、每页重复内嵌公开索引、取消发布不立即重建相邻文章。上述仅为评估结论，未作为已实施技术变化。

**Modified Files**

- `docs/ux-dynamic-architecture-evaluation.md`

**Result**

Passed。报告覆盖全部规定维度，判断均连接到当前代码、部署配置和本次真实 UX 需求。

##### Step 3：整体集成测试

**Actual Changes**

- 最终代码执行 `npm run typecheck`、`npm run build` 和 `npm test`：类型检查与构建通过，自动化 164/164，通过 164、失败 0、跳过 0；构建只有既有大 chunk 警告。
- 重跑 `probe-p02-blog-ux.mjs`：通过，21 张当前截图、9 个首页宽度、5 个文章宽度、0 浏览器异常。
- 重跑 `probe-p04-workspace-ux.mjs`：通过，14 张当前截图、11 组测量、13 组交互；`probe-p04-new-article.mjs` 通过新建、自动保存、Revision、防覆写、发布/取消发布，`probe-toolbar-active.mjs` 通过 10 组格式激活态。
- `probe-p03-paper-ux.mjs` 连续两次在“工作台深色 PDF 与首次面板进度恢复”超时，未记为通过。
- 新增 `probe-p05-integration.mjs`，以完全临时的 Prod/Demo Vault、静态目录和 PDF 验证：未发布草稿 404 且不进入首页/公开索引；普通文章与论文保存后公开内容保持旧版；显式重新发布才更新；取消发布后目标 404 且公开索引移除；PDF Range 206 与 immutable；本地 Prod/Demo 行为一致；公开 Anchor 可直接精准定位。
- P05 探针在重载前先确认工作台第 3 页已真实写入临时 `.tydora` 且界面为“已保存”，排除了“仅因未等待保存”的解释。初次执行稳定发现 UX-014，探针以非零状态结束并保留全部测量，未放宽为通过。

**复验 Actual Changes**

- 在 `8a93140` 加全部未提交 UX 改动的最终工作区执行 `npm run typecheck && npm run build && npm test`：类型检查与构建通过，自动化 166/166，通过 166、失败 0、跳过 0；构建只有既有大 chunk 警告。
- `probe-p05-integration.mjs` 完整通过：17 张重新生成的截图、14 组测量、0 浏览器异常、0 回归；草稿隔离、保存不公开、显式重发布、取消发布、PDF Range/immutable、本地 Prod/Demo 和公开 Anchor 全部再次通过。
- UX-014 独立测量已关闭：公开 Reader 深色重载第 2 页为 `scrollTop=407`、`targetTop=423`、27 个文本 span、Canvas 宽 308，`targetAligned=true`；工作台浅色/深色第 3 页均为 `scrollTop=967`、`targetTop=967`、27 个文本 span、Canvas 宽 358，且目标可见。
- 复跑 `probe-p03-paper-ux.mjs`：14 张截图、18 组测量、20 组交互、0 异常；复跑 `probe-p02-blog-ux.mjs`：21 张截图、9 个首页宽度、5 个文章宽度、0 异常；复跑 `probe-p04-workspace-ux.mjs`：14 张截图、11 组测量、13 组交互。
- `probe-p04-new-article.mjs` 再次通过新建、自动保存、Revision、防覆写、发布/取消发布；其中一次预期 Revision 409 被探针用于防覆写验证，最终流程通过。`probe-toolbar-active.mjs` 再次通过 10 组格式激活态。
- 所有探针使用独立临时 Vault、静态目录、PDF 与浏览器 profile，结束时关闭服务/浏览器并清理临时目录；未修改生产 Vault 或历史用户文档。

**Modified Files**

- `probes/probe-p05-integration.mjs`
- `archive/shots/p05-2026-12-11/verification-results.json`
- `docs/tydora-ux-review.md`

**Result**

初次执行 Failed：公开博客、普通工作台和发布边界通过，但论文移动重载恢复存在核心回归（历史记录）。**修复后复验 Passed**：P02–P05 与辅助探针全部通过，没有未解决的高优先级回归问题。

##### Step 4：最终视觉验收

**Actual Changes**

- 在最终代码与临时数据上生成 17 张 P05 截图，覆盖首页/普通文章/公开论文/工作台的手机 390px、平板 768/1024px、桌面 1440px，以及深浅主题、公开 Anchor、Demo 首页和移动工作区。
- 与 P01 基线逐项目检：移动导航不再逐字换行；正文和目录层级、当前章节、移动目录、论文工具分组与触控目标、1024px 双栏、移动标签对比度、工作台保存文字和格式分组均有真实改善。P02/P04 的当前探针另覆盖搜索、归档、复杂正文、新建文章、文件树和抽屉状态。
- P05 所测页面没有文档级或 PDF 工具栏横向溢出，深浅主题配色本身未见新的遮挡；但截图同时直接显示 UX-014：公开 Reader 页码为 2 而实际仍从第 1 页开始，工作台页码为 3 而实际显示第 1 页。
- 修正了 P05 探针自身的文章排序假设和首页主题初始化；最终 `01-home-desktop-light.png`、`14-demo-home-mobile-light.png` 已重跑确认为浅色。早期失败截图不作为最终通过证据。

**复验 Actual Changes**

- 在最新代码上重新生成并逐张目检全部 17 张 P05 截图，同时对照 P01 的移动首页/文章、公开论文桌面/移动 PDF、工作台桌面/移动及移动论文基线。
- 最终 `13-paper-mobile-pdf-dark.png` 直接显示公开 Reader 页码 2 且实际内容为 Page 2；`16-workspace-mobile-light.png`、`17-workspace-mobile-dark.png` 均显示页码 3 且实际内容为 Page 3，不再出现初次执行时页码与内容不一致的问题。
- 移动导航保持单行文字、工作台保存状态有完整文字、移动 PDF 默认适应宽度、1024px 双栏、PDF 工具换行及深浅主题层级均保持稳定；所测页面无文档级或 PDF 工具栏横向溢出。

**Modified Files**

- `archive/shots/p05-2026-12-11/*.png`
- `archive/shots/p05-2026-12-11/verification-results.json`
- `probes/probe-p05-integration.mjs`
- `docs/tydora-ux-review.md`

**Result**

初次执行 Failed：UX-014 使核心交互未通过（历史记录）。**修复后复验 Passed**：17 张最终截图真实反映当前代码，P01 对照、深浅主题、响应式和主要交互状态均完成目检，重要视觉问题均有处理结论。

##### Step 5：更新最终交付报告

**Actual Changes**

- 更新任务验收勾选、第三章路线图、本 Phase 状态与执行记录。
- 更新第五章集成/回归/整体验收结论及第六章实际交付、技术变化、已知问题和未来部署注意事项。
- 明确区分 Passed、Failed、Not Run 和线上仅部分覆盖，没有把架构建议写成已实施迁移。

**Modified Files**

- `docs/tydora-ux-review.md`
- `docs/ux-dynamic-architecture-evaluation.md`

**Result**

Passed。初次记录按真实结果标记 P05 Blocked 并交接 UX-014；修复后复验已同步更新任务勾选、路线图、全局验证和最终交付报告，最终 P05 为 Completed，历史失败记录未删除。

**Additional Findings and Deviations**

- **UX-014（P1，交回 P03）：** 手机视口重载论文后，首次从笔记切到 PDF，页码已恢复但滚动与目标页渲染未恢复。公开 Reader 深色场景中输入页码 2、`scrollTop=0`、目标页 `offsetTop=423`，目标未对齐；工作台浅色和深色场景中输入页码 3、`scrollTop=0`、目标页 `offsetTop=967`，目标文本层和 canvas 均为 0。截图 `13-paper-mobile-pdf-dark.png`、`16-workspace-mobile-light.png`、`17-workspace-mobile-dark.png` 与 P05 JSON 提供证据。直接点击笔记 Anchor 仍能定位，问题限定于重载后的阅读位置恢复。
- **UX-014 复验关闭：** P03 修复后，本轮 P03 与 P05 均完整通过。上述 0/423/967 等数值仅是初次失败的历史证据；最终 P05 JSON 的 `regressions`、`errors`、`browserErrors` 均为空，公开第 2 页及工作台深浅主题第 3 页均有正确目标对齐、文本层和 Canvas。
- P03 原探针的失败发生在写最终 JSON 之前，失败运行不会覆盖上一次成功结果；因此初次执行以两次真实控制台失败和 P05 独立测量为准，没有把目录中旧的成功 JSON 当作当时通过。本轮通过则来自全新完整运行及重新写入的最终 JSON。
- 线上只读 GET 已成功读取 Prod 首页与 Demo 首页；API 的 FetchURL 内容提取失败，随后直连 `curl` TLS 握手失败，故线上鉴权、编辑和发布完整回归 Not Run。未绕过限制访问生产 Vault。
- 本机没有 `nginx`/`caddy` 可执行文件，未运行真实配置语法检查；现有 Nginx Prod/Demo 配置契约测试已通过。
- P05 只新增文档和测试探针，没有修改产品 TS/JS、原始 Markdown、历史用户文档、鉴权、生产配置或 orchestrator。

**Unresolved Issues**

- 本 Phase 无未解决的高优先级功能或视觉回归；UX-014 已由 P03 修复并经 P05 独立复验关闭。
- 真实 iOS/Android、软键盘、Safari/Firefox、原生全屏、线上 API/编辑/发布及 Nginx/Caddy 可执行文件验证仍未覆盖，继续作为环境限制记录，不伪记为 Passed。
- 架构报告中的发布事务、release 版本、索引体积和相邻页失效是已记录的现有限制，不属于本次已修复项，也不构成当前 UX 验收的未通过项。

#### 4.5.6 Testing and Verification

  Test                 Result             Notes
  -------------------- ------------------ ----------------------------------------------------------
  当前架构分析         Passed             已核实 Node 路由、Vault、SSG、Reader、Nginx/Caddy 与双实例
  保存/发布流程        Passed             本地 Prod/Demo 草稿隔离、保存不公开、重发布、取消发布均通过
  SSG 方案评估         Passed             复用现有模板、脚本与 Island，识别规模和发布限制
  SSR 方案评估         Passed             明确独立发布快照、release、缓存失效和运维改造范围
  SPA 方案评估         Passed             结合字符串模板重写、公开 API、包体和 SEO 成本
  公开博客集成测试     Passed             P02 最终重跑 21 张截图、14 个页面宽度、0 浏览器异常
  论文笔记集成测试     Passed             P03/P05 最终重跑通过；UX-014 三组独立恢复断言全部关闭
  写作工作台集成测试   Passed             P04 综合与辅助探针通过；P05 论文工作区深浅主题恢复通过
  Prod/Demo 回归       Partially Passed   本地双实例通过；线上仅首页读取成功，API/编辑/发布 Not Run
  最终视觉检查         Passed             17 张 P05 最终截图重新生成并逐张目检，与 P01 对照完成
  构建与类型检查       Passed             最终 `npm run typecheck`、`npm run build`；仅既有大 chunk 警告
  自动化测试           Passed             最终 `npm test`：166/166，失败 0，跳过 0
  P02 浏览器探针       Passed             最终代码重跑通过
  P03 浏览器探针       Passed             14 张截图、18 组测量、20 组交互、0 异常；初次失败保留为历史
  P04 浏览器探针       Passed             综合、新建/发布及格式激活态均通过
  P05 集成探针         Passed             17 张截图、14 组测量、0 异常、0 回归；发布边界与恢复全通过
  Nginx/Caddy 语法     Not Run            本机无对应可执行文件；只运行配置契约测试
  真机与其他浏览器     Not Run            未验证 iOS/Android、软键盘、Safari/Firefox 和原生全屏

#### 4.5.7 Phase Conclusion

-   **Final Status:** Completed
-   **Completed:** 当前架构与发布机制核实；完整 SSG/SSR/SPA 评估报告；最终 166 项自动化、类型检查与构建；P02、P03、P04、P05 及辅助探针全部通过；本地 Prod/Demo 发布边界；17 张 P05 最终截图与 P01 对比；UX-014 独立复验关闭；完整交付记录。
-   **Remaining:** 本 Phase 无未完成的本地验收项。线上完整 API/编辑/发布、真实移动设备、Safari/Firefox、原生全屏和 Nginx/Caddy 可执行文件验证仍未覆盖；架构报告中的现有限制留待未来独立任务。
-   **Handoff:** 架构建议为继续 SSG + React Islands，不实施 SSR/SPA 迁移。整体验收已具备完成条件；后续由编排器统一提交、推送和部署，线上未覆盖项不得被解释为已通过，未来架构迁移另立任务。

------------------------------------------------------------------------

```{=html}
<!-- AGENT-FILL:END | PHASE-DETAILS -->
```

------------------------------------------------------------------------

## 5. 全局测试与集成验证

```{=html}
<!-- AGENT-FILL:START | GLOBAL-VERIFICATION -->
```
### 5.1 Integration Testing

记录跨 Phase 的集成测试及验证结果。

重点检查：

-   公开博客与搜索索引的一致性。
-   普通文章标题和元数据的一致性。
-   论文笔记页面与 PDF 阅读器的交互。
-   论文 Anchor 从笔记到 PDF 的跳转。
-   写作工作台保存、预览和发布流程。
-   Demo 和 Prod 的行为一致性。
-   深色与浅色主题的一致性。
-   响应式布局在各主要断点下的表现。

当前状态：**Passed（UX-014 修复后已完整复验）**。

- 公开博客与搜索索引：**Passed**。P05 在本地 Prod/Demo 验证草稿不进入索引、保存不改变旧索引、重新发布才更新、取消发布移除目标；P02 的标题一致性、搜索键盘和筛选探针最终重跑通过。
- 普通文章标题和元数据：**Passed**。P02/P04 继续遵循 H1 → 元数据备用标题 → slug 的既有规则，真实公开页与编辑器一致。
- 论文页面与 PDF 阅读器：**Passed**。P03/P05 最终探针覆盖双栏、工具、Anchor、Range、主题、布局及移动重载恢复；公开第 2 页与工作台深浅主题第 3 页均正确滚动和渲染。
- 工作台保存、预览和发布：**Passed**。P04 综合及既有新建探针通过；P05 另验证保存/发布边界与论文阅读进度真实落盘后的恢复。
- Demo 和 Prod：**Partially Passed**。本地同代码、独立临时数据下行为一致；线上只读首页成功，但线上 API/编辑/发布未验证，该环境限制不影响本地功能验收结论。
- 深色与浅色主题：**Passed**。两种主题均重新生成截图并目检，公开/工作台移动 PDF 在相关主题下均恢复正确页。
- 响应式：**Passed（布局范围）**。P02/P04/P05 覆盖 320–1440px 及论文 1024px 双栏；所测最终页面无文档级横向溢出，移动工具无横向滚动依赖。

### 5.2 Regression Testing

记录对原有功能的回归测试结果。

至少覆盖：

  功能                 Result    Notes
  -------------------- --------- --------------------
  普通文章访问         Passed    P02 本地 SSG 与真实浏览器验证，保留现有 URL
  文章归档             Passed    P02 年份、日期、长标题和文章入口正常
  标签筛选             Passed    P02 深链、独立标签按钮、无结果和清除筛选正常
  全局搜索             Passed    P02 键盘、鼠标、焦点恢复、无结果和小视口正常
  明暗主题切换         Passed    P02 首页和文章双主题验证
  代码复制             Passed    P02 隔离扩展后的真实 Clipboard 显示“已复制”
  数学公式             Passed    P02 KaTeX 真实渲染正常
  文章目录             Passed    P02 桌面/移动跳转、折叠和当前章节正常
  自动保存             Passed    P04 手动/自动保存、失败保留与重试真实写回；状态机语义不变
  正式发布             Passed    P04 临时文章正式发布、公开页面和预览入口验证通过；发布机制不变
  论文 PDF 阅读        Passed    P03/P05 最终探针通过；桌面/工具/Anchor 与移动重载后的页码、滚动、文本层和 Canvas 一致
  Anchor 定位          Passed    P03 页/文本/区域、移动切换与延迟加载；P05 公开页锚直接定位正常
  PDF 哈希校验         Passed    P03 旧版本引用阻止定位并明确提示；P05 内容哈希 PDF Range 206
  阅读状态持久化       Passed    UX-014 已关闭：页码真实落盘，公开与工作台目标页均正确滚动和渲染
  Demo 只读/编辑行为   Passed    P04/P05 本地 Demo 与临时数据验证；线上 API/编辑行为 Not Run

### 5.3 Overall Acceptance

对照任务概览中的验收标准，检查整个任务是否完成。

  Acceptance Criteria        Result           Notes
  -------------------------- ---------------- ----------------------------------------------------
  基于最新代码完成 UX 审计   Passed           P01 已完成；P05 在同一最终工作区继续验收
  重新生成浏览器截图         Passed           P05 新生成 17 张，另重跑 P02 21 张、P04 14 张
  公开博客优化               Passed           P02 最终探针重跑通过，保留 URL 与发布机制
  论文阅读体验优化           Passed           P03 修复与 P05 独立复验均通过，UX-014 已关闭
  写作工作台优化             Passed           P04 普通流程与 P05 论文工作区移动重载恢复均通过
  深色和浅色主题验证         Passed           两主题最终截图已目检，相关 PDF 恢复场景均通过
  响应式布局验证             Passed           320–1440px 最终布局无页面级横向溢出
  核心功能回归测试           Passed           166 项自动化及 P02–P05 真实浏览器探针全部通过
  Prod/Demo 行为一致         Partially Passed 本地双实例通过；线上仅首页读取，完整线上回归未执行
  动态架构评估报告           Passed           `docs/ux-dynamic-architecture-evaluation.md`
  未擅自迁移公开博客架构     Passed           仅新增报告与探针，未改 SSR/SPA 或生产部署

### 5.4 Verification Conclusion

本次实际覆盖公开首页/文章/搜索/归档、论文公开 Reader、写作工作台、新建/保存/预览/发布/取消发布、PDF Range 与 Anchor、本地 Prod/Demo、320–1440px 代表性视口和深浅主题。UX-014 修复后的最终 `npm run typecheck`、`npm run build`、`npm test` 166/166 通过；P02、P03、P04、P05、既有新建/发布及格式激活态探针全部通过。

P05 最终重新生成 17 张截图和 14 组测量，`regressions`、`errors` 与 `browserErrors` 均为空。公开 Reader 第 2 页和工作台深浅主题第 3 页的页码、滚动、可见性、文本层与 Canvas 均一致；此前 P03/P05 的失败记录作为历史保留，不再代表最终代码状态。

未执行项包括真实 iOS/Android 与软键盘、Safari/Firefox、原生全屏、真实 Nginx/Caddy 语法检查、线上 API/编辑/发布完整流程。后续独立部署已验证四路由、重定向、双实例 rebuild 与鉴权状态，详见 6.4；这些只读结果仍不代表未执行的线上完整流程已通过。

**本地代码与临时数据范围内的整体验收标准已达到，Overall Status 为 Completed。** 当前没有未解决的高优先级功能或视觉回归；Prod/Demo 线上项仍为 Partially Passed，环境限制不被隐藏。架构评估建议保留 SSG + React Islands，未实施 SSR/SPA 迁移。

```{=html}
<!-- AGENT-FILL:END | GLOBAL-VERIFICATION -->
```

------------------------------------------------------------------------

## 6. 最终交付报告

```{=html}
<!-- AGENT-FILL:START | FINAL-DELIVERY -->
```
### 6.1 Delivery Summary

本次任务预期交付：

1.  UX 审计及问题优先级清单。
2.  公开博客 UX 优化。
3.  论文笔记阅读体验优化。
4.  写作工作台 UX 优化。
5.  响应式和主题视觉验证。
6.  修改前后浏览器截图。
7.  动态应用架构评估报告。
8.  完整测试结果和遗留问题记录。

实际交付如下：

1. P01：最新代码审计、23 张基线截图及 UX-001–UX-013 优先级清单。
2. P02：公开博客导航、列表、文章、搜索、复杂内容和辅助页优化；P05 重跑 21 张截图通过。
3. P03：论文双栏、PDF 工具、Anchor、移动面板与状态优化；UX-014 修复后由 P03/P05 复验通过。
4. P04：工作台顶栏、格式、文件树、右栏、新建流程及移动抽屉优化；P05 重跑 14 张截图与辅助探针通过。
5. P05：17 张重新生成的最终截图、14 组测量、跨模块发布边界和本地 Prod/Demo 验证；保留初次失败与修复后通过的完整记录。
6. `docs/ux-dynamic-architecture-evaluation.md`：当前架构与三种方案图、十个维度、发布/缓存契约、改造范围、推荐及未来迁移阶段。
7. 最终 `npm run typecheck`、`npm run build`、166/166 自动化及 P02–P05 全部浏览器探针结果，以及真机、其他浏览器和线上覆盖限制。

**统一提交补齐记录（2026-12-11）：** 原统一提交 `8613b89ad262c9756cb656e3796d10aceaa710dcf49ec87a41f265f223bf23d0` 仅包含文档和部分截图，遗漏了 P02–P05 已在工作区完成并验证的产品代码、探针、自动化测试、其余截图，以及 `scripts/run-doc-phases.mjs` 与 `tests/phase-orchestrator.test.mjs` 的编排器配套改动。本次通过 `git commit --amend` 补齐到同一个 `feat(ux): 完成用户体验优化与架构评估` 任务提交，不新增逐 Phase 提交。明确保留且不纳入提交的既有修改为 `AGENTS.md`、`deploy/nginx/homepage.conf`、`docs/slides-mode-plan.md`、`docs/template.md` 和四份历史文档删除。

本地代码与临时数据范围内的全部验收已通过，UX-014 已关闭，整体状态为 Completed；未执行的线上、真机和其他浏览器项目仍如实保留为环境限制。

### 6.2 Technical Changes

记录实际发生的重要技术变化：

-   修改的页面模板。
-   修改的 CSS 和交互脚本。
-   修改的 React 组件。
-   修改的布局和状态管理逻辑。
-   新增或调整的测试。
-   架构评估结论。

实际技术变化按阶段如下：

- **页面模板与 SSG：** `server/ssg/templates.mjs` 调整公共外壳、导航、文章、论文和 404；`builder.mjs` 增加 404 输出并维持已发布索引；`server/index.mjs`、`http-utils.mjs` 保持真实静态 404 语义。
- **公开 CSS 与脚本：** `blog.css`、`prose.css`、`paper.css`、`blog.js` 完成移动导航、列表/摘要、目录、复杂内容滚动、搜索焦点与键盘、论文双栏和主题层级改造。
- **共享格式：** `shared/tydora-format.ts`、`render-html.ts` 调整摘要分隔与表格滚动包装；`paper-format.ts` 只调整新论文默认适应宽度，没有重写数据格式。
- **React 工作台与论文：** P03/P04 实际修改 `PdfViewer`、`PdfPageView`、`PaperWorkspace`、Reader、`HeaderBar`、`FormatToolbar`、`Sidebar`、`RightDrawer`、`NewArticleView` 及相关状态/CSS，完成工具分组、Anchor 反馈、分栏、保存状态、抽屉和新建流程。
- **测试与证据：** 新增/调整 P02–P04 自动化和探针；P05 新增 `probes/probe-p05-integration.mjs`、17 张截图和测量 JSON。P05 没有修改产品实现。
- **架构结论：** 推荐继续 SSG + React Islands。SSR 的快照/缓存方案、SPA 组件化、发布 release 模型均为未来建议，**没有实施**。

不得把未实施的建议记录为实际技术变化。

### 6.3 Known Issues

- **UX-014（已解决并复验关闭）：** 初次 P05 曾发现移动端公开论文与工作台重载后页码恢复但目标页未对齐/渲染。P03 修复后，P03/P05 最终探针均通过；公开第 2 页和工作台深浅主题第 3 页已正确对齐并渲染文本层/Canvas，最终截图与 JSON 已更新。
- **设备与浏览器限制：** 真实 iOS/Android、软键盘、Safari/Firefox 和原生全屏未验证；Headless Edge 的沉浸式全屏回退已验证。
- **线上限制：** 独立部署后四路由 200、三条重定向、Prod/Demo rebuild 与鉴权状态均已通过，详见 6.4；线上编辑、发布和取消发布完整流程仍未执行。不得将本地双实例或部署只读检查等同于线上全量通过。
- **配置验证限制：** 本机无 Nginx/Caddy 可执行文件，真实 `nginx -t`/Caddy 校验 Not Run；自动化配置契约通过。
- **现有限制而非本次回归：** 公开页尚无 publishedRevision/release ID；发布元数据与文件输出非事务；单篇发布渲染全部已发布条目；每页重复公开索引；取消发布不立即重建相邻文章；取消发布不等于删除 PDF/图片直链。未来可分别立发布可靠性、规模性能和资源生命周期任务。
- **未来工作：** 当前没有已确认的高优先级 UX 交接项；SSR/SPA 迁移不在当前任务中，只有达到评估报告的触发条件后才另立任务。发布可靠性和规模性能可按实际数据分别立项。

### 6.4 Deployment Notes

原 UX 开发任务默认不部署生产环境；后续独立交付已获得用户明确授权，只执行统一提交、推送、部署和只读验证，不修改生产 Vault，不实施新的产品 Phase。

**2026-12-11 实际交付记录：**

- 原提交 `8613b89` 经 `git commit --amend` 补齐产品代码、探针、测试、截图与编排器改动后，首次提交为 `314b539c31a2c881f4849fd32567ec86e8cee48df0167dc15d16be4f209c4989`，提交主题保持 `feat(ux): 完成用户体验优化与架构评估`，没有新增逐 Phase 提交。交付记录本身仍通过 amend 归并到同一任务提交。
- 推送通过 WMI 创建独立原生 PowerShell 进程执行。日志明确记录 `8a93140..314b539 main -> main`；紧随其后的首次 `ls-remote` 曾因连接中断退出 128，未被误判为推送失败或成功。独立重试随后取得 `REMOTE_MATCH 314b539c31a2c881f4849fd32567ec86e8cee48df0167dc15d16be4f209c4989`，GitHub API 也确认远端 `main` 与本地一致。
- 部署直接使用 Windows OpenSSH 连接 `root@120.77.70.138`，先删除 `/root/upload/tydora-main.bundle`，再执行 `/root/upload/deploy-remote.sh`；未创建或上传本地 git bundle。服务器日志确认 `== fetch from origin/main`，`/opt/TydoraWeb` HEAD 为 `314b539c`。
- 服务器 `npm run build` 成功，构建 ID 为 `314b539c-20261211064535`。Prod rebuild 返回 `{"ok":true,"rebuilt":44,"skipped":0,"assetVersion":"f2bb97026b"}`；Demo rebuild 返回 `{"ok":true,"rebuilt":6,"skipped":0,"assetVersion":"f2bb97026b"}`。
- `/`、`/edit/`、`/demo/`、`/demo/edit/` 均返回 200；`/demo`、`/demo/edit`、`/edit` 分别 301 到 `/demo/`、`/demo/edit/`、`/edit/`。Prod 状态为 `{"authRequired":true,"authenticated":false}`，Demo 为 `{"authRequired":false,"authenticated":true}`。部署输出包含 `DEPLOY DONE`，本地逐项验证输出 `DEPLOY_VERIFY_PASSED routes=4 redirects=3 rebuilds=2 auth=ok`。
- 按交付约束，`deploy/nginx/homepage.conf` 的既有工作区修改未纳入提交，服务器 Nginx/Caddy 配置未改；没有数据迁移或缓存手工清理。线上编辑、发布和取消发布完整流程仍未执行，不能把上述部署与只读检查扩展解释为全量线上回归。

### 6.5 Final Status

**Overall Status:** Completed

**Completion Summary:**

P01–P04 的既定 UX 改造均已交付。P05 已完成当前架构核实、`docs/ux-dynamic-architecture-evaluation.md`、最终类型检查/构建、166/166 自动化、本地 Prod/Demo 发布边界和 17 张最终截图；P02、P03、P04、P05 及辅助探针全部重跑通过。P03 修复 UX-014 后，P05 独立确认公开 Reader 与工作台移动重载后的页码、目标滚动、文本层和 Canvas 一致，最终 P05 JSON 无回归或浏览器异常。因此本地整体验收完成。

**Remaining Work:**

本任务本地验收无剩余高优先级工作。真实移动设备、Safari/Firefox、原生全屏、Nginx/Caddy 可执行文件及线上完整 API/编辑/发布仍未覆盖；这些限制不得被记为 Passed。统一提交、推送、部署和部署只读验证已在独立交付中执行，架构报告中的发布可靠性及规模优化属于未来独立任务。

**Final Conclusion:**

本次任务以改善真实用户体验为核心，采取渐进式改造方式。公开博客、论文工具和工作台的既定目标均有最新截图与真实测试证据，UX-014 已修复并完成跨 Phase 复验，整体状态为 Completed。

架构评估建议保留现有 SSG + React Islands，通过局部交互与发布可靠性优化解决实际问题。是否进一步改为动态应用，应根据真实需求、性能数据和维护成本决定，而不是为了采用新架构而迁移；本次没有实施 SSR/SPA。原开发阶段未提交、推送或部署，后续独立交付已补齐同一任务提交并完成部署与只读验证。

```{=html}
<!-- AGENT-FILL:END | FINAL-DELIVERY -->
```

------------------------------------------------------------------------

> **最终维护要求：** 本文档必须准确反映任务的实际状态。新增 Phase
> 时直接追加到第四章；修改计划时保留必要的变更说明；完成阶段后同步更新路线图。所有计划、实施记录和测试报告均由
> Agent 负责维护。
