# Tasks · Slides 整稿导出

依据 [plan.md](plan.md)、[spec.md](spec.md)、[research.md](research.md)、[数据模型](data-model.md)、[渲染契约](contracts/render.md)、[文件契约](contracts/export.md) 与 [验收指南](quickstart.md)。以规格最新的 Ruby 澄清为准。

路径相对仓库根目录。每行按编号执行，标记 [P] 的任务可在下文指定的同一批次并行。故事编号对应规格。测试先写，记录缺失行为，阶段结束前复跑至通过。所有样稿、实例与下载目录均临时创建并自行清理。

## Phase 1 · 准备环境

目标是固定可复现的构建和验证环境。

- [X] T001 [P] 在 `package.json` 和 `package-lock.json` 锁定 puppeteer-core、匹配的 Chromium 安装版本及 Fontsource 的 noto-sans-sc、noto-sans-jp、roboto-mono，核对字体与浏览器许可，保留 postinstall，用 Node 22 在独立副本验证 npm ci。
- [X] T002 [P] 在 `tests/fixtures/slides-export.mjs` 整理 quickstart 的单页、三页、20 页、四布局、空页、围栏分隔、混合文字、纯图及异常稿，给出独立预期页序、源行和搜索串，包含「この{{Ruby|漢字|かんじ}}を読む」。
- [X] T003 在 `probes/probe-slides-export.mjs` 复用 `probes/probe-slides-editor.mjs` 的 CDP 启动方式，建立临时双实例、同源路径代理、独立浏览器配置与下载捕获，记录脱敏指标，异常退出也清理进程与目录。

检查点为临时环境能打开两模式并记录无导出对照组。

## Phase 2 · 共用渲染与交付基础

目标是让两种格式共用同一版草稿、分页、资源和下载边界。本阶段阻塞所有故事。

- [X] T004 [P] 在 `tests/slides-format.test.mjs` 和 `tests/slides-ssg.test.mjs` 固定现有分页、空页源行、围栏、标题锚点、历史错误稿和表格公式的静态输出基线。
- [X] T005 [P] 在 `tests/slides-export.test.mjs` 按 `contracts/render.md` 覆盖 POST slides/render 的双实例路径、同源、鉴权、版本、限流、请求字段、大小、响应码、no-store、无正文日志及无落盘，断言失败无部分页。
- [X] T006 [P] 在 `vite.config.ts` 构建两端共用的版本化样式和字体清单，按需载入 `src/themes.css`、`server/ssg/styles/prose.css`、`server/ssg/styles/slides.css`、KaTeX CSS 与 WOFF2，映射字重、码点分片并附许可。
- [X] T007 在 `shared/slides-format.ts` 为被忽略的空页提供可选诊断码，保留原 errors 文案和行号，不改变有效页判定。
- [X] T008 从 `server/ssg/builder.mjs` 抽取 `server/ssg/render-slides.mjs`，复用 parseSlideDeck、headingIdPrefix、renderTydoraMarkdown 和实例 basePath，静态构建改调共享函数。按 `data-model.md` 的 `RenderedSlide.index`、`RenderedSlide.id`、`RenderedSlide.startLine`、`RenderedSlide.layout`、`RenderedSlide.className`、`RenderedSlide.background`、`RenderedSlide.html` 映射，复跑静态基线。
- [X] T009 在 `server/routes/system.mjs` 的 handleSystemRoutes 接入受保护的 POST slides/render，按 T005 契约处理请求、Wiki 可见性、空页与结构错误，检查 KaTeX 失败及未消费数学节点。响应遵循 `data-model.md` 的 `RenderedDeck.theme`、`RenderedDeck.slides`、`RenderedDeck.warnings` 及 `Diagnostic.code`、`Diagnostic.severity`、`Diagnostic.page`、`Diagnostic.line`、`Diagnostic.reason`、`Diagnostic.remedy`。
- [X] T010 [P] 在 `web/api/notesApi.ts` 用现有 API_BASE、会话与版本头实现临时渲染调用、响应校验、诊断解析及 AbortSignal，不传 slug 或资源根。
- [X] T011 [P] 在 `web/features/slides/export/snapshot.ts` 从 store 与当前路由同步复制启动数据并实现数据模型的命名回退、清洗与后缀规则，遵循 `data-model.md` 的 `ExportSnapshot.jobId`、`ExportSnapshot.format`、`ExportSnapshot.markdown`、`ExportSnapshot.displayTitle`、`ExportSnapshot.slug`、`ExportSnapshot.resolvedTheme`、`ExportSnapshot.instanceBase`。
- [X] T012 [P] 在 `tests/slides-export.test.mjs` 增加资源契约用例，覆盖惰性解析零请求、实例前缀、编码越界、重定向、外图 CORS、SVG、媒体类型、背景、字体缺失与多页去重，校验拒绝时的受影响页。
- [X] T013 在 `web/features/slides/export/resources.ts` 按渲染契约在挂载前惰性重建允许的节点与属性，清除活动元素、远程样式、隐藏配置和凭据，保留安全链接文本及 KaTeX 几何，登记被拒的必需图片。实现 `data-model.md` 的 `Resource.kind`、`Resource.canonicalKey`、`Resource.uses`。
- [X] T014 在 `web/features/slides/export/resources.ts` 按契约规范化 resolveAssetUrl 与 ASSETS_BASE，分开处理本实例和匿名外图，禁止跨实例、重定向及同源失败降级。校验解码、净化并转换用户 SVG，按码点取字体，去重内联并处理超时，落实 `data-model.md` 的 `Resource.mime`、`Resource.bytes`、`Resource.state`。
- [X] T015 [P] 在 `web/features/slides/export/stage.ts` 和 `web/features/slides/export/export.css` 建立隔离的 slide-frame / slide / slide-content slides-prose 画面，应用确定主题及清单，等待字体、图片和布局稳定，提供清理方法，避免行内属性空白紧接 #hex。
- [X] T016 [P] 在 `web/features/slides/export/useSlideExport.ts` 实现跨格式同步锁、快照、可取消请求和格式适配器接口，完成校验后单次下载，按 `data-model.md` 的 `ExportFile.format`、`ExportFile.name`、`ExportFile.mime`、`ExportFile.pageCount`、`ExportFile.blob` 交付。finally 清理临时资源，延后撤销 URL，卸载丢弃迟到结果。

