# Tydora Slides 用户体验与界面重构计划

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

TydoraWeb 已经实现 Slides 文档类型及其基本工作流。当前 `main` 分支中已经存在：

- `shared/slides-format.ts`：Slides Frontmatter、页面分隔符、页面布局和背景配置解析。
- `src/Editor/extensions/slide-separator.ts`：类型感知的分页节点及单页 Frontmatter 节点。
- `web/features/slides/SlideFrontmatterDashboardView.tsx`：单页属性编辑面板。
- `web/features/frontmatter/YamlDashboardView.tsx`：文档级 Slides 属性 Dashboard。
- `server/ssg/templates.mjs`：Slides 独立静态页面模板。
- `server/ssg/styles/slides.css` 与 `server/ssg/scripts/slides.js`：前台样式和交互。
- `tests/slides-*.test.mjs` 与 `probes/probe-slides-*.mjs`：解析、编辑器、SSG 和浏览器交互测试。

此前的 `docs/slides-mode-plan.md` 已将 P01 至 P04 的初始功能阶段标记为 Completed；但该文档的全局验证章节仍保留 `Not Run` / `Unverified` 占位状态。Agent 在本次重构结束时应核对真实测试记录并修正文档状态，不能仅凭 Phase 标记推断全局验收已经完成。当前任务不是重新开发 Slides，而是对现有功能进行一次以用户体验为中心的重构。

根据用户提供的前台滚动模式、播放模式和后台编辑器截图，当前主要问题如下：

1. 前台内容仍然像普通博客正文放进一个大尺寸卡片，缺少真正的演示文稿排版层次。
2. 首屏使用普通内容页布局，标题和正文集中在画布上方，造成明显的空间失衡。
3. Slides 内容复用了普通博客 `.prose` 样式，部分博客标题边框、间距和排版规则泄漏到了幻灯片。
4. 滚动模式只有右下角的小型页码和进度条，没有直观的上一页、下一页控制。
5. 播放模式的控制栏过于简陋，快捷键提示缺失，键盘行为也存在焦点相关问题。
6. 编辑器将单页配置面板直接插入正文流，导致真正的 Markdown 内容被设置卡片打断。
7. 背景颜色只能通过普通文本框输入，不够直观，也容易输入错误。

本次重构应保留现有 Slides 内容格式、页面解析、静态页面生成和发布流程，重点改善视觉设计、单页编辑体验、导航和演示交互。文档级 YAML 元数据、标题解析、标签提取与索引由 `yaml-metadata-plan.md` 独立负责；本计划只消费上游已经解析好的文档元数据，不重复实现相关逻辑。

### 2.2 Objectives

1. 将前台从“带分页功能的博客文章”调整为具有清晰视觉层次的 Markdown 演示文稿。
2. 建立统一的 Slides 设计语言，包括封面、内容页、章节页、文字、代码、图片、表格、公式和引用的排版规则。
3. 改善 Scroll Mode 的页面浏览、进度反馈和键盘操作。
4. 改善 Presentation Mode 的控制栏、快捷键、焦点管理和全屏行为。
5. 将单页 Slides 配置从正文编辑流中移出，整合到当前 Slide 检查器中。
6. 提供可视化的背景颜色选择和预览，避免用户直接面对原始配置字符串。
7. 复用 TydoraWeb 已有的 Markdown、TipTap、RightDrawer、SSG 和主题体系，不引入第二套演示运行时。
8. 确保普通博客和论文笔记的编辑、发布和阅读行为不受影响。

### 2.3 Requirements

#### A. 前台视觉设计

- Slides 必须拥有独立的排版规则，不应直接继承普通博客文章的标题边框和大段落间距。
- 默认第一张 Slide 使用 Cover 布局；用户显式指定 `layout: default` 时尊重用户设置。
- 普通内容页保持明确的标题、正文和辅助信息层次。
- 章节页、居中页和封面页应具有明显区别，但不得仅依靠更换背景颜色来区分。
- 默认主题跟随网站浅色 / 深色主题。
- 使用网站现有字体和颜色变量，保持 TydoraWeb 的整体品牌一致性。
- 桌面端保持 16:9 演示画布；移动端优先保证内容可读性。
- 不得因为画布尺寸或固定高度而裁切正文、代码、表格、公式或图片。

#### B. Scroll Mode

- 默认进入纵向滚动模式。
- 每张 Slide 具有清晰的画布边界和稳定的页面间距。
- 提供明显但不干扰内容的当前页码、总页数和进度指示。
- 提供上一页和下一页按钮，按钮应调用统一的 Slide 导航逻辑。
- 支持键盘逐页浏览，而不只是依赖鼠标滚轮。
- 保留当前长页面检测和 Scroll Snap 降级机制。
- 对长页面允许自然滚动，不得强制吸附导致内容无法访问。

#### C. Presentation Mode

- 点击播放按钮后，在当前页面打开覆盖式演示层。
- 继续复用同一套 Slide DOM，不复制或重新渲染第二份内容。
- 控制栏提供退出、上一页、下一页、当前页码、总页数和进度。
- 控制栏应提供可见的快捷键提示或帮助入口。
- 支持浏览器原生 Fullscreen API；不支持或调用失败时，保留当前视口覆盖模式。
- 退出时正确恢复滚动位置、焦点和页面状态。
- 移动端提供足够大的触摸目标，不能依赖 hover 才能发现操作。

#### D. 键盘快捷键

**Scroll Mode**

| 按键 | 行为 |
|---|---|
| `ArrowDown` / `PageDown` / `Space` / `N` | 下一页 |
| `ArrowUp` / `PageUp` / `Shift+Space` / `P` | 上一页 |
| `Home` | 第一页 |
| `End` | 最后一页 |
| `F` | 打开 Presentation Mode，并在支持时进入浏览器全屏 |
| `?` | 打开快捷键帮助 |

**Presentation Mode**

| 按键 | 行为 |
|---|---|
| `ArrowRight` / `ArrowDown` / `PageDown` / `Space` / `N` | 下一页 |
| `ArrowLeft` / `ArrowUp` / `PageUp` / `Shift+Space` / `P` | 上一页 |
| `Home` | 第一页 |
| `End` | 最后一页 |
| `F` | 切换浏览器原生全屏 |
| `?` | 打开或关闭快捷键帮助 |
| `Escape` | 如果处于浏览器全屏，先退出原生全屏；否则退出 Presentation Mode |

**Editor Mode**

| 按键 | 行为 |
|---|---|
| `Ctrl+Enter` / `⌘+Enter` | 在当前光标位置插入 Slide 分隔符 |

快捷键必须兼容 Windows/Linux 的 Ctrl 和 macOS 的 Command。不得覆盖输入框、文本编辑区域和代码编辑器的正常键盘行为。

#### E. 编辑器体验

- 文档级 Slides 配置不再以完整表单卡片占据正文顶部。
- 单页设置不再以三列表单卡片插入每一页正文。
- 优先复用现有 RightDrawer 的“文档”面板承载文档级设置和当前 Slide 设置。
- 当前 Slide 应根据编辑器光标或选区自动识别。
- 正文中保留清晰、紧凑的 Slide 分隔提示。
- Slide 分隔提示应包含页码，并提供快速打开当前页设置的入口。
- 右侧大纲应能清楚区分 Slide 和其内部标题。
- 提供明确的“插入下一页”工具栏操作，并显示对应快捷键。
- 保持 Markdown 源码与 WYSIWYG 模式的序列化一致。

#### F. 单页背景配置

- 背景颜色应提供颜色选择器、颜色预览和可编辑文本值。
- 图片背景继续使用当前受支持的 URL / 资源路径格式。
- 保留 `isValidSlideBackground` 的校验约束，不允许通过 UI 绕过解析器验证。
- 更新单页 Frontmatter 时，不得删除未知字段或注释。
- 文档级 `title`、`tags`、标签索引以及文档级 Slides 属性不属于本计划的编辑或解析范围。

### 2.4 Scope

**In Scope**

- 首屏默认 Cover 布局策略。
- Slides 专用排版系统。
- Scroll Mode 前台视觉与导航重构。
- Presentation Mode 控制栏、快捷键和全屏行为优化。
- 将单页 Slides 设置集成到当前 Slide 检查器。
- Slide Separator 编辑体验优化。
- 单页背景颜色选择器和预览。
- Slides 大纲与页码导航。
- 桌面端、平板和移动端适配。
- 单元测试、SSG 页面测试、编辑器测试和浏览器交互测试。
- 普通博客和论文笔记的非回归验证。

**Out of Scope**

- 文档级 YAML `title` / `tags` 的定义、解析、编辑、索引、搜索和迁移；这些工作由 `yaml-metadata-plan.md` 独立负责。
- 正文 `#tag` 功能的移除，以及旧正文标签向 YAML 的迁移。
- Normal、Paper Notes 和 Slides 的公共 Frontmatter 初始化及公共字段编辑 UI。
- 文档级 Slides 属性（包括 `theme`、`aspectRatio`）的 Dashboard 设计与编辑；由 `yaml-metadata-plan.md` 负责。
- 重新设计整个博客网站的全局导航。
- 完整引入 Slidev、Marp 或 reveal.js 作为运行时依赖。
- Vue 组件、任意 JavaScript 执行或任意 CSS 注入。
- PPTX、PDF、PNG 等导出系统。
- 演讲者备注、倒计时、录屏、双屏演示和实时观众同步。
- 复杂动画和逐步揭示（Fragments）。
- 新建独立于现有 TipTap 编辑器的幻灯片编辑器。
- 重写现有 Slides Markdown 语法或迁移 `.tydora` 数据格式。

### 2.5 Acceptance Criteria

- [x] 第一张 Slide 在没有显式布局配置时使用 Cover 布局。
- [x] 显式设置 `layout: default` 后仍按普通内容页显示。
- [x] Slides 不再继承普通博客 H1/H2 的文章式边框和间距。
- [x] 封面、普通内容页、居中页和章节页具有清晰且一致的排版规则。
- [x] 单页背景颜色、布局和样式配置能正确解析、编辑和渲染。
- [x] Scroll Mode 具有可见的上一页 / 下一页按钮和进度反馈。
- [x] Scroll Mode 支持约定的逐页键盘导航。
- [x] 长内容页仍可完整阅读，Scroll Snap 不会阻止用户访问内容。
- [x] Presentation Mode 的控制栏视觉层级清晰，按钮具有足够大的点击区域。
- [x] Presentation Mode 支持约定的快捷键及帮助提示。
- [x] 点击播放控制按钮后，键盘导航不会因焦点停留在按钮上而失效。
- [x] `F` 能在支持的浏览器中切换原生全屏；失败时覆盖模式仍可用。
- [x] `Escape` 的全屏退出和演示退出行为符合约定。
- [x] 退出播放后恢复原始滚动位置和合理的焦点位置。
- [x] 单页设置不再以大型表单卡片打断正文。
- [x] 右侧面板能够编辑当前 Slide 的页面属性。
- [x] Slide Separator 能显示页码并支持快速打开当前页检查器。
- [x] `Ctrl+Enter` / `⌘+Enter` 能在编辑器中插入 Slide 分隔符。
- [x] 源码模式与 WYSIWYG 模式往返后内容和页面配置不丢失。
- [x] Slides 工具栏若展示文档标题或标签，只消费共享数据层提供的解析结果；不得在本计划中重复实现标题解析、标签提取或索引。
- [x] 本计划不修改公共 YAML `title` / `tags` 编辑 UI、标题优先级或标签管理链路。
- [x] 桌面端、平板和移动端均通过浏览器验收。
- [x] 普通博客、论文笔记和现有编辑器快捷键通过回归测试。

### 2.6 Overall Technical Approach

采用 **Keep the Data Model, Redesign the Experience** 的策略。

**保留现有实现**

- `.tydora` 文档存储格式。
- `type: slides` 文档类型。
- `shared/slides-format.ts` 的解析和校验逻辑。
- `---` Slide 分隔符及单页 Frontmatter 语法。
- `renderTydoraMarkdown` 共享 Markdown 渲染器。
- `renderSlidesArticlePage` 独立 SSG 模板。
- `slides.css` / `slides.js` 静态资源结构。
- Presentation Mode 当前的单 DOM、焦点管理、背景 inert 和滚动恢复机制。
- 现有 RightDrawer 三栏结构：搜索 / 大纲 / 文档。

**重点调整**

1. 将 Slides 内容从普通 `.prose` 排版中分离，建立专用演示排版规则。
2. 统一 Scroll Mode 和 Presentation Mode 的导航状态及键盘行为。
3. 将单页设置从大型表单卡片改为当前 Slide 检查器。
4. 为单页背景颜色提供可视化选择和预览。
5. 扩展现有自动化测试，重点覆盖页面布局、背景配置、焦点与快捷键冲突、长页面滚动和移动端交互。
6. Slides 工具栏只消费共享元数据流水线提供的文档标题和标签，不在本计划中解析或修改这些字段。

**现有实现中值得保留的设计**

- Slides 使用独立 SSG 页面，而不是普通文章页面的条件分支样式。
- Scroll Mode 使用独立滚动容器。
- 当前代码会检测长 Slide，并在长页面附近将 `scroll-snap-type` 从 `mandatory` 降级为 `proximity`。这比无条件强制吸附更合理，应保留并加强测试。
- Presentation Mode 复用同一套 Slide DOM，没有创建第二份页面内容。
- 播放层已经实现背景内容 inert、焦点限制和退出后的滚动位置恢复。
- Slides 解析器已经处理代码围栏内的 `---`，并能识别单页 Frontmatter。
- 背景颜色已经有格式校验，不应为了改善 UI 而放宽解析规则。

### 2.7 Responsibility Boundary

本计划与 `yaml-metadata-plan.md` 采用明确的上下游分工，禁止重复实现同一套文档元数据功能。

**`yaml-metadata-plan.md` 独占负责：**

- Normal、Paper Notes、Slides 的文档级 YAML Frontmatter 公共契约。
- 文档级顶层 `title`、`tags` 的初始化、解析、编辑和兼容规则。
- 正式文档标题解析优先级，以及 `.tydora` 旧信封标题兼容。
- 正文 `#tag` 功能的移除，包括 Tag 节点、自动补全、事件和旧标签迁移。
- 标签索引、搜索、过滤、SSG 标签数据来源。
- `YamlDashboardView` 的公共字段编辑，以及文档级 Slides 属性（如 `theme`、`aspectRatio`）的管理。
- 历史文档 Frontmatter 补齐和元数据迁移。

**本 `slides-ux-plan.md` 独占负责：**

- 单页 Frontmatter 的 `layout`、`background`、`class`。
- 第一张 Slide 的 Cover 默认布局和其他页面布局行为。
- Slides 专用视觉排版、Scroll Mode、Presentation Mode、键盘和触摸导航。
- 当前 Slide 检查器、Slide Separator、大纲和插入页面交互。
- 单页背景颜色 / 图片配置控件及其校验反馈。
- Slides 页面结构、响应式布局和浏览器体验。

**执行边界：**

