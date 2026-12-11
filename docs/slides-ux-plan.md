# Tydora Slides 用户体验与界面重构计划

> **Status:** Planning
>
> **Created:** 2026-12-11
>
> **Last Updated:** 2026-12-11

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

- [ ] 第一张 Slide 在没有显式布局配置时使用 Cover 布局。
- [ ] 显式设置 `layout: default` 后仍按普通内容页显示。
- [ ] Slides 不再继承普通博客 H1/H2 的文章式边框和间距。
- [ ] 封面、普通内容页、居中页和章节页具有清晰且一致的排版规则。
- [ ] 单页背景颜色、布局和样式配置能正确解析、编辑和渲染。
- [ ] Scroll Mode 具有可见的上一页 / 下一页按钮和进度反馈。
- [ ] Scroll Mode 支持约定的逐页键盘导航。
- [ ] 长内容页仍可完整阅读，Scroll Snap 不会阻止用户访问内容。
- [ ] Presentation Mode 的控制栏视觉层级清晰，按钮具有足够大的点击区域。
- [ ] Presentation Mode 支持约定的快捷键及帮助提示。
- [ ] 点击播放控制按钮后，键盘导航不会因焦点停留在按钮上而失效。
- [ ] `F` 能在支持的浏览器中切换原生全屏；失败时覆盖模式仍可用。
- [ ] `Escape` 的全屏退出和演示退出行为符合约定。
- [ ] 退出播放后恢复原始滚动位置和合理的焦点位置。
- [ ] 单页设置不再以大型表单卡片打断正文。
- [ ] 右侧面板能够编辑当前 Slide 的页面属性。
- [ ] Slide Separator 能显示页码并支持快速打开当前页检查器。
- [ ] `Ctrl+Enter` / `⌘+Enter` 能在编辑器中插入 Slide 分隔符。
- [ ] 源码模式与 WYSIWYG 模式往返后内容和页面配置不丢失。
- [ ] Slides 工具栏若展示文档标题或标签，只消费共享数据层提供的解析结果；不得在本计划中重复实现标题解析、标签提取或索引。
- [ ] 本计划不修改公共 YAML `title` / `tags` 编辑 UI、标题优先级或标签管理链路。
- [ ] 桌面端、平板和移动端均通过浏览器验收。
- [ ] 普通博客、论文笔记和现有编辑器快捷键通过回归测试。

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
| P01 | Slides 视觉基础修复 | 封面默认布局、专用排版和单页背景配置控件 | 无 | Not Started |
| P02 | 前台 Scroll Mode 视觉重构 | 重做页面画布、头部、进度和滚动导航 | P01 | Not Started |
| P03 | Presentation Mode 与快捷键重构 | 统一键盘导航、控制栏、快捷键帮助和原生全屏 | P02 | Not Started |
| P04 | 单页检查器与编辑器体验重构 | 将单页配置移入当前 Slide 检查器，改善分页提示、大纲和编辑快捷键 | P01；yaml-metadata-plan 的 P02 完成后集成 | Not Started |
| P05 | 跨端验收与回归 | 完成视觉、交互、无障碍和三类文档回归验证 | P02、P03、P04 | Not Started |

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

> **Status:** Planning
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

> **Execution Status:** Not Started。当前仅完成 Slides 页面布局、样式继承和单页背景控件调查，尚未修改代码。

##### Step 1：调整第一张 Slide 默认布局

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 2：建立 Slides 专用排版样式

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 3：改进单页背景配置控件

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

**Additional Findings and Deviations**

None.

**Unresolved Issues**

None identified during planning. Implementation-time findings must be recorded here.

#### 4.1.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 第一张 Slide 默认 Cover | Not Run | 未显式指定 layout |
| 后续 Slide 默认 Default | Not Run | 未显式指定 layout |
| 显式 `layout: default` | Not Run | 覆盖默认 Cover |
| Slides 标题排版 | Not Run | H1/H2 无博客式边框 |
| 代码 / 表格 / 公式 / 图片 | Not Run | 样式完整 |
| 背景颜色选择器 | Not Run | HEX 双向同步 |
| 背景图片 URL | Not Run | 预览和校验 |
| 无效背景值 | Not Run | 原始内容保留 |
| 单页 Frontmatter 未知字段 | Not Run | 更新时不丢失 |

#### 4.1.7 Phase Conclusion

- **Final Status:** Planning
- **Completed:** 已完成默认布局、样式继承和单页背景控件的问题调查；尚未实施代码修改。
- **Remaining:** Cover 默认布局、Slides 专用排版和单页背景控件。
- **Handoff:** P02、P03 和 P04 必须使用本阶段确定的页面布局与背景语义，不得另行定义重复的数据字段。

---