检查点为渲染接口和资源测试通过，SSG 输出无回归，未新增保存或发布路径。

## Phase 3 · US1 将整份演示稿带走（P1，MVP）

目标是从两个编辑模式直接取得启动时版本的原生文字 PDF。

### 契约与探针

- [X] T017 [P] [US1] 在 `tests/slides-export.test.mjs` 按 `contracts/render.md` 覆盖 POST slides/pdf 的权限、版本、限流、负载校验、隔离、成功 MIME、413/422/503/504、断开清理与零部分响应，包含纯图页和故意丢字。
- [X] T018 [P] [US1] 在 `probes/probe-slides-export.mjs` 按 `contracts/export.md` 建立两模式三页延迟响应、继续编辑、菜单可见性、命名、PDF.js 页框与文字检查，加入 SC-007 的绘制对象对照和 Ruby 整句断言。
- [X] T019 [P] [US1] 在 `deploy/check-slides-print.mjs` 实现非特权沙箱预检，验证浏览器版本、系统依赖、字体与中日文离线打印，在 `specs/001-export-slides/quickstart.md` 记录配置及运行命令。

### 实现与验收

- [X] T020 [US1] 在 `server/slides/print-pdf.mjs` 建立隔离打印上下文，逐任务隔离会话，禁用页面脚本、网络和本地文件访问，限制实例并发、内存与时间，断开或失败销毁临时上下文。
- [X] T021 [US1] 在 `server/slides/print-pdf.mjs` 使用同版清单和打印媒体，等待资源就绪，检查未裁切容器四边及嵌套表格、公式、代码溢出，按 1120 × 630、零边距、原比例、带背景无控件一次打印，末页无额外分页。
- [X] T022 [US1] 在 `server/slides/print-pdf.mjs` 先用最小样稿验证 Ruby 读音视觉与正文文本分离，必要时仅将注音转为无文本的矢量轮廓并保持位置。用 PDF.js 对照原始可见正文块、页框与页数，保留代码空格，排除公式辅助节点，拒绝读音混入、漏字及错序，禁止整页图片和透明文字替代。
- [X] T023 [US1] 在 `server/routes/system.mjs` 接入受保护的 POST slides/pdf，复用渲染路由守卫，重新校验页序、布局、资源编号、像素 MIME、解码尺寸与总量，允许列表重建正文和受控样式，按 T017 返回完整字节或脱敏诊断。
- [X] T024 [US1] 在 `web/api/notesApi.ts` 和 `web/features/slides/export/pdf.ts` 实现受限 JSON 的图片表与编号替换、同实例打印请求、错误分流及 PDF Blob 交付，禁止发送任意网页、字体地址或播放器。
- [X] T025 [US1] 在 `web/dashboard.tsx`、`web/features/toolbar/HeaderBar.tsx` 和 `web/features/slides/export/useSlideExport.ts` 连接画面与 PDF 适配器，双模式仅 Slides 显示顶栏菜单，组字完成后允许启动，保留错误配置入口，避免失焦保存和覆盖新选区，提供忙碌、成功、失败及重试反馈。
- [X] T026 [US1] 在 `probes/probe-slides-export.mjs` 验证 SC-001/002 的 PDF 部分，含首次加载连续五次测 20 页；按 `specs/001-export-slides/quickstart.md` 在断网阅读器核验双模式 SC-007 四类文字全部可搜可局部复制，确认「かんじ」可见、整句复制严格等于「この漢字を読む」且整句搜索命中。记录结果，失败先修复再扩展。