1. 本计划不得修改公共 `title` / `tags` 的解析、索引、迁移或编辑 UI。
2. 本计划不得重新引入正文 `#tag` 的解析、编辑、自动补全或索引。
3. 文档级 `YamlDashboardView` 和文档级 Slides 属性继续由 `yaml-metadata-plan.md` 管理；本计划不得将其重构成另一套 RightDrawer 表单。
4. 本计划可以在 Slides 前台展示文档标题和标签，但必须消费上游已经解析好的 `displayTitle` / `tags`，不得在 `builder.mjs`、模板或浏览器脚本中重复提取。
5. 本计划的 RightDrawer 改造仅限当前 Slide 的页面级属性，不得覆盖或复制文档级元数据面板。
6. 建议先完成 `yaml-metadata-plan.md`，再实施本计划的 P04；P04 集成时应基于已经稳定的文档级 Dashboard 和 RightDrawer 结构进行增量扩展。

<!-- AGENT-FILL:END | TASK-OVERVIEW -->

---

## 3. Phase 路线图

<!-- AGENT-FILL:START | PHASE-ROADMAP -->

| Phase | 名称 | 核心目标 | 依赖 | 状态 |
|---|---|---|---|---|
| P01 | Slides 视觉基础修复 | 封面默认布局、专用排版和单页背景配置控件 | 无 | Completed |
| P02 | 前台 Scroll Mode 视觉重构 | 重做页面画布、头部、进度和滚动导航 | P01 | Completed |
| P03 | Presentation Mode 与快捷键重构 | 统一键盘导航、控制栏、快捷键帮助和原生全屏 | P02 | Completed |
| P04 | 单页检查器与编辑器体验重构 | 将单页配置移入当前 Slide 检查器，改善分页提示、大纲和编辑快捷键 | P01；yaml-metadata-plan 的 P02 完成后集成 | Completed |
| P05 | 跨端验收与回归 | 完成视觉、交互、无障碍和三类文档回归验证 | P02、P03、P04 | Completed |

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

### 4.1 Phase P01：Slides 视觉基础修复

> **Status:** Completed
>
> **Dependencies:** None

#### 4.1.1 Objectives and Scope

修复后续 Slides 视觉重构所依赖的页面布局、排版和单页背景配置基础。

本阶段只处理 Slides 专属行为：

- 第一张 Slide 缺少 Cover 默认布局。
- Slides 内容继承普通博客文章式标题样式。
- 单页背景颜色只能通过普通文本框输入，缺少视觉反馈。

文档级 YAML `title` / `tags`、标签提取、标签索引和文档级 Slides 属性不在本阶段范围内，由 `yaml-metadata-plan.md` 负责。

#### 4.1.2 Investigation

**A. 第一张 Slide 的默认布局**

`shared/slides-format.ts` 当前：

- `defaultConfig()` 返回 `{ layout: "default" }`。
- `parseSlideDeck()` 在解析第一张 Slide 时直接使用默认配置。
- `createInitialSlideDeck()` 生成的初始内容只有 H1，没有显式 Cover 元数据。

因此新建 Slides 的第一张页面也会使用普通内容页布局。

Slidev 的官方布局约定是第一张 Slide 默认使用 Cover，后续页面默认使用 Default。该约定适合 TydoraWeb 的标题页场景，可作为默认行为参考，但不需要引入 Slidev 运行时。

**B. 普通博客样式泄漏**

`server/ssg/templates.mjs` 的 `renderSlidesArticlePage()` 当前生成：

```html
<div class="slide-content prose">...</div>
```

这使 Slides 内容继续继承 `server/ssg/styles/prose.css` 的博客文章排版。

`server/ssg/styles/slides.css` 虽然覆盖了部分标题字号和间距，但没有完全重置普通博客标题样式。例如：

- `.prose h1` 设置的下边框仍然存在。
- `.prose h2` 设置的下边框仍然存在。
- 普通文章的标题层级和正文排版规则仍然参与计算。
- Slides 的标题看起来像文章章节标题，而不是演示文稿标题。

截图中标题下方的横线就是这一类样式继承的直接表现。

**C. 背景配置 UI**

`web/features/slides/SlideFrontmatterDashboardView.tsx` 的 `BackgroundField` 当前只有一个普通文本输入框。

解析器已经支持合法 CSS 颜色值和受支持的图片 URL，但 UI 没有：

- 颜色预览。
- 原生颜色选择器。
- 清晰的颜色 / 图片背景输入区分。
- 恢复默认背景的明显操作。

这属于单页设置 UI 表达不足，不需要改变底层 Frontmatter 数据结构。

#### 4.1.3 Technical Design

**A. 首屏默认 Cover**

调整 Slide 默认配置策略：

- 第一张 Slide 未显式指定 `layout` 时默认为 `cover`。
- 后续 Slide 未显式指定 `layout` 时默认为 `default`。
- 显式设置 `layout: default` 时必须尊重用户配置。
- `center`、`cover`、`section` 等已有布局语义保持兼容。
- 不修改已有 Markdown 数据，也不要求迁移文档。

如果实现时需要区分“未设置 layout”和“显式设置 layout: default”，应在解析器内部保留该状态，不必将额外字段写入 Markdown。

**B. 独立演示排版系统**

Slides 内容不再直接依赖普通博客的文章式标题规则。

建议为 Slides 建立独立的排版作用域，例如：

```html
<div class="slide-content slides-prose">...</div>
```

或采用等效的作用域隔离方案。

排版至少包含：

| 内容 | 设计要求 |
|---|---|
| Cover 标题 | 大字号、清晰层次、视觉中心明确 |
| Cover 副标题 | 明显小于主标题，控制行宽 |
| 普通页标题 | 作为当前 Slide 的主要信息标题，不保留博客文章式下边框 |
| 正文 | 更适合演示的字号、行高和段落间距 |
| 列表 | 缩进和项目符号清晰，避免文章式长段落密度 |
| 引用 | 使用更明显的视觉层次，但不依赖单一左侧边框表达所有内容 |
| 代码块 | 保持语法高亮，适当增大代码可读性 |
| 表格 | 控制字号和行高，超宽内容允许横向滚动 |
| 数学公式 | 公式块与正文之间有稳定间距 |
| 图片 | 保持比例，提供合理的最大宽高约束 |
| Callout | 保留现有 Tydora 扩展语义，并适配 Slides 颜色系统 |
| 双链 | 保持原有交互，但视觉上不抢占标题和正文注意力 |

推荐使用 CSS 变量控制不同视口下的标题和正文字号，避免大量固定像素值。

**C. 单页背景颜色控件**

在不改变单页 `background` Frontmatter 字段的前提下，改进 `BackgroundField`：

- 提供颜色预览色块。
- 对可转换为 HEX 的颜色提供原生 `input type="color"`。
- 保留文本输入，支持解析器允许的 CSS 颜色值。
- 图片 URL 仍使用文本输入，并显示可访问的预览状态。
- 提供清除背景 / 恢复默认的操作。
- 颜色输入和文本输入必须保持同步。
- 无效值应保留原始内容并显示错误，不得自动覆盖用户输入。

不新增 `backgroundColor`、`backgroundImage` 等并行字段，继续使用现有 `background` 字段。

#### 4.1.4 Implementation Plan

##### Step 1：调整第一张 Slide 默认布局

**Objective**

让新建和未显式设置布局的演示文稿拥有合理的封面页。

**Implementation**

1. 调整 `shared/slides-format.ts` 的默认布局配置。
2. 第一张 Slide 未指定布局时使用 `cover`。
3. 后续 Slide 未指定布局时使用 `default`。
4. 显式 `layout: default` 必须覆盖默认 Cover。
5. 更新解析器测试和初始文档测试。

**Expected Result**

新建 Slides 的首屏标题不再默认贴近画布顶部，而是以 Cover 方式组织。

**Completion Criteria**

- 首屏默认 Cover。
- 第二页及以后默认 Default。
- 显式布局配置优先级正确。
- 原有 Frontmatter 序列化不变。

##### Step 2：建立 Slides 专用排版样式

**Objective**

消除普通博客 `.prose` 样式对 Slides 的不合理影响。

**Implementation**

1. 检查 `prose.css` 和 `slides.css` 的选择器覆盖关系。
2. 将 Slides 正文切换到独立排版作用域。
3. 明确覆盖 H1/H2 的边框、间距和字号。
4. 为段落、列表、代码、表格、公式、图片、Callout 和 Tydora 行内扩展补齐 Slides 样式。
5. 使用现有主题变量，不另建与网站脱节的颜色系统。
6. 在真实浏览器中检查封面页、普通内容页和长内容页。

**Expected Result**

Slides 视觉上成为演示文稿，而不是普通博客正文的缩放版本。

**Completion Criteria**

- H1/H2 不再显示普通博客文章式分隔线。
- Cover 与内容页层次明确。
- 代码、表格、公式和图片没有样式回归。
- 浅色和深色主题均正常。

##### Step 3：改进单页背景配置控件

**Objective**

让用户能够直观选择背景颜色，而不是只能手动输入颜色代码。

**Implementation**

1. 改造 `BackgroundField`。
2. 增加颜色预览和原生颜色选择器。
3. 保留受支持的 CSS 颜色值文本输入。
4. 保留图片 URL 输入与预览。
5. 处理清空、恢复默认、无效值和只读状态。
6. 验证单页 Frontmatter 更新不会删除未知字段。

**Expected Result**

用户能够通过可视化方式配置单页背景，同时仍保留 Markdown 的可读性和可编辑性。

**Completion Criteria**

- 颜色选择器和文本输入同步。
- 图片 URL 不会被错误转换为颜色。
- 无效值不会破坏原始 Frontmatter。
- 只读模式不能修改配置。

#### 4.1.5 Execution Report

> **Execution Status:** Completed。2026-12-12 完成现有中断改动审计、缺失修复、自动化测试与真实浏览器验收。

##### Step 1：调整第一张 Slide 默认布局

**Actual Changes**

- 审计并保留工作区中尚未记录的 P01 实现：`defaultConfig()` 支持按页面位置提供默认布局，首个有效 Slide 未显式设置 `layout` 时使用 `cover`，后续页面使用 `default`。
- 显式 `layout: default`、`center`、`cover` 和 `section` 继续覆盖默认值；未向 Markdown 或解析结果增加辅助状态字段。
- 新建 Slides 的初始 Markdown 保持不变，不写入额外 Cover Frontmatter，也不需要迁移历史文档。
- 补充首屏、后续页、显式布局、初始文档和原输入不变测试；浏览器新建文档探针同步验证 Cover。

**Modified Files**

- `shared/slides-format.ts`
- `tests/slides-format.test.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。解析与编辑器测试确认首屏默认 Cover、后续默认 Default、显式布局优先，原始 Frontmatter 序列化行为不变。

##### Step 2：建立 Slides 专用排版样式

**Actual Changes**

- 审计并保留 `slide-content slides-prose` 独立作用域，Slides 页面不再加载 `prose.css`，普通博客排版链路未改动。
- 独立排版覆盖标题、正文、列表、引用、行内与块级代码、语法高亮、表格、数学公式、图片、Callout、双链及 Tydora 行内扩展。
- H1/H2 明确移除文章式边框；Cover 主标题、相邻副标题和普通内容页分别设置层次，使用 CSS 变量与 `clamp()` 适配字号。
- 保留现有画布、长页面滚动和主题变量，未提前实施 P02 的 Scroll Mode 导航重构。
- SSG 测试验证独立 DOM 和资源；Scroll 浏览器探针验证深色、浅色、移动端、长内容以及各内容类型的计算样式与加载状态，并人工检查截图。

**Modified Files**

- `server/ssg/templates.mjs`
- `server/ssg/styles/slides.css`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-scroll.mjs`

**Result**

Passed。真实浏览器中 Cover 居中、普通页 H1/H2 无下边框，代码高亮、表格横向滚动、KaTeX、图片、引用、Callout 和双链均正常；深浅色与长页面无回归。

##### Step 3：改进单页背景配置控件

**Actual Changes**

- 审计并保留现有背景控件改造：继续使用单一 `background` 字段，增加颜色 / 图片 / 默认 / 无效状态预览、原生颜色选择器和恢复默认按钮。
- 文本输入保留原始草稿并在失焦时校验；HEX、RGB、HSL 和命名颜色可转换为原生选择器值，图片 URL 不会进入颜色转换。
- 无效值只显示错误，不调用 Frontmatter 更新；清空和恢复默认通过 `patchSlidePageMeta(..., { background: null })` 删除背景字段，只读状态禁用全部控件。
- 修复截图审查发现的旧选择器问题：`.fm-slide-page-background > small` 曾把合法状态说明也显示为错误红，现仅 `small[role="alert"]` 使用危险色。
- 扩展浏览器探针覆盖双向同步、图片预览、无效值保护、未知字段与注释保留、恢复默认和动态只读。

**Modified Files**