### 4.2 Phase P02：前台 Scroll Mode 视觉重构

> **Status:** Planning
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

> **Execution Status:** Not Started。当前仅完成界面调查和设计方案，尚未修改代码。

##### Step 1：重构 Slides 顶部工具栏

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 2：重构 Slide 画布和内容排版

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 3：重构 Scroll Mode 导航与进度

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 4：桌面端和移动端适配

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

**Additional Findings and Deviations**

None.

**Unresolved Issues**

None identified during planning. Implementation-time findings must be recorded here.

#### 4.2.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 顶部工具栏桌面布局 | Not Run | 标题 / 播放 / 编辑 |
| 顶部工具栏移动布局 | Not Run | 无按钮挤压 |
| Cover 画布 | Not Run | 居中和比例 |
| Default 内容页 | Not Run | 排版和空间 |
| Center / Section 布局 | Not Run | 布局差异 |
| Scroll Mode 上一页 / 下一页 | Not Run | 按钮导航 |
| 页码和进度同步 | Not Run | 滚动与按钮 |
| 第一页 / 最后一页 | Not Run | 禁用状态 |
| 长页面 Scroll Snap | Not Run | mandatory / proximity |
| 长代码块 / 表格 | Not Run | 内容可访问 |
| 1440px 桌面 | Not Run | 完整截图 |
| 1024px 平板 | Not Run | 完整截图 |
| 390px 移动端 | Not Run | 完整截图 |
| 320px 窄屏 | Not Run | 无溢出 |
| 浅色 / 深色主题 | Not Run | 主题一致 |

#### 4.2.7 Phase Conclusion

- **Final Status:** Planning
- **Completed:** 已完成当前 SSG 页面结构、Scroll Mode CSS 和状态同步逻辑调查；尚未实施界面修改。
- **Remaining:** 工具栏、画布、滚动导航和响应式布局。
- **Handoff:** P03 必须复用本阶段的页码状态和统一页面定位接口，不得另外维护一套独立的 currentIndex。

---

### 4.3 Phase P03：Presentation Mode 与快捷键重构

> **Status:** Planning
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

> **Execution Status:** Not Started。当前仅完成快捷键和播放控制代码调查，尚未实施修改。

##### Step 1：统一 Slide 导航逻辑

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 2：补齐快捷键和焦点处理

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 3：增加快捷键帮助面板

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 4：接入原生全屏

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

**Additional Findings and Deviations**

None.

**Unresolved Issues**

None identified during planning. Implementation-time findings must be recorded here.

#### 4.3.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Scroll Mode ArrowUp / ArrowDown | Not Run | 逐页导航 |
| Scroll Mode Space / Shift+Space | Not Run | 逐页导航 |
| Scroll Mode N / P | Not Run | 字母快捷键 |
| Presentation Arrow / PageUp / PageDown | Not Run | 双向导航 |
| Presentation N / P | Not Run | 字母快捷键 |
| Home / End | Not Run | 首尾跳转 |
| 点击按钮后继续键盘导航 | Not Run | 焦点冲突回归 |
| Space 激活按钮 | Not Run | 原生按钮语义 |
| 输入框快捷键冲突 | Not Run | 不抢占输入 |
| `?` 快捷键帮助 | Not Run | 打开 / 关闭 |
| 帮助面板焦点管理 | Not Run | 键盘访问 |
| F 原生全屏 | Not Run | 支持的浏览器 |
| Fullscreen API 失败降级 | Not Run | Overlay 仍可用 |
| Escape 全屏退出顺序 | Not Run | 全屏 / Overlay |
| 触摸滑动 | Not Run | 移动端 |
| 退出后的滚动和焦点恢复 | Not Run | 状态一致 |

#### 4.3.7 Phase Conclusion

- **Final Status:** Planning
- **Completed:** 已完成当前快捷键、控制栏和焦点过滤逻辑调查；尚未实施交互修改。
- **Remaining:** 统一导航、完整快捷键、帮助面板和原生全屏。
- **Handoff:** P05 必须覆盖鼠标、键盘、触摸混合操作，不能只验证单一输入方式。

---

### 4.4 Phase P04：单页检查器与编辑器体验重构

> **Status:** Planning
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

> **Execution Status:** Not Started。当前仅完成单页编辑器结构调查和设计方案，尚未实施代码修改。

##### Step 1：实现当前 Slide 检查器

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 2：改进 Slide Separator

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 3：Slides 大纲和插入快捷键

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

**Additional Findings and Deviations**

None.

**Unresolved Issues**

None identified during planning. Implementation-time findings must be recorded here.

