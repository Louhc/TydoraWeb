# TydoraWeb Slides Mode 开发实施计划

> **Status:** In Progress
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

TydoraWeb 当前已有两种文章呈现格式：

- **普通博客（Normal Blog）：** 使用统一的博客文章页面展示 Markdown 正文。
- **论文笔记（Paper Notes）：** 使用独立的论文笔记页面，并集成 PDF 阅读器。

现在需要增加第三种原生内容格式 **Slides Mode**。它不是普通博客的一个显示主题，而是与普通博客、论文笔记并列的文档类型，拥有独立的编辑语义、静态页面结构和前台交互方式。

用户希望参考 GitHub 上成熟的 Markdown Slides 项目，尤其是 Slidev、Marp 和 reveal.js，但不希望因此把 TydoraWeb 改造成另一套演示文稿开发环境。

### 2.2 Objectives

在保留 TydoraWeb 现有 Markdown 编辑、`.tydora` 存储和静态站点生成架构的前提下，开发一套轻量的 Markdown Slides 功能：

1. 新建文档时可以选择 Slides，与普通博客和论文笔记并列。
2. 使用 Markdown 编写整套幻灯片，以明确的分隔符区分每一页。
3. 在博客前台默认使用纵向滚动浏览，一次呈现一页，支持页面吸附和进度反馈。
4. 提供播放按钮，在当前页面上方打开全屏演示覆盖层，不打开新标签页、不跳转到独立演示页面。
5. 播放模式支持键盘、鼠标按钮和触摸操作切换页面。
6. 两种浏览模式共用同一份 Markdown 内容和同一套渲染结果，避免内容分叉。
7. 普通博客和论文笔记的现有行为保持不变。

### 2.3 Requirements

#### 内容格式

- Slides 是独立文档类型，不能仅通过普通博客中的某个 CSS 类或标签判断。
- 使用 Markdown `---` 分隔不同 Slide，参考 Slidev / Marp 的常见写法。
- 支持文档级 Frontmatter 和单页级 Frontmatter。
- 默认页面比例为 16:9。
- MVP 至少支持标题、段落、列表、图片、表格、代码块、LaTeX 公式和 Tydora 当前已有的 Markdown 扩展。
- 单页可以选择预设布局，并设置受支持的背景。
- 解析器必须识别代码围栏，不能把代码块内部的 `---` 误判为页面分隔符。

#### 前台滚动模式

- 进入 Slides 文档后，默认显示 Scroll Mode。
- 用户向下滚动时按顺序浏览每一页。
- 页面应有清晰的视觉边界和稳定的纵向吸附体验。
- 页面应显示当前页数、总页数和整体进度。
- 保留返回文章列表和编辑入口。
- 不得因内容较多而裁切文字、代码、公式或图片。

#### 前台播放模式

- 页面提供明显但不过度突兀的播放按钮。
- 点击后在当前页面上方打开 Presentation Overlay。
- 不得使用 `window.open`、新标签页或新的独立路由。
- 播放时每次只展示一张 Slide。
- 提供上一页、下一页、当前页数、总页数和退出按钮。
- 支持键盘方向键、PageUp、PageDown、Space、Home、End 和 Escape。
- 支持移动端触摸滑动。
- 退出播放后恢复原来的滚动位置和焦点位置。

#### 编辑与管理

- 新建文档类型选择器增加 Slides。
- 创建 Slides 文档时自动写入正确的类型元数据和有效的初始 Markdown。
- Frontmatter Dashboard 能识别并展示 Slides 的文档级属性。
- WYSIWYG 编辑器中，Slide 分隔符必须具有明确的分页视觉提示，不能与普通水平分割线混淆。
- 源码模式与 WYSIWYG 模式往返编辑时，分隔符和 Frontmatter 不得丢失或改变含义。

### 2.4 Scope

**In Scope**

- Slides 文档类型及 Frontmatter 识别。
- Markdown Slide 分隔符和单页元数据解析。
- 编辑器中新建、识别和编辑 Slides 文档。
- Slides 专用静态页面模板。
- Scroll Mode 与 Presentation Overlay。
- 桌面端和移动端响应式布局。
- 首页、归档和搜索结果中的 Slides 类型标识。
- 单元测试、静态页面测试、交互测试和回归测试。
- 相关 Markdown 格式说明及示例。

**Out of Scope**

- 完整引入 Slidev、Marp 或 reveal.js 作为运行时依赖。
- Vue 组件、UnoCSS、任意 JavaScript 执行、任意 CSS 注入。
- 演讲者独立窗口、双屏演示和实时观众同步。
- 演讲者备注、倒计时、录屏和绘图批注。
- PDF、PPTX、PNG 等格式导出。
- 复杂动画、逐步揭示（Fragments）和嵌套多级幻灯片。
- 新建一套独立于现有 Tydora 编辑器的幻灯片编辑器。
- 改造普通博客或论文笔记的整体页面架构。

上述扩展能力可以在 MVP 稳定后另行评估，不应成为本次开发的前置条件。

### 2.5 Acceptance Criteria

- [ ] 新建文档时可以选择 Normal、Paper Notes 或 Slides。
- [ ] Slides 文档能够通过 Frontmatter 明确识别，且与 Paper Notes 互斥。
- [ ] `---` 能正确分隔 Slide；代码围栏内部的 `---` 不会触发分页。
- [ ] 文档级和单页级 Frontmatter 均能正确解析。
- [ ] 编辑器能够清晰显示 Slide 分隔符，源码与可视化编辑往返后内容保持一致。
- [ ] Slides 发布后生成独立的静态页面，而不是普通博客页面。
- [ ] 前台默认进入纵向 Scroll Mode，每页有清晰的页面边界和滚动吸附。
- [ ] 播放按钮能在当前页面打开覆盖层，不打开新标签页、不改变文章路由。
- [ ] 播放模式的键盘、按钮和触摸导航正常。
- [ ] 退出播放后能够恢复进入播放前的页面位置。
- [ ] 桌面端和移动端均可正常浏览，不出现内容被裁切或控制按钮不可用的问题。
- [ ] 首页、归档和搜索结果能够正确标识 Slides 文档。
- [ ] 普通博客和论文笔记的创建、编辑、发布、渲染及阅读行为通过回归测试。

### 2.6 Overall Technical Approach

采用 **Markdown-first + SSG + Lightweight Client Runtime** 架构。

- **内容源：** 继续使用 `.tydora` 文件保存 Markdown，不新增独立 Slides 数据库。
- **文档类型：** 使用 Frontmatter 中的 `type: slides` 明确标记 Slides。
- **解析层：** 在共享 Markdown 层增加 Slide Deck 解析器，先解析文档级 Frontmatter，再识别 Slide 分隔符及单页 Frontmatter。
- **渲染层：** 复用 `renderTydoraMarkdown`，逐页生成静态 HTML；增加 Slides 专用页面模板。
- **滚动模式：** 使用静态 HTML 和 CSS Scroll Snap 实现，确保无需客户端 JavaScript 也能阅读。
- **播放模式：** 使用轻量原生 JavaScript 将同一套 Slide DOM 切换为固定覆盖层，并负责导航、焦点和滚动状态管理。
- **资源：** 增加独立的 `slides.css` 和 `slides.js`，由现有静态资源同步器管理。
- **编辑器：** 扩展现有文档类型选择器、Frontmatter Dashboard 和 TipTap Markdown 编辑行为。

不直接移植完整框架。TydoraWeb 已有自己的 Markdown 语法、KaTeX 服务端渲染、代码高亮、静态页面构建和独立 React 阅读器资源管线。Slides 应复用这些能力，而不是维护第二套 Markdown 渲染栈。

<!-- AGENT-FILL:END | TASK-OVERVIEW -->

---

## 3. Phase 路线图

<!-- AGENT-FILL:START | PHASE-ROADMAP -->

| Phase | 名称 | 核心目标 | 依赖 | 状态 |
|---|---|---|---|---|
| P01 | Slides 格式规范与解析器 | 建立兼容主流 Markdown Slides 思路的内容规范、元数据和解析能力 | 无 | Completed |
| P02 | 编辑器与文档创建集成 | 将 Slides 接入现有新建流程、Frontmatter Dashboard 和 WYSIWYG 编辑器 | P01 | Completed |
| P03 | 静态渲染与 Scroll Mode | 建立 Slides 专用 SSG 页面和纵向分页浏览体验 | P01、P02 | Completed |
| P04 | Presentation Overlay 与交互验收 | 实现覆盖式播放、导航、无障碍及完整回归验证 | P03 | Completed |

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

### 4.1 Phase P01：Slides 格式规范与解析器

> **Status:** Completed
>
> **Dependencies:** None

#### 4.1.1 Objectives and Scope

建立稳定、可扩展且易于编写的 Markdown Slides 格式，并实现共享解析层。

本阶段负责：

- 参考成熟项目确定 TydoraWeb 自身的 Markdown Slides 子集。
- 明确文档级 Frontmatter、Slide 分隔符和单页 Frontmatter 的语义。
- 实现 Slide Deck 解析、元数据校验和错误处理。
- 保证现有普通 Markdown 和 Paper Notes 解析不受影响。

本阶段不负责完整前台页面和播放交互。

#### 4.1.2 Investigation

**现有项目结构**

| 文件 / 模块 | 当前职责 | 本次影响 |
|---|---|---|
| `shared/frontmatter-format.ts` | 解析通用 Frontmatter，并区分 normal / paper | 扩展 Slides 类型识别 |
| `shared/paper-format.ts` | 论文元数据及 PaperRef 数据结构 | 参考其 schema 和规范化方式，不混用论文字段 |
| `shared/render-html.ts` | Markdown-it、KaTeX、代码高亮、HTML 清理及正文渲染 | 复用现有渲染能力，必要时增加标题 ID 前缀等选项 |
| `shared/tydora-format.ts` | 文档标题、Frontmatter 分离、标签和正文格式工具 | 检查并复用现有 Frontmatter 分离能力 |
| `src/Editor/extensions/frontmatter.ts` | TipTap Frontmatter 节点及 Markdown 序列化 | 确保 Slides 元数据可以往返保存 |
| `web/features/frontmatter/YamlDashboardView.tsx` | 普通文档与论文笔记属性面板 | 后续增加 Slides 属性面板 |
| `tests/frontmatter-format.test.mjs` | Frontmatter 解析和序列化测试 | 增加 Slides 解析测试 |