- `web/features/slides/SlideFrontmatterDashboardView.tsx`
- `web/features/slides/slides-editor.css`
- `web/features/frontmatter/frontmatter-dashboard.css`
- `tests/slides-format.test.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。真实编辑器中颜色选择器与文本 / Markdown 同步，图片 URL 保持原文，无效输入不破坏 Frontmatter，恢复默认与只读行为正确，未知字段和注释保留。

**Additional Findings and Deviations**

- 执行开始时发现目标代码、测试和探针已有约一千行未记录改动，与此前“未发现 P01 中断执行痕迹”的占位记录不符。本次先逐项审计并运行测试，再继续完成，没有重复或回退有效实现。
- 截图验收额外发现并修复了合法背景状态被旧 CSS 误标为错误色的问题，新增计算样式断言防止回归。
- 默认行为变化仅影响未显式设置 `layout` 的第一张 Slide；需要旧布局的文档可显式设置 `layout: default`。未修改任何现有用户 Markdown。

**Unresolved Issues**

P01 范围内无未解决问题。P02 的工具栏 / 滚动导航、P03 的快捷键 / 全屏和 P04 的检查器迁移仍按各自 Phase 执行，不属于本阶段遗留缺陷。

#### 4.1.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 第一张 Slide 默认 Cover | Passed | 解析测试、新建文档测试与真实浏览器验证 |
| 后续 Slide 默认 Default | Passed | 未显式指定 layout；显式配置优先 |
| 显式 `layout: default` | Passed | 首张和后续显式布局均覆盖位置默认值 |
| Slides 标题排版 | Passed | 浏览器计算样式确认 H1/H2 `border-bottom-style: none` |
| 代码 / 表格 / 公式 / 图片 | Passed | 高亮、横向滚动、KaTeX、图片比例与加载均通过 |
| 背景颜色选择器 | Passed | HEX / RGB / HSL / 命名颜色双向同步 |
| 背景图片 URL | Passed | 可访问预览状态、原文保留、颜色选择器禁用 |
| 无效背景值 | Passed | 草稿与错误提示保留，原始 Frontmatter 不变 |
| 单页 Frontmatter 未知字段 | Passed | 更新与清除背景均保留未知字段、嵌套内容和注释 |
| 恢复默认与只读 | Passed | 仅移除 background；只读禁用文本、颜色与重置控件 |
| 浅色 / 深色 / 移动端 | Passed | 截图人工复核；390px 无页面级横向溢出 |
| 长内容页 | Passed | 自然增高、proximity 降级、末尾完整可读 |
| TypeScript | Passed | `npm run typecheck` |
| 构建 | Passed | `npm run build` |
| 完整自动化测试 | Passed | `npm test`：202 tests，202 passed，0 failed |
| Scroll 浏览器探针 | Passed | `node probes/probe-slides-scroll.mjs` |
| Editor 浏览器探针 | Passed | `node probes/probe-slides-editor.mjs`；临时 Vault 自动清理 |
| Presentation 回归探针 | Passed | `node probes/probe-slides-presentation.mjs`；未实施 P03 新行为 |

#### 4.1.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 首个有效 Slide 默认 Cover、显式布局优先、Slides 独立排版作用域、完整内容类型样式、单页背景颜色 / 图片可视化控件及无效值和只读保护均已实现并通过验收。
- **Remaining:** P01 范围内无。后续画布和导航重构仍属于 P02 / P03 / P04。
- **Handoff:** P02、P03 和 P04 必须复用 `parseSlideDeck()` 的页面布局结果、`.slides-prose` 排版作用域和单一 `background` 字段；不得另建默认布局状态、并行背景字段或重新引入普通博客 `.prose`。P04 应复用本阶段背景控件及 `patchSlidePageMeta()`，继续保留未知字段和注释。

---

### 4.2 Phase P02：前台 Scroll Mode 视觉重构

> **Status:** Completed
>
> **Dependencies:** P01

#### 4.2.1 Objectives and Scope

重新设计 Slides 默认阅读页面，使用户打开文章后能够自然地逐页阅读，并且清楚地知道当前所在位置和可执行的操作。

本阶段重点：

- 精简顶部 Slides 工具栏。
- 改善 16:9 画布的视觉比例和内容布局。
- 增加清晰的页码、进度和翻页操作。
- 改善不同内容密度下的页面表现。
- 优化移动端浏览。

本阶段不负责 Presentation Overlay 的完整交互重构。

#### 4.2.2 Investigation

当前 `renderSlidesArticlePage()` 的页面结构包含：

- `.slides-toolbar`：返回链接、居中的标题和元信息、播放和编辑按钮。
- `.slides-scroll`：独立滚动容器。
- `.slide-frame`：单页滚动容器子项。
- `.slides-status`：页码和进度；上一页、下一页按钮目前只在 Presentation Mode 中显示。

当前 CSS 的主要问题：

1. 工具栏使用三列 Grid，标题和元信息占据较大纵向空间。
2. 网站全局导航和 Slides 工具栏连续堆叠，首屏垂直空间被进一步压缩。
3. 画布虽然有 16:9 尺寸，但默认内容页缺少更适合演示的内容组织。
4. 进度条固定在右下角，宽度较小，页码视觉优先级低。
5. Scroll Mode 没有可见的上一页和下一页按钮。
6. 移动端隐藏标签和部分文字按钮是合理的，但需要确保图标仍有足够的可发现性和触摸区域。

当前 `slides.js` 已经通过滚动位置计算当前页，并使用 `aria-current` 同步状态。该逻辑应继续复用。

#### 4.2.3 Technical Design

**A. 顶部工具栏**

采用更紧凑的层级：

```text
┌──────────────────────────────────────────────────────────────┐
│ ← 返回文章列表    演示标题 / 12 Slides       [播放] [编辑]   │
│                   日期 · 实际标签（可选）                     │
└──────────────────────────────────────────────────────────────┘
```

具体要求：

- 保留网站全局导航，不重新设计整个网站 Header。
- Slides 工具栏减少不必要的高度。
- 返回入口、标题、播放和编辑操作应有清晰优先级。
- 标题较长时允许合理截断或换行，不能挤压播放按钮。
- 如需展示文档标签，只消费 SSG 数据对象中已经解析好的标签列表；标签来源和正确性由 `yaml-metadata-plan.md` 保证。
- 不在模板、builder 或浏览器脚本中提取、索引或修正文档标签。
- 标签为空时不保留空白容器。
- 移动端采用简洁布局，播放按钮保持可发现。

**B. Slide 画布**

桌面端：

- 画布居中显示。
- 保持 16:9 视觉比例。
- 限制最大宽度，避免超宽显示器上内容过度拉伸。
- 边框和阴影用于定义画布边界，不应形成厚重的面板感。
- 页面背景和网站背景之间应有足够但不过度的对比。
- 保持统一的圆角和留白。

内容布局：

- Cover：垂直和水平居中，标题成为视觉中心。
- Default：标题位于上部，正文按内容密度合理分布。
- Center：适合单句观点、公式或短内容。
- Section：适合章节标题和分段过渡。
- 不应强制把所有页面内容垂直居中，避免长内容页失去自然阅读顺序。
- 不应为了填满 16:9 画布而无意义放大正文。

**C. Scroll Mode 导航栏**

将当前右下角的小型状态块改为更容易发现的浮动导航区域。

建议结构：

```text
          [上一页]   03 / 12   ━━━━━━━━━   [下一页]
```

要求：

- 在 Scroll Mode 中始终显示页码和进度。
- 上一页 / 下一页按钮始终可见，第一页和最后一页分别禁用对应按钮。
- 点击按钮后使用统一 `goToSlide()` / `scrollToSlide()` 逻辑。
- 进度条应具有合理宽度和清晰的当前进度。
- 不遮挡 Slide 内容。
- 桌面端可以使用底部居中或右下角浮动布局，最终位置以真实浏览器截图为准。
- 移动端应考虑 `safe-area-inset-bottom`，按钮点击区域不小于 40px。

**D. 滚动和长页面**

保留当前逻辑：

- 普通页面使用稳定的 Scroll Snap。
- 检测到长页面时降低吸附强度。
- 长页面中的代码、表格和图片仍可正常滚动。
- 当前页检测必须在长页面内部滚动时保持稳定。
- 不得为了获得整齐的页面切换而锁死长页面的滚动。

MDN 对 `scroll-snap-type: mandatory` 的说明明确指出：当子元素内容超出容器时，强制吸附可能使部分内容无法访问。因此，现有长页面降级机制应保留，并补充边界测试。

**E. 移动端**

- 画布宽度使用可用视口宽度。
- 允许页面高度随内容自然扩展。
- 标题、正文、代码和表格字号单独适配。
- 不强制压缩为桌面端固定高度。
- 控制栏放置在拇指容易触及的位置。
- 页面滚动和翻页按钮不能互相抢夺触摸事件。

#### 4.2.4 Implementation Plan

##### Step 1：重构 Slides 顶部工具栏

**Objective**

减少顶部元信息占用的空间，并明确返回、播放和编辑的操作优先级。

**Implementation**

1. 调整 `renderSlidesArticlePage()` 的工具栏 DOM。
2. 检查全局 Header 和 Slides Toolbar 的纵向空间。
3. 保留由上游提供的文档标题、日期、页数和标签展示。
4. 只渲染已有且非空的元信息，不在本步骤中新增标题解析或标签提取逻辑。
5. 优化长标题和窄屏布局。

**Expected Result**

页面顶部更紧凑，用户能够迅速识别标题和主要操作。

**Completion Criteria**

- 桌面端工具栏高度明显降低。
- 标题和操作按钮不发生重叠。
- 移动端主要操作仍然可见。
- 没有真实标签时不出现空标签区域。

##### Step 2：重构 Slide 画布和内容排版

**Objective**

让每张 Slide 更像独立演示页面，而不是普通文章卡片。

**Implementation**

1. 根据 P01 的独立排版作用域更新画布结构。
2. 调整画布宽度、比例、圆角、边框和阴影。
3. 分别优化 Cover、Default、Center 和 Section 布局。
4. 优化短内容页和长内容页的垂直空间分布。
5. 保持代码、表格、公式、图片和 Callout 的完整显示。
6. 检查浅色和深色主题。

**Expected Result**

不同类型的 Slide 拥有清晰的视觉层次和一致的排版语言。

**Completion Criteria**

- Cover 标题在画布中具有合理的视觉中心。
- 普通内容页没有文章式 H1/H2 边框。
- 长内容不会被画布高度裁切。
- 内容较少时不会显得像一张空白的大面板。

##### Step 3：重构 Scroll Mode 导航与进度

**Objective**

让用户能够清楚地浏览、定位和切换页面。

**Implementation**

1. 扩展 `renderSlidesArticlePage()` 的滚动模式控制栏。
2. 在 Scroll Mode 中显示上一页和下一页按钮。
3. 统一按钮和滚轮使用的页面定位逻辑。
4. 优化当前页、总页数和进度条的视觉反馈。
5. 为按钮补充禁用状态和可访问名称。
6. 验证滚动位置与页码状态同步。

**Expected Result**

用户不需要依赖滚动条位置就能知道当前页，并能通过按钮直接翻页。

**Completion Criteria**

- 当前页与进度实时同步。
- 上一页 / 下一页操作正确。
- 第一页和最后一页的按钮禁用状态正确。
- 点击翻页不会造成明显的页面跳动。

##### Step 4：桌面端和移动端适配

**Objective**

确保不同屏幕尺寸下的画布、导航和正文都保持可读。

**Implementation**

1. 检查 1440px 及以上桌面视口。
2. 检查 1024px 平板视口。
3. 检查 390px 和 320px 移动视口。
4. 检查长代码块、宽表格和大图片。
5. 检查底部导航与安全区域。
6. 检查 reduced-motion 设置。

**Expected Result**

Scroll Mode 在桌面、平板和移动端都有稳定的阅读体验。

**Completion Criteria**

- 无横向溢出导致的页面级滚动。
- 无正文裁切。
- 控制按钮可正常点击。
- 长页面仍然可读。

#### 4.2.5 Execution Report

> **Execution Status:** Completed。2026-12-12 完成现状审计、四步实现、自动化测试、真实浏览器多视口验收与截图复核；未修改后续 Phase 功能。

##### Step 1：重构 Slides 顶部工具栏

**Actual Changes**

- 移除独立的 Slides Kicker 行，将上游 `displayTitle`、页数和 Slides 图标组合为紧凑标题行；日期和已有 `post.tags` 仅在非空时渲染元信息行，没有新增标题解析、标签提取或索引逻辑。
- 长标题使用单行省略和原生 `title` 提示，标题区域可收缩，播放与编辑操作保持固定可见；播放按钮使用主题强调色建立主要操作优先级。
- 桌面工具栏改为更紧凑的三列布局，窄屏使用返回、标题、操作三个区域；移动端播放和编辑均为 44×44px，返回为 40×44px，各方向触摸尺寸均不小于 40px。

**Modified Files**

- `server/ssg/templates.mjs`
- `server/ssg/styles/slides.css`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-scroll.mjs`

**Result**

Passed。真实浏览器中桌面工具栏由基线约 105px 降至约 68px，390px 移动端由约 84px 降至 61px；长标题不挤压操作，空日期 / 空标签不会留下 `.slides-meta` 或 `.post-tags` 容器。

##### Step 2：重构 Slide 画布和内容排版

**Actual Changes**

- 桌面画布居中并限制为 1120px 最大宽度，同时受可用高度约束以保持 16:9；减轻边框和阴影，新增舞台 / 画布颜色变量并适配浅色、深色和显式 Slides 主题。
- Default 保持顶部标题和自然正文顺序，使用短强调标记而非文章式下边框；Cover 水平 / 垂直居中，Center 居中短内容，Section 使用更大的章节标题、左侧过渡布局和轻度主题底色。
- 保留 P01 的 `.slides-prose` 独立作用域和全部富媒体样式；长内容继续自然增高，不设置裁切容器，也不为填满画布放大短正文。
- 移动端取消机械 16:9 和固定桌面高度，普通短页按内容增高，Cover / Center / Section 仅保留适度展示高度。

**Modified Files**

- `server/ssg/styles/slides.css`
- `probes/probe-slides-scroll.mjs`

**Result**

Passed。1440px 与 1024px 的短 Cover 比例误差小于 0.03；四种布局计算样式和截图层次明确，H1/H2 无文章式边框，代码、表格、公式、图片、引用、Callout 和双链均无回归。

##### Step 3：重构 Scroll Mode 导航与进度

**Actual Changes**

- Scroll Mode 始终渲染上一页 / 下一页按钮，退出按钮仍只属于 Presentation Mode；控制栏增加 `role="group"`，页码字号和进度条宽度提升，首尾页分别禁用对应按钮。
- 扩展现有 `goTo()`：Scroll Mode 调用新增 `scrollToSlide()`，Presentation Mode 继续切换同一套 Slide DOM；按钮、滚动状态和 `aria-current` 继续共用唯一 `currentIndex`。
- `scrollToSlide()` 使用目标 Frame 与滚动容器的实际几何位置定位，普通模式平滑滚动，reduced-motion 使用即时定位；平滑期间保持状态稳定，滚轮、指针接管和 resize 会取消旧目标并重新计算。
- 控制栏保持浮动胶囊外观，但 Shell 预留 `72px + safe-area-inset-bottom` 的底部区域，使滚动视口在控制栏上方结束，长正文不会从控制栏下方穿过；Presentation Overlay 不保留该底部留白。

**Modified Files**

