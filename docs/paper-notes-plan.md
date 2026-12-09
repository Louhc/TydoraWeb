# TydoraWeb 论文笔记功能实施计划

日期：2026-12-09  
基线：`main` / `origin/main` / 工作区 HEAD 均为 `28318ca`（远端 fetch 因本机 GitHub SSH 凭据不可用而未执行成功）。

## Phase 0：架构审查

### 现有架构与可复用模块

- **文档存储**：`shared/tydora-format.ts` 定义 `.tydora` v1 JSON 信封，固定保存 `title/body/revision/docId` 等字段；`server/vault.mjs` 负责原子写入、历史快照和乐观锁。正文 `body` 是 Markdown，已有 YAML frontmatter 会原样留在正文中。
- **编辑与保存**：`web/web-editor.tsx` 统一装配 Tiptap、tiptap-markdown、Ruby、WikiLink 等扩展；`web/state/useNoteStore.ts` 与 `useAutoSave.ts` 已覆盖自动保存、Revision/docId 冲突、多标签页同步、关闭/删除前 flush。论文笔记直接复用这一整条链路。
- **自定义节点**：WikiLink/Ruby 已提供 `addStorage().markdown.serialize/parse.setup`、NodeView 与源码语法往返范式；PaperRef 按同一机制实现，不新增编辑器。
- **模板**：`web/state/useTemplates.ts` 与服务端 `templates.json` 已支持自定义模板、占位符、管理和本地缓存；新建页只需改为只消费 `customTemplates`，默认空选择。
- **Assets**：`POST /api/assets` 与 `/assets/*` 已存在，但图片上传是整段 Buffer、读取是整文件 Buffer，且仅图片白名单。PDF 在同一 Assets 根目录下增加专用流式上传与 Range 读取，不建立新文件服务。
- **权限**：现有 API 已有鉴权、Demo 限流、管理员判断与逐文档修改权限。PDF 上传必须同时通过 Demo 管理员限制和目标文档修改权限；公开读取沿用现有 Assets 策略。

### 需要新增的模块

- `shared/paper-format.ts`：PaperMeta、PaperRef/Anchor 类型与纯函数序列化/解析、坐标校验。
- `src/Editor/extensions/paper-ref.ts`：Tiptap 行内原子节点、Markdown 往返和点击事件。
- `web/features/paper/`：双栏工作区、PDF.js 阅读器、元数据栏、选区工具栏与样式。
- `server/pdf-range.mjs`：单区间 Range 解析；Vault 增加流式 PDF 上传、签名/大小/MIME 校验、SHA-256 和不可变原子落盘。
- 自动化测试：格式、PaperRef、PDF 上传/Range/权限、坐标转换、创建页静态契约及现有回归。

### `.tydora` 数据格式方案

不增加 `.tydora` JSON 顶层字段。论文类型与元数据保存在正文开头的 YAML frontmatter 中：

```yaml
---
paper: {"schema":1,"title":"论文标题","authors":["作者"],"year":2026,"venue":"","doi":"","arxivId":"","pdfUrl":"/assets/papers/<paper-id>/<sha256>.pdf","pdfHash":"<sha256>","pageCount":12,"readingProgress":{"pageIndex":0,"offsetRatio":0,"viewMode":"continuous","scale":1,"scaleMode":"custom"}}
---
```

`paper` 的值使用 JSON flow scalar（合法 YAML），避免引入 YAML 依赖；更新时只替换这一行，其他 frontmatter 字段和正文逐字保留。普通文档没有 `paper` 行，行为不变。文档标题仍使用现有 `title`，PaperMeta.title 用于论文原始标题。

PaperRef 使用可读的 Markdown 链接外形：

```markdown
[第 8 页 · 公式附近](paperref:<base64url-json>)
```

JSON 内含 `anchorId/label/kind/pageIndex/pdfHash/rects/quote/prefix/suffix`。矩形为 PDF 原始坐标 `[x1,y1,x2,y2][]`，禁止存屏幕像素。base64url 只负责无损承载特殊字符，按钮标签仍可直接阅读。解析失败时保留普通文本，不生成错误定位。

### Assets 扩展方案