当前共享渲染器已经使用 Markdown-it、KaTeX、lowlight 和 sanitize-html，并提供代码高亮、表格、任务列表、Callout、标签、双链、标题目录及 Tydora 自定义语法。MVP 应优先继承这些现有能力。

**GitHub 参考项目**

1. **Slidev**
   - Repository: https://github.com/slidevjs/slidev
   - Syntax: https://sli.dev/guide/syntax
   - 借鉴 `---` 页面分隔、文档级 Headmatter、单页 Frontmatter、布局和 Presenter Mode。
   - Slidev 的单页配置、代码块、LaTeX、Mermaid 和演讲者备注可以作为后续扩展的参考。
   - 不引入其 Vue 组件、UnoCSS 和完整 Vite 演示运行时。

2. **Marp**
   - Repository: https://github.com/marp-team/marp
   - Directives: https://github.com/marp-team/marp/blob/main/website/docs/guide/directives.md
   - 借鉴全局指令与单页指令的分层方式，以及主题、页码、背景、页眉和页脚等轻量配置思路。
   - 不引入完整 Marp CLI 或额外导出工具链。

3. **reveal.js**
   - Repository: https://github.com/hakimel/reveal.js
   - Markdown: https://revealjs.com/markdown/
   - 借鉴演示模式中的键盘导航、触摸操作、进度反馈、控制按钮和演讲者体验。
   - reveal.js 支持水平及垂直分隔，但本项目 MVP 只需要一条线性的 Slide 序列，不实现嵌套幻灯片。

**关键兼容性问题**

- `---` 同时是 Markdown 水平分割线和 Slides 页面分隔符。
- 文档开头的 `---` Frontmatter 不能被识别为第一张 Slide。
- Slide 级 Frontmatter 本身也使用 `---`，解析器必须区分分隔符与元数据围栏。
- 代码围栏内部可能出现 `---`，不能因此拆页。
- 多次调用现有 Markdown 渲染器可能产生重复标题 ID，需要保证整个 Deck 内的锚点唯一。

#### 4.1.3 Technical Design

**A. 文档级格式**

采用常见 YAML Frontmatter 标记文档类型：

```markdown
---
type: slides
theme: auto
aspectRatio: "16:9"
---

# 第一页标题

这是第一张幻灯片。

---

# 第二页标题

这是第二张幻灯片。
```

约定：

- `type: slides` 为必需字段。
- `theme` 默认为 `auto`，跟随网站当前主题。
- `aspectRatio` 默认为 `16:9`。
- 不新增独立的数据库记录或 Slides 文件格式。
- 文档标题仍沿用 TydoraWeb 当前的文章标题规则，不再创造第二套互相冲突的标题来源。

**B. 单页 Frontmatter**

参考 Slidev，在某个 Slide 分隔符之后允许紧跟单页 Frontmatter：

```markdown
# 第一页

普通页面内容。

---
layout: center
background: "#101827"
---

# 第二页

居中显示的页面内容。
```

MVP 支持有限、明确的字段：

| 字段 | 作用 | MVP 约束 |
|---|---|---|
| `layout` | 页面布局 | `default`、`center`、`cover`、`section` |
| `background` | 页面背景 | CSS 命名颜色、`transparent`、3/4/6/8 位 Hex、逗号分隔的 `rgb()` / `rgba()` / `hsl()` / `hsla()`，或 `/assets/` 内图片及 HTTP(S) 图片 URL |
| `class` | 页面预设样式 | 仅允许 `lead`、`compact`，不接受任意 CSS 类或声明 |

不支持任意 HTML、JavaScript 或 CSS 注入，也不实现 Vue 组件语法。背景 URL 直接写 URL，不写 `url(...)`；不接受 `data:`、协议相对 URL、带用户名密码的 URL 或 `/assets/` 之外的路径。未知文档级通用字段继续保留；已识别单页 Frontmatter 中的未知字段产生诊断，不进入解析结果。

**C. 分隔符规则**

- 仅将独立成行的 `---` 作为 Slide 分隔符。
- 代码围栏中的 `---` 必须原样保留。
- 文档最前面的 Frontmatter 先被剥离，再进入 Slide 解析。
- Slide 级 Frontmatter 必须紧接页面分隔符，首字段必须是 `layout`、`background` 或 `class`，并以独立的 `---` 行闭合；分隔符与首字段之间不能有空白行或注释。未满足该判据时，`---` 仅作为分页符，后续文本原样保留为正文，避免把 `Note: ...` 等普通文本误判为元数据。
- 分隔符允许最多三个前导空格及行尾空白；四个及以上前导空格的 `---` 属于代码内容，不分页。
- 单页 Frontmatter 缺少闭合行时给出定位诊断，并将已识别内容保留为正文；元数据语法错误、重复字段、未知字段及非法值均产生行号诊断。
- Slides 文档中如需普通水平分割线，使用 `***` 或 `___`。
- 不允许空白分隔符产生无内容的页面；遇到连续分隔符、尾部分隔符或格式错误时，给出明确诊断，避免静默丢弃内容。
- 解析器必须兼容 LF 和 CRLF 换行。

**D. 解析结果**

新增共享解析模块，建议命名为 `shared/slides-format.ts`。具体导出接口由 Agent 根据现有代码风格确定，但解析结果至少包含：

```ts
interface ParsedSlideDeck {
  type: "slides";
  meta: {
    theme: "auto" | "light" | "dark";
    aspectRatio: "16:9";
  };
  slides: Array<{
    index: number;
    id: string;
    headingIdPrefix: string;
    layout: "default" | "center" | "cover" | "section";
    background?: string;
    className?: string;
    markdown: string;
  }>;
  errors: Array<{
    line?: number;
    message: string;
  }>;
}
```

以上是逻辑结构示意，不要求逐字照搬。

解析器必须做到：

- 只负责识别和切分，不在解析阶段生成 HTML。
- 保留每页原始 Markdown，避免编辑时丢失内容。
- 不允许不同 Slide 的标题 ID 冲突。
- 明确区分文档级 Frontmatter 与单页 Frontmatter。
- 解析错误可定位到具体行。
- 对普通博客和 Paper Notes 不产生副作用。

**E. 文档类型判断**

- 普通文档：没有特殊类型标记。
- 论文笔记：继续使用现有 `paper` 元数据。
- Slides：使用 `type: slides`。
- `paper` 与 `type: slides` 同时存在时应判定为无效文档类型，并给出诊断，不能静默选择其中一种。
- 不要把 `type: slides` 当作普通用户标签或任意属性处理。

**F. 渲染策略**

- 每个 Slide 的 Markdown 正文继续交给 `renderTydoraMarkdown`。
- 为每页生成唯一的标题 ID 前缀，避免重复锚点。
- 合并各页的数学公式状态、标签、摘要等必要信息。
- 不在解析器中引入第二套 Markdown-it 配置。
- Mermaid 尚未确认属于当前共享渲染器的既有能力，不得在 MVP 中宣称原生支持；如需支持，应单独评估依赖和静态渲染方式。

**G. P01 确定的最小完整示例**

````markdown
---
type: slides
theme: auto
aspectRatio: "16:9"
---

# 演示封面

默认布局可直接作为封面使用。

---
layout: cover
class: lead
---

# Cover 布局封面

---
# 普通页与代码块

```markdown
---
这里的分隔线不会拆页。
```

---
layout: center
background: "#101827"
class: compact
---

## 居中背景页
````

实际导出为 `parseSlideDeck`、`isValidSlideBackground` 及 `SLIDE_THEMES` / `SLIDE_ASPECT_RATIOS` / `SLIDE_LAYOUTS` / `SLIDE_CLASS_NAMES` 常量。页面 `index` 从 0 开始，`id` 从 `slide-1` 开始，`headingIdPrefix` 为 `${id}-`。P03 逐页渲染时必须调用 `renderTydoraMarkdown(slide.markdown, { headingIdPrefix: slide.headingIdPrefix })`，再合并各页 TOC、数学状态、标签和摘要；P01 不生成 Deck HTML。

#### 4.1.4 Implementation Plan

##### Step 1：确定 Slides Markdown 规范

**Objective**

确定 TydoraWeb 实际支持的 Slides Markdown 子集。

**Implementation**

1. 对照 Slidev、Marp 和 reveal.js 的 Markdown 语法，整理可复用的约定。
2. 按本节格式确定文档级 Frontmatter、单页 Frontmatter 和页面分隔符。
3. 明确 `---` 的歧义处理和错误提示。
4. 编写最小示例，覆盖封面页、普通页、居中页、背景页和代码块。

**Expected Result**

形成一套简单、稳定、可在普通 Markdown 编辑器中编写的 Slides 格式。

**Completion Criteria**

- 格式示例可被明确解析。
- 不存在文档级元数据与页面分隔符之间的未定义行为。
- MVP 支持字段和不支持语法有清晰说明。

##### Step 2：实现 Slide Deck 解析器

**Objective**

将一份 Markdown 文档解析为文档元数据和有序 Slide 列表。

**Implementation**

1. 在共享层新增 Slides 解析模块。
2. 复用现有 Frontmatter 分离和解析能力。
3. 使用状态机识别代码围栏和 Slide 分隔符。
4. 解析单页 Frontmatter。
5. 为页面生成稳定的本次构建 ID，并校验背景、布局等字段。
6. 输出错误位置和诊断信息。
7. 增加必要的标题 ID 前缀支持。

**Expected Result**

服务端和前端能够使用同一套解析规则处理 Slides 文档。

**Completion Criteria**

- 覆盖正常、异常、CRLF、代码围栏和单页 Frontmatter 场景。
- 不破坏普通文档与论文笔记的 Frontmatter 解析。
- 同一 Markdown 输入在不同调用环境下得到一致结果。

##### Step 3：补充格式与解析测试