- `server/ssg/templates.mjs`
- `server/ssg/styles/slides.css`
- `server/ssg/scripts/slides.js`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-scroll.mjs`
- `probes/probe-slides-presentation.mjs`

**Result**

Passed。真实点击完成第一页到短页、Center、Section、长页和末页的双向导航，页码、ARIA 进度、`aria-current` 与目标位置同步；末页禁用按钮不会越界，平滑和 reduced-motion 路径均验证通过。

##### Step 4：桌面端和移动端适配

**Actual Changes**

- 扩展 Scroll 探针为 7 页临时 Deck，覆盖 Cover、短 Default、Center、Section、富媒体、长内容和末页；所有数据均写入临时 Vault，未接触真实用户文档。
- 验证 1440×900、1024×768、390×844 和 320×700；检查工具栏重叠、页面级横向溢出、画布比例、控制栏边界、44px 操作和深浅主题截图。
- 移动端正文 16px、代码 13px、表格 12.5px；长代码和五列宽表格只在各自容器横向滚动，图片保持比例，长页末尾完整可见且不与控制栏重叠。
- 增加 Scroll Snap 边界：Frame 与视口刚好等高时保持 `mandatory`，超出 4px 时降级；长页内部 25% 和 55% 滚动位置均保持第 6 页状态。
- Presentation 探针补充检查播放控制栏全部可见按钮，而非只检查 `.slides-presentation-only` 退出按钮。

**Modified Files**

- `server/ssg/styles/slides.css`
- `server/ssg/scripts/slides.js`
- `probes/probe-slides-scroll.mjs`
- `probes/probe-slides-presentation.mjs`

**Result**

Passed。四种视口、深浅主题、内部富媒体滚动、安全区域、reduced-motion 和 Presentation 回归均通过；浏览器 Runtime 异常为 0，临时服务器、浏览器、Vault 与验收截图已清理。

**Additional Findings and Deviations**

- 执行开始未发现 P02 中断实现；工作区已有改动与 P01 交接一致。先运行基线 SSG 测试和 Scroll 探针并保留有效改动，没有回退或重复 P01。
- 技术设计允许底部浮动布局。实现额外采用 Shell 底部预留区域，以避免长页中间内容被浮动控制栏遮住；视觉仍为浮动导航，不改变独立滚动容器模型。
- Chromium 对 `scroll-snap-type: proximity` 的计算值可能序列化为 `y`，因此探针同时接受 `y` / `y proximity`，并单独断言 `is-long` 与 `is-near-long` 状态，未把序列化差异误判为实现失败。
- 为真实覆盖长标题，临时浏览器 Deck 在 YAML 中显式提供长 `title`；实现仍只消费上游显示标题，没有修改标题解析链路。
- 构建只有 Vite 大 Chunk 提示，没有构建错误；本阶段未调整分包。未实施 P03 的 Scroll 键盘快捷键、帮助面板或 Fullscreen API。

**Unresolved Issues**

P02 验收范围内无未解决问题。P03 的完整键盘 / 焦点 / 全屏重构和 P05 的跨文档最终验收仍按后续 Phase 执行，不属于本阶段遗留缺陷。

#### 4.2.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 顶部工具栏桌面布局 | Passed | 1440 / 1024；约 68px，长标题、播放、编辑无重叠 |
| 顶部工具栏移动布局 | Passed | 390 / 320；61px，标题省略，主要操作可见 |
| Cover 画布 | Passed | 桌面 16:9、1120px 最大宽度、水平与垂直居中 |
| Default 内容页 | Passed | 顶部标题、短强调标记、自然正文密度，无文章式边框 |
| Center / Section 布局 | Passed | Center 居中短内容；Section 大标题与章节过渡 |
| Scroll Mode 上一页 / 下一页 | Passed | 真实按钮点击、双向定位与长页到末页 |
| 页码和进度同步 | Passed | `aria-current`、`aria-valuenow`、文本和滚动位置一致 |
| 第一页 / 最后一页 | Passed | 禁用状态正确，末页重复点击不越界 |
| 长页面 Scroll Snap | Passed | 等高 mandatory、超出 4px 降级；内部 25% / 55% 页码稳定 |
| 长代码块 / 表格 | Passed | 390 / 320 内部横向滚动，页面级无横向溢出 |
| 1440px 桌面 | Passed | 多种布局、富媒体、长页、末页完整视口截图人工复核 |
| 1024px 平板 | Passed | 完整视口截图；画布比例与控制栏独立区域正常 |
| 390px 移动端 | Passed | Cover / 富媒体 / 长页截图；44px 操作和末尾可读 |
| 320px 窄屏 | Passed | Cover / 富媒体截图；无重叠或页面级横向溢出 |
| 浅色 / 深色主题 | Passed | `theme: auto` 与舞台 / 画布颜色联动，截图人工复核 |
| Reduced Motion | Passed | 进度转场为 0s，翻页使用 `behavior: auto` |
| Slides SSG Tests | Passed | `node --test tests/slides-ssg.test.mjs`：5 / 5 |
| TypeScript | Passed | `npm run typecheck` |
| 完整自动化测试 | Passed | `npm test`：203 tests，203 passed，0 failed |
| 构建 | Passed | `npm run build`；最终改动后再次执行通过 |
| Scroll 浏览器探针 | Passed | `node probes/probe-slides-scroll.mjs`；Runtime 异常 0 |
| Presentation 回归探针 | Passed | `node probes/probe-slides-presentation.mjs`；未提前实施 P03 |
| 临时环境清理 | Passed | 临时 Vault / 服务器 / 浏览器由探针清理，截图目录已删除 |

#### 4.2.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 紧凑工具栏、空元信息省略、长标题保护、16:9 / 自然高度画布、四种页面布局、可见双向翻页、页码与进度同步、底部安全区域、长页 Scroll Snap 边界和四种目标视口均已实现并通过真实验收。
- **Remaining:** P02 范围内无。未提前实现 P03 的 Scroll Mode 键盘快捷键、帮助面板、焦点冲突修复或原生全屏。
- **Handoff:** P03 必须继续复用唯一 `currentIndex`、`setCurrent()`、`goTo()` 和 `scrollToSlide()`，以及现有上一页 / 下一页按钮；不得另建页码状态或重复渲染控制按钮。扩展键盘和快速连续导航时，应保留平滑目标取消、reduced-motion、长页降级和滚动恢复行为。

---

### 4.3 Phase P03：Presentation Mode 与快捷键重构

> **Status:** Completed
>
> **Dependencies:** P02

#### 4.3.1 Objectives and Scope

重构播放模式的操作体验，补齐键盘导航和帮助提示，并修复当前焦点状态导致快捷键失效的问题。

本阶段重点：

- 播放控制栏的视觉和交互。
- 统一 Scroll Mode 与 Presentation Mode 的快捷键。
- 增加快捷键帮助。
- 支持浏览器原生全屏。
- 修复按钮焦点与键盘导航冲突。
- 保留当前覆盖层的状态恢复和无障碍基础。

#### 4.3.2 Investigation

**A. 当前快捷键实现**

`server/ssg/scripts/slides.js` 当前只在 `presenting` 状态下监听键盘：

- ArrowRight、PageDown、Space：下一页。
- ArrowLeft、PageUp：上一页。
- Home、End：跳转首尾。
- Escape：退出播放。

当前缺少：

- Scroll Mode 的明确逐页快捷键。
- ArrowUp / ArrowDown。
- N / P 快捷键别名。
- F 全屏操作。
- `?` 快捷键帮助。
- 快捷键说明面板。

**B. 当前焦点冲突**

`slides.js` 的 `isInteractiveTarget()` 将以下元素都视为需要排除快捷键的目标：

- `button`
- `a[href]`
- 输入框、文本区域和选择框
- 其他交互控件

`handleKeydown()` 在目标属于这些元素时直接返回。

因此，用户点击上一页或下一页按钮后，焦点通常会停留在按钮上。随后按方向键时，事件会因为目标是 `button` 而被忽略。

这意味着当前键盘快捷键并不总是连续可用，尤其是鼠标与键盘混合操作时。

**C. 当前控制栏**

- `.slides-status` 在播放模式下位于底部居中。
- 上一页和下一页按钮是 44px 图标按钮。
- 按钮文字通过 CSS visually hidden 隐藏。
- 当前没有快捷键帮助入口。
- 当前覆盖层使用 fixed 定位覆盖视口，但没有调用浏览器原生 Fullscreen API。

**D. 当前已有的良好实现**

以下能力应继续保留：

- Overlay 复用同一套 Slide DOM。
- 打开时保存滚动位置。
- 背景页面设置 inert。
- 焦点进入演示区域。
- Tab / Shift+Tab 焦点循环。
- 退出后恢复滚动位置和焦点。
- 触摸滑动切页。
- 当前页和进度条同步。

#### 4.3.3 Technical Design

**A. 统一导航控制器**

Scroll Mode 和 Presentation Mode 共用一套页面导航方法：

```text
goToSlide(index)
nextSlide()
previousSlide()
goToFirstSlide()
goToLastSlide()
```

不同模式只决定页面定位方式：

- Scroll Mode：滚动到目标 `.slide-frame`。
- Presentation Mode：切换当前可见 Slide。

不要让键盘、按钮、触摸和滚轮各自维护不同的页码状态。

**B. 快捷键行为**

实现 2.3 中定义的完整快捷键表。

特别要求：

- `F` 在 Scroll Mode 中打开 Presentation Mode，并在支持时请求原生全屏。
- `F` 在 Presentation Mode 中切换原生全屏。
- `Escape` 在浏览器全屏状态下优先退出原生全屏；不处于原生全屏时再退出 Presentation Mode。
- `?` 打开快捷键帮助面板。
- `N` 和 `P` 分别作为下一页和上一页的字母快捷键。
- `Space` 与 `Shift+Space` 分别用于下一页和上一页。
- `Home` 和 `End` 跳转首尾页面。

**C. 快捷键冲突处理**

不要简单地排除所有交互元素。

建议区分：

| 焦点位置 | 处理方式 |
|---|---|
| Slide 内容容器 | 接受逐页导航快捷键 |
| 上一页 / 下一页按钮 | 允许方向键继续导航 |
| 退出 / 帮助按钮 | 保留 Enter / Space 的按钮激活行为 |
| Input / Textarea / Select | 不拦截输入和方向键 |
| ContentEditable | 不拦截编辑器输入 |
| 代码块和表格内部滚动区域 | 不抢占其原生交互 |
| 其他嵌入式交互控件 | 按控件本身语义处理 |

方向键和 Space 的处理必须分别判断，不能为了让页面翻页而破坏按钮的原生键盘激活。

**D. 快捷键帮助面板**

增加简洁的帮助面板：

- 通过控制栏 `?` 按钮打开。
- 通过键盘 `?` 打开。
- 显示上一页、下一页、首尾页、全屏和退出快捷键。
- 显示当前模式下可用的操作。
- 支持 Escape 关闭。
- 打开帮助面板时暂停 Slide 导航快捷键。
- 不遮挡当前 Slide 的主要内容。

**E. 控制栏设计**

播放模式控制栏建议：

```text
[退出]  [上一页]   03 / 12   ━━━━━━━━━   [下一页]  [?]
```

要求：

- 退出按钮和翻页按钮具有清晰的视觉区分。
- 当前页码和总页数容易识别。
- 进度条宽度足够，不应成为极细的装饰线。
- 桌面端可通过 Tooltip 显示操作名称和快捷键。
- 移动端保留清晰的图标和足够大的触摸区域。
- 不依赖 hover 才能发现关键操作。
- 最后一页和第一页的翻页按钮正确禁用。

**F. 原生全屏**

- 使用 `Element.requestFullscreen()` 和 `document.exitFullscreen()`。
- Fullscreen API 调用失败时，不影响当前 CSS Overlay。
- 监听 `fullscreenchange`，保持按钮状态和 ARIA 状态同步。
- 不支持原生全屏的移动浏览器继续使用视口覆盖模式。
- 退出 Overlay 时确保不留下全屏状态或滚动锁定。

#### 4.3.4 Implementation Plan

##### Step 1：统一 Slide 导航逻辑

**Objective**

让滚动、播放、按钮和键盘共用同一套页面导航状态。

**Implementation**

1. 重构 `slides.js` 中的 `goTo()` 和 `setCurrent()`。
2. 增加统一的 next / previous / first / last 操作。
3. Scroll Mode 的按钮使用滚动定位。
4. Presentation Mode 的按钮使用当前页切换。
5. 保证页码、进度和 `aria-current` 同步。
6. 处理长页面和快速连续导航。

**Expected Result**

不同操作方式不会产生页码不同步或状态冲突。

**Completion Criteria**

- 按钮、键盘和触摸使用相同状态。
- 首尾页边界正确。
- 快速连续操作不会跳错页面。

##### Step 2：补齐快捷键和焦点处理

**Objective**

让键盘导航在整个浏览流程中可靠工作。

**Implementation**

1. 在 Scroll Mode 中增加逐页键盘导航。
2. 在 Presentation Mode 中补齐 ArrowUp / ArrowDown、N / P 等快捷键。
3. 修复 `isInteractiveTarget()` 对播放控制按钮的过度排除。
4. 区分方向键和 Space 的处理规则。
5. 在输入框、代码块和其他交互控件中保留正常行为。
6. 避免与 `web/dashboard.tsx` 的全局快捷键冲突。

**Expected Result**

用户可以连续使用键盘浏览，不会因点击一次按钮而失去快捷键响应。

**Completion Criteria**

- Scroll Mode 和 Presentation Mode 均支持约定快捷键。
- 点击上一页 / 下一页后方向键仍然有效。
- Space 在按钮获得焦点时仍保留合理的按钮行为。
- 编辑器和全局快捷键无回归。

##### Step 3：增加快捷键帮助面板

**Objective**

让用户无需猜测快捷键，也不必记住全部操作。

**Implementation**

1. 增加控制栏帮助按钮。
2. 增加 `?` 键监听。
3. 创建轻量帮助面板。
4. 根据当前模式展示快捷键。
5. 实现焦点管理和 Escape 关闭。
6. 在移动端保持可读和可触达。

**Expected Result**

演示操作方式能够被用户发现和理解。

**Completion Criteria**

- 帮助面板可通过按钮和快捷键打开。
- 快捷键列表与实际实现一致。
- 打开帮助时不会继续误触发 Slide 导航。
- 关闭后焦点回到合理位置。

##### Step 4：接入原生全屏

**Objective**

让用户可以获得真正的浏览器全屏演示体验，同时保留现有 Overlay 降级能力。

**Implementation**

1. 为 `F` 添加 Fullscreen API 行为。
2. 监听全屏状态变化。
3. 更新控制栏状态。
4. 处理 API 不支持或调用失败。
5. 处理 Escape 的全屏退出与 Overlay 退出顺序。
6. 检查浏览器全屏退出后页面滚动和焦点状态。

**Expected Result**

支持的浏览器进入真正全屏；其他环境仍能正常使用覆盖层。

**Completion Criteria**

- 全屏切换正确。
- API 失败不导致演示失效。
- Escape 顺序正确。
- 退出后没有残留滚动锁定。

#### 4.3.5 Execution Report

> **Execution Status:** Completed。2026-12-12 完成四步实现、SSG 断言、完整自动化、真实浏览器混合输入与截图验收。

##### Step 1：统一 Slide 导航逻辑

**Actual Changes**

- 保留 P02 的唯一 `currentIndex`、`setCurrent()` 和 `scrollToSlide()`，新增统一 `goToSlide()`、`nextSlide()`、`previousSlide()`、`goToFirstSlide()`、`goToLastSlide()`；Scroll 使用滚动定位，Presentation 只切换同一套 Slide DOM。
- 播放按钮、翻页按钮、键盘和触摸均调用统一操作，不再由输入方式分别计算页码；进入播放时优先采用同步后的 `currentIndex`。
- 保留平滑定位、目标取消、长页面 Scroll Snap 降级、reduced-motion 和首尾禁用状态。快速连续 N / P、Home / End 与反复打开关闭均验证页码、进度和 `aria-current` 一致。
- 全屏退出 Promise 完成后只重新调度状态，不再回写旧滚动位置；增加异步退出期间快速 F 重开的串联处理，避免丢失最新的全屏请求。

**Modified Files**

- `server/ssg/scripts/slides.js`
- `probes/probe-slides-presentation.mjs`

**Result**

Passed。Scroll 快速连续到末页再返回、Presentation 快速首尾跳转、八次重复开关、异步全屏关闭后 F 重开均通过，未出现重复监听、跳页或页码回退。

##### Step 2：补齐快捷键和焦点处理

**Actual Changes**

- Scroll Mode 支持 ArrowUp / ArrowDown、PageUp / PageDown、Space / Shift+Space、N / P、Home / End、F 和 `?`；Presentation Mode 在此基础上支持四向方向键及 Escape 顺序。
- 将交互目标拆分为文本输入、内部滚动区域、翻页按钮及其他嵌入控件：翻页按钮焦点不再阻断方向键；Input、Textarea、Select、ContentEditable、代码块、表格、链接和普通按钮保留原生行为。
- 空格单独处理：焦点位于翻页、帮助或全屏按钮时，Space 只执行原生按钮激活，不额外触发全局翻页。
- Ctrl / Command / Alt 组合键不进入 Slides 字母快捷键；前台 Slides 资源仍与编辑器隔离，未修改 `web/dashboard.tsx`。
- Editor 探针新增真实 `Ctrl+/`、`Ctrl+Shift+F`、`Ctrl+,`、`Ctrl+K`、`Ctrl+S` 回归，并断言普通文档 Markdown 逐字不变。

**Modified Files**

- `server/ssg/scripts/slides.js`
- `server/ssg/templates.mjs`
- `probes/probe-slides-presentation.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。两种模式的约定快捷键、真实鼠标点击后方向键、Space 原生按钮语义、文本与内部滚动区域保护、编辑器及全局快捷键均通过。