独立验收时改动未保存的第二页标题，启动后修改第三页。离线 PDF 应仅含启动时的三页，原编辑器保留后续操作，普通文章、Paper 与 .tydora 下载不受影响。

## Phase 4 · US2 保留讲稿的排版和数学内容（P1）

目标是使两种格式共用的画面与静态放映一致。先用 PDF 和隔离画面独立验收。

### 契约与探针

- [X] T027 [P] [US2] 在 `tests/slides-ssg.test.mjs` 对比共享渲染与导出结果，覆盖表头、表体、原始 HTML data-latex、独立公式、合法 Hilite → Color → Ruby、畸形错误块和普通文本，区分 MATH_ERROR。
- [X] T028 [P] [US2] 在 `probes/probe-slides-export.mjs` 用同尺寸放映截图建立 SC-003 基准，覆盖四布局、lead、compact、双色主题、auto 两态、生成中切换主题、代码换行、字形、背景图及正文图片。

### 实现与验收

- [X] T029 [P] [US2] 在 `web/features/slides/export/stage.ts` 和 `web/features/slides/export/export.css` 对齐 `server/ssg/templates.mjs` 的四布局层级、主题变量、背景、修饰类、表格和代码样式，排除导航、配置及编辑控件。
- [X] T030 [P] [US2] 在 `web/features/slides/export/resources.ts` 细化允许列表与字体选择，保留表格内 KaTeX、独立公式、Ruby 组合、代码和图片背景所需属性，检测净化后缺失的公式与字形并定位页码。
- [X] T031 [US2] 在 `probes/probe-slides-export.mjs` 断网逐页对照 PDF.js 渲染图、隔离画面与放映基准，双模式核对公式位置、标注、背景、字形及无裁切，记录差异并复查 SC-007。

独立验收使用四页复杂稿，表格公式在原单元格，所有布局及主题均无多余控件、占位符或内容缺失。

## Phase 5 · US3 在另一台电脑离线放映（P1）

目标是仅凭一个 HTML 文件放映，打印服务离线时仍可生成。

### 契约与探针

- [X] T032 [P] [US3] 在 `tests/slides-export.test.mjs` 按 `contracts/export.md` 验证单文件 UTF-8、CSP 位置及最终脚本哈希、内联资源、正文 id/name 隔离、安全链接和无笔记索引。
- [X] T033 [P] [US3] 在 `probes/probe-slides-export.mjs` 建立 SC-006 的空目录 file 打开、全新配置、禁缓存与断网请求监听，覆盖单页、三页、长页、宽表、按键重复、首尾、脚本事件和自动刷新。

### 实现与验收

- [X] T034 [P] [US3] 在 `web/features/slides/export/player.ts` 实现固定容器内的第一页初始化、页码、左右键及按钮单步导航、忽略长按重复、边界禁用和换页归顶，滚轮仅滚动内容。
- [X] T035 [P] [US3] 在 `web/features/slides/export/export.css` 增加限定于播放器的画面外控件、短页等比适配、长页自然高度和宽表横滚样式，隔离 PDF 打印规则。
- [X] T036 [US3] 在 `web/features/slides/export/html.ts` 组装净化页面、自包含字体与图片、样式和固定播放器，按最终脚本字节生成 SHA-256 CSP 并置于 head 首部，遵循文件契约禁止外部加载，链接仅主动打开并附 noopener noreferrer，完整性检查后生成 Blob。
- [X] T037 [US3] 在 `web/features/toolbar/HeaderBar.tsx` 和 `web/features/slides/export/useSlideExport.ts` 接入「导出独立 HTML」，复用快照、状态和锁，跳过打印请求与纸面溢出检查。
- [X] T038 [US3] 在 `probes/probe-slides-export.mjs` 复跑 HTML 的 SC-001 至 SC-003 和 SC-006，分别用按钮与键盘完成 1→2→3→2→1，确认第二页末行可读、无自动跳转和外部请求尝试，打印不可用时仍可下载。

独立验收只复制 HTML 到未登录设备，核对三页导航、长页末行、公式、图片、字体与链接文字。

## Phase 6 · US4 定位问题并重试（P2）

目标是所有阻断错误均可定位，修复后可在原会话重新导出。

### 契约与探针