**Objective**

锁定 Slides 格式的行为，防止后续编辑器和 SSG 实现各自解释 Markdown。

**Implementation**

1. 在现有测试体系中增加 Slides parser 测试。
2. 测试分隔符位于代码围栏内、空白页、错误 Frontmatter 和换行差异等情况。
3. 测试页面标题 ID 唯一性。
4. 测试普通博客和论文笔记的原有解析结果。

**Expected Result**

Slides 解析规则拥有独立、可重复执行的测试保障。

**Completion Criteria**

- 新增测试全部通过。
- 现有 Frontmatter 和 Markdown 渲染测试无回归。

#### 4.1.5 Execution Report

> **Execution Status:** Completed。P01 的格式规范、共享解析器、标题锚点前缀及自动化回归均已完成；未实施 P02、P03 或 P04 的界面、SSG 和播放功能。

##### Step 1：确定 Slides Markdown 规范

**Actual Changes**

- 确定 `type: slides` 文档类型、默认 `theme: auto` 与固定 MVP 比例 `16:9`，并与 `paper` 强制互斥。
- 明确独立 `---`、代码围栏、CRLF、单页 Frontmatter 的首字段判据与闭合规则，以及空白页和错误行号诊断。
- 单页支持四种 layout、严格背景值白名单及 `lead` / `compact` 两个项目 class 预设；未知单页字段和任意 CSS / JavaScript 不进入解析结果。
- 在 4.1.3 G 中落地覆盖默认封面、Cover 布局、普通代码页、居中背景页的最小完整示例，并说明不支持语法。

**Modified Files**

- `docs/slides-mode-plan.md`
- `tests/slides-format.test.mjs`（将规范示例与边界条件固化为可执行用例）

**Result**

Passed。规范示例及所有支持 / 不支持字段均有明确解析行为，无文档级 Frontmatter 与分页符之间的未定义消费规则。

##### Step 2：实现 Slide Deck 解析器

**Actual Changes**

- 新增 `shared/slides-format.ts`，导出 `parseSlideDeck`、`isValidSlideBackground`、解析结果类型及主题 / 比例 / 布局 / class 常量。
- 复用 `extractRawFrontmatterBlock` 与 `parseFrontmatter`，按原始偏移切片，保留每页 Markdown 内容及 LF / CRLF，不生成 HTML。
- 使用代码围栏状态机切分页面；生成从 0 开始的 `index`、`slide-N` ID 和 `slide-N-` 标题前缀；输出带 1-based 行号的诊断。
- 扩展 `shared/frontmatter-format.ts` 为 `normal` / `paper` / `slides` / `invalid` 类型结果；同时存在有效 `paper` 与 `type: slides` 时返回冲突诊断。
- 扩展 `renderTydoraMarkdown` 的可选 `headingIdPrefix`，同时作用于 HTML 标题 ID、锚点链接和 TOC；未传选项时仍使用原 `toc-N`。
- 从 `shared/index.ts` 统一导出新模块。现有 TipTap Frontmatter atom 已按原始字符串序列化，审计确认本阶段无需改动编辑器。

**Modified Files**

- `shared/slides-format.ts`
- `shared/frontmatter-format.ts`
- `shared/render-html.ts`
- `shared/index.ts`

**Result**

Passed。`npm run typecheck`、`npm test` 与 `npm run build` 均在最终代码上通过。

##### Step 3：补充格式与解析测试

**Actual Changes**

- 新增 `tests/slides-format.test.mjs` 的 11 个测试，覆盖类型互斥、默认与完整元数据、原始 Markdown、四种布局、两种代码围栏、缩进分隔线、LF / CRLF、空白页、错误定位、背景白名单、普通冒号文本及标题 ID 唯一性。
- 同文件验证普通 Frontmatter、Paper Frontmatter 和未传 `headingIdPrefix` 的既有渲染行为。
- 执行完整 `tests/*.test.mjs`，而非仅运行新增测试。

**Modified Files**

- `tests/slides-format.test.mjs`

**Result**

Passed。完整测试共 177 项，177 通过、0 失败、0 跳过。

**Additional Findings and Deviations**

- 开始执行时仅有 `scripts/run-doc-phases.mjs` 的既有工作区改动，未发现 P01 中断代码；该文件及其修改未被本 Phase 触碰。
- 首次聚焦测试曾发现普通相对字符串被 URL 解析器误收为 HTTP(S) URL，以及连续分隔符诊断行指向空白页起点；两项均已修复，并在最终完整测试中通过。
- 计划未列出可用 class 标识，实施时明确限定为 `lead` 和 `compact`，供 P03 建立对应预设样式。
- 本 Phase 没有浏览器可见交互，浏览器探针不适用；以共享模块真实构建产物上的 Node 测试作为行为证据。

**Unresolved Issues**

P01 无未解决问题。P02 / P03 的编辑器、Dashboard、Deck HTML 合并和页面交互仍按各自 Phase 实施，不属于本阶段遗留缺陷。

#### 4.1.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 文档级 Frontmatter 识别 | Passed | `parseFrontmatter` 返回 `slides`；缺失类型、损坏围栏及 Paper 冲突均有诊断 |
| 多页 Slide 分隔 | Passed | 独立 `---`、稳定顺序、原始 Markdown 切片及重复调用一致性 |
| Slide 级 Frontmatter | Passed | 四种 layout、背景、两种 class、未知 / 重复 / 非法字段和行号 |
| 代码围栏中的 `---` | Passed | 反引号与波浪号围栏均不拆页；四空格缩进 `---` 同样保留 |
| LF / CRLF | Passed | 语义结果一致，各页原始换行字节保留 |
| 连续分隔符和尾部分隔符 | Passed | 前导、连续、尾部及全空 Deck 均诊断，不生成空白页 |
| 标题 ID 唯一性 | Passed | `slide-1-toc-0` 与 `slide-2-toc-0` 等 ID / TOC / 锚点一致且唯一 |
| 普通博客 / Paper Notes 回归 | Passed | 完整测试含既有 Frontmatter、Markdown、SSG、Paper 和 XSS 用例 |
| `npm run typecheck` | Passed | `tsc --noEmit`，最终代码通过 |
| `npm test` | Passed | 177 / 177，通过共享构建产物 `server/dist/shared.mjs` 执行 |
| `npm run build` | Passed | Vite 与共享服务端 bundle 构建成功；仅有既有 chunk 大小警告 |
| 浏览器探针 | Not Applicable | P01 无 UI 或浏览器交互变更 |

#### 4.1.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** Slides Markdown 子集、文档类型互斥、共享 Deck 解析、元数据白名单、错误定位、LF / CRLF 与代码围栏兼容、跨页标题 ID 前缀及完整自动化回归。
- **Remaining:** 无 P01 剩余项。后续工作仅为路线图中的 P02、P03、P04。
- **Handoff:** P02、P03 和 P04 必须统一使用 `parseSlideDeck`，不得自行重新切分 Markdown。P02 应消费 `parseFrontmatter(...).kind === "slides"`；P03 必须使用每页 `markdown` 与 `headingIdPrefix` 调用现有渲染器，并显式处理 `errors`，不得把非法背景或 class 写入页面。

---

### 4.2 Phase P02：编辑器与文档创建集成

> **Status:** Completed
>
> **Dependencies:** P01

#### 4.2.1 Objectives and Scope

将 Slides 作为第三种正式文档类型接入 TydoraWeb 编辑工作流。

本阶段负责：

- 新建文档时增加 Slides 类型。
- 创建时生成合法的 Slides 初始 Markdown。
- Frontmatter Dashboard 展示和编辑 Slides 元数据。
- WYSIWYG 编辑器清晰展示 Slide 分隔符。
- 保证源码模式和可视化模式之间的序列化一致。

#### 4.2.2 Investigation

已确认的现有实现：

- `web/features/composer/NewArticleView.tsx` 使用 `docType: "normal" | "paper"`，新建文档表单已经有文档类型选择器。
- 新建回调 payload 目前也只允许 `"normal" | "paper"`，需要沿调用链检查并扩展。
- `web/features/frontmatter/YamlDashboardView.tsx` 根据 `parseFrontmatter` 的 `kind` 显示普通文档或论文笔记 Dashboard。
- `src/Editor/extensions/frontmatter.ts` 将 Frontmatter 作为独立 TipTap 节点处理。
- `web/web-editor.tsx` 使用 StarterKit、tiptap-markdown 及多种自定义扩展构建编辑器。
- 当前编辑器中的 `---` 可能被 Markdown 水平分割线规则解析，因此 Slides 必须有独立的分页视觉表现。

实施前继续沿调用链检查文档创建 API、初始内容生成、类型联合、模板应用和保存序列化位置，避免只修改前端选择器而遗漏后端。

#### 4.2.3 Technical Design

**A. 新建文档类型**

类型选择器增加第三项：

| 类型 | 用途 | 创建要求 |
|---|---|---|
| Normal Blog | 普通文章 | 沿用当前默认行为 |
| Paper Notes | 论文阅读笔记 | 沿用当前 PDF 关联流程 |
| Slides | 幻灯片演示 | 自动写入 `type: slides`，不需要 PDF |

Slides 不应显示论文 PDF 上传控件。

**B. 初始内容**

创建 Slides 文档时，自动生成符合 P01 规范的有效初始 Markdown。默认提供空白 Slides 内容，不强制选择主题或复杂模板。

示意：

```markdown
---
type: slides
theme: auto
aspectRatio: "16:9"
---

# 标题

```

如果现有自定义模板系统能够无歧义地复用，可允许用户选择 Slides 模板；不新增独立模板管理系统。

**C. Frontmatter Dashboard**

- 增加 `data-dashboard-kind="slides"`。
- 展示文档类型、主题和页面比例。
- 支持编辑 MVP 已开放的元数据字段。
- 不允许通过 Dashboard 写入未支持的任意 CSS 或 JavaScript。
- Frontmatter 格式错误时沿用现有错误提示和源码修复入口。
- 保留未知字段，不得因 Dashboard 更新已知属性而删除其他 Frontmatter 内容。

**D. Slide Separator 编辑体验**