#### 4.4.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 当前 Slide 自动识别 | Not Run | 光标跨页 |
| 单页布局修改 | Not Run | 只修改当前页 |
| 单页背景修改 | Not Run | 颜色 / 图片 |
| 单页样式修改 | Not Run | lead / compact |
| 单页设置未知字段和注释保留 | Not Run | 不丢失数据 |
| 正文不再显示完整单页设置卡片 | Not Run | 编辑器视觉 |
| 文档级 YAML Dashboard 不回归 | Not Run | 不修改公共元数据 UI |
| 文档级 Slides 属性不重复实现 | Not Run | theme / aspectRatio 仍归 YAML plan |
| Slide Separator 页码 | Not Run | 顺序正确 |
| Separator 设置入口 | Not Run | 当前页定位 |
| Slides 大纲分组 | Not Run | Slide + 标题 |
| 无标题 Slide 大纲 | Not Run | 页码仍显示 |
| 点击大纲跳转 | Not Run | Slide / 标题 |
| Mod+Enter 插入新页 | Not Run | Ctrl / Command |
| 源码 / WYSIWYG 往返 | Not Run | 不丢失单页 Frontmatter |
| 普通文档编辑回归 | Not Run | HR / Frontmatter |
| Paper Notes 编辑回归 | Not Run | PDF 和锚点 |

#### 4.4.7 Phase Conclusion

- **Final Status:** Planning
- **Completed:** 已确认当前单页设置卡片来自 TipTap NodeView，且现有 RightDrawer 可以承载当前 Slide 检查器；尚未实施界面调整。
- **Remaining:** 当前 Slide 检查器、分页提示、大纲和插页快捷键。
- **Handoff:** P05 需要验证 RightDrawer、TipTap 选区、源码模式和自动保存之间的同步行为；文档级 YAML Dashboard 由 `yaml-metadata-plan.md` 独立验收。

---

### 4.5 Phase P05：跨端验收与回归

> **Status:** Planning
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

> **Execution Status:** Not Started。当前仅制定验收方案，尚未执行测试。

##### Step 1：扩展自动化测试

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 2：执行浏览器视觉与交互验收

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

##### Step 3：完整回归与最终交付

**Actual Changes**

Not yet executed.

**Modified Files**

None.

**Result**

Not Run.

**Additional Findings and Deviations**

None.

**Unresolved Issues**

None identified during planning. Implementation-time findings must be recorded here.

#### 4.5.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Slides Format Tests | Not Run | 单页 Frontmatter / Cover / 背景 |
| Slides Editor Tests | Not Run | 当前页检查器 / Separator |
| Slides SSG Tests | Not Run | 页面 / 布局 / 资源 |
| Scroll Browser Probe | Not Run | 桌面 / 移动 / 长页面 |
| Presentation Browser Probe | Not Run | 快捷键 / 焦点 / 全屏 |
| 1440px 截图验收 | Not Run | Desktop |
| 1920px 截图验收 | Not Run | Wide Desktop |
| 1024px 截图验收 | Not Run | Tablet |
| 390px 截图验收 | Not Run | Mobile |
| 320px 截图验收 | Not Run | Narrow Mobile |
| 普通博客回归 | Not Run | 创建 / 编辑 / 发布 |
| Paper Notes 回归 | Not Run | PDF / 锚点 / 阅读器 |
| Demo 路径 | Not Run | `/demo` |
| Production 路径 | Not Run | 根路径 |
| 构建和 CI | Not Run | 以仓库配置为准 |

#### 4.5.7 Phase Conclusion

- **Final Status:** Planning
- **Completed:** 已制定跨端和回归验收范围；尚未执行测试。
- **Remaining:** 自动化测试、浏览器截图、交互验收和最终回归。
- **Handoff:** 所有 Phase 完成后更新第五章和第六章，确保文档状态与真实执行结果一致。

<!-- AGENT-FILL:END | PHASE-DETAILS -->

---

## 5. 全局测试与集成验证

<!-- AGENT-FILL:START | GLOBAL-VERIFICATION -->

### 5.1 Integration Testing

| Integration | Result | Notes |
|---|---|---|
| Slide Page Frontmatter → Parser → SSG | Not Run | 页面布局和背景一致 |
| Scroll Mode → Presentation Mode | Not Run | 当前页同步 |
| Presentation Mode → Fullscreen API | Not Run | 全屏状态同步 |
| Fullscreen → Overlay Exit | Not Run | Escape 顺序 |
| RightDrawer → TipTap 当前页属性 | Not Run | 单页事务更新 |
| WYSIWYG → Source → WYSIWYG | Not Run | 单页配置和分页不丢失 |
| Slides 发布 → 前台页面 | Not Run | 页面内容、导航和资源正确 |
| Demo / Production 静态资源 | Not Run | basePath 与缓存版本 |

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

### 5.3 Overall Acceptance

