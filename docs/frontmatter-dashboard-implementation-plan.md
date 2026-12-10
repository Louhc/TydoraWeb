# 实施计划书：TipTap 即时模式 YAML 仪表盘（Frontmatter Dashboard）

> 本文档基于 `d:\workspace\TydoraWeb` 实际代码库探查结果重新拟定，修正了原草案与当前项目架构、依赖、数据契约及既有功能之间的全部差异，可直接作为开发与验收基线。

---

## 1. 代码库现状审计与关键架构修正

在动手编码前，已对 `package.json`、`shared/`、`src/Editor/`、`web/`、`tests/` 及 `probes/` 完成全链路探查，得出以下 **7 项决定性事实**（原草案需据此调整）：

| # | 原草案假设 | 实际代码现状 | 计划书修正方案 |
|---|---|---|---|
| 1 | 引入或使用 `js-yaml` 解析/回写整个 YAML | 项目**未安装** `js-yaml`/`yaml`（且本机 NVM 对 `npm install` 有委托限制）；更重要的是，[paper-format.ts](file:///d:/workspace/TydoraWeb/shared/paper-format.ts#L132-L165) 强契约要求 `paper:` 必须保持**单行 JSON flow scalar**（`paper: {"schema":1,...}`），若用 `yaml.dump()` 重写为多行 YAML，`parsePaperMeta()` 会直接返回 `null` 并导致论文双栏工作区卸载。 | **零新依赖**。在 `shared/frontmatter-format.ts` 实现「行级解析 + 定点补丁」引擎：`paper:` 字段严格复用 `paper-format.ts` 的无损读写；普通字段仅定点替换对应行区间，原样保留注释、未知字段、嵌套块与 `---`/`...` 闭合符。 |
| 2 | 需新建 `FrontmatterNode` 并在加载/保存时手写 `^---...---` 剥离拼接 | [frontmatter.ts](file:///d:/workspace/TydoraWeb/src/Editor/extensions/frontmatter.ts) **已存在**，通过 `tiptap-markdown`（`markdown-it` ruler）解析并在 `attrs.raw` 中保存**含首尾 `---`/`...` 分隔符的完整原文**；[paper-ui.test.mjs](file:///d:/workspace/TydoraWeb/tests/paper-ui.test.mjs#L106-L130) 已锁死此契约。 | **直接沿用 `attrs.raw` 存完整原文的契约**，不拆拼分隔符，保证 Markdown 往返逐字节一致且兼容现有测试；在现有节点上加固 Schema、静默更新命令、防误删快捷键与 React NodeView。 |
| 3 | `Frontmatter` 设为 `group: 'block'` 且 `Document` 设为 `'frontmatter? block+'` | 若 `frontmatter` 仍属于 `block` group，`block+` 依然允许文档内出现多个或在正文中间出现 `frontmatter`，且允许整篇文档只有 `frontmatter` 而无正文段落。目前 [web-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-editor.tsx#L128-L143) 也未关闭 `StarterKit` 的默认 `document`。 | 关闭 `StarterKit` 的 `document: false`，扩展 `Document` 为 `content: "frontmatter? block+"`，同时将 `Frontmatter` 的 `group` 设为专用组（移出 `"block"`），从 Schema 层真正强制「仅顶置、最多 1 个、下方必有正文块」。 |
| 4 | 仅适配暗色主题 | 项目内置 **3 套主题**（`black-yellow` 黑黄默认、`dark` 暗夜、`white` 浅白），定义于 [themes.css](file:///d:/workspace/TydoraWeb/src/themes.css) 与 [useTheme.ts](file:///d:/workspace/TydoraWeb/web/state/useTheme.ts)。 | 仪表盘全部使用项目既有 CSS 变量（`--metadata-bg`、`--metadata-border`、`--bg-primary`、`--bg-surface`、`--accent`、`--accent-rgb`、`--text-primary/secondary/tertiary`、`--danger`），三套主题原生适配。 |
| 5 | PDF 翻页仅需改一处写 YAML 的地方 | 实测真实数据流为：[PdfViewer.tsx](file:///d:/workspace/TydoraWeb/web/features/paper/PdfViewer.tsx#L253-L265) → [PaperWorkspace.tsx](file:///d:/workspace/TydoraWeb/web/features/paper/PaperWorkspace.tsx#L61-L66) `updatePaperMeta` → `store.editMd(next)` → [web-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-editor.tsx#L513-L528) 外部 `value` 监听触发**整文档 `editor.commands.setContent(value, { emitUpdate: false })`**。这正是翻页重建 DOM、丢选区、污染 Undo 栈的根源！ | 在 `Frontmatter` 增加 `updateFrontmatterSilently(raw)` 命令，并在 `WebEditor` 外部 `value` 同步中建立**「仅 Frontmatter 变化快速通道」**：当正文未变仅头变时，原地 `setNodeMarkup(0)` + `addToHistory: false`，绝不调用 `setContent`；同步在 [web-source-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-source-editor.tsx#L405-L413) 补上 CodeMirror `Transaction.addToHistory.of(false)`。 |
| 6 | 无现存论文元数据表单 | [PaperWorkspace.tsx](file:///d:/workspace/TydoraWeb/web/features/paper/PaperWorkspace.tsx#L206-L237) 左栏顶部**已有** `.paper-meta-heading` 与展开表单 `.paper-meta-form`，且 [paper-phase2.mjs](file:///d:/workspace/TydoraWeb/probes/paper-phase2.mjs#L314) 断言了 `.paper-meta-heading` 包含 PDF hash。 | 避免即时模式出现「双份重复论文元数据表单」：将即时模式论文元数据收口至 TipTap 仪表盘；外框 `.paper-meta-heading` 仅在源码模式保留（或精简），并同步更新探针断言（见第 7 节待确认决策）。 |
| 7 | 仅需处理 `Backspace` 与 `stopEvent` | 实际代码存在 5 处高危联动点：① [theme.css](file:///d:/workspace/TydoraWeb/src/Editor/theme.css#L295) 全局对 `.tiptap` 设了 `caret-color: transparent`（配合 [useSmoothCaret.ts](file:///d:/workspace/TydoraWeb/src/Editor/useSmoothCaret.ts)），仪表盘内 `<input>` 会**继承隐形光标**；② `Ctrl+A` + `Backspace` 若删掉论文 `frontmatter` 会立刻卸载整个 PDF 侧栏；③ [dashboard.tsx](file:///d:/workspace/TydoraWeb/web/dashboard.tsx#L319) 全局 `Ctrl+K` 监听会劫持输入框按键；④ [web-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-editor.tsx#L740) `cloneDomForExport` 会把交互式仪表盘导进小红书卡片；⑤ 只读态 `editable` 可动态切换。 | 全部纳入 Phase 2/3/4 专项处理与探针验证。 |

---

## 2. 目标架构与双通道数据流

```mermaid
flowchart TD
    subgraph "PDF / 外部静默更新通道（不入 Undo 栈）"
        PDF["PdfViewer 翻页/缩放/旋转/上传"] --> PW["PaperWorkspace.changeMeta"]
        PW --> Store["useNoteStore.editMd + 自动保存"]
        Store -->|"value prop 变更"| SyncCheck{"WebEditor 外部同步检查"}
        SyncCheck -->|"仅 frontmatter 变更且首节点为 frontmatter"| SilentCmd["updateFrontmatterSilently(nextRaw)<br/>tr.setNodeMarkup(0) + addToHistory: false"]
        SyncCheck -->|"正文也变更"| FullSet["editor.commands.setContent(value)"]
        SilentCmd --> View1["YamlDashboardView 实时刷新进度条<br/>正文选区 & Undo 栈零干扰"]
    end

    subgraph "仪表盘用户编辑通道（允许入 Undo 栈）"
        UI["YamlDashboardView 行内编辑"] --> Patch["shared/frontmatter-format.ts<br/>定点行补丁 / updatePaperMeta"]
        Patch --> UpdateAttr["updateAttributes({ raw: nextRaw })<br/>正常 ProseMirror 事务（可 Ctrl+Z）"]
        UpdateAttr --> OnUpdate["WebEditor onUpdate -> getMarkdown()"]
        OnUpdate --> Store
    end
```

---

## 3. 分阶段实施步骤

### Phase 1：零依赖行级 Frontmatter 解析与无损补丁引擎

**新增文件**：`shared/frontmatter-format.ts`（零 DOM、零 React 依赖），并通过 [shared/index.ts](file:///d:/workspace/TydoraWeb/shared/index.ts) 导出（同步进入 `server/dist/shared.mjs` 供 Node 单测使用）。

1. **完整块边界拆解**：
   - 解析含首尾分隔符的 `raw`（兼容 `---` 与 `...` 闭合符、LF 与 CRLF 换行），精确保留 `openLine`、`closeLine`、`eol` 与 `innerLines`。
   - 若无法识别闭合围栏（理论上 `markdown-it` 不会产出，作为防御），返回 `{ kind: "invalid", error, raw }`。
2. **论文模式解析与容错**：
   - 扫描顶层 `paper:` 键：
     - **合法**：直接复用 [paper-format.ts](file:///d:/workspace/TydoraWeb/shared/paper-format.ts) 的 `normalizePaperMeta(JSON.parse(...))`，返回 `{ kind: "paper", paper: PaperMeta, fields: GenericFrontmatterField[], ... }`（同时保留同一 frontmatter 内的其他普通字段如 `tags`）。
     - **损坏**：存在 `paper:` 键但 JSON 解析失败、非单行 JSON 对象或 `schema !== 1` 时，返回 `{ kind: "invalid", reason: "paper 元数据格式损坏", line, raw }`，触发降级提示，**绝不抛错或改写 `raw`**。
   - **论文模式写回**：新增 `patchFrontmatterPaper(raw, patch)`，仅原地替换 `paper:` 所在行（复用 `updatePaperMeta` 逻辑），保证 `schema`、`pdfUrl`、`pdfHash`、`readingProgress.*` 及其他非 `paper` 行、注释、闭合符**逐字节不变**。
3. **普通文章模式解析与定点行补丁**：
   - 轻量 YAML 子集解析（支持顶层 `key: value` 标量、引号字符串、行内数组 `tags: [a, b]`、块级列表 `tags:\n  - a`、行注释 `# ...`、空行；遇到复杂多行嵌套对象/多行块标量 `|` / `>` 时标记为 `readonly` 透传条目，展示但不破坏原文本）。
   - **语法异常校验**：检测明显语法损坏（如未闭合单/双引号、顶层既非注释/空行/列表项又无 `:` 的裸行、未闭合 `[...]` 流式数组、制表符 `\t` 缩进错误等），返回 `{ kind: "invalid", reason, line, raw }`。
   - **定点写回函数**：
     - `patchFrontmatterScalar(raw, key, nextValue)`：仅替换目标键所在行（自动按需加引号转义冒号/特殊字符），不触碰其余任何行；
     - `patchFrontmatterList(raw, key, nextItems)`：优先沿用该键原有风格（行内 `[a, b]` 或块级 `- item`）定点替换其行区间，不影响 `web/utils/markdownTagToggle.ts` 既有标签提取/切换契约；
     - `addFrontmatterField(raw, key, value)` / `removeFrontmatterField(raw, key)`：在闭合符之前插入或删除指定键的行区间（若确认需要增删能力）。
4. **首部差异比对辅助**：
   - 提供 `extractRawFrontmatterBlock(md: string): { raw: string; rest: string } | null`，精确拆分整篇 Markdown 的首个 frontmatter 完整块（含分隔符）与剩余正文，供 Phase 2 的静默快速通道进行 `O(1)` 正文一致判断。

---

### Phase 2：TipTap Schema 加固、`Frontmatter` 扩展与静默更新通道

**修改文件**：
- [src/Editor/extensions/frontmatter.ts](file:///d:/workspace/TydoraWeb/src/Editor/extensions/frontmatter.ts)
- [web/web-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-editor.tsx)
- [web/web-source-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-source-editor.tsx)

1. **`Document` Schema 约束**：
   - 在 [web/web-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-editor.tsx#L128-L143) 的 `StarterKit.configure({ document: false, ... })` 禁用默认文档节点。
   - 引入 `Document`（`@tiptap/extension-document` 已在 `node_modules` 中，同时在 `package.json` 核验引用）并扩展：`Document.extend({ content: "frontmatter? block+" })`。
2. **`Frontmatter` 扩展增强**（保持零 React/CSS 依赖，确保 [paper-ui.test.mjs](file:///d:/workspace/TydoraWeb/tests/paper-ui.test.mjs) Node 端打包测试零回归）：
   - 节点配置：`name: "frontmatter"`、**移除 `group: "block"`**（仅由 `Document` 顶部 `frontmatter?` 匹配）、`atom: true`、`draggable: false`、`isolating: true`、`selectable: false`（防止点击卡片周边变成 NodeSelection 被按键误删）。
   - 支持配置项 `addOptions()`：`onSwitchToSource?: () => void`。
   - **静默更新命令 `updateFrontmatterSilently(raw: string)`**：
     - 检查 `doc.firstChild?.type.name === "frontmatter"`；
     - 若 `firstChild.attrs.raw === raw` 直接返回 `false`（无 noop 事务）；
     - 执行 `tr.setNodeMarkup(0, undefined, { ...firstChild.attrs, raw })`；
     - 设置 `tr.setMeta("addToHistory", false)` 与 `tr.setMeta("frontmatterSilent", true)`；
     - 保持当前选区不变（atom 节点 `nodeSize` 恒为 1，后续所有 pos 零偏移）。
   - **防误删与全选保护**：
     - `addKeyboardShortcuts()`：
       - `Backspace`：当选区折叠且位于紧邻 `frontmatter` 之后的第一个正文块开头（`$from.parentOffset === 0` 且处于 `doc.child(1)` 起始处，包括嵌套在列表/引用首项时解析至顶层块索引为 1 且之前无内容）返回 `true` 拦截；
       - `Mod-a`：当文档首节点为 `frontmatter` 时，全选仅选中 `frontmatter` 之后的正文范围（`from = doc.firstChild.nodeSize` 到 `doc.content.size`），从源头杜绝 `Ctrl+A` + `Backspace` 误删整个论文元数据导致 PDF 工作区卸载！
     - `addProseMirrorPlugins()`：`filterTransaction` 兜底检查——对于非 `setContent`（外部文档切换）的普通编辑事务，若旧文档首节点为 `frontmatter` 而新文档丢掉了它，阻止删除（仅允许在源码模式手工删除整块 frontmatter）。
   - **空正文序列化核验**：
     - 当原始文档仅含 frontmatter（如新建「带标签头」模板 `---\ntags: []\n---\n\n`），`frontmatter? block+` 会自动补 1 个空 `paragraph`。需验证 [web-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-editor.tsx#L148-L156) 的 `Paragraph` 序列化器在「`frontmatter` 后仅有一个空段落」场景下不会每次开关文档多出额外 `\n\n`（必要时在 `Paragraph.serialize` 中对 `index === 1 && parent.childCount === 2 && parent.firstChild?.type.name === "frontmatter"` 做稳态处理）。
3. **外部受控 `value` 静默快速通道 & 导出清理**：
   - 在 [web/web-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-editor.tsx#L513-L528)：
     - 比较 `current` 与 `value`：若 `extractRawFrontmatterBlock(current)?.rest === extractRawFrontmatterBlock(value)?.rest` 且首节点为 `frontmatter`，直接同步 `lastEmittedRef.current = value` 并调用 `editor.commands.updateFrontmatterSilently(nextRaw)`，**完全跳过 `setContent`**！
     - 在 `WebEditorHandle` 暴露 `updateFrontmatterSilently(raw: string): boolean` 供宿主直调。
     - `WebEditorProps` 新增 `onSwitchToSource?: () => void`，由 [dashboard.tsx](file:///d:/workspace/TydoraWeb/web/dashboard.tsx) 传入 `() => handleChangeMode("source")`。
     - 在 `cloneDomForExport()`（第 740 行）中移除克隆 DOM 内的 `[data-type="frontmatter"]`，避免小红书卡片导出混入交互式仪表盘按钮与输入框。
   - 在 [web/web-source-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-source-editor.tsx#L405-L413)：
     - 外部 `value` 同步 `dispatch` 时同时附加 `Transaction.addToHistory.of(false)`（且可仅替换 frontmatter 区间），保证源码模式下 PDF 翻页同样不污染 CodeMirror 撤销栈。

---

### Phase 3：仪表盘 UI 组件开发（`YamlDashboardView`）

**新增 / 修改文件**：
- 新增：`web/features/frontmatter/YamlDashboardView.tsx`
- 新增：`web/features/frontmatter/frontmatter-dashboard.css`（并在 [web/entry.tsx](file:///d:/workspace/TydoraWeb/web/entry.tsx) 或 [src/Editor/theme.css](file:///d:/workspace/TydoraWeb/src/Editor/theme.css) 引入）
- 修改：[web/web-editor.tsx](file:///d:/workspace/TydoraWeb/web/web-editor.tsx)（通过 `Frontmatter.extend({ addNodeView: () => ReactNodeViewRenderer(YamlDashboardView, { stopEvent, ignoreMutation }) })` 注入）

1. **NodeView 事件隔离与光标修复（核心稳定性）**：
   - 外层使用 `<NodeViewWrapper as="div" className="fm-dashboard-wrapper" data-type="frontmatter" data-frontmatter="1" contentEditable={false}>`。
   - `stopEvent(event)`：当 `event.target` 位于仪表盘 DOM 内部（特别是 `input`、`textarea`、`button`、`a`、`[data-fm-interactive]`）时返回 `true`，彻底隔离打字、回车、退格、方向键、鼠标点击与编辑器快捷键；仅在需要时放行 `Ctrl+S` / `Ctrl+/` 冒泡至 `window`。
   - `ignoreMutation: () => true`：屏蔽 React 内部重渲染触发 ProseMirror DOM 观测器。
   - CSS 显式声明 `.fm-dashboard-wrapper input, .fm-dashboard-wrapper textarea { caret-color: var(--text-primary); }`，覆盖 `.tiptap` 的 `caret-color: transparent`。
   - 订阅 `editor.isEditable`（通过 `editor.on("transaction")` / state 同步），只读态自动禁用全部编辑控件与增删按钮，保留折叠切换与外链跳转。
   - 覆盖 IR 行号规则：在 [theme.css](file:///d:/workspace/TydoraWeb/src/Editor/theme.css#L394-L435) 确保仪表盘卡片不与右侧行号叠加或错位（仪表盘不计入正文行号或干净对齐）。
2. **形态一：论文阅读仪表盘（检测到合法 `paper` 对象）**：
   - **折叠单行状态条**（单行高度 ~34px，超出省略，适配窄栏）：
     - 图标 + `{paper.title || "未命名论文"}` + 进度摘要（有 `pageCount` 时显示 `{pageIndex + 1}/{pageCount} 页`，无 PDF 时显示 `未关联 PDF`）+ `[展开/收起]` 按钮。
   - **展开紧凑卡片态**（控制在紧凑高度内，零横向滚动条）：
     - **头部行**：论文图标 + **标题（`title`）**行内点击编辑（`Enter`/失焦保存，`Esc` 取消）+ 折叠按钮。
     - **元信息紧凑行**：
       - **年份（`year`）**：数字行内编辑（校验 0~9999，清空写 `null`）；
       - **会议/期刊（`venue`）**：行内编辑；
       - **外链徽章（`doi`、`arxivId`）**：有值时渲染可点击徽章（`DOI` → `https://doi.org/${doi}`，`arXiv` → `https://arxiv.org/abs/${arxivId}`，带外链图标 + 微型编辑按钮）；为空时显示虚线占位 `+ DOI` / `+ arXiv`，点击转行内输入。
     - **作者区（`authors`）**：紧凑 wrap Tag Chip 列表，每个 Chip 带 `×` 删除按钮，末尾提供 `+ 作者` 行内输入（按 `Enter` 或输入逗号 `,`/`，` 添加）。
     - **阅读进度条**：
       - 合并 `readingProgress.pageIndex`（0-based 显示为 `pageIndex + 1`）与 `pageCount` 渲染细长主题色进度条 + `第 X / Y 页 · ZZ%` 文本；
       - `pageCount` 为 `null` 时显示「尚未加载 PDF」柔和占位，不出现 `NaN`。
     - **严格隐藏机器字段**：`schema`、`pdfUrl`、`pdfHash`、`readingProgress.offsetRatio`、`viewMode`、`scale`、`scaleMode`、`rotation` **绝不在仪表盘展示**，仅在源码模式可见。
     - **共存的普通字段**：若该论文 frontmatter 中同时存在用户自定义字段（如 `tags`），可在卡片底部以一行轻量属性胶囊展示并保留，不丢数据。
3. **形态二：普通文章属性栏（无 `paper` 字段且 YAML 合法）**：
   - **折叠单行态**：属性图标 + `文档属性` + 关键摘要（如前 3 个 tag 或字段总数）+ `[展开/收起]`。
   - **展开态**：紧凑键值对列表：
     - `tags`：渲染为可增删 Tag Chip，写回时调用 `patchFrontmatterList`，与右侧文档抽屉 `TagIndexService` 实时联动；
     - 其他常见/自定义标量（`title`、`date`、`category` 等）：支持点击行内编辑，调用 `patchFrontmatterScalar` 定点写回；
     - 复杂多行结构（如嵌套对象）：标记为只读摘要胶囊（提示「源码模式编辑」），原样保留不破坏。
4. **形态三：YAML 语法损坏降级态**：
   - 顶栏警示样式（`--danger` 边框与图标）：提示具体错误原因与行号（如「YAML 语法解析失败（第 N 行），已保护原文未做修改」）。
   - 右上角提供显眼的**「切至源码修复」**按钮（直接调用 `onSwitchToSource` 切至 CodeMirror 源码模式）。
   - 下方以紧凑等宽只读代码块原样展示 `node.attrs.raw`，**严禁清空或自动改写原数据**。

---

### Phase 4：`PaperWorkspace` 去重与交互边界收口

**修改文件**：
- [web/features/paper/PaperWorkspace.tsx](file:///d:/workspace/TydoraWeb/web/features/paper/PaperWorkspace.tsx)
- [web/dashboard.tsx](file:///d:/workspace/TydoraWeb/web/dashboard.tsx)

1. **`PaperWorkspace` 顶部重复元数据表单收口**：
   - 即时模式（`mode === "wysiwym"`）下，论文元数据由编辑器顶部仪表盘唯一承接，不再在 `PaperWorkspace` 外壳重复渲染 `.paper-meta-heading` / `.paper-meta-form`，释放约 40px 垂直写作空间；
   - 源码模式（`mode === "source"`）下保留精简的 `.paper-meta-heading` 状态条（或按用户拍板方案统一处理）；
   - 确保 `PdfViewer` 上传/替换 PDF 后，通过 `changeMeta` 更新 `pdfUrl`/`pdfHash`/`pageCount`，仪表盘实时同步进度条状态。
2. **PDF 翻页静默联动验证**：
   - `PdfViewer` 的 `emitProgress` / `pageCount` 更新经 `PaperWorkspace.changeMeta` → `store.editMd(next)` → `WebEditor` 外部同步快速通道触发 `updateFrontmatterSilently(nextRaw)`：
     - 仪表盘进度条与页码**实时刷新**；
     - TipTap 文档不重建、光标位置与滚动位置不漂移；
     - `Ctrl+Z` 撤销的是正文输入，不会撤销 PDF 翻页；
     - 自动保存与 `revision`/`docId` 乐观锁链路完整保持不变。
3. **全局快捷键防冲突**：
   - 在 [web/dashboard.tsx](file:///d:/workspace/TydoraWeb/web/dashboard.tsx#L295-L333) 的全局 `keydown` 监听中：当 `document.activeElement` 位于 `.fm-dashboard-wrapper` 内的表单控件（`INPUT`/`TEXTAREA`）时，放行 `Ctrl+S` 与 `Ctrl+/`，跳过 `Ctrl+K`（避免输入 DOI/标题时误弹链接对话框）。

---

### Phase 5：测试、构建与 CDP 浏览器探针验收

严格遵守仓库 [AGENTS.md](file:///d:/workspace/TydoraWeb/AGENTS.md) 门槛要求：

1. **单元测试**：
   - 新增 `tests/frontmatter-format.test.mjs`：
     - 论文元数据解析、定点修改（`title`/`authors`/`year`/`venue`/`doi`/`arxivId`）后 `pdfHash`/`pdfUrl`/`readingProgress.*` 及其他普通字段与注释逐字节保留；
     - 普通文章标量、`tags`（行内数组与块级列表）增删改定点补丁，保留 `...` 闭合符、CRLF/LF、注释与未知多行字段；
     - 损坏 YAML（`paper:` JSON 截断、非法 `schema`、未闭合引号、裸行）返回 `invalid` 且不抛异常；
     - `extractRawFrontmatterBlock` 各种边界用例。
   - 回归执行全部既有测试（`npm run build:server && node --test tests/*.test.mjs`），确保 [paper-format.test.mjs](file:///d:/workspace/TydoraWeb/tests/paper-format.test.mjs) 与 [paper-ui.test.mjs](file:///d:/workspace/TydoraWeb/tests/paper-ui.test.mjs) 100% 通过。
2. **类型检查与构建**：
   - 执行 `npm run typecheck`（`tsc --noEmit`，`strict + noUnusedLocals + noUnusedParameters` 零错误）；
   - 执行 `npm run build`（`node scripts/build-all.mjs`）无报错。
3. **新增自清理 CDP 浏览器探针**：`probes/probe-frontmatter-dashboard.mjs`（临时 vault + 随机端口 + 独立 headless profile + 结束自清理），真实端到端验证：
   - [x] 论文笔记打开后顶部渲染论文仪表盘，隐藏机器字段（`pdfHash`/`pdfUrl`/`offsetRatio`/`scale`/`rotation` 均不出现在仪表盘文本中），进度条正确显示 `pageIndex + 1 / pageCount`；
   - [x] 折叠 / 展开正常切换且不丢失未失焦/已提交编辑内容；
   - [x] 仪表盘行内修改 `title`、`authors`、`year`、`venue`、`doi`、`arxivId` 后切源码模式可见 YAML 已更新，且 `pdfHash`/`pdfUrl`/缩放比例及其他自定义字段完好无损；切回即时模式、刷新页面后持久化一致；
   - [x] 在正文输入文字 → 右侧 PDF 翻页 → 仪表盘页码与进度条实时更新 → 回到正文按 `Ctrl+Z` → **撤销的是正文输入而非 PDF 翻页**；
   - [x] 光标位于正文第一段开头按 `Backspace` 不删除仪表盘；`Ctrl+A` + `Backspace` 不删除论文仪表盘（仅清空正文）；
   - [x] 仪表盘输入框内打字、按 `Backspace`/`Enter`/`ArrowLeft` 不触发编辑器正文变更或误弹快捷键，且输入框 `caret-color` 非 `transparent`；
   - [x] 在源码模式故意破坏 YAML 语法（含破坏 `paper:` JSON 与普通 YAML 语法两种场景）后切回即时模式，页面无 Runtime 异常、正常展示降级错误卡片，点击「切至源码修复」正确切回源码模式且原文本一字未丢；
   - [x] 普通含 YAML 文章渲染轻量属性栏，支持编辑 `tags` 与普通键值；无 YAML 普通文章正常加载编辑不受影响；
   - [x] 三套主题（`black-yellow` / `dark` / `white`）与 390×844 窄屏下无横向滚动条溢出；
   - [x] 只读模式下仪表盘控件禁用编辑；
   - [x] 回归既有探针 [probes/paper-phase2.mjs](file:///d:/workspace/TydoraWeb/probes/paper-phase2.mjs) 与 [probes/paper-phase3.mjs](file:///d:/workspace/TydoraWeb/probes/paper-phase3.mjs)（按需同步更新 `.paper-meta-heading` 断言）。

---

## 4. 核心护栏（Guardrails）

1. **格式契约绝对兼容**：`paper:` 行永远保持单行 JSON flow scalar，确保与 [shared/paper-format.ts](file:///d:/workspace/TydoraWeb/shared/paper-format.ts)、服务端构建、静态博客 SSG 以及既有 `.tydora` 文档 100% 兼容。
2. **显示层不碰内容层**：未触发仪表盘编辑时，打开 → 切源码 → 切回即时 → 保存的整个链路中，frontmatter 原文（含注释、引号、空格、`---`/`...` 闭合符）**逐字节一致**。
3. **零侵入与零回环**：静默更新绝不触发 `setContent`、不污染 Undo 栈、不引发 `onUpdate` 保存死循环；非论文普通文档与无 YAML 文档行为零破坏。
4. **不碰用户 Vault，不自行提交**：所有探针仅使用 `os.tmpdir()` 临时目录并自清理；未获「提交」指令前不执行 `git commit` / `git push`。

---

## 5. 待确认的设计决策

在开始 Phase 1 实施前，请确认以下 3 处产品细节（括号内为推荐默认值）：

1. **`PaperWorkspace` 原顶部 `.paper-meta-heading` 栏去留**：
   - **推荐**：即时模式下隐藏外框 `.paper-meta-heading` / `.paper-meta-form`（避免与编辑器内仪表盘重复），仅在**源码模式**保留精简状态栏（展示论文标题与 PDF hash），并同步更新 `probes/paper-phase2.mjs`。
2. **仪表盘默认展开状态**：
   - **推荐**：论文模式默认**展开紧凑卡片**（方便打开论文立刻看到进度条与元信息，一键可折叠为单行）；普通文章模式默认**折叠为单行属性条**（保持极简写作画布，需要时一键展开）。
3. **普通文章模式是否支持「新增/删除属性行」**：
   - **推荐**：支持编辑已有属性 + `tags` 增删 + 底部轻量「+ 添加属性」按钮（新增简单 `key: value` 行），删除属性提供微型 `×` 按钮；复杂多行字段仅只读展示、交由源码模式编辑。