- 在 Slides 文档中，将独立的 `---` 显示为明显的页面分隔组件。
- 分隔组件应有页码或“下一页”提示，且与普通水平分割线视觉区分。
- 普通博客和论文笔记仍保留原来的水平分割线语义。
- 源码序列化必须输出标准 `---`，不能输出仅 TydoraWeb 能识别的私有标记。
- 如果现有 TipTap 扩展难以在不影响其他文档类型的情况下实现，应优先采用按文档类型切换的解析 / 渲染行为，不要全局改变普通文档的 Markdown 语义。

#### 4.2.4 Implementation Plan

##### Step 1：扩展文档创建流程

**Objective**

让 Slides 成为可创建、可保存的正式文档类型。

**Implementation**

1. 扩展 `NewArticleView` 的 `docType` 联合类型。
2. 增加 Slides 类型选择卡片。
3. 扩展新建回调 payload 及相关 API / 状态类型。
4. 创建 Slides 时生成合法初始 Frontmatter。
5. 确保 Slides 不触发 PDF 上传逻辑。
6. 检查文档模板应用是否会覆盖或破坏 Slides 类型元数据。

**Expected Result**

用户能够像创建普通博客和论文笔记一样创建 Slides 文档。

**Completion Criteria**

- 三种文档类型均能成功创建。
- Slides 初始内容可被 P01 解析器正确识别。
- Paper Notes 原有 PDF 创建流程不受影响。

##### Step 2：增加 Slides Frontmatter Dashboard

**Objective**

让用户无需手动修改 YAML 即可管理常用 Slides 属性。

**Implementation**

1. 根据 P01 的解析结果识别 Slides 类型。
2. 增加 Slides Dashboard 视图。
3. 提供主题和页面比例等基础属性编辑。
4. 保留未知 Frontmatter 字段及原有注释。
5. 处理无效字段和格式错误。

**Expected Result**

Slides 元数据拥有与普通文档和论文笔记一致的可视化管理体验。

**Completion Criteria**

- 修改属性后 Markdown 序列化正确。
- 未知字段和正文不被意外修改。
- 只读模式下不能修改元数据。

##### Step 3：实现 Slide Separator 编辑组件

**Objective**

让用户在 WYSIWYG 编辑器中能够辨认和操作每一页的边界。

**Implementation**

1. 检查 TipTap HorizontalRule 和 Markdown 序列化实现。
2. 为 Slides 文档增加类型感知的 Slide Separator 节点或等效机制。
3. 为分隔组件设计清晰、紧凑的视觉样式。
4. 支持在分隔符前后插入、删除内容。
5. 验证源码模式与 WYSIWYG 模式往返转换。
6. 确保普通文档的水平分割线行为不变。

**Expected Result**

编辑器中每个 Slide 的边界清楚可见，且不会误将分页符当作普通分割线。

**Completion Criteria**

- 分隔符可插入、删除和保存。
- 保存后的 Markdown 使用标准 `---`。
- 多次切换编辑模式不产生重复或丢失的分隔符。

#### 4.2.5 Execution Report

> **Execution Status:** Completed。Slides 创建、Frontmatter Dashboard、类型感知分页视图及源码 / WYSIWYG 序列化均已实现，并通过完整自动化、构建和真实浏览器验收；未实施 P03 / P04。

##### Step 1：扩展文档创建流程

**Actual Changes**

- `NewArticleView` 与 `dashboard` 的新建 payload 扩展为 `normal | paper | slides`，增加第三张 Slides 类型卡片；PDF 仍只在 Paper 分支显示和上传。
- 新增 `createInitialSlideDeck`，生成包含 `type: slides`、`theme: auto`、`aspectRatio: "16:9"` 和单个 H1 的合法初始 Markdown；尾部空行与 StarterKit 默认 trailing paragraph 的既有序列化约定一致，首次打开不会无故改写内容。
- Slides 使用内置空白首页，不开放普通自定义模板选择，避免模板 Frontmatter 覆盖文档类型；Normal 与 Paper 的模板逻辑保持原样。
- 审计新建 API 后确认服务端按 `.tydora` 正文通用保存，无独立文档类型联合或后端创建分支需要扩展。
- 更新既有新建视图测试的类型卡片数量，并在临时 Vault 中实际创建 Normal、Paper、Slides；Paper 同时验证创建时真实 PDF 上传、Assets 落盘与阅读器加载。

**Modified Files**