##### Step 3：增加快捷键帮助面板

**Actual Changes**

- 控制栏新增始终可见的 `?` 帮助入口；播放控制栏还包含独立退出、上一页、加宽加粗进度、下一页、原生全屏和帮助按钮，桌面 Tooltip 列出对应快捷键。
- 帮助面板根据 Scroll / Presentation 显示当前模式的实际快捷键，包含双向翻页、首尾、全屏、退出及帮助开关；打开时暂停导航快捷键。
- 支持按钮和 `?` 打开、`?` / Escape / 关闭按钮关闭，记录并恢复触发前焦点；帮助打开时无论当前模式都圈定 Tab / Shift+Tab。
- 采用占独立布局空间的底部抽屉而非覆盖浮层，打开时压缩 `.slides-scroll` 可见视口，不遮住当前 Slide；窄屏内部可滚动，关闭按钮保持 44px 热区。
- 退出按钮使用危险色与翻页按钮区分，页码提高字号与字重，桌面进度条加宽至 130–220px、8px 高；移动端保留独立进度轨道和全部主要操作。

**Modified Files**

- `server/ssg/templates.mjs`
- `server/ssg/styles/slides.css`
- `server/ssg/scripts/slides.js`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-presentation.mjs`

**Result**

Passed。按钮 / `?` 两种入口、模式列表、导航暂停、Escape、焦点圈定与恢复、Space 激活均通过；1440px、390px 和 320px 截图人工复核无控制栏溢出，帮助抽屉不覆盖滚动视口。

##### Step 4：接入原生全屏

**Actual Changes**

- 使用 `shell.requestFullscreen()` 和 `document.exitFullscreen()`；Scroll 中 F 打开 Overlay 并请求全屏，Presentation 中 F 或控制按钮切换全屏。
- 监听 `fullscreenchange`，同步 `is-native-fullscreen`、按钮 `aria-pressed`、可访问名称和 Tooltip；不支持 API 时禁用全屏按钮但保留 Overlay 和键盘导航。
- API 同步抛错或 Promise 拒绝均被捕获，通过 live region 提示且不影响当前播放；恢复后 F 可以重试。退出全屏与退出播放的异步操作会串联，快速重复操作不留下过期状态。
- Escape 在原生全屏时只退出全屏，下一次 Escape 才退出 Overlay；帮助打开时 Escape 优先只关闭帮助。退出 Overlay 会同时请求退出全屏并恢复 inert、滚动锁、滚动位置和 Play 焦点。

**Modified Files**

- `server/ssg/scripts/slides.js`
- `server/ssg/templates.mjs`
- `server/ssg/styles/slides.css`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-presentation.mjs`

**Result**

Passed。真实 Chromium Fullscreen API 成功进入和退出，`document.fullscreenElement` 与 ARIA 断言一致；真实拒绝、人工注入 Promise 拒绝、完全不支持 API、全屏中直接退出及异步退出后 F 重开均通过。

**Additional Findings and Deviations**

- 开始执行时没有发现 P03 中断实现；工作区已有修改与 P01 / P02 交接一致。先运行基线 SSG 5 项和 Presentation 探针并保留全部有效前置改动，没有重做或回退前序 Phase。
- 初次浏览器验收发现 Scroll Mode 帮助的 Tab 圈定被 Presentation 条件限制，已修复为帮助打开时两种模式均圈定，并加入回归断言。
- 初始全屏探针在 `document.fullscreenEnabled=true`、用户激活和页面焦点均有效时仍返回 `TypeError: not granted`。定位为自动化目标未前置后，在 CDP 初始化加入 `Page.bringToFront`；最终默认 headless Edge 与 headed Chrome 均完成真实全屏验收，没有把 API 拒绝误记为成功。
- 全屏异步关闭后的旧滚动回写已移除；探针改为等待既有的下一帧恢复完成后，再使用实际几何位置继续滚动。新增延迟 `exitFullscreen()` 场景验证快速关闭重开。
- 全局快捷键探针最初在 Paper 上发现右侧栏宽度会正常更新 PDF `readingProgress.scale`，因此将快捷键与 Markdown 不变断言移到普通文档；Paper 的既有上传和阅读器回归仍单独通过。
- 未新增依赖，未修改 Markdown 格式、文档级元数据、Dashboard 实现、P04 / P05 功能、orchestrator 脚本或其测试；所有浏览器数据均位于临时 Vault。

**Unresolved Issues**

P03 验收范围内无未解决问题。P04 的编辑器重构和 P05 的全局最终验收仍按各自 Phase 执行，不属于本阶段遗留缺陷。

#### 4.3.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Scroll Mode ArrowUp / ArrowDown | Passed | 真实键事件双向逐页定位 |
| Scroll Mode PageUp / PageDown | Passed | 与方向键共用当前页和滚动状态 |
| Scroll Mode Space / Shift+Space | Passed | 下一页 / 上一页；按钮上保留原生激活 |
| Scroll Mode N / P | Passed | 字母快捷键及快速连续操作 |
| Presentation Arrow / PageUp / PageDown | Passed | 四向方向键与 PageUp / PageDown 双向导航 |
| Presentation Space / Shift+Space | Passed | 下一页 / 上一页及首尾边界 |
| Presentation N / P | Passed | 字母快捷键 |
| Home / End | Passed | 两种模式首尾跳转、进度和禁用状态一致 |
| 快速连续导航与重复开关 | Passed | 连续 N / P、首尾跳转、八次开关无跳页或重复监听 |
| 点击按钮后继续键盘导航 | Passed | Scroll 与 Presentation 均使用真实鼠标点击后按方向键 |
| Space 激活按钮 | Passed | 翻页、帮助和全屏按钮不重复触发 Slide 导航 |
| 输入框快捷键冲突 | Passed | Input、ContentEditable、代码、表格、链接及普通按钮保留原生行为 |
| `?` 快捷键帮助 | Passed | 两种模式按钮 / 键盘打开，`?` / Escape / 关闭按钮关闭 |
| 帮助面板焦点管理 | Passed | 两种模式 Tab 圈定、导航暂停和触发焦点恢复 |
| 控制栏视觉与触摸热区 | Passed | 1440 / 390 / 320 截图复核；按钮 44×44px，无横向溢出 |
| F 原生全屏 | Passed | 默认 headless Edge 与 headed Chrome；`fullscreenElement` 和 ARIA 同步 |
| Fullscreen API 失败降级 | Passed | Promise 拒绝可重试；不支持 API 时 Overlay 仍打开、导航和退出正常 |
| Escape 全屏退出顺序 | Passed | 帮助优先；其后依次退出原生全屏、Overlay |
| 全屏异步关闭与快速重开 | Passed | 延迟 `exitFullscreen()` 180ms 后立即 F，最新请求与页码不丢失 |
| 触摸滑动 | Passed | 390px 左滑下一页、右滑上一页，纵向手势不切页且链接不误触 |
| 退出后的滚动和焦点恢复 | Passed | 恢复第二页滚动位置与 Play 焦点；无全屏、inert 或滚动锁残留 |
| Reduced Motion | Passed | 进度无转场，既有即时滚动定位回归通过 |
| 编辑器与全局快捷键 | Passed | Ctrl+/、Ctrl+Shift+F、Ctrl+,、Ctrl+K、Ctrl+S；普通文档 Markdown 不变 |
| Normal / Paper 资源与功能回归 | Passed | 前台资源隔离；Paper 创建、真实 PDF 上传和阅读器通过 |
| Slides SSG Tests | Passed | `node --test tests/slides-ssg.test.mjs`：5 / 5 |
| TypeScript | Passed | `npm run typecheck` |
| 完整自动化测试 | Passed | `npm test`：203 tests，203 passed，0 failed |
| 构建 | Passed | `npm run build`；最终改动后再次执行通过，仅有既有大 Chunk 提示 |
| Scroll 浏览器探针 | Passed | `node probes/probe-slides-scroll.mjs`；Runtime 异常 0 |
| Presentation 浏览器探针 | Passed | `node probes/probe-slides-presentation.mjs`；Runtime 异常 0 |
| Editor 浏览器探针 | Passed | `node probes/probe-slides-editor.mjs`；临时 Vault 自动清理 |
| 临时环境清理 | Passed | 临时 Vault / 服务器 / 浏览器由探针清理，P03 截图复核后已删除 |

#### 4.3.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 统一导航状态、两种模式完整快捷键、翻页按钮焦点冲突修复、原生按钮 Space 语义、模式化帮助抽屉、清晰控制栏、原生全屏与失败降级、Escape 顺序、快速异步操作及退出状态恢复均已实现并通过真实浏览器验收。
- **Remaining:** P03 范围内无。未提前实施 P04 编辑器重构或 P05 全局最终验收。
- **Handoff:** P05 必须继续覆盖鼠标、键盘、触摸混合操作，并复用本阶段真实 Fullscreen API、API 拒绝 / 不支持、快速连续导航、帮助焦点和 390 / 320px 控制栏场景；不得只验证单一输入方式或仅凭 Overlay 成功就认定原生全屏通过。

---

### 4.4 Phase P04：单页检查器与编辑器体验重构

> **Status:** Completed
>
> **Dependencies:** P01
>
> **External Prerequisite:** `yaml-metadata-plan.md` 的文档级 Dashboard 结构应先定稿。本阶段只能在其基础上增加单页检查器，不得修改或复制文档级元数据编辑 UI。

#### 4.4.1 Objectives and Scope

改善 Slides 编辑器中的单页配置和分页体验，同时保持文档级 YAML 元数据编辑完全归属于 `yaml-metadata-plan.md`。

本阶段负责：

- 将单页 Frontmatter 配置移入当前 Slide 检查器。
- 改进正文中的 Slide 分隔提示。
- 将 Slide 结构融入右侧大纲。
- 增加插入 Slide 的工具栏操作和快捷键。
- 保持 Markdown 源码与 WYSIWYG 序列化兼容。
- 在不改动文档级 Dashboard 的前提下，让当前页设置能够与编辑器选区同步。

本阶段不负责：

- 文档级 `title` / `tags` 的展示、编辑或解析。
- 文档级 Slides `theme`、`aspectRatio` 等属性的编辑 UI。
- `YamlDashboardView` 的重构或迁移。
- 标签增删、标签索引或任何正文 `#tag` 相关功能。

#### 4.4.2 Investigation

**A. 当前编辑器结构**

`web/web-editor.tsx` 通过以下扩展将配置直接渲染进 TipTap 正文：

- `Frontmatter` + `YamlDashboardView`：文档级 Frontmatter Dashboard。
- `SlideAwareHorizontalRule`：Slide 分隔符。
- `SlideFrontmatter` + `SlideFrontmatterDashboardView`：单页 Frontmatter 设置卡片。

文档级 `YamlDashboardView` 同时服务于公共元数据和文档级属性，其结构与字段由 `yaml-metadata-plan.md` 管理。本计划不得改变该 NodeView、其公共字段或其编辑方式。

本计划只处理 `SlideFrontmatterDashboardView` 及 Slide Separator 的单页编辑体验。

**B. 现有右侧面板**

`web/features/inspector/RightDrawer.tsx` 已有三栏结构：

- 搜索（search）
- 大纲（toc）
- 文档（meta）

其中 `meta` 面板还承载文档级属性、标签、文档操作和只读保护状态。这些文档级内容属于 `yaml-metadata-plan.md` 的责任范围，本计划不得改写其数据来源、编辑入口或字段语义。

本计划可以在现有面板中增加一个明确独立的“当前 Slide”区域，只用于编辑当前页面的 `layout`、`background` 和 `class`。

**C. 当前页面设置**

`SlideFrontmatterDashboardView.tsx` 当前包含：

- 页面布局选择。
- 背景文本输入。
- 样式选择。

这些控件以三列网格直接插入正文，并且每一页都可能占据一块明显的表单区域。

**D. 当前分隔符**

`src/Editor/extensions/slide-separator.ts` 已将 Slides 文档中的 `---` 转为带页码提示的 HorizontalRule NodeView，并在序列化时保留标准 Markdown。

这一实现值得保留，但当前视觉提示只有一条细线和一枚小型标签，缺少清晰的页面层级和快速配置入口。

**E. 当前右侧大纲**

`RightDrawer.tsx` 使用通用 `extractTocFromMarkdown()` 提取标题列表。

对于 Slides，当前大纲没有明确的 Slide 分组和页码结构，用户需要通过标题内容推断页面边界。

#### 4.4.3 Technical Design

**A. 文档级元数据边界**

- 文档级 `YamlDashboardView` 继续由 `yaml-metadata-plan.md` 管理。
- 顶层 `title` / `tags`、标题解析、标签索引，以及文档级 Slides 属性（如 `theme`、`aspectRatio`）不在本计划中修改。
- 不将文档级 Frontmatter Dashboard 搬到 RightDrawer，也不在 RightDrawer 中创建第二套文档级 YAML 编辑器。
- Slides 前台若显示文档标题或标签，只消费上游提供的 `displayTitle` / `tags`。
- 本计划中的 RightDrawer 改造只针对当前 Slide 的页面级属性。

**B. 当前 Slide 检查器**

在 RightDrawer 的文档面板中增加当前 Slide 设置区：

```text
当前页面 · Slide 03
├── 布局
│   ├── 默认
│   ├── 居中
│   ├── 封面
│   └── 章节
├── 背景
│   ├── 颜色选择器
│   ├── 颜色值
│   └── 图片 URL / 预览
└── 样式
    ├── 默认
    ├── 强调
    └── 紧凑
```

要求：

- 当前 Slide 根据编辑器光标或选区所在位置自动识别。
- 用户切换页面时，检查器自动更新。
- 点击某个 Slide Separator 时，可以将该页设置定位到对应页面。
- 修改属性时只更新当前 Slide 的 Frontmatter。
- 继续使用 `patchSlidePageMeta()`，不在 RightDrawer 中重新实现 YAML 字符串操作。
- 不允许同时维护 NodeView 和 RightDrawer 两套独立配置状态。
- 不显示或编辑文档级 `title`、`tags`、`theme`、`aspectRatio`。

**C. 正文中的 Frontmatter 节点**

Frontmatter 节点仍必须保留在 ProseMirror 文档中，因为它负责 Markdown 序列化和数据保存。

对于文档级 Frontmatter：

- 保留由 `yaml-metadata-plan.md` 定义的 `YamlDashboardView` 行为。
- 本计划不将其改成极简提示，不改变公共字段展示，也不改变文档级属性编辑位置。

对于单页 Frontmatter：

- `SlideFrontmatter` 节点仍然保留在正文结构中。
- 单页 Frontmatter NodeView 不再显示完整三列表单。
- 单页设置节点可以显示紧凑的布局摘要和打开当前页检查器的入口。
- 不得删除 Frontmatter 节点或将配置从源 Markdown 中移除。