- `POST /api/assets/paper`，请求头携带目标 `x-note-slug`、`application/pdf` 和原文件名。
- 服务端生成 `paperId`，以 `papers/<paperId>/<sha256>.pdf` 保存；上传流写临时文件并同步计算 hash，超限/签名错误清理临时文件，完成后原子 rename，旧版本不删除。
- `GET|HEAD /assets/papers/...` 严格匹配服务端生成的路径，按文件流响应；支持单区间 `bytes=start-end`、后缀区间、206/416、Content-Range/Length 与 Accept-Ranges。
- 默认上限 50 MiB，可由 `BLOG_PDF_MAX_BYTES` 配置。Demo 普通访客禁止上传，公开读取与现有 Assets 一致。

### 主要风险与对策

- **Markdown 往返丢属性**：使用共享编解码纯函数、独立节点和源码模式同一语法；做往返及模式切换测试。
- **PDF.js 选区坐标偏差**：以每页 viewport 为唯一转换边界，选区按页校验，所有高亮在缩放/旋转/重渲染后由 PDF 坐标重新计算。
- **焦点丢失**：PDF pointerdown 前快照当前编辑器模式与选区，插入前恢复；插入仍走 `editMd` 触发既有自动保存。
- **大文件内存**：上传与下载均使用流；PDF.js 开启 range，页面就近渲染而非一次渲染全篇。
- **阅读进度引发保存回环**：仅在实际页码/模式/缩放变化时更新 frontmatter，滚动进度防抖，PDF URL 变化才重载文档。

## Phase 1：创建页面与数据格式

1. 新建页增加普通文档/论文笔记两种类型，默认普通文档。
2. 默认不选模板，只显示用户自定义模板；不选时空白，选择后预览并初始化正文。
3. 保留新建/管理模板和现有存储格式；旧默认模板设置不再强迫新建页选模板。
4. 实现 PaperMeta frontmatter 无损读写；论文模板只初始化正文，再合并 `paper` 元数据。
5. 格式与创建页契约测试，执行 typecheck。

## Phase 2：PDF Assets 与阅读器

1. 实现流式上传、验证、不可变命名、权限、GET/HEAD/Range。
2. 引入 `pdfjs-dist` 和其 worker；实现加载进度/错误、分页、连续/单页、缩放、适应宽度/页面、旋转、缩略图、全文搜索。
3. 以 IntersectionObserver 和页占位符按需渲染 canvas/textLayer，页面独立滚动。
4. 新增 Paper Workspace，桌面 42:58 可拖拽分栏，移动端笔记/PDF 标签切换；两侧复用现有编辑器。
5. 保存阅读位置，元数据栏支持编辑与 PDF 上传/替换。

### Phase 2 完成记录（2026-12-10）

- 完成 PDF 专用 Assets 上传/读取、签名与 MIME 校验、50 MiB 可配置上限、SHA-256、不可变原子落盘、Demo 管理员与目标文档写权限校验、GET/HEAD/Range/416。
- 完成 PDF.js worker 接入、按需 canvas/textLayer 渲染、连续/单页、页码与前后页、缩放、适应宽度/页面、旋转、缩略图、全文搜索与命中高亮、加载进度/错误/重试。
- 完成桌面 42:58 可拖拽双栏、独立滚动、移动端标签切换、论文元数据表单、浏览器真实上传/替换及阅读进度持久化。
- 浏览器验收修复：文本层完成后重新应用搜索高亮；fit 异步计算仅最后一次生效；缩放/旋转后恢复原页；禁用 PDF 容器浏览器滚动锚定；滚动到底时正确识别最后一页。
- 新增 `probes/paper-phase2.mjs`，使用真实三页 PDF、临时 vault、独立浏览器 profile 和随机端口，结束时自清理。探针覆盖双栏比例、按需渲染、独立滚动、翻页、缩放/旋转、缩略图、搜索、单页/连续、分栏拖拽、刷新恢复、实际上传/替换、移动端、加载失败重试；Runtime 异常为 0。
- 回归：`node --test tests/*.test.mjs` 为 93/93 通过；`node node_modules/typescript/bin/tsc --noEmit` 通过；`node scripts/build-all.mjs` 通过。仅有现存大 chunk 警告。标准 npm 命令仍受本机 NVM `NVM4306 delegated script identity changed` 限制，本阶段使用 node 直接执行等价脚本。
- 尚未验收：Phase 3 的真实选文插入、焦点恢复、PaperRef 点击定位、多矩形在缩放/旋转后的浏览器精度。代码已存在不等于这些场景已通过。
- 留待 Phase 4 定向复核：探针在“PDF 替换后立即导航到另一文档”时捕获到一次 revision 409 日志；现有乐观锁阻止了静默覆写，但需要补充快速关闭/导航时的 flush 与冲突体验验证。
- 依赖限制：`pdfjs-dist@4.10.38` 从 npm 官方 tarball 安装且 integrity 相符；由于 NVM 阻断，lockfile 尚未通过完整 npm install 重新生成，可选 `@napi-rs/canvas` 依赖树仍需在正常 npm 环境核验。