- `shared/slides-format.ts`
- `web/features/composer/NewArticleView.tsx`
- `web/dashboard.tsx`
- `tests/slides-format.test.mjs`
- `tests/paper-ui.test.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。三种文档均可创建；Slides 初始内容经 `parseSlideDeck` 解析为 1 页且 0 诊断，无 PDF 控件；Paper 创建时 PDF 上传和持久化回归通过。

##### Step 2：增加 Slides Frontmatter Dashboard

**Actual Changes**

- 消费 `parseFrontmatter(raw).kind === "slides"`，新增 `data-dashboard-kind="slides"`，展示文档类型、主题和页面比例。
- 主题仅允许 `auto / light / dark`，比例仅开放 MVP 的 `16:9`；新增 `patchSlideDeckMeta` 白名单更新函数，缺失字段可补写，非法值不能写入。
- 标量非法值会显示诊断并可通过下拉框修复；复杂结构非法值沿用源码修复入口；YAML 语法错误继续使用现有无效 Dashboard 和原文保护。
- 已知字段更新保留行内注释、CRLF、关闭围栏、未知字段、复杂结构和正文。未知字段在 Slides Dashboard 中只读展示，避免经通用编辑器写入任意 CSS / JavaScript。
- 动态监听 `editor.isEditable`，只读时禁用主题与比例控件，`onRawChange` 仍有编辑器级二次保护。

**Modified Files**

- `shared/slides-format.ts`
- `web/features/frontmatter/YamlDashboardView.tsx`
- `web/features/frontmatter/frontmatter-dashboard.css`
- `tests/slides-format.test.mjs`
- `probes/probe-slides-editor.mjs`

**Result**

Passed。主题写回、固定比例、未知字段和注释保留、非法值修复、损坏 YAML 降级及动态只读均通过单元测试与真实浏览器验证。

##### Step 3：实现 Slide Separator 编辑组件

**Actual Changes**

- 新增 `SlideAwareHorizontalRule`，复用现有 `horizontalRule` 节点、插入命令和标准 `---` 序列化；仅在 Slides 文档的顶层 `---` 节点上显示带当前页 / 下一页页码的胶囊式分页组件。
- 节点视图监听事务并重新计算页码，支持插入、NodeSelection 删除和前后内容编辑；Normal、Paper、嵌套块中的分割线以及 Slides 内的 `***` / `___` 保持普通水平分割线外观。
- 保留内部 `marker`，在 Slides 中序列化 `***` / `___` 时不误转为 `---`；普通文档仍沿用原来的 `---` 输出行为。
- 新增 `slideFrontmatter` atom，仅按 P01 判据承载分页符后的单页元数据，标准输出 `---` + 原始元数据 + `---`，避免 WYSIWYG 在元数据前插入空行而改变含义；不引入私有 Markdown 标记。
- 新增紧凑分页和单页元数据样式，导出 DOM 中隐藏这些编辑辅助视图；编辑器通过禁用 StarterKit 默认 HR 并注册类型感知实现避免重复扩展。
- 新增真实 Markdown 序列化、插入 / 删除、普通文档回归测试及自清理 CDP 探针；连续三次模式切换保持同一 Markdown。

**Modified Files**

- `src/Editor/extensions/slide-separator.ts`
- `web/web-editor.tsx`
- `web/entry.tsx`
- `web/features/slides/slides-editor.css`
- `tests/slides-editor.test.mjs`
- `probes/probe-slides-editor.mjs`
- `docs/slides-mode-plan.md`

**Result**

Passed。分页符可插入、删除和自动保存；页码正确，标准 `---` 不丢失、不重复，单页 Frontmatter 与普通分割线语义保持，普通文档和 Paper 回归通过。

**Additional Findings and Deviations**

- 开始执行时工作区已有 P01 的共享解析器 / 测试 / 文档改动及 `scripts/run-doc-phases.mjs` 改动；本 Phase 保留并复用，未触碰编排器脚本或其测试，也未发现 P02 中断代码。
- 为严格保持 P01 语义，实施范围在分页组件内补充了 `***` / `___` 标记保留和单页 Frontmatter atom；它们仍使用标准 Markdown，不是后续 SSG 或播放功能。
- 选择 Slides 时不复用普通自定义模板，这是技术设计允许的无歧义降级，不新增模板系统。
- 首次浏览器验证发现 StarterKit `TrailingNode` 会产生一个尾部空段落；初始内容按既有空段落序列化约定生成，避免创建后自动追加空行。
- 首次单页元数据浏览器验证发现人工 `hr` token 的 `tag` 为空，导致分隔符变成文本；已改为标准 `hr` token 并由最终探针回归。
- 首次完整测试仅有既有 `paper-ui.test.mjs` 仍断言两种文档类型，已随第三种类型更新；最终完整测试无失败。
- 既有 `probes/paper-phase2.mjs` 在进入新建流程前因其分栏比例断言退出：期望约 42%，实际为 44.3408%。该现象不属于 P02 改动范围，未修改此探针；P02 自有探针已补做真实 Paper PDF 创建上传验证。
- PDF 上传探针最初使用 Demo 免登录访客，按项目权限规则被服务端正确拒绝；改用临时 Token 鉴权实例后上传通过，未改变服务端权限。
- 所有浏览器验证均使用临时 Vault、临时浏览器 profile 和随机本地端口，结束后关闭进程并删除临时目录；未操作生产 Vault。
- 后续体验修正（2026-12-11）：根据实际使用反馈，将 `slideFrontmatter` 的原始 `pre` 视图升级为“第 N 页设置”仪表盘，提供布局、背景和 class 控件；新增 `SlideFrontmatterDashboardView` 与共享 `parseSlidePageFrontmatter` / `patchSlidePageMeta`，保留原始 Markdown、行内注释和 CRLF，非法 YAML 提供源码修复入口。真实浏览器验证三个控件写回、共享解析一致性、动态只读及三次模式往返通过；全量 185 项测试、类型检查和构建通过。

**Unresolved Issues**

P02 无未解决问题。交接其他 Phase 的既有问题：`probes/paper-phase2.mjs` 的初始分栏比例断言仍与其当前 44.3408% 布局不一致，本次未调查或修复；不影响本 Phase 独立完成的 PDF 创建上传验收。

#### 4.2.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| 新建 Slides 文档 | Passed | 浏览器真实创建；初始 Frontmatter 与 H1 正确，`parseSlideDeck` 为 1 页、0 诊断，首次序列化稳定 |
| Slides 不显示 PDF 上传控件 | Passed | 与 Paper 区分；Slides 使用内置首页，不显示普通模板选项 |
| Slides Dashboard | Passed | 类型展示、主题写回、16:9 比例、非法标量修复、复杂字段源码修复入口 |
| 未知 Frontmatter 字段保留 | Passed | 注释、CRLF、自定义标量、嵌套结构、关闭围栏与正文不变；未知字段只读，禁止任意 CSS / JS 写入 |
| Slide Separator 插入与删除 | Passed | 浏览器调用真实编辑器命令，页码随事务更新，NodeSelection 删除后内容还原 |
| 源码 / WYSIWYG 往返 | Passed | 连续三次切换逐字比较一致；`---`、单页 Frontmatter、`***` 均不丢失、不重复或改变含义 |
| 只读模式 | Passed | 主题与比例禁用，模拟变更不会写回，恢复可编辑后正常 |
| 普通文档和论文笔记回归 | Passed | Normal 水平分割线无私有属性；Paper 创建时真实 PDF 上传、Assets 落盘、元数据持久化及阅读器加载通过 |
| `npm test` | Passed | 180 / 180，0 失败、0 跳过；含新增 Slides 创建、元数据与编辑器序列化测试 |
| `npm run typecheck` | Passed | 最终 TS 代码通过 `tsc --noEmit` |
| `npm run build` | Passed | 最终 Vite 与共享服务端 bundle 构建成功；仅有既有 chunk 大小警告 |
| `node probes/probe-slides-editor.mjs` | Passed | 临时鉴权 Vault + Edge CDP；全部场景通过、Runtime 异常为 0，运行环境已清理 |
| `node probes/paper-phase2.mjs` | Failed（非 P02 回归） | 进入新建流程前因既有 42% 分栏比例断言与实际 44.3408% 不符退出；真实 PDF 创建上传已由本 Phase 探针独立验证 |

#### 4.2.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 三种文档类型创建、合法 Slides 初始 Markdown、PDF 隔离、Slides Dashboard 白名单编辑、未知内容保护、只读行为、类型感知分页组件、单页 Frontmatter 与普通分割线保留、双模式序列化及完整自动化 / 浏览器验收。
- **Remaining:** 无 P02 剩余项。既有 `paper-phase2.mjs` 的初始分栏比例断言问题已记录交接，不属于本 Phase 实现或验收缺口。
- **Handoff:** P03 只消费保存后的 Markdown 与 `parseSlideDeck` 结果，不依赖 `horizontalRule`、`slideFrontmatter` 等编辑器内部节点。P03 可信任 `type / theme / aspectRatio` 的 Dashboard 白名单写回，但仍必须显式处理源码手写的解析诊断，不得把非法背景或 class 写入页面。

---

### 4.3 Phase P03：静态渲染与 Scroll Mode

> **Status:** Completed
>
> **Dependencies:** P01、P02

#### 4.3.1 Objectives and Scope

为 Slides 建立独立的静态页面模板，并实现默认纵向滚动浏览模式。

本阶段负责：

- SSG 识别 Slides 文档并选择独立页面模板。
- 每页 Markdown 渲染为独立 Slide 容器。
- 页面保留站点导航、编辑入口和基本元信息。
- 使用 CSS Scroll Snap 实现纵向逐页浏览。
- 在首页、归档和搜索结果中区分 Slides 文档。

本阶段先完成 Scroll Mode，不实现播放覆盖层。

#### 4.3.2 Investigation

已确认的现有实现：

- `server/ssg/builder.mjs` 从 `.tydora` 读取已发布文章，调用 `renderTydoraMarkdown`，再根据 `paperMeta` 在普通文章模板和论文笔记模板之间选择。
- `server/ssg/templates.mjs` 已分别提供 `renderArticlePage` 和 `renderPaperArticlePage`。
- `server/ssg/assets.mjs` 统一同步 `blog.css`、`blog.js`、`paper.css` 和论文阅读器资源。
- `server/ssg/scripts/blog.js` 已有搜索弹层、快捷键和其他轻量交互，可参考其原生 JavaScript 风格。
- 论文阅读器使用独立 React 入口和 Vite manifest；Slides 的基本浏览交互不需要复制这套复杂度。
- 首页和归档页面由 `renderHomePage`、`renderArchivePage` 生成，需要检查文章卡片和搜索索引的数据结构。

#### 4.3.3 Technical Design

**A. 独立静态页面模板**

新增 `renderSlidesArticlePage`，由 SSG 根据文档类型选择：

```text
Normal Blog  -> renderArticlePage
Paper Notes  -> renderPaperArticlePage
Slides       -> renderSlidesArticlePage
```

Slides 页面应有独立的 HTML 结构和 CSS，不应把整套幻灯片简单塞入普通博客的 `.prose` 容器。

**B. 页面结构**

建议结构：

```text
Slides Page
├── Slides Toolbar
│   ├── Back to Blog
│   ├── Deck Title
│   ├── Edit
│   └── Play
├── Slides Scroll Container
│   ├── Slide 1
│   ├── Slide 2
│   ├── Slide 3
│   └── ...
└── Slides Progress
    ├── Current Slide
    ├── Total Slides
    └── Progress Indicator