**D. Slide Separator 视觉设计**

建议将分隔提示设计为清晰、轻量的页面边界：

```text
──────────────  SLIDE 03 · 第三页  ──────────────
```

要求：

- 页码清晰。
- 不使用过大的卡片或表单背景。
- 分隔符前后保留稳定的编辑间距。
- 选中状态清晰。
- 可以通过分隔符上的设置入口打开当前页检查器。
- Markdown 序列化仍输出标准 `---`。
- 普通文档中的水平分割线不受影响。

**E. Slide 大纲**

扩展右侧大纲，使 Slides 页面具有层级结构：

```text
01 · Cover
    标题
    副标题

02 · Markdown 基础
    Markdown 排版
    Tydora 扩展

03 · 数学公式
    行内公式
    块级公式
```

要求：

- 每张 Slide 都是一级导航项。
- Slide 内的 Markdown 标题作为其子项。
- 无标题 Slide 仍必须显示页码。
- 点击 Slide 标题跳转到对应分隔符或页面开头。
- 点击子标题跳转到对应标题。
- 当前 Slide 和当前标题需要有不同的激活状态。
- 不改变普通文档原有的标题大纲。

**F. 插入新 Slide**

在现有格式工具栏中增加 Slide 专用操作：

- 插入下一页。
- 图标使用分隔 / Presentation 相关图标。
- Tooltip 显示 `Ctrl+Enter` / `⌘+Enter`。
- 插入后光标落在新 Slide 的正文位置。
- 保留现有 Markdown 输入规则。
- 在源码模式中仍然可以直接输入 `---`。

**G. 右侧面板与编辑器通信**

当前 `RightDrawer` 已接收 `md`，但没有直接修改 TipTap 当前页属性的回调。

Agent 应检查 `web/dashboard.tsx`、`WebEditorHandle` 和当前 Editor 实例的可用接口，建立明确的更新通路：

- 当前页索引由编辑器选区位置计算。
- RightDrawer 发起当前页属性修改。
- 编辑器通过 ProseMirror transaction 更新对应 `slideFrontmatter` 节点。
- `onChange` 继续使用现有 Markdown 序列化结果。
- 不通过直接修改 DOM 或维护第二份 Markdown 状态实现。

#### 4.4.4 Implementation Plan

##### Step 1：实现当前 Slide 检查器

**Objective**

将单页布局、背景和样式设置移入右侧面板，不改动文档级 YAML Dashboard。

**Implementation**

1. 检查 `RightDrawer.tsx` 当前 meta 面板及 `SlideFrontmatterDashboardView.tsx`。
2. 明确区分文档级 `YamlDashboardView` 与单页 `SlideFrontmatter`。
3. 在 RightDrawer 中增加独立的当前 Slide 设置区域。
4. 根据 `parseSlideDeck(md)` 和 TipTap 选区识别当前页面。
5. 复用 `parseSlidePageFrontmatter()` 和 `patchSlidePageMeta()`。
6. 背景控件复用 P01 的颜色选择器。
7. 修改配置后只更新对应 `slideFrontmatter` 节点。
8. 移除正文中原有的完整单页表单卡片。
9. 确认公共 `title` / `tags` 编辑和文档级 Dashboard 完全不变。

**Expected Result**

用户在正文中编辑 Markdown，在右侧面板管理当前页面属性；文档级元数据仍由既有 YAML Dashboard 管理。

**Completion Criteria**

- 光标跨页时检查器自动更新。
- 修改配置不会影响其他 Slide。
- Frontmatter 原始格式和未知字段保留。
- 正文不再被三列单页设置卡片打断。
- 文档级 Dashboard、公共字段和文档级 Slides 属性没有重复实现或回归。

##### Step 2：改进 Slide Separator

**Objective**

让页面边界更清楚，并提供快速配置入口。

**Implementation**

1. 调整 `SlideAwareHorizontalRule` 的 NodeView 数据属性。
2. 更新 `slides-editor.css` 的分隔线视觉样式。
3. 显示页码和下一页提示。
4. 增加当前页设置入口。
5. 处理选中、只读和移动端状态。
6. 保持 `---` 标准 Markdown 序列化。

**Expected Result**

每张 Slide 的边界明确，但不会出现大型表单面板。

**Completion Criteria**

- 页码正确。
- 选中状态清晰。
- 设置入口能定位正确页面。
- 源码和 WYSIWYG 往返一致。
- 普通文档水平分割线不变。

##### Step 3：Slides 大纲和插入快捷键

**Objective**

让用户可以通过大纲和快捷键管理多页内容。

**Implementation**

1. 增加 Slides 专用大纲提取逻辑。
2. 将 Slide 作为一级节点，页面内部标题作为子节点。
3. 支持无标题 Slide。
4. 点击 Slide 节点跳转到对应页面。
5. 增加工具栏“插入下一页”操作。
6. 在 TipTap 中实现 `Mod+Enter`。
7. 在 Tooltip 中显示平台对应快捷键。

**Expected Result**

多页文档具有明确的结构导航和快速插页方式。

**Completion Criteria**

- 大纲中的 Slide 页码和顺序正确。
- 无标题页面仍可定位。
- 点击子标题可跳转到正确标题。
- `Ctrl+Enter` / `⌘+Enter` 插入新页。
- 不覆盖普通编辑器快捷键。

#### 4.4.5 Execution Report

> **Execution Status:** Completed。2026-12-12 完成当前 Slide 检查器、正文紧凑摘要、分页入口、Slides 大纲与插页命令，并通过类型检查、构建、完整自动化和真实浏览器验收；未提交、推送、部署或操作生产 Vault。

##### Step 1：实现当前 Slide 检查器

**Actual Changes**

- 新增 `slide-editor-model.ts`，统一计算 ProseMirror 顶层页面边界、当前选区页码、当前标题、页数、原始单页 Frontmatter 和动态可编辑状态；`WebEditor` 在选区及事务变化时向 Dashboard 发布同一快照。
- `WebEditorHandle` 新增 `updateSlidePageMeta()` 与 `scrollToSlide()`。RightDrawer 只提交 `layout`、`background`、`class` 补丁，编辑器通过 transaction 更新目标 `slideFrontmatter`，实际写回继续调用 `patchSlidePageMeta()`，没有第二份 Markdown 状态或直接 DOM 写入。
- 将 P01 背景颜色选择器、颜色值、图片预览、错误保护和布局 / 样式控件抽为 `SlidePageControls`，RightDrawer 文档面板新增独立“当前页面 · Slide NN”区域；源码模式保留直接 YAML 编辑，不创建另一套配置状态。
- 单页 NodeView 改为紧凑布局 / 样式 / 背景摘要和“页面设置”入口；损坏 YAML 仍显示原文与源码修复入口。正文节点和标准序列化均保留。
- 复用既有首页显式配置语法，修正其被误报为空白首页的问题；页面没有配置节点时，事务会按既有语法创建配置，首页默认 Cover 与后续默认 Default 不被隐式改写。
- 未知单页字段继续产生既有解析诊断，但不再阻止修改已知字段；未知字段、嵌套内容和注释原样保留。文档级 `YamlDashboardView`、公共 `title` / `tags`、`theme`、`aspectRatio` 及其编辑入口未改动。

**Modified Files**

- `src/Editor/extensions/slide-editor-model.ts`
- `src/Editor/extensions/slide-separator.ts`
- `shared/slides-format.ts`
- `web/web-editor.tsx`
- `web/dashboard.tsx`
- `web/features/inspector/RightDrawer.tsx`
- `web/features/slides/SlidePageControls.tsx`
- `web/features/slides/SlideFrontmatterDashboardView.tsx`
- `web/features/slides/slides-editor.css`
- `tests/slides-format.test.mjs`
- `tests/slides-editor.test.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。真实光标跨页、首页与后续页属性修改、页面隔离、未知字段和注释保留、无效背景保护、动态只读、紧凑摘要和三次源码 / WYSIWYG 逐字往返均通过；正文不再出现三列单页表单。

##### Step 2：改进 Slide Separator

**Actual Changes**

- 顶层 Slides `---` 使用轻量边界 NodeView，显示 `SLIDE NN · 第 N 页` 和独立“页面设置”按钮；按钮与紧凑摘要共用同一检查器打开回调并定位到下一页。
- 增加选中描边、稳定编辑间距、显式隐藏状态及 390px 下 40×40px 设置热区；只读时仍可打开检查器查看，属性控件由同一 `editable` 快照禁用。
- 首页配置的起始围栏不再误算为分页边界；普通文档及 Slides 中 `***` / `___` 继续走原有水平线 NodeView。
- Markdown 序列化器未改写，分页仍输出标准 `---`，普通水平线语义保持不变。

**Modified Files**

- `src/Editor/extensions/slide-editor-model.ts`
- `src/Editor/extensions/slide-separator.ts`
- `web/web-editor.tsx`
- `web/features/slides/slides-editor.css`
- `tests/slides-editor.test.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。浏览器确认页码顺序、设置入口页码、选中样式、移动触摸尺寸、首页配置不计分页、普通 HR 不变以及插入 / 删除后的标准 Markdown。

##### Step 3：Slides 大纲和插入快捷键

**Actual Changes**

- 新增 `extractSlideTocFromMarkdown()`：基于 `parseSlideDeck()` 生成 Slide 一级项和页内标题子项，补充真实源码行号、首标题 / 无标题页名称及跨页重复标题的全局 occurrence。
- RightDrawer 的 Slides 大纲支持无标题页、页面跳转、子标题精确跳转、唯一当前页和当前标题，以及两种不同激活样式；普通文档仍使用原 `extractTocFromMarkdown()` 路径。
- 格式工具栏新增 Presentation 图标“插入下一页”，Tooltip 按平台显示 `Ctrl+Enter` / `⌘+Enter`；按钮与 TipTap `Mod+Enter` 均在当前位置分页，光标进入新页正文段落。
- `SlideAwareHorizontalRule` 提高快捷键优先级以先于 HardBreak 处理 Slides `Mod+Enter`；普通文档、代码块及源码模式继续走原有键盘行为。

**Modified Files**

- `shared/slides-format.ts`
- `src/Editor/extensions/slide-separator.ts`
- `web/features/inspector/RightDrawer.tsx`
- `web/features/toolbar/FormatToolbar.tsx`
- `web/dashboard.tsx`
- `web/web-editor.tsx`
- `tests/slides-format.test.mjs`
- `tests/slides-editor.test.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。大纲页码、无标题页、子标题、重复标题 occurrence、唯一激活态和跳转均通过；真实 Ctrl+Enter 与工具栏点击均插入新页并定位正文，普通文档 Mod+Enter 不转为 Slides 分页。

**Additional Findings and Deviations**

- 执行曾因账户限额中断；恢复后重新审计工作区、文档和会话记录，保留全部有效改动，从剩余验证继续，没有重做或回退已完成实现。
- 首页显式 Frontmatter 采用既有标准 `---` 围栏，没有新增字段或私有 Markdown 标记。`ParsedSlide.startLine` 仅用于大纲源码定位，不写入用户文档。
- 真实浏览器首次发现 HardBreak 抢先消费 `Mod+Enter`，已通过扩展优先级修复并保留普通文档回退；节点测试覆盖快捷键处理器，CDP 探针覆盖真实 Ctrl 键事件。当前环境为 Windows，macOS Command 由 TipTap `Mod` 映射及平台 Tooltip 逻辑保证，未声称进行实体 macOS 测试。
- 首轮全量测试有一项未改动的 `folder-crash-recovery` 用例出现一次 `fetch failed`；该文件独立复跑 24 / 24 通过，随后完整复跑 206 / 206 通过，未修改无关代码。
- Paper 探针会覆盖仓库既有跟踪截图，本次已在确认运行前文件干净后仅恢复这些覆盖；P04 验收截图复核后已删除，临时 Vault、服务器和浏览器均由探针清理。
- 构建仅有既有 Vite 大 Chunk 提示，没有新增依赖或分包改动，也未修改 orchestrator 脚本及其测试。

**Unresolved Issues**

P04 验收范围内无未解决问题。P05 的全视口最终视觉验收、完整无障碍、Demo / Production 联合验证仍按后续 Phase 执行，不属于本阶段遗留缺陷。

#### 4.4.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 当前 Slide 自动识别 | Passed | 节点测试与真实光标跨页；页码、raw、标题和 editable 同步 |
| 单页布局修改 | Passed | 首页与后续页均验证；只修改当前页，其他页不变 |
| 单页背景修改 | Passed | HEX / RGB / HSL / 命名颜色、图片 URL、无效值保护与恢复默认 |
| 单页样式修改 | Passed | lead / compact / 默认样式；共享解析结果一致 |
| 单页设置未知字段和注释保留 | Passed | 自定义字段、嵌套内容和行内 / 尾部注释在真实编辑后保留 |
| 正文不再显示完整单页设置卡片 | Passed | `.ProseMirror` 内无三列表单；紧凑摘要与截图人工复核 |
| 文档级 YAML Dashboard 不回归 | Passed | 既有主题写回、非法值修复、损坏 YAML 源码入口和公共字段均通过 |
| 文档级 Slides 属性不重复实现 | Passed | 检查器无 title / tags / theme / aspectRatio 控件或解析 |
| Slide Separator 页码 | Passed | 顺序正确；首页配置围栏不计为分页 |
| Separator 选中状态 | Passed | 真实 NodeSelection；标签 box-shadow 计算样式与截图复核 |
| Separator 设置入口 | Passed | 点击后打开 RightDrawer 并定位正确下一页 |
| Slides 大纲分组 | Passed | Slide 一级项 + 页内标题子项；重复标题 occurrence 正确 |
| 无标题 Slide 大纲 | Passed | 显示页码与“无标题页”，可定位正文 |
| 点击大纲跳转 | Passed | Slide / 子标题均跳转；唯一当前页、当前标题及不同样式 |
| Mod+Enter 插入新页 | Passed | Windows 真实 Ctrl+Enter 与工具栏均通过；Command 使用 TipTap Mod 映射 |
| 源码 / WYSIWYG 往返 | Passed | 三次逐字比较；单页 Frontmatter、分页和普通 HR 不丢失 |
| 动态只读与移动端 | Passed | `setEditable(false)` 禁用全部单页控件；390px 触摸热区 ≥ 40px，无横向溢出 |
| 普通文档编辑回归 | Passed | HR / Frontmatter、普通 Mod+Enter、既有全局快捷键和无 Slides 工具按钮 |
| Paper Notes 编辑回归 | Passed | 创建、真实 PDF 上传、阅读器及 `probe-p03-paper-ux.mjs` 页码 / 区域 / 异常锚点 |
| TypeScript | Passed | `npm run typecheck` |
| 完整自动化测试 | Passed | `npm test`：206 tests，206 passed，0 failed |
| 构建 | Passed | 最终 `npm run build` 通过；仅有既有大 Chunk 提示 |
| Editor 浏览器探针 | Passed | `node probes/probe-slides-editor.mjs`；临时 Vault 自动保存，Runtime 异常 0 |
| Scroll 浏览器探针 | Passed | `node probes/probe-slides-scroll.mjs`；既有前台滚动回归通过 |
| Presentation 浏览器探针 | Passed | `node probes/probe-slides-presentation.mjs`；快捷键、焦点与全屏回归通过 |
| 临时环境清理 | Passed | 临时 Vault / 服务器 / 浏览器自清；P04 截图删除，Paper 跟踪截图恢复 |

#### 4.4.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 当前 Slide 检查器、单页事务更新、首页显式配置、紧凑正文摘要、带页码和设置入口的 Separator、Slides 分层大纲、无标题页与精确跳转、平台化插页按钮及 `Mod+Enter` 均已实现；文档级 Dashboard 未复制或改写。类型检查、最终构建、206 项完整测试、编辑器 / Scroll / Presentation / Paper 浏览器探针和截图复核全部通过。
- **Remaining:** P04 范围内无。全局跨视口最终验收项仍留给 P05；macOS Command 未做实体系统测试，已明确记录为标准 `Mod` 映射验证。
- **Handoff:** P05 必须复用 `slide-editor-model.ts` 的页面 / 选区模型与 `WebEditorHandle` 事务通路，重点复验 RightDrawer、TipTap、源码模式和自动保存同步，并补齐 1920 / 1024 / 320px 编辑器视觉、完整无障碍及 Demo / Production 验收。保留 Slides `Mod+Enter` 优先级和普通文档 / 代码块回退，不得另建 Markdown 状态、移动文档级 YAML 编辑器，或把未知单页字段的既有诊断误当作数据丢失。

---

### 4.5 Phase P05：跨端验收与回归

> **Status:** Completed
>
> **Dependencies:** P02、P03、P04

#### 4.5.1 Objectives and Scope

对重构后的 Slides 进行完整的浏览器、响应式、无障碍和回归验收。

本阶段不新增大型功能，只修复实际测试中发现的问题，并确保三种文档类型共存正常。

#### 4.5.2 Investigation

当前仓库已有：

- `tests/slides-format.test.mjs`
- `tests/slides-editor.test.mjs`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-editor.mjs`
- `probes/probe-slides-scroll.mjs`
- `probes/probe-slides-presentation.mjs`