- [X] T039 [P] [US4] 在 `tests/slides-export.test.mjs` 验证空页告警与空稿阻断优先级、配置行号、第三页缺图、字体失败、数学错误、PDF_OVERFLOW、PDF_TEXT_MISMATCH、超时及浏览器不可用的诊断和清理。
- [X] T040 [P] [US4] 在 `probes/probe-slides-export.mjs` 按 SC-004 交叉双模式和双格式，加入两格式抢占、卸载、迟到响应、原会话修复重试及无导出对照，独立副本核对撤销。

### 实现与验收

- [X] T041 [P] [US4] 在 `web/features/slides/export/useSlideExport.ts` 统一分阶段诊断、空页行号汇总与重试采样，确保重复点击仅生成一次，失败无下载，取消不污染新任务，验证锁与 URL 释放时机。
- [X] T042 [P] [US4] 在 `web/features/toolbar/HeaderBar.tsx` 显示辅助技术可读状态、文件名、告警、源行或页码、原因和修复建议，生成时两项禁用，完成后恢复，避免声称已写入磁盘。
- [X] T043 [US4] 在 `probes/probe-slides-export.mjs` 执行故障与恢复矩阵，验证长页仅阻断 PDF，宽表可横滚，失败下载数为零，重试成功；对照 UTF-8 字节、选区、模式、撤销、写请求和临时库哈希，记录两次请求耗时与打印清理结果。

独立验收依次替换第三页失效图片、拆分溢出页、恢复打印服务，每次仅修正对应问题后重试，编辑状态不变。

## Phase 7 · 跨格式验收与收尾

- [X] T044 [P] 在 `probes/probe-slides-export.mjs` 执行 SC-005，临时 prod/demo 共用构建并使用同名异色图与独立隐藏标记，核对未登录拒绝、越界和重定向零生产资源请求，检查 HTML 源码、解码资源、PDF 元数据及像素无串库、凭据或隐藏配置。
- [X] T045 [P] 在 `specs/001-export-slides/quickstart.md` 补齐 Ruby 整句视觉、复制和搜索步骤、环境版本、临时服务配置及故障复现命令，说明生成需连接当前实例、文件可离线使用。
- [ ] T046 按 `specs/001-export-slides/quickstart.md` 运行 npm run typecheck、npm run build、npm test 及 `probes/probe-slides-editor.mjs`、`probes/probe-slides-presentation.mjs`、`probes/probe-slides-scroll.mjs`、`probes/probe-slides-export.mjs`，完成浏览器实测。逐项记录 SC-001 至 SC-007 预期与实际、十次耗时和零字节差异，失败修复后复测，检查临时数据清理与最终差异。

## Phase 8 · Linux 双实例打印部署

- [X] T047 增加服务账号迁移的只读清单、备份校验、systemd 配置和回退流程，保留 demo 管理验证并隔离生产目录。
- [X] T048 复用 T019，接入固定 Chrome、双账号预检、静态重建和真实 PDF 接口门禁，补充失败测试与操作说明。
- [ ] T049 经独立授权后执行服务器切换，记录双实例预检、四路由、鉴权、重建与 PDF 实测结果。

## 依赖与执行顺序

- 准备 T001–T003 → 共用基础 T004–T016 → US1 T017–T026 → US2 T027–T031 → US3 T032–T038 → US4 T039–T043 → 收尾 T044–T046。
- US2 复用 US1 的 PDF 出口做比对。US3 的播放器和契约测试在基础完成后即可开发，最终画面验收依赖 US2，运行时不依赖 PDF 服务。US4 可先用模拟错误验证状态，完整重试矩阵需两个出口。
- 每组先完成测试定义，再接入实现，最后运行本组独立验收。共享文件按编号串行修改。所有 TS 增量完成前通过 npm run typecheck。

## 并行示例

| 阶段 | 可并行任务 | 汇合点 |
| --- | --- | --- |
| 准备与基础 | T001 / T002，随后 T003；T004 / T005 / T006；T010 / T011 / T012；T015 / T016 | 各批完成再进入后续依赖任务 |
| US1 | T017 / T018 / T019 | T020 开始打印实现 |
| US2 | T027 / T028，随后 T029 / T030 | T031 逐页对照 |
| US3 | T032 / T033，随后 T034 / T035 | T036 单文件装配 |
| US4 | T039 / T040，随后 T041 / T042 | T043 重试矩阵 |
| 收尾 | T044 / T045 | T046 完整回归 |

## 交付策略

建议 MVP 完成 T001–T026，先验证原生文字、注音复制和打印耗时。随后对齐复杂排版，接入独立 HTML，再完成双格式失败恢复与隔离验收。MVP 仅供分阶段验证，首版交付须覆盖全部 P1、P2 和七项成功标准。全程使用 main 与临时测试数据，不包含提交或部署。