```

具体 DOM 结构可以按现有模板风格调整，但应保持语义化和易于无障碍访问。

**C. Scroll Mode**

- 使用 `scroll-snap-type: y mandatory` 或经过实际体验验证的等效方案。
- 每个 Slide 使用 `scroll-snap-align: start`。
- 普通桌面视口下，每页尽量占据一个完整可视区域。
- 桌面端优先保持 16:9 画布比例，并限制最大宽度。
- 移动端不能机械地压缩成难以阅读的 16:9 小画布，应允许页面高度随内容扩展。
- 不得使用固定高度加 `overflow: hidden` 的方式隐藏超出内容。
- 对内容过长的页面，应允许正常纵向阅读，并避免吸附逻辑阻碍用户滚动。
- 当前页和总页数应随滚动位置更新。
- 提供轻量进度条或进度指示，不应占据过多屏幕空间。

**D. 样式与主题**

- 复用网站现有主题变量和字体体系。
- `theme: auto` 跟随网站当前浅色 / 深色主题。
- 为 Slide 内容建立独立的排版规则，避免普通博客文章的字号和宽度直接套用。
- 统一标题、正文、列表、代码、表格、公式和图片的间距。
- 背景图片和颜色通过受支持的元数据配置，不接受任意内联 CSS。
- 为 `default`、`center`、`cover` 和 `section` 等布局提供独立样式。
- 尊重 `prefers-reduced-motion`。

**E. 静态资源**

- 增加独立 `slides.css`。
- 增加独立 `slides.js`，仅负责 Slides 页面必要的滚动状态和进度同步。
- 扩展 `syncBlogStaticAssets`，将新资源纳入现有版本哈希和静态资源输出。
- Slides 页面只引用所需资源；普通博客不应因此加载 Slides 专用资源。
- 页面 HTML 必须在构建时生成，不能依赖客户端请求 Markdown 后才显示正文。

**F. 首页与归档**

- 首页和归档文章卡片应能显示 Slides 类型标识。
- 可显示页数或演示文稿标识，但不要挤占标题、摘要和日期的视觉优先级。
- 搜索索引仍使用统一文章数据结构，Slides 摘要从首个有效 Slide 内容中提取。
- 不改变现有文章排序、标签筛选和搜索行为。

#### 4.3.4 Implementation Plan

##### Step 1：接入 SSG 类型识别与页面模板

**Objective**

让 Slides 发布后生成独立的静态 HTML 页面。

**Implementation**

1. 在 `server/ssg/builder.mjs` 中读取 Slides 元数据和解析结果。
2. 在文章对象中加入 Slides 元数据、页数及逐页渲染结果。
3. 增加 `renderSlidesArticlePage`。
4. 为每页调用共享 Markdown 渲染器。
5. 确保页面标题、摘要、标签、数学公式和部署前缀正确。
6. 为标题锚点生成唯一 ID。
7. 确保 Slides 和 Paper Notes 类型不会同时匹配。

**Expected Result**

发布 Slides 文档后，服务器生成独立、完整的静态演示页面。

**Completion Criteria**

- 页面结构与普通博客和论文笔记明确区分。
- 页面无需先请求 API 即可展示所有 Slide。
- `basePath`、资源 URL 和静态页面链接正确。

##### Step 2：实现 Scroll Mode 与专用样式

**Objective**

实现默认纵向逐页浏览体验。

**Implementation**

1. 创建 Slides 专用页面布局和工具栏。
2. 为每页建立独立的 Slide 容器。
3. 实现 Scroll Snap 和当前页检测。
4. 实现总页数、当前页数和进度反馈。
5. 实现 16:9 桌面画布和移动端自适应。
6. 为超长内容设计不裁切的降级表现。
7. 接入网站浅色 / 深色主题。

**Expected Result**

用户打开 Slides 页面后，可以直接通过下滑逐页阅读。

**Completion Criteria**

- 普通内容页能够稳定吸附。
- 长内容页不会丢失内容或阻塞滚动。
- 桌面和移动端均具有可读性。

##### Step 3：首页、归档和静态资源集成

**Objective**

使 Slides 成为网站中可发现、可搜索的第三种内容格式。

**Implementation**

1. 扩展首页和归档页面的文章卡片类型标识。
2. 扩展必要的搜索索引字段或摘要处理。
3. 更新静态资源同步器和版本哈希。
4. 确保普通博客不加载 Slides 专用 CSS / JS。
5. 检查发布、取消发布和全量重建流程。

**Expected Result**

Slides 能正常出现在网站内容列表中，并通过现有发布机制维护。

**Completion Criteria**

- 首页、归档、搜索均可识别 Slides。
- 新发布和重新构建均生成正确页面。
- 取消发布后静态页面正常清理。

#### 4.3.5 Execution Report

> **Execution Status:** Completed。Slides 独立 SSG 页面、Scroll Mode、列表 / 搜索识别、资源管线及发布生命周期均已实现，并通过完整自动化、标准构建和真实浏览器验收；未实施 P04 播放按钮或覆盖层。

##### Step 1：接入 SSG 类型识别与页面模板

**Actual Changes**

- SSG 统一消费 `parseFrontmatter` 的文档类型：仅在 `kind === "slides"` 时调用 `parseSlideDeck`，仅在 `kind === "paper"` 时选择 Paper，冲突 / 无效类型不会同时匹配。
- 每页严格以 `slide.markdown` 和 `slide.headingIdPrefix` 调用 `renderTydoraMarkdown`，复用 `basePath`、WikiLink、KaTeX、代码高亮、表格和现有 Tydora 扩展；合并 TOC、字数、阅读时长、标签及数学状态，摘要取首个非空 Slide 摘要。
- 新增 `renderSlidesArticlePage` 与独立的 `.slides-shell` / `.slide-frame` / `.slide` / `.slide-content` DOM，保留站点导航、返回、标题、日期、标签和直接编辑入口；所有 Slide 正文均在构建时输出，无客户端 Markdown 请求。
- 支持四种布局、`lead` / `compact` 预设和 `auto` / `light` / `dark` 主题。背景只从解析器白名单结果生成固定 CSS 声明，本地 `/assets/` 背景自动添加 Demo 前缀，非法背景 / class 不进入页面；解析诊断以可转义列表显式展示。

**Modified Files**

- `server/ssg/builder.mjs`
- `server/ssg/templates.mjs`
- `tests/slides-ssg.test.mjs`

**Result**

Passed。Prod 与 `/demo` 均生成独立完整页面，逐页顺序、标题、摘要、标签、资源 URL、编辑链接、共享 Markdown 功能和跨页锚点正确；源文档在构建前后保持深比较一致。

##### Step 2：实现 Scroll Mode 与专用样式

**Actual Changes**

- 新增独立 `slides.css`：普通桌面页使用 `scroll-snap-type: y mandatory` 和 `scroll-snap-align: start`，以容器宽度计算 16:9 最小画布并限制最大宽度；页面高度使用内容适应值，不以固定高度或 `overflow: hidden` 裁切正文。
- 长页自然撑高；运行时识别视口附近长页并切换为 `y proximity`，离开长页后恢复普通页吸附。移动端取消机械 16:9，保留可读字号和自然内容高度，代码 / 表格 / 公式继续支持自身横向滚动。
- 新增轻量 `slides.js`，用滚动事件、`requestAnimationFrame` 和 `ResizeObserver` 同步当前页、总页数、`aria-current`、progressbar 与细进度条；无 JavaScript 时全部静态正文仍可阅读。
- 完成 `default` / `center` / `cover` / `section`、两种 class、明暗主题及 `prefers-reduced-motion` 样式。未增加任何 Presentation Overlay、键盘播放或触摸切页逻辑。

**Modified Files**

- `server/ssg/styles/slides.css`
- `server/ssg/scripts/slides.js`
- `server/ssg/templates.mjs`
- `probes/probe-slides-scroll.mjs`

**Result**

Passed。1440×900 下普通页比例和吸附稳定，页码 / 进度随滚动更新；22 段长内容可读到末尾且未锁死滚动；390×844 下无横向溢出，`theme: auto` 随站点切换，reduced-motion 禁用进度转场，浏览器 Runtime 异常为 0。

##### Step 3：首页、归档和静态资源集成

**Actual Changes**

- 文章对象与统一搜索索引增加 `docType` / `slideCount`，首页和归档以次级徽标展示 `Slides · N 页`，搜索结果也显示同一标识；标题、摘要、日期、标签、排序与筛选逻辑保持原状。
- `syncBlogStaticAssets` 同步 `slides.css` / `slides.js` 并纳入统一版本哈希；只有 Slides 模板引用这两个资源，Normal 与 Paper 均不加载。
- 新增真实 HTTP 生命周期测试，覆盖临时 Vault 创建、发布、公开静态页访问、全量重建、取消发布后 HTML 删除、索引清理及 404。
- 增加四组 SSG 测试和一份自清理 CDP 探针，覆盖 Prod / Demo、诊断降级、类型互斥、列表 / 搜索、桌面 / 移动端、长页、主题和资源隔离。

**Modified Files**

- `server/ssg/assets.mjs`
- `server/ssg/scripts/blog.js`
- `server/ssg/styles/blog.css`
- `server/ssg/builder.mjs`
- `server/ssg/templates.mjs`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-scroll.mjs`
- `docs/slides-mode-plan.md`

**Result**

Passed。首页、归档和搜索可识别 Slides 并使用首屏摘要；新发布、重建、取消发布均正确维护静态文件；普通博客和 Paper 的页面结构、资源按需加载及完整测试无回归。

**Additional Findings and Deviations**

- 开始执行时工作区已有 P01 / P02 与 `scripts/run-doc-phases.mjs` 改动，未发现 P03 中断代码；本 Phase 保留这些改动，未修改编排器脚本或其测试。
- 首轮类型互斥测试发现旧 `parsePaperMeta` 会在统一解析器已判定冲突时仍返回 Paper 元数据；已改为只接受 `parseFrontmatter(...).kind === "paper"`，并以回归测试锁定。
- 首次浏览器验证发现单纯 `aspect-ratio` 会使长正文只增加 `scrollHeight` 而不撑高画布。最终改为容器宽度驱动的 16:9 最小高度加内容适应高度，普通页比例不变，长页无需 JavaScript 也能自然扩展。
- Chromium 将 `scroll-snap-type: y proximity` 的计算值序列化为 `y`；探针接受两种等价表示，同时确认长页实际滚动与末尾可见性，而非只检查类名。
- 最终审查补上了模板生成背景图的 `/demo` 前缀；共享渲染器处理的正文图片和 WikiLink 原本已正确带前缀。
- 技术结构图列出的 Play 属于 P04 范围，本 Phase 按“先完成 Scroll Mode，不实现播放覆盖层”未添加 Play 按钮或任何覆盖层代码。
- 未新增依赖，未操作生产 Vault，未批量修改历史文档；浏览器验证使用临时 Vault、临时 profile 和随机本地端口，结束后已清理。

**Unresolved Issues**

P03 无未解决问题。P04 的 Presentation Overlay、播放导航和对应无障碍验收仍为后续路线工作，不属于本 Phase 验收缺口。

#### 4.3.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Slides SSG 页面生成 | Passed | Prod / Demo 独立模板，静态 HTML 含全部 Slide，无 API 正文依赖 |
| 多页 Markdown 渲染 | Passed | 3 页顺序与内容正确，源 Markdown 不变 |
| 数学公式 / 代码 / 表格 | Passed | 共享渲染器输出 KaTeX、代码高亮、复制按钮与可横向滚动表格 |
| 标题锚点唯一 | Passed | 重名标题分别生成 `slide-2-toc-0` / `slide-3-toc-0`，锚点链接一致 |
| Scroll Snap | Passed | 1440×900 普通页 `y mandatory`，16:9、当前页与进度实测通过 |
| 长内容页面 | Passed | 22 段内容自然撑高；长页附近 `proximity` 降级，末尾可见、滚动未锁死 |
| 移动端布局 | Passed | 390×844 取消固定 16:9，正文 17px，无横向溢出 |
| 浅色 / 深色主题 | Passed | `theme: auto` 随站点按钮切换；显式 light / dark 属性与规则经模板 / 静态检查，reduced-motion 经浏览器验证 |
| 首页 / 归档 / 搜索 | Passed | `Slides · N 页` 标识、首屏摘要命中、统一索引字段与排序正确 |
| 资源按需加载 | Passed | Slides 资源纳入版本哈希；Normal / Paper DOM 与浏览器资源引用均无 slides.css / slides.js |
| 发布 / 取消发布 / 全量重建 | Passed | 真实 HTTP API + 临时 Vault；发布和重建生成页面，取消发布删除 HTML、更新索引并返回 404 |
| 普通博客 / Paper Notes 回归 | Passed | 完整 184 项测试及浏览器静态页面 / 资源检查通过；Paper 与 Slides 冲突不误选模板 |
| `npm run typecheck` | Passed | 最终代码通过 `tsc --noEmit` |
| `npm test` | Passed | 184 / 184，0 失败、0 跳过；含 4 项新增 P03 测试 |
| `npm run build` | Passed | 最终 Vite 与共享服务端 bundle 构建成功；仅有既有 chunk 大小警告 |
| `node probes/probe-slides-scroll.mjs` | Passed | 最终代码、临时 Demo Vault + Edge CDP；全部场景通过、Runtime 异常为 0，环境已清理 |
| `git diff --check` | Passed | 无空白错误 |

#### 4.3.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** Slides 类型识别与互斥、逐页共享渲染、独立静态模板、格式诊断、布局 / 背景 / 主题、桌面与移动 Scroll Mode、长页降级、页码 / 进度、首页 / 归档 / 搜索标识、独立资源哈希及发布生命周期，全部通过自动化和真实浏览器验收。
- **Remaining:** 无 P03 剩余项。未实施且不应在本 Phase 提前实施的内容仅为 P04 Presentation Overlay 与播放交互。
- **Handoff:** P04 必须复用 `.slides-shell` 内唯一的 `.slide-frame` / `.slide` DOM 和 `#slides-scroll`，不得克隆或重新生成内容副本；可消费 `data-slide-index`、现有页码 / progressbar 状态与当前 `aria-current`，并在现有工具栏中增加 Play。长页 Scroll Mode 和静态无 JavaScript 阅读行为不得回归。