现有浏览器 Probe 使用 Chrome DevTools Protocol，可以验证：

- Slides 编辑器启动与单页 Frontmatter 设置。
- WYSIWYG / Source 模式切换。
- 页面分隔符和设置面板。
- Scroll Snap 和长页面。
- Presentation Overlay。
- 键盘和触摸导航。
- 焦点、背景 inert 和滚动恢复。

应优先扩展现有测试，不应再建立重复的测试框架。

#### 4.5.3 Technical Design

**A. 视觉验收尺寸**

至少覆盖：

| 设备 | 视口宽度 | 验收重点 |
|---|---:|---|
| Desktop | 1440px | 画布、工具栏、控制栏 |
| Wide Desktop | 1920px | 最大宽度和留白 |
| Tablet | 1024px | 画布和控制栏布局 |
| Mobile | 390px | 正文、触摸和安全区域 |
| Narrow Mobile | 320px | 无横向溢出 |

**B. 内容验收样例**

必须覆盖：

- 封面页。
- 普通标题和段落页。
- 列表页。
- 代码页。
- 数学公式页。
- 表格页。
- 图片背景页。
- 长内容页。
- 无标题页。
- 最后一页。

**C. 交互验收**

必须覆盖：

- 鼠标滚动。
- 上一页 / 下一页按钮。
- Scroll Mode 键盘。
- Presentation Mode 键盘。
- 快捷键帮助。
- 原生全屏和降级模式。
- 触摸滑动。
- 鼠标与键盘混合操作。
- 快速连续切页。
- 退出和重新进入播放。

**D. 无障碍**

- 按钮具有明确的 accessible name。
- 进度条使用正确的 ARIA 状态。
- 当前 Slide 使用 `aria-current` 或等效状态。
- Presentation Overlay 保持 Dialog 语义。
- 背景内容在播放时不可交互。
- 焦点进入和退出恢复正确。
- `Escape` 始终提供明确退出路径。
- reduced-motion 用户不会受到不必要的动画影响。

#### 4.5.4 Implementation Plan

##### Step 1：扩展自动化测试

**Objective**

为本次重构新增明确的行为保障。

**Implementation**

1. 更新首屏默认 Cover 测试。
2. 更新 Slides 排版相关 SSG 测试。
3. 更新 Scroll Mode 导航测试。
4. 更新快捷键和焦点冲突测试。
5. 更新 RightDrawer 当前页设置测试。
6. 更新源码 / WYSIWYG 往返测试。

**Expected Result**

新增体验具有可重复的自动化验证。

**Completion Criteria**

- 新增测试全部通过。
- 原有 Slides 测试无回归。
- 普通博客和 Paper Notes 测试通过。

##### Step 2：执行浏览器视觉与交互验收

**Objective**

验证自动化测试未覆盖的真实视觉和操作问题。

**Implementation**

1. 使用现有 Probe 启动本地测试服务器。
2. 在桌面端和移动端生成截图。
3. 检查五种视口尺寸。
4. 测试不同内容密度的 Slide。
5. 测试滚动和播放模式切换。
6. 测试快捷键帮助和原生全屏。
7. 检查浏览器 Console 错误。

**Expected Result**

Slides 在真实浏览器中具有稳定的视觉和交互表现。

**Completion Criteria**

- 无明显布局错位。
- 无内容裁切。
- 无键盘导航失效。
- 无焦点或滚动状态残留。

##### Step 3：完整回归与最终交付

**Objective**

确保重构没有影响 TydoraWeb 的其他文档类型和现有功能。

**Implementation**

1. 运行项目现有测试命令。
2. 运行构建和 CI 检查。
3. 验证普通博客发布和阅读。
4. 验证 Paper Notes 与 PDF 阅读器。
5. 验证 Demo 和 Production 资源路径。
6. 更新本计划的执行报告和最终交付报告。

**Expected Result**

Slides UX 重构完成，且不影响其他文档类型。

**Completion Criteria**

- 所有必要测试真实执行并通过。
- 未通过或未执行项目明确记录。
- 全局验收标准全部满足，或对遗留项给出明确说明。

#### 4.5.5 Execution Report

> **Execution Status:** Completed。2026-12-12 完成补充自动化、五视口真实浏览器与截图验收、背景对比度修复、三类文档回归及本地 CI 等价检查；未提交、推送、部署或操作生产 Vault。

##### Step 1：扩展自动化测试

**Actual Changes**

- 复核并保留 P01–P04 已完成的 Cover、排版、导航、快捷键、当前页检查器与源码往返测试；基线三项 Slides 测试共 24 项全部通过。
- 扩展 SSG 断言，明确滚动区域与 Slide 的可访问名称、进度条完整 ARIA 数值、控制组名称、编辑链接，以及图片 / 深色背景对比度实现和静态资源。
- 扩展现有三条 CDP 探针，把 `console.error` 与 Runtime 异常同时纳入失败条件；Scroll 探针新增独立十页验收 Deck，Editor 探针补齐多视口及普通博客完整发布链路，Presentation 探针复用并复验全部键盘、焦点、全屏和触摸场景。

**Modified Files**

- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-scroll.mjs`
- `probes/probe-slides-presentation.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。最终 SSG 5 / 5 通过；完整 `npm test` 为 206 tests、206 passed、0 failed，普通博客、Paper Notes 与既有 Slides 测试均无回归。

##### Step 2：执行浏览器视觉与交互验收

**Actual Changes**

- 在临时 Vault 建立十页验收 Deck，分别覆盖封面、标题段落、列表、代码、数学公式、表格、图片背景、长内容、无标题页和最后一页；不修改真实用户文档。
- 在 1440×900、1920×1080、1024×768、390×844、320×700 逐页检查页面状态、最大宽度、控制栏、横向溢出、裁切和富媒体；生成并人工复核 38 张专用验收截图及编辑器 / Presentation 截图。
- 使用 Chromium Accessibility Tree 验证按钮和链接均有非空 accessible name；验证唯一 `aria-current`、进度条 min / max / now / text、Dialog 语义、背景 inert、焦点圈定与退出恢复。
- 真实执行鼠标滚轮、双向按钮、Scroll / Presentation 键盘、帮助、原生 Fullscreen、API 拒绝与不支持降级、触摸滑动、鼠标键盘混合、快速切页及八次退出重进；reduced-motion 下无转场或非必要动画。
- 截图发现图片背景和显式深色纯色背景仍沿用深色文字。为图片背景增加局部深色渐变遮罩与高对比前景；新增 `updateSlideContrast()` 根据计算背景色相对亮度切换 `slide-has-dark-background`，浅色纯色保持原前景，并监听网站主题变化。
- 补充浅色 `#f8fafc`、深色 `#101827` 和图片背景的逐视口计算样式及截图断言。最终三种背景均清晰可读，无 Markdown 或存储格式改动。

**Modified Files**

- `server/ssg/styles/slides.css`
- `server/ssg/scripts/slides.js`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-scroll.mjs`
- `probes/probe-slides-presentation.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。五种视口、十类内容和全部约定交互均通过；最终三条 Slides 探针 Runtime 异常与 Console 错误均为 0，临时截图复核后已删除。

##### Step 3：完整回归与最终交付

**Actual Changes**

- 执行 `npm run typecheck`、`npm run build`、`npm test`，与仓库 CI 的本地检查顺序一致；构建仅有既有 Vite 大 Chunk 提示。
- Editor 探针通过工作台完成普通博客创建、编辑、保存、发布、自动跳转及 Production 根路径阅读，并复验普通 HR、全局快捷键和 Markdown 不变。
- 执行 `probe-p02-blog-ux.mjs`：四篇临时普通文章发布，首页 9 种宽度、文章 5 种宽度、归档、搜索、目录、富媒体和文章导航全部通过，浏览器异常 0。
- 执行 `probe-p03-paper-ux.mjs`：真实 PDF 发布、阅读器、页码、文本 / 区域锚点、异常锚点、搜索、缩放、全屏、移动面板和进度持久化全部通过，浏览器异常 0。
- SSG 在 `basePath: ""` 与 `/demo` 分别生成并断言三类文档、静态资源、缓存版本、首页、归档和搜索数据；Slides 发布 / 重建 / 取消发布的真实 HTTP 生命周期通过。
- 已更新第五章全局验证与第六章最终交付报告。未触发远端 GitHub CI，因为本 Phase 按要求不推送；本地已执行 CI 中全部对应命令。

**Modified Files**

- `docs/slides-ux-plan.md`

**Result**

Passed。类型检查、构建、206 项自动化、三条 Slides 探针、普通博客 UX 探针和 Paper/PDF 探针全部真实执行并通过；Demo 与 Production 路径均已验证。

**Additional Findings and Deviations**

- 初次扩展 Scroll 探针时，新增验收 Deck 改变了首页首篇文章，旧断言误取另一篇 Slides；已改为按 `slides/browser` URL 锚定，属于探针修正，不是产品回归。
- 普通博客发布按既有产品设计自动跳转前台，初版探针仍等待工作台状态导致超时；已改为等待真实前台 URL 和 `.article-shell`，随后完整通过。
- 实际截图验收新增修复了图片 / 深色纯色背景的对比度问题；这是本 Phase 唯一产品行为修复，没有新增大型功能或依赖。
- macOS Command 未进行实体系统测试；Windows 真实 Ctrl+Enter 和 TipTap 标准 `Mod` 映射、平台 Tooltip 已验证。远端 CI 与线上部署未执行，均如实保留给后续统一流程。

**Unresolved Issues**

P05 验收范围内无未解决问题。上述 macOS 实体设备与远端 CI / 部署限制不影响本地验收结论，未将其伪记为已执行。

#### 4.5.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Slides Format Tests | Passed | 单页 Frontmatter / Cover / 背景；完整测试包含全部格式用例 |
| Slides Editor Tests | Passed | 当前页检查器 / Separator / Mod+Enter / 序列化 |
| Slides SSG Tests | Passed | `node --test tests/slides-ssg.test.mjs`：5 / 5；布局、ARIA、资源与背景对比度 |
| Scroll Browser Probe | Passed | 五视口、十类内容、真实滚轮 / 按钮、长页面；Runtime / Console 错误 0 |
| Presentation Browser Probe | Passed | 快捷键、帮助、焦点、全屏、降级、触摸和重复进入；Runtime / Console 错误 0 |
| Editor Browser Probe | Passed | 检查器、往返、全局快捷键、普通发布、Paper 创建上传；Runtime / Console 错误 0 |
| 1440px 截图验收 | Passed | Desktop；十页全部截图并人工复核 |
| 1920px 截图验收 | Passed | Wide Desktop；1120px 最大画布和两侧留白正常 |
| 1024px 截图验收 | Passed | Tablet；画布、控制栏和编辑器检查器正常 |
| 390px 截图验收 | Passed | Mobile；正文、44px 操作、安全区域和触摸滑动正常 |
| 320px 截图验收 | Passed | Narrow Mobile；无页面级横向溢出，帮助与检查器可达 |
| 普通博客回归 | Passed | 工作台创建 / 编辑 / 保存 / 发布 / 阅读；`probe-p02-blog-ux.mjs` 通过 |
| Paper Notes 回归 | Passed | 真实 PDF / 锚点 / 阅读器 / 移动与持久化；`probe-p03-paper-ux.mjs` 通过 |
| Demo 路径 | Passed | `/demo` 浏览器页面、编辑 URL、静态资源和缓存版本 |
| Production 路径 | Passed | 根路径 SSG、普通文章和三类文档资源隔离 |
| 构建和 CI | Passed | `npm run typecheck`、`npm run build`、`npm test`；206 / 206；远端 CI 未触发 |
| 临时环境清理 | Passed | 临时 Vault / 服务器 / 浏览器自清；本次截图删除，历史探针截图恢复 |

#### 4.5.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 自动化补充、五视口与十类内容截图、完整交互与无障碍、背景对比度修复、三类文档和 Demo / Production 回归、本地 CI 等价检查及最终报告均已完成。
- **Remaining:** 本 Phase 无代码或验收遗留。远端 GitHub CI、提交、推送和部署按任务约束未执行，由编排器后续统一处理。
- **Handoff:** 保留背景对比度回归和三条探针的 Console 错误门禁；后续修改 Slides 时应继续覆盖浅色 / 深色 / 图片背景、五视口及三类文档共存。第五章和第六章已与真实执行结果同步。

<!-- AGENT-FILL:END | PHASE-DETAILS -->

---

## 5. 全局测试与集成验证

<!-- AGENT-FILL:START | GLOBAL-VERIFICATION -->

### 5.1 Integration Testing

| Integration | Result | Notes |
|---|---|---|
| Slide Page Frontmatter → Parser → SSG | Passed | 页面布局、浅色 / 深色 / 图片背景和校验一致 |
| Scroll Mode → Presentation Mode | Passed | 当前页、唯一 DOM、页码和进度同步 |
| Presentation Mode → Fullscreen API | Passed | 真实全屏、ARIA 状态、API 拒绝 / 不支持降级和重试 |
| Fullscreen → Overlay Exit | Passed | 帮助优先，其后 Escape 依次退出全屏与 Overlay；无状态残留 |
| RightDrawer → TipTap 当前页属性 | Passed | 单页事务更新、页面隔离、未知字段与注释保留 |
| WYSIWYG → Source → WYSIWYG | Passed | 三次逐字往返，单页配置和分页不丢失 |
| Slides 发布 → 前台页面 | Passed | HTTP 创建 / 发布 / 重建 / 取消发布及页面内容、导航、资源正确 |
| Demo / Production 静态资源 | Passed | 两种 basePath、缓存版本和三类文档资源隔离 |