## Phase 3：PaperRef 与 Anchor

1. 实现 PaperRef Tiptap 节点、NodeView 按钮、Markdown 解析/序列化。
2. PDF 文字选区浮动工具栏支持“添加到笔记/复制原文”；收集单页多矩形并转换为 PDF 坐标。
3. 保存和恢复编辑器选区，在当前光标插入定位按钮与原文引用，触发既有自动保存。
4. 点击按钮校验 hash，等待目标页渲染，重新换算坐标、滚动并短暂高亮；Page Anchor 定位页首。
5. 支持 Page/Region/Text Anchor、PDF 版本失效和 Anchor 不存在提示；缩放、窗口尺寸、旋转和模式切换后重算。

### Phase 3 完成记录（2026-12-10）

- 完成 PaperRef 行内原子节点、按钮 NodeView、Markdown 编解码与模式切换往返；纯文本投影使用按钮标签，复制仍优先使用原文，避免原文长度干扰 Markdown 坐标映射。
- 完成单页多矩形文字选区、复制原文、Page/Region/Text Anchor 插入；即时与源码模式均恢复选区和焦点，触发既有自动保存。源码插入原文会转义 Markdown、数学与 Tydora 模板符号，避免 `**literal**` 等内容被二次解析。
- 新增通用 Frontmatter 原子块，修复首次编辑正文时 YAML 被序列化为 `## paper: …`、论文工作区卸载并阻断保存的问题；普通旧文档的其他 YAML 字段与分隔符逐字保留。
- 点击定位先校验 PDF 哈希与目标页，再等待目标页 DOM 和渲染完成；修复单页跨页时旧 viewport 缓存提前 resolve 导致高亮丢失。滚动位置实际变化时才关闭选区工具栏，避免同位置事件误清除。
- 新增 `probes/paper-phase3.mjs`，真实验证多行选区、复制、双模式插入/焦点、六个 Anchor 保存、页首与页内区域定位、多矩形误差 < 2px、旋转/缩放/分栏 resize/适应宽度、单页跨页、失效提示、移动端、刷新恢复及普通旧文档回归；Runtime 异常为 0，临时数据自清理。
- 回归：`node --test tests/*.test.mjs` 为 94/94 通过；`node node_modules/typescript/bin/tsc --noEmit`、`node scripts/build-all.mjs` 通过；`probes/paper-phase2.mjs` 全部通过。仅有现存大 chunk 警告。
- 留待 Phase 4：Phase 2/3 探针在刷新或导航前仍可能出现一次 revision 409 日志，乐观锁已阻止静默覆写，需继续验证快速关闭/导航时的 flush 与冲突体验。

## Phase 4：体验优化与全面验收

1. 补齐加载/上传/空状态/失效提示、移动端、独立滚动与可访问性。
2. 自动化覆盖：旧文档兼容、PaperMeta/PaperRef 往返、上传拒绝路径、Range、hash 失效、页首/中/底、多矩形、缩放/旋转/resize、焦点恢复、创建页与 Demo 权限。
3. 通过真实 API 与浏览器验证创建论文笔记、上传 PDF、选文插入、点击定位、源码切换、刷新恢复和自动保存。
4. 执行 `npm test`、`npm run typecheck`、`npm run build`，检查图片上传、发布、目录和现有权限回归。
5. 复审是否有平行数据系统或多余复杂度，汇总修改文件、API、格式、测试、已知限制和后续优化。

## 验收证据

每个阶段记录完成文件与测试；最终报告只列已实际验证项目。无法执行的浏览器场景会明确标记，不以构建成功代替功能验收。不会批量修改服务器 vault，不会自行 commit、push 或部署。