---

### 4.4 Phase P04：Presentation Overlay 与交互验收

> **Status:** Completed
>
> **Dependencies:** P03

#### 4.4.1 Objectives and Scope

在 Scroll Mode 的基础上增加播放模式，使用户可以在当前博客页面上方直接进行演示。

本阶段负责：

- 播放按钮及覆盖层。
- Slide 切换控制。
- 键盘和触摸导航。
- 播放状态、焦点和滚动位置管理。
- 无障碍和交互回归测试。

#### 4.4.2 Investigation

可参考的成熟交互：

- Slidev 的 Presenter Mode 和键盘导航。
- reveal.js 的方向键、进度、触摸和控制按钮。
- TydoraWeb 现有 `blog.js` 的原生事件绑定和弹层关闭逻辑。
- 现有 Paper Reader 的独立资源加载方式，但 Slides 不需要引入 React Reader 架构。

本项目的播放模式与独立演示页面不同：用户必须始终停留在当前博客文章中，播放层只是当前页面上的覆盖式交互状态。

#### 4.4.3 Technical Design

**A. Overlay 行为**

- 点击工具栏的 Play 按钮后，当前 Slides 页面切换为 Presentation Overlay。
- Overlay 覆盖整个浏览器可视区域，具有独立背景和演示控制栏。
- 不打开新标签页，不使用独立路由。
- 不重复维护第二份 Markdown 渲染结果；Scroll Mode 和 Presentation Mode 共用同一套 Slide DOM。
- 播放时锁定页面背景滚动。
- 进入播放时记录当前 Slide 和原始滚动位置。
- 退出时恢复原始页面状态和滚动位置。
- 退出后焦点回到 Play 按钮。

**B. 导航方式**

| 操作 | 行为 |
|---|---|
| `ArrowRight` / `Space` / `PageDown` | 下一页 |
| `ArrowLeft` / `PageUp` | 上一页 |
| `Home` | 第一页 |
| `End` | 最后一页 |
| `Escape` | 退出播放 |
| 点击上一页按钮 | 上一页 |
| 点击下一页按钮 | 下一页 |
| 移动端向左滑动 | 下一页 |
| 移动端向右滑动 | 上一页 |

键盘事件必须检查当前焦点，不能在输入框、文本编辑区域或其他交互控件中抢占用户正常输入。

**C. 播放控制栏**

最少提供：

- 退出播放按钮。
- 上一页 / 下一页按钮。
- 当前页数 / 总页数。
- 进度条。

控制栏应尽量简洁。鼠标静止一段时间后可以弱化显示，但必须保留可访问的控制方式；移动端不能依赖 hover。

**D. 状态管理**

- 从 Scroll Mode 进入时，自动识别当前最接近视口中心的 Slide。
- Overlay 初始显示该 Slide，而不是强制跳到第一页。
- 播放时切换页面只改变当前 Slide 状态。
- 退出时恢复进入播放前的滚动位置。
- 反复打开和关闭播放层不能产生重复事件监听、滚动偏移或页面状态错误。
- 不通过重复克隆 Slide DOM 实现两种模式。

**E. 无障碍与动效**

- Overlay 使用适当的 Dialog 语义，并设置 `aria-modal`。
- 打开后将焦点移入 Overlay，退出后恢复焦点。
- 键盘焦点必须清晰可见。
- 当前页状态应能被辅助技术识别。
- 尊重 `prefers-reduced-motion`，减少或关闭非必要转场。
- 不允许播放模式隐藏唯一的退出入口。

#### 4.4.4 Implementation Plan

##### Step 1：实现 Presentation Overlay

**Objective**

在当前文章页面上打开播放覆盖层。

**Implementation**

1. 增加 Play 按钮和退出按钮。
2. 使用当前 Slide 容器切换覆盖层布局，不创建重复内容副本。
3. 实现背景滚动锁定。
4. 记录并恢复进入播放前的滚动位置。
5. 管理 Overlay 的打开状态和焦点。

**Expected Result**

点击播放后，页面进入全屏演示状态；退出后回到原文章位置。

**Completion Criteria**

- 不打开新标签页或独立路由。
- 页面不会因播放状态丢失或重复渲染。
- 打开和关闭后滚动位置及焦点恢复正确。

##### Step 2：实现播放导航与控制栏

**Objective**

让桌面端和移动端都能顺畅切换 Slide。

**Implementation**

1. 实现键盘快捷键。
2. 实现上一页和下一页按钮。
3. 实现页码和进度条同步。
4. 实现触摸滑动识别。
5. 处理第一页和最后一页的边界。
6. 避免与输入框、链接和其他交互控件冲突。

**Expected Result**

用户可以通过键盘、按钮或触摸完成完整演示。

**Completion Criteria**

- 所有约定的导航操作有效。
- 边界状态正确。
- 触摸操作不会误触页面链接或造成页面意外滚动。

##### Step 3：无障碍、响应式和完整回归

**Objective**

确保播放模式在不同设备和浏览器状态下可靠。

**Implementation**

1. 补充 Dialog 语义、焦点管理和键盘可访问性。
2. 检查移动端控制栏布局和触摸热区。
3. 实现 reduced-motion 行为。
4. 检查反复打开 / 关闭、快速切页和异常退出。
5. 完成三种文档类型的完整回归测试。
6. 根据实际测试修复问题并更新本文档。

**Expected Result**

Slides 的两种浏览模式形成完整、可靠的前台体验。

**Completion Criteria**

- 桌面端和移动端交互通过验收。
- 无明显焦点丢失、滚动锁定残留或事件监听泄漏。
- 普通博客和 Paper Notes 无回归问题。

#### 4.4.5 Execution Report

> **Execution Status:** Completed。Presentation Overlay、键盘 / 按钮 / 触摸导航、状态恢复、无障碍与三种文档类型回归均已实现并通过最终自动化、标准构建及真实浏览器验收。

##### Step 1：实现 Presentation Overlay

**Actual Changes**

- 工具栏新增 Play，空 Deck 禁用；播放时原 `.slides-shell` 切换为覆盖布局视口的 `role="dialog"` / `aria-modal="true"`，不新增路由、标签页或 Markdown 副本。
- 继续复用 P03 唯一的 `.slides-scroll` / `.slide-frame` DOM，仅以 `hidden` 和当前页类切换可见 Slide；原页码、progressbar 和进度条同时作为播放控制栏的一部分。
- 播放时锁定根页面与背景滚动、将外部页面节点设为 inert，并临时取消根滚动条 gutter；退出后恢复全部属性、原始 `scrollTop` / `scrollLeft` 和 Scroll Mode。
- 打开后焦点进入演示容器，Escape、退出按钮及 `pagehide` 均可关闭；正常退出后焦点返回 Play。重复打开不注册新监听。

**Modified Files**