### 5.2 Regression Testing

必须运行项目现有测试和构建流程，并重点验证：

- 普通博客创建、编辑、保存、发布和阅读。
- Paper Notes 创建、PDF 上传、PDF 阅读器及锚点跳转。
- 文档级 YAML Dashboard 由 `yaml-metadata-plan.md` 验收；本计划只确认单页检查器不会覆盖或破坏该面板。
- 普通 Markdown 水平分割线。
- Markdown 数学公式、代码高亮、表格、Callout 和双链。
- 首页、归档、搜索和文章导航的基础可用性；文档级标签索引与筛选由 `yaml-metadata-plan.md` 验收。
- Demo 与 Production 的资源路径和静态页面生成。
- 现有全局快捷键：`Ctrl+/`、`Ctrl+Shift+F`、`Ctrl+,`、`Ctrl+S` 和 `Ctrl+K`。
- 现有格式工具栏快捷键和 Tooltip。

具体测试命令以仓库当前 `package.json` 和 CI 配置为准，不得猜测或记录未执行的命令为通过。

**实际回归结果：** 上述项目全部通过。普通博客工作台发布与公开 UX 探针覆盖创建、编辑、保存、发布、阅读、首页、归档、搜索和文章导航；Paper/PDF 探针覆盖上传、阅读器、有效与异常锚点及进度保存。Slides 编辑器探针确认普通 HR、共享 Markdown 富媒体、文档级 Dashboard 共存、`Ctrl+/`、`Ctrl+Shift+F`、`Ctrl+,`、`Ctrl+S`、`Ctrl+K` 与格式工具栏 Tooltip 无回归。完整 206 项测试、构建及 Demo / Production SSG 均通过。

### 5.3 Overall Acceptance

| Acceptance Criteria | Result | Notes |
|---|---|---|
| 单页背景配置正确渲染 | Passed | 浅色 / 深色 / 图片、对比度和校验均通过 |
| 第一张 Slide 默认 Cover | Passed | 显式 `layout: default` 优先 |
| Slides 独立排版 | Passed | 不加载普通博客 `prose.css`，标题无文章式边框 |
| 背景颜色可视化配置 | Passed | 颜色选择器、文本、图片预览、无效值与只读保护 |
| Scroll Mode 视觉重构 | Passed | 五视口画布、工具栏、留白和无裁切 |
| Scroll Mode 按钮导航 | Passed | 上一页 / 下一页、首尾禁用、真实滚轮同步 |
| Scroll Mode 键盘导航 | Passed | 方向键、PageUp / Down、Space、N / P、Home / End |
| Presentation 控制栏 | Passed | 进度、操作、44px 触摸热区与移动帮助 |
| Presentation 快捷键 | Passed | 四向方向键、N / P / F / ? 等全部通过 |
| 焦点冲突修复 | Passed | 真实点击按钮后仍可键盘导航，Space 保留按钮语义 |
| 原生全屏 | Passed | 真实 API、状态同步、失败 / 不支持降级 |
| RightDrawer 当前 Slide 检查器 | Passed | 仅单页属性；1920 / 1024 / 390 / 320 可见 |
| Slide Separator 编辑体验 | Passed | 页码、选中、设置入口和普通 HR 隔离 |
| Slides 大纲分组 | Passed | Slide + 标题、无标题页、重复标题和精确跳转 |
| Mod+Enter 插入新页 | Passed | Windows 真实 Ctrl；Command 由标准 Mod 映射，未做实体 macOS 测试 |
| 桌面 / 平板 / 移动端 | Passed | 1440 / 1920 / 1024 / 390 / 320 浏览器与截图验收 |
| 普通博客和论文笔记无回归 | Passed | 三类文档自动化、工作台发布、普通 UX 和 PDF 探针通过 |

### 5.4 Verification Conclusion

**Current Status:** Passed（本地验收）；远端 GitHub CI 与线上部署未执行。

实际执行并通过：

- `npm run typecheck`。
- `npm run build`；仅有既有大 Chunk 提示。
- `npm test`：206 tests、206 passed、0 failed。
- `node --test tests/slides-ssg.test.mjs`：5 / 5；三项 Slides 基线测试合计 24 / 24。
- `node probes/probe-slides-scroll.mjs`、`node probes/probe-slides-presentation.mjs`、`node probes/probe-slides-editor.mjs`：全部通过，Runtime 异常和 Console 错误均为 0。
- `node probes/probe-p02-blog-ux.mjs`：21 张截图、9 种首页宽度和 5 种文章宽度检查通过，浏览器异常 0。
- `node probes/probe-p03-paper-ux.mjs`：14 张截图、18 组测量和 20 组交互通过，浏览器异常 0。

桌面 1440 / 1920、平板 1024、移动 390 / 320 均完成真实浏览器检查和截图人工复核。十类内容无页面级横向溢出或裁切，长页完整可读。鼠标、键盘、触摸、帮助、原生全屏及降级、快速连续切页、重复进入、Dialog 焦点、背景 inert 和退出滚动恢复均通过；reduced-motion 无不必要动画。

普通博客创建工作台发布链路、公开 UX、Paper Notes 创建 / PDF 上传 / 阅读器 / 锚点 / 进度持久化均通过。Demo 与 Production 的 SSG 和资源路径已验证。截图验收中发现的图片及深色纯色背景对比度问题已修复并回归。

限制：macOS Command 仅验证 TipTap 标准 `Mod` 映射和平台 Tooltip，未做实体 macOS 测试；按任务约束未推送，因此未触发远端 GitHub CI，也未部署。上述项目不记为已执行。除这些环境 / 流程限制外，任务概览中的全部验收标准均已满足。

<!-- AGENT-FILL:END | GLOBAL-VERIFICATION -->

---

## 6. 最终交付报告

<!-- AGENT-FILL:START | FINAL-DELIVERY -->

### 6.1 Delivery Summary

**Status:** Completed（本地实现与验收完成，未提交、推送或部署）。

本次任务已在不改变现有 Slides Markdown 和文档存储格式的前提下，完成前台阅读、播放交互和单页编辑器的用户体验重构。文档级 YAML 元数据和标签体系继续由 `yaml-metadata-plan.md` 独立交付，本计划未复制或改写其公共字段链路。

P01–P05 全部完成。最终通过 206 项自动化测试、类型检查、构建、三条 Slides 浏览器探针、普通博客 UX 探针及 Paper/PDF 探针；1440 / 1920 / 1024 / 390 / 320 五种视口和十类内容均已验收。

### 6.2 Technical Changes

**Planned Changes**

- 第一张 Slide 默认 Cover。
- Slides 独立排版作用域。
- 背景颜色选择器和预览。
- Scroll Mode 工具栏、画布和翻页导航。
- Presentation Mode 控制栏、快捷键帮助和 Fullscreen API。
- RightDrawer 文档级和单页级 Slides 检查器。
- Slide Separator 与 Slides 大纲优化。
- `Mod+Enter` 插入新页。
- 自动化测试和浏览器 Probe 更新。

**Actual Changes:**

- 首个有效 Slide 默认 Cover，显式布局优先；`.slides-prose` 独立排版覆盖标题、列表、代码、表格、公式、图片、引用、Callout 和双链。
- 单页背景使用颜色选择器、文本、图片预览、错误保护与恢复默认；图片背景具有可读遮罩，纯色背景按计算亮度动态选择高对比前景。
- Scroll Mode 使用紧凑工具栏、16:9 / 自然高度画布、1120px 最大宽度、可见双向导航、同步页码与进度、长页 Snap 降级及移动安全区域。
- Presentation Mode 复用唯一 DOM 和导航状态，提供完整键盘、帮助抽屉、焦点圈定、背景 inert、原生全屏 / 降级、触摸及退出恢复。
- RightDrawer 提供当前 Slide 检查器，通过 TipTap transaction 和 `patchSlidePageMeta()` 更新；正文保留紧凑摘要，Separator 显示页码和设置入口，Slides 大纲支持页面 / 标题层级及无标题页。
- 工具栏与 `Mod+Enter` 支持插入下一页；源码 / WYSIWYG 逐字往返，普通 HR、普通文档和文档级 Dashboard 不受影响。
- 扩展格式、编辑器、SSG 和三条 CDP 探针；新增五视口十类内容、AX 名称、Console 错误门禁、普通博客发布与背景对比度回归。
- 未新增依赖，未改变 `.tydora` 格式、Markdown 分页语法或文档级 YAML 元数据职责边界。

### 6.3 Known Issues

计划调查确认的六项原始问题均已解决并验收：首屏 Cover、独立排版、Scroll 导航、按钮焦点冲突、正文单页表单和背景颜色选择器。

实际开发中追加发现并解决：

- P03 初次验收发现 Scroll 帮助焦点圈定条件不完整，以及全屏异步关闭后的旧滚动回写，均已修复并通过专项探针。
- P04 发现 HardBreak 抢先消费 `Mod+Enter`、首页显式配置误算空白页，均已修复并保留普通文档 / 代码块回退。
- P05 截图发现图片背景和显式深色纯色背景的文字对比度不足，已分别通过遮罩和亮度感知前景修复；浅色纯色及五种视口均已回归。

文档级标题、标签和 Frontmatter 相关问题继续由 `yaml-metadata-plan.md` 跟踪，不属于本计划遗留问题。

**当前无已知阻塞或本计划范围内的未解决缺陷。** macOS Command 未做实体系统测试；远端 GitHub CI 和线上部署因本任务不推送、不部署而未执行，未伪记为通过。

### 6.4 Deployment Notes

- 未改变 `.tydora` 存储格式，未迁移或批量修改现有 Slides Markdown，未操作生产 Vault。
- 未引入新的完整演示框架运行时或任何新依赖，继续使用现有 SSG 和静态资源同步流程。
- Production 与 Demo 的资源路径和缓存版本已在本地 SSG 与临时服务器验证；线上部署和远端 CI 未执行。
- 首屏默认 Cover 会影响没有显式设置 `layout` 的现有 Slides；需要旧布局时可显式设置 `layout: default`，该优先级已由解析、SSG 和浏览器测试确认。
- 背景对比度调整只改变前台显示层：图片增加可读遮罩，深色纯色使用高对比前景，浅色纯色保持原前景，不回写用户 Markdown。
- 构建只有既有 Vite 大 Chunk 提示，没有新增依赖或分包变化。
- 按任务约束，本 Phase 未 commit、push 或部署；由编排器在文档全部 Phase 完成后统一处理。

### 6.5 Final Status

**Overall Status:** Completed（本地实现与验收完成）

**Completion Summary:**

P01–P05 已全部完成。保留了成熟的页面数据格式、Markdown 解析、SSG 和单 DOM 播放基础设施，完成幻灯片排版、导航、快捷键、单页检查器、演示交互和背景可读性重构。文档级 YAML 元数据及标签语义仍严格遵循 `yaml-metadata-plan.md`，未在本计划中重复实现。

最终验证包括 206 / 206 自动化测试、TypeScript、生产构建、五视口十类内容截图、完整 Slides 交互与无障碍、普通博客发布 / 公开 UX、Paper/PDF 阅读器与锚点、Demo / Production 路径。所有本地必要检查均通过，临时环境和截图已清理。

**Remaining Work:**

本计划无代码或本地验收遗留。远端 GitHub CI、提交、推送和部署按任务边界由编排器后续统一执行；macOS 实体设备验证未执行，标准 `Mod` 映射已覆盖。

**Final Conclusion:**

Slides UX 重构已达到任务概览中的本地验收标准，且普通博客、Paper Notes 与 Slides 三类文档共存正常。未推翻既有数据模型，未新增演示运行时或依赖，未修改公共 YAML 元数据链路。

<!-- AGENT-FILL:END | FINAL-DELIVERY -->

---

## 7. 代码审查参考

以下文件是本次计划制定时重点检查的现有实现。Agent 开发前应重新检查目标分支中的实际内容，不得仅凭文件名推断实现。

| 文件 | 当前职责 / 本次关注点 |
|---|---|
| `shared/slides-format.ts` | Slides 解析、默认布局、背景校验和 Frontmatter 更新 |
| `server/ssg/builder.mjs` | Slides 渲染数据和 SSG 构建入口；文档级元数据提取由 `yaml-metadata-plan.md` 负责 |
| `server/ssg/templates.mjs` | Slides 页面 DOM、元信息和导航控制 |
| `server/ssg/styles/slides.css` | 画布、Scroll Mode 和 Presentation Mode 样式 |
| `server/ssg/scripts/slides.js` | 当前页同步、键盘、触摸和播放状态 |
| `src/Editor/extensions/slide-separator.ts` | Slide Separator 与单页 Frontmatter 节点 |
| `web/features/slides/SlideFrontmatterDashboardView.tsx` | 单页设置 NodeView |
| `web/features/frontmatter/YamlDashboardView.tsx` | 文档级 Frontmatter Dashboard；本计划不修改，归 `yaml-metadata-plan.md` 管理 |
| `web/features/frontmatter/frontmatter-dashboard.css` | 现有属性卡片和表单样式 |
| `web/features/inspector/RightDrawer.tsx` | 搜索 / 大纲 / 文档右侧面板 |
| `web/dashboard.tsx` | 工作台快捷键、编辑器和 RightDrawer 通信 |
| `web/web-editor.tsx` | TipTap 扩展、NodeView 和编辑器命令 |
| `web/features/toolbar/FormatToolbar.tsx` | 工具栏 Tooltip 和快捷键展示 |
| `tests/slides-format.test.mjs` | Slides 格式测试 |
| `tests/slides-editor.test.mjs` | Slides 编辑器测试 |
| `tests/slides-ssg.test.mjs` | Slides SSG 页面结构、布局和资源测试 |
| `probes/probe-slides-editor.mjs` | 浏览器编辑器 Probe |
| `probes/probe-slides-scroll.mjs` | Scroll Mode 浏览器 Probe |
| `probes/probe-slides-presentation.mjs` | Presentation Mode 浏览器 Probe |

### 7.1 External Design References

- Slidev Syntax: https://sli.dev/guide/syntax
- Slidev Layout: https://sli.dev/guide/layout
- MDN CSS Scroll Snap: https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll_snap
- MDN `scroll-snap-type`: https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/scroll-snap-type
- WAI-ARIA Modal Dialog Pattern: https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/

这些资料用于参考 Markdown 页面组织、首屏 Cover 约定、滚动吸附边界和 Dialog 焦点行为。不得将外部项目的完整技术栈直接复制到 TydoraWeb。

---

> **最终维护要求：** 本文档必须准确反映任务的实际状态。新增 Phase 时直接追加到第四章；修改计划时保留必要的变更说明；完成阶段后同步更新路线图。所有计划、实施记录和测试报告均由 Agent 负责维护。
