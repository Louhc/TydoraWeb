# Implementation Plan · Slides 整稿导出

**分支** `main` · **日期** 2026-12-15 · **输入** [spec.md](spec.md) · **功能目录** `specs/001-export-slides`

## Summary

在 Slides 共用顶栏用两次操作下载 PDF 或独立 HTML。选择格式时冻结完整草稿和实际主题，当前实例用放映页的渲染逻辑临时处理正文，浏览器校验并内联资源。PDF 由当前实例的无头 Chromium 按 16:9 打印原生文字，HTML 使用可滚动的正文与离线播放器。任何必需内容缺失均不下载。生成时需要连接当前实例，成品无需联网或登录。标题、正文、表格和代码可选中、复制和搜索。

## Technical Context

| 项目 | 设计基线 |
| --- | --- |
| 语言与平台 | TypeScript 5.9.3 严格模式、React 19.2.7、Vite 6.4.3、Node.js 22 ESM。桌面 Web 编辑器，Chrome / Edge 作为首轮实测环境 |
| 现有依赖 | Tiptap、CodeMirror、共享分页器、Markdown 渲染器、KaTeX 0.16.47、lowlight、sanitize-html、pdfjs-dist 4.10.38 |
| 拟增依赖 | puppeteer-core、配套 Chromium 与 Fontsource 字体，实施时锁定版本、核对分发许可，按需加载，更新 package-lock.json。部署需准备可在非特权沙箱下运行的浏览器及系统依赖 |
| 数据生命周期 | 浏览器内存快照、同实例无持久化渲染请求、临时 DOM、单个 Blob。无 vault 修改、数据库迁移或成品托管 |
| 测试 | node:test、现有 pdfjs-dist 4.10.38、临时双实例与 CDP 探针。完整流程见 [quickstart.md](quickstart.md) |
| 规模与性能 | 单份整稿，1、3、20 页及长页。资源就绪的 20 页纯文字每格式连续 5 次均不超过 10 秒，含临时渲染和编码。计入 PDF 请求往返、打印与文字检查 |
| 边界 | 保持原稿字节、模式、选区和撤销历史。无公开下载、选页、批量、PPTX 或单独图片导出。HTML 不限于 PDF 高度 |

## Constitution Check

依据 .specify/memory/constitution.md v1.0.0。调研前五项通过，设计完成后逐项复核通过。下列验证是实施门槛，当前尚无功能实测结论。

| 原则 | 调研前约束 | 设计后复核与验证 |
| --- | --- | --- |
| I 用户笔记安全 | 仅读取当前草稿，不操作服务器笔记库 | 临时接口不写盘，不调用保存或发布。探针只使用自清理临时库，比对文件清单与哈希 |
| II 显示与内容分离 | 禁止回写、切换模式和重新序列化 | 只读快照、隔离 DOM。两种结果均比对 UTF-8 字节、选区和撤销序列，检查行内属性无空白紧接 #hex |
| III 行内语法一致 | 不增加另一套解析器 | 静态页与导出共享逐页渲染。双模式对照合法嵌套、普通文本、畸形模板和表格公式，保留错误块 |
| IV 验证证据 | 行为须有可复现证据 | 类型检查、构建、单测和 CDP 分别记录预期与实际。性能及离线指标独立验收 |
| V 实例隔离 | 共享代码，授权与资源路径按实例分离 | 接口位于鉴权后，资源在挂载前校验。双实例同名图片与拒绝访问测试同时检查请求和成品 |

## Project Structure

### 设计文档

- [research.md](research.md) 记录技术决策、替代方案及风险。
- [data-model.md](data-model.md) 定义状态、数据、命名与清理。
- [contracts/render.md](contracts/render.md) 约定请求、响应与资源边界。
- [contracts/export.md](contracts/export.md) 约定编辑器交互与两种文件行为。
- [quickstart.md](quickstart.md) 定义可复现验收。任务拆分留给下一阶段。

### 代码落点与实施顺序

| 顺序 | 拟修改或新增路径 | 交付与退出条件 |
| --- | --- | --- |
| 1 | shared/slides-format.ts、server/ssg/builder.mjs、新增 server/ssg/render-slides.mjs、server/routes/system.mjs、web/api/notesApi.ts | 提取逐页渲染，区分空页与阻断错误。先通过既有 SSG 回归及新接口鉴权、无写入测试 |
| 2 | web/dashboard.tsx、web/features/toolbar/HeaderBar.tsx、新增 web/features/slides/export/ 下的 snapshot.ts、useSlideExport.ts | 两模式共用快照和单任务状态，延时响应下验证启动时版本及编辑器无副作用 |
| 3 | 同目录 resources.ts、stage.ts、export.css，使用 src/themes.css、server/ssg/styles/prose.css 和 slides.css，调整 vite.config.ts 与依赖清单 | 建立安全离线画面。先验证复杂四页稿、字体与 20 页 PDF 打印耗时及文字提取，再扩展出口 |
| 4 | 同目录 pdf.ts、html.ts、player.ts，新增 server/slides/print-pdf.mjs 和部署环境预检 | PDF 在隔离上下文中测溢出、打印整稿并验证文字，HTML 使用固定播放器。两者分别对照放映基准，失败仅返回诊断 |
| 5 | tests/slides-export.test.mjs、tests/slides-ssg.test.mjs、probes/probe-slides-export.mjs | 覆盖 SC-001 至 SC-007，回归原 Slides 编辑、放映和滚动行为，完成双实例与断网验收 |

不修改桌面编辑器副本的内容模型。先保证静态输出等价，再接入导出专属规则。只在 main 工作，本阶段没有提交或部署操作。

## Complexity Tracking

五项原则均无需例外。新增临时接口和字体依赖的成本、Chromium 运行要求及替代方案见 [调研记录](research.md)。