- `server/ssg/templates.mjs`
- `server/ssg/styles/slides.css`
- `server/ssg/scripts/slides.js`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-presentation.mjs`

**Result**

Passed。实测从第二页打开仍显示第二页，覆盖层尺寸、DOM 身份、路由和标签页数量不变；退出恢复第二页滚动位置、Play 焦点及全部静态 Slide。

##### Step 2：实现播放导航与控制栏

**Actual Changes**

- 打开时按各 Slide 中心与视口中心的距离选择初始页；`ArrowRight` / `Space` / `PageDown`、`ArrowLeft` / `PageUp`、`Home`、`End` 和按钮统一经过边界受限的当前页状态机。
- 页码、`aria-current`、progressbar 数值 / 数值文本、进度条和首尾按钮禁用状态同步；快速切页不会越界或留下多个可见 Slide。
- 输入框、文本域、下拉框、contenteditable、链接、按钮及其他交互控件保留正常键盘行为，Escape 始终可退出；播放期间阻止站点搜索快捷键抢占 Dialog。
- 实现单指横向滑动阈值、方向与时长判据，左滑下一页、右滑上一页；纵向手势保留长页阅读，代码 / 表格 / 公式和输入控件不触发切页。横向手势阻止默认滚动并短暂抑制后续 click，避免误触起点链接。

**Modified Files**

- `server/ssg/scripts/slides.js`
- `server/ssg/styles/slides.css`
- `server/ssg/templates.mjs`
- `probes/probe-slides-presentation.mjs`

**Result**

Passed。全部约定键盘操作、按钮边界、页码 / 进度同步及移动端左右滑动通过；纵向滑动不切页，从链接起手横向滑动不会改变 hash 或意外导航。

##### Step 3：无障碍、响应式和完整回归

**Actual Changes**

- Dialog 使用 `aria-modal` 和 `aria-labelledby`，非当前 Slide 同时从无障碍树隐藏；实现可见焦点列表的 Tab / Shift+Tab 圈定、明显 `:focus-visible` 样式及页码 live region。
- 控制栏始终保留退出、上一页和下一页入口，不依赖 hover；移动端热区至少 44×44px，使用 `fit-content` 与自动边距居中，390×844 下所有按钮均在视口内且无横向溢出。
- 不添加非必要 Slide 动画，既有进度转场在 `prefers-reduced-motion: reduce` 下禁用；验证 8 次重复开关、快速首尾切换、输入控件内 Escape 和滚动锁定恢复。
- 扩充 SSG 模板断言并新增自清理 CDP 探针；完整运行现有 184 项测试、类型检查、标准构建、P03 Scroll Mode 探针与 P04 Presentation 探针，Normal / Paper 的结构和按需资源加载无回归。

**Modified Files**

- `server/ssg/styles/slides.css`
- `server/ssg/scripts/slides.js`
- `tests/slides-ssg.test.mjs`
- `probes/probe-slides-presentation.mjs`
- `docs/slides-mode-plan.md`

**Result**

Passed。桌面和移动端交互、焦点圈定 / 恢复、reduced-motion、重复开关、运行时异常检查及完整回归全部通过；临时数据与运行环境已清理。

**Additional Findings and Deviations**

- 开始执行时工作区已有 P01–P03 与 `scripts/run-doc-phases.mjs` 改动，未发现 P04 中断代码；本 Phase 保留这些改动，未修改编排器脚本或其测试。
- 首轮浏览器验证发现全局 `scrollbar-gutter: stable` 在滚动锁定后仍保留 15px 区域；播放态改为 `scrollbar-gutter: auto` 并使用 `100vw`，退出自动恢复。
- 移动端首轮控制栏居中方式导致下一页按钮超出视口；最终取消 transform 居中，改用固定左右边界、`fit-content` 和自动边距，并验证全部控制按钮可见。
- 构建后一次移动端即时采样遇到设备切换瞬态横向尺寸未稳定；探针改为等待布局稳定后采样，随后连续三次完整运行及最终运行均通过。未以该探针调整掩盖持续溢出，等待失败仍会报错。
- 未新增依赖，未操作生产 Vault，未批量修改历史用户文档；所有浏览器场景使用临时 Demo Vault、随机本地端口和临时 profile，结束后进程及目录均已清理。

**Unresolved Issues**

P04 无未解决问题。第五章全局集成验证与第六章最终交付报告仍由后续统一流程维护，不属于本 Phase 验收缺口。

#### 4.4.6 Testing and Verification

| Test | Result | Notes |
|---|---|---|
| Play 按钮 | Passed | 当前页打开全屏 Overlay；空 Deck 禁用 |
| 不打开新标签页 | Passed | 播放前后路由和 CDP page target 数量均不变 |
| 当前页初始化 | Passed | 从第二页打开仍显示第二页；选择最接近视口中心的 Slide |
| 键盘导航 | Passed | Arrow / Space / PageUp / PageDown / Home / End 均经 CDP 真实按键验证 |
| Escape 退出 | Passed | 容器和输入控件内均可关闭 |
| 上一页 / 下一页按钮 | Passed | 首页 / 末页禁用，点击切页正确 |
| 触摸滑动 | Passed | 390×844 左滑下一页、右滑上一页；纵向手势不切页，链接不误触 |
| 进度和页码 | Passed | 当前页、总数、aria-current、aria-valuenow / aria-valuetext 和进度条同步 |
| 背景滚动锁定 | Passed | body / root 锁定、背景 inert；短页滚轮不产生偏移 |
| 退出后滚动恢复 | Passed | 恢复进入前第二页 `scrollTop` / `scrollLeft`，反复开关无漂移 |
| 焦点恢复 | Passed | 打开焦点进入容器，关闭返回 Play |
| 输入控件快捷键冲突 | Passed | input / contenteditable / 链接 / 按钮正常输入，不抢占导航 |
| Dialog 与焦点圈定 | Passed | aria-modal、aria-labelledby、Tab / Shift+Tab 圈定、清晰焦点样式 |
| reduced-motion | Passed | 无 Slide 非必要动画，进度 transition 为 0s |
| 重复打开和关闭 | Passed | 连续 8 次及快速切页无重复 Dialog、重复监听或状态残留 |
| 移动端控制栏 | Passed | 390×844 全部入口可见，44×44px 热区，无稳定横向溢出 |
| 三种文档类型完整回归 | Passed | 完整测试及浏览器 Normal / Paper / Slides 页面和资源检查通过 |
| `npm run typecheck` | Passed | 最终代码通过 `tsc --noEmit` |
| `npm test` | Passed | 184 / 184，0 失败、0 跳过 |
| `npm run build` | Passed | Vite 与共享服务端 bundle 构建成功；仅有既有 chunk 大小警告 |
| `node probes/probe-slides-scroll.mjs` | Passed | P03 桌面 / 移动 Scroll Mode、长页、主题、列表 / 搜索及资源隔离最终回归通过 |
| `node probes/probe-slides-presentation.mjs` | Passed | 最终代码、临时 Demo Vault + Edge CDP；全部场景通过、Runtime 异常为 0，环境已清理 |
| `git diff --check` | Passed | 无空白错误 |

#### 4.4.7 Phase Conclusion

- **Final Status:** Completed
- **Completed:** 同一 Slide DOM 的 Presentation Overlay、Play / 退出、背景滚动锁定与恢复、当前页初始化、键盘 / 按钮 / 触摸导航、页码 / 进度、边界状态、Dialog 语义、焦点圈定与恢复、输入控件保护、移动端 44px 热区、reduced-motion，以及三种文档类型的完整自动化和浏览器回归。
- **Remaining:** 无 P04 剩余项；未提交、推送或部署，符合单阶段执行约束。
- **Handoff:** 进入第五章全局集成验证与第六章最终交付报告。后续必须保留唯一 Slide DOM、Play 焦点恢复和 Scroll Mode 长页行为，不得把播放模式改为独立路由或重复 Markdown 渲染。

<!-- AGENT-FILL:END | PHASE-DETAILS -->

---

## 5. 全局测试与集成验证

<!-- AGENT-FILL:START | GLOBAL-VERIFICATION -->

### 5.1 Integration Testing

以下为任务完成前必须执行的集成验证：

| Integration | Result | Notes |
|---|---|---|
| 新建 Slides → 编辑 → 保存 → 发布 → 前台阅读 | Not Run | 完整生命周期 |
| Slides Frontmatter → 共享解析器 → SSG 模板 | Not Run | 类型和元数据一致 |
| Scroll Mode → Presentation Overlay → 退出 | Not Run | 状态和滚动位置恢复 |
| Slides 与现有首页 / 归档 / 搜索 | Not Run | 列表和索引一致 |
| Demo 部署路径 | Not Run | `basePath` 正确 |
| 静态资源版本更新 | Not Run | CSS / JS 缓存版本正确 |

### 5.2 Regression Testing

必须运行项目现有测试和构建流程，并重点验证：

- 普通博客创建、编辑、保存、发布和阅读。
- Paper Notes 创建、PDF 上传、PDF 阅读器及锚点跳转。
- Frontmatter Dashboard 的普通文档和论文笔记行为。
- 普通 Markdown 水平分割线。
- Markdown 数学公式、代码高亮、表格、Callout、标签和双链。
- 首页、归档、搜索、标签筛选及文章导航。
- Demo 与 Production 的资源路径和静态页面生成。

具体测试命令以仓库当前 `package.json` 和 CI 配置为准，不得猜测或记录未执行的命令为通过。

### 5.3 Overall Acceptance

| Acceptance Criteria | Result | Notes |
|---|---|---|
| 三种文档类型可创建和识别 | Unverified | Normal / Paper / Slides |
| Slides Markdown 解析正确 | Unverified | 文档级与单页级元数据 |
| 编辑器分页体验正确 | Unverified | WYSIWYG / Source |
| Slides 静态页面正确生成 | Unverified | SSG |
| Scroll Mode 逐页浏览 | Unverified | Scroll Snap |
| Presentation Overlay | Unverified | 当前页面覆盖播放 |
| 键盘、按钮和触摸导航 | Unverified | 桌面 / 移动 |
| 播放退出状态恢复 | Unverified | 滚动和焦点 |
| 首页、归档、搜索识别 | Unverified | 类型标识 |
| 原有功能无回归 | Unverified | Blog / Paper Notes |

### 5.4 Verification Conclusion

**Current Status:** Not Run.

目前仅完成架构调查、参考项目分析和实施计划。尚未执行代码修改、测试或部署。

Agent 应在所有 Phase 完成后更新本节，明确记录：

- 实际执行的测试命令。
- 通过、失败、未执行和未验证的项目。
- 桌面端与移动端的实际验证情况。
- 仍然存在的限制。
- 是否达到任务概览中的全部验收标准。

<!-- AGENT-FILL:END | GLOBAL-VERIFICATION -->

---

## 6. 最终交付报告

<!-- AGENT-FILL:START | FINAL-DELIVERY -->

### 6.1 Delivery Summary

**Status:** Not Started.

计划交付一套与普通博客、论文笔记并列的 Slides 内容格式，包含 Markdown 解析、编辑器集成、静态页面生成、纵向滚动浏览和覆盖式播放模式。

实际交付内容需在开发完成后填写。

### 6.2 Technical Changes

**Planned Changes**

- 共享 Slides Frontmatter 和 Markdown 解析模块。
- 第三种文档类型及创建流程。
- Slides Frontmatter Dashboard 和 Slide Separator 编辑体验。
- Slides 专用 SSG 页面模板。
- Scroll Mode 样式与运行时。
- Presentation Overlay 及导航控制。
- 相关单元测试、集成测试和回归测试。

**Actual Changes:** Not yet recorded.

### 6.3 Known Issues

当前已知的设计约束：

- `---` 在 Slides 文档中保留为页面分隔符；普通水平分割线使用 `***` 或 `___`。
- MVP 不追求完整 Slidev / Marp / reveal.js 语法兼容。
- Mermaid、演讲者备注、复杂动画和导出能力不属于本次 MVP。
- 移动端不强制使用桌面端的固定 16:9 画布，优先保证内容可读性。

实际开发中发现的其他问题应追加在此处。

### 6.4 Deployment Notes

- 沿用当前 SSG 发布和静态资源同步流程。
- 不计划新增数据库或内容迁移。
- 不计划引入新的完整演示框架运行时。
- 上线前必须验证 Production 与 Demo 的资源路径、缓存版本及静态页面重建。
- 如果实施过程中确实需要新增依赖，必须记录依赖名称、用途、体积影响和替代方案。

### 6.5 Final Status

**Overall Status:** Planning

**Completion Summary:**

已完成现有代码结构调查、Slidev / Marp / reveal.js 参考分析和分阶段实施设计。尚未开始开发。

**Remaining Work:**

P01 至 P04 全部实施、测试、集成验证和最终交付。

**Final Conclusion:**

本计划采用渐进式实现：先建立稳定的 Markdown Slides 格式，再接入编辑器，随后完成静态滚动阅读和覆盖式播放。优先复用 TydoraWeb 现有基础设施，避免引入一套与当前网站并行的演示系统。

<!-- AGENT-FILL:END | FINAL-DELIVERY -->

---

> **最终维护要求：** 本文档必须准确反映任务的实际状态。新增 Phase 时直接追加到第四章；修改计划时保留必要的变更说明；完成阶段后同步更新路线图。所有计划、实施记录和测试报告均由 Agent 负责维护。