| Acceptance Criteria | Result | Notes |
|---|---|---|
| 单页背景配置正确渲染 | Unverified | 颜色 / 图片 / 校验 |
| 第一张 Slide 默认 Cover | Unverified | 显式布局优先 |
| Slides 独立排版 | Unverified | 不继承博客标题样式 |
| 背景颜色可视化配置 | Unverified | 颜色选择器 |
| Scroll Mode 视觉重构 | Unverified | 画布和工具栏 |
| Scroll Mode 按钮导航 | Unverified | 上一页 / 下一页 |
| Scroll Mode 键盘导航 | Unverified | 方向键和快捷键 |
| Presentation 控制栏 | Unverified | 进度和操作 |
| Presentation 快捷键 | Unverified | N/P/F/? 等 |
| 焦点冲突修复 | Unverified | 点击按钮后仍可导航 |
| 原生全屏 | Unverified | API 失败降级 |
| RightDrawer 当前 Slide 检查器 | Unverified | 仅单页属性 |
| Slide Separator 编辑体验 | Unverified | 页码和设置入口 |
| Slides 大纲分组 | Unverified | Slide + 标题 |
| Mod+Enter 插入新页 | Unverified | Ctrl / Command |
| 桌面 / 平板 / 移动端 | Unverified | 1440 / 1024 / 390 / 320 |
| 普通博客和论文笔记无回归 | Unverified | 三类文档 |

### 5.4 Verification Conclusion

**Current Status:** Not Run.

目前完成了截图审查、GitHub 仓库代码调查和 UX 重构方案设计，尚未执行代码修改或测试。

Agent 应在全部 Phase 完成后更新本节，明确记录：

- 实际执行的测试命令。
- 通过、失败、未执行和未验证的项目。
- 桌面端、平板和移动端的实际验证情况。
- 浏览器快捷键和焦点管理的验证结果。
- 仍然存在的限制。
- 是否达到任务概览中的全部验收标准。

<!-- AGENT-FILL:END | GLOBAL-VERIFICATION -->

---

## 6. 最终交付报告

<!-- AGENT-FILL:START | FINAL-DELIVERY -->

### 6.1 Delivery Summary

**Status:** Not Started.

本次任务计划在不改变现有 Slides Markdown 和文档存储格式的前提下，完成前台阅读、播放交互和单页编辑器的用户体验重构。文档级 YAML 元数据和标签体系由 `yaml-metadata-plan.md` 独立交付。

实际交付内容需在开发完成后填写。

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

**Actual Changes:** Not yet recorded.

### 6.3 Known Issues

当前调查确认的问题：

1. 第一张 Slide 当前默认使用 `default`，没有采用更适合标题页的 Cover。
2. Slides 正文复用 `.prose`，普通博客标题边框和排版规则会影响幻灯片。
3. Scroll Mode 缺少可见的上一页 / 下一页按钮和明确的逐页键盘导航。
4. Presentation Mode 的交互式目标过滤可能导致点击翻页按钮后键盘导航失效。
5. 单页设置以 NodeView 表单卡片插入正文，打断编辑流。
6. 背景配置没有可视化颜色选择器。

文档级标题、标签和 Frontmatter 相关问题由 `yaml-metadata-plan.md` 跟踪，不属于本计划的待解决问题。

实际开发中发现的其他问题应追加在此处。

### 6.4 Deployment Notes

- 不计划改变 `.tydora` 存储格式。
- 不计划迁移现有 Slides Markdown。
- 不计划引入新的完整演示框架运行时。
- 继续使用现有 SSG 和静态资源同步流程。
- 上线前必须验证 Production 与 Demo 的资源路径和缓存版本。
- 首屏默认 Cover 会影响没有显式设置 `layout` 的现有 Slides。Agent 必须在实现报告中明确记录该默认行为变化，并确保显式 `layout: default` 可以保留原有布局。
- 如果实施过程中确实需要新增依赖，必须记录依赖名称、用途、体积影响和替代方案。

### 6.5 Final Status

**Overall Status:** Planning

**Completion Summary:**

已完成三张截图的视觉审查、TydoraWeb 当前 Slides 实现调查，以及前台、播放模式和单页编辑器的分阶段 UX 重构设计。文档级 YAML 元数据和标签体系已明确交由 `yaml-metadata-plan.md` 负责。

**Remaining Work:**

P01 至 P05 全部实施、浏览器验收、回归测试和最终交付。

**Final Conclusion:**

本次重构不应推翻现有 Slides 功能。优先保留成熟的页面数据格式、Markdown 解析、SSG 和播放层基础设施，将工作重点放在真正影响用户体验的部分：幻灯片排版、导航、快捷键、单页配置位置和演示交互。文档级 YAML 元数据及标签语义严格遵循 `yaml-metadata-plan.md`，不在本计划中重复实现。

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
