# Phase 0 · Slides 导出技术决策

依据当前工作树与 [功能规格](spec.md)。以下为设计选择，性能与离线效果须在实现后按 [验收指南](quickstart.md) 实测。

## 1. 从哪里获得未保存的准确版本

**决定** 在 HeaderBar 选择格式时同步加锁，复制 store.md、displayTitle、activeSlug、当前明暗值及实例前缀。当前编辑器和源码编辑器分别通过 onUpdate 和 CodeMirror 更新监听调用 editMd。只读取已提交的输入事务，输入法组字期间等候提交后再允许启动。

**依据** web/web-editor.tsx、web/web-source-editor.tsx 和 web/state/useNoteStore.ts 已有同一条更新路径。editMd 会安排保存和广播，导出不得调用它。测试要区分既有自动保存与导出触发的写操作。

**备选** 重读服务器缺失草稿，复制编辑 DOM 带入装饰且不覆盖源码模式。右抽屉内部的 .tydora 操作保留，顶栏菜单可满足两次操作。

## 2. 如何对齐放映与诊断

**决定** 从 server/ssg/builder.mjs 提取无副作用的逐页渲染函数，供静态生成与实例内临时渲染请求共用。沿用 parseSlideDeck、headingIdPrefix、renderTydoraMarkdown 和 basePath。为 shared/slides-format.ts 的空白页增加可选诊断码，保留 errors 的行号和原文。空白页告警，其他结构错误阻断。行内模板错误沿用可见错误块。检查 KaTeX 失败标记及未消费的数学节点，阻止交付缺公式的文件。

**依据** 当前空页与结构错误混列，按中文文案匹配易失效。shared/render-html.ts 包含 sanitize-html、KaTeX、lowlight 及表格行内数学处理。复用服务器构建闭包可避免引入第二套浏览器 Markdown 渲染链。对照 tests/slides-ssg.test.mjs 和工作树中已有的表格修复，新增回归不得覆盖这些修改。

**备选** 浏览器独立重写渲染器会分叉。静态文章依赖发布且可能过期。采用临时请求的代价是生成时必须连接当前实例，未保存正文会传给该实例一次，禁止落盘、缓存及记录正文。仅成品承诺离线可用。

## 3. 怎样封装资源与字体

**决定** 浏览器按 web/api/notesApi.ts 的 ASSETS_BASE 校验全部图片和背景。服务器仅返回渲染结果，不代取 URL。导出专用样式从 server/ssg/assets.mjs 所引用的主题、正文和 slides.css 在构建时提取，保留 templates.mjs 的 slide-frame、slide、slide-content slides-prose 层级。锁定 light 或 dark，导出根节点显式提供变量。KaTeX CSS 及 WOFF2 通过构建清单配对。新增本地打包的 @fontsource/noto-sans-sc 与 @fontsource/noto-sans-jp，按实际码点与 unicode-range 选取分片，包含许可声明，代码另配本地等宽字体（@fontsource/roboto-mono）。在 PDF 与 HTML 中共用同一字体集和字重映射。核对字形覆盖、网络体积与分片去重，禁止依赖系统恰好安装的字体。

**依据** vite.config.ts 将字体输出成独立资源，直接复制 CSS 会在 file 协议下失效。通过快照内联全部引用，生成阶段就能发现缺图或缺字。详见 [资源边界](contracts/render.md)。

**备选** 整包全部 CJK 字体会放大文件，引用 CDN 无法满足断网验收。单张截图式 HTML 难以保留链接和任意长度的页面。

## 4. 如何保留可选择的 PDF 文字

**决定** 使用 puppeteer-core 驱动当前实例的无头 Chromium，通过 [Page.pdf 打印参数](https://pptr.dev/api/puppeteer.pdfoptions) 直接打印语义化 HTML。以 slides.css 的 1120 × 630 CSS 像素为基准，打印样式指定 @page 同尺寸、零边距，每页独立分隔，末页不追加分页符。开启 preferCSSPageSize 与 printBackground，关闭页眉页脚，缩放为 1。保留文本节点与可嵌入字体，避免使整个正文栅格化的滤镜或画布。先在打印媒体下等待字体和图片就绪，再检查溢出并打印为内存字节。

**依据** 让浏览器负责中日文字形、表格、Ruby 和 KaTeX 布局，保持直接下载。以 pdfjs-dist 逐页提取文本并核对原稿可见文本，辅以阅读器拖选验证。公式以视觉正确为准，不保证复制成 LaTeX。详细边界见 [打印契约](contracts/render.md)。

**运行成本** 部署时固定浏览器版本并在非特权沙箱下执行含中日文字体的打印自测。每实例独立限流和隔离，禁用页面脚本和外部网络，限制并发、内存、请求大小和任务时间。首轮验证计入冷启动，复用浏览器进程时每任务新建并销毁独立上下文。浏览器不就绪时明确报告 PDF 暂不可用，HTML 独立运行。

**备选** 整页截图和透明文字覆盖均不满足原生文字要求。window.print 需要读者手动选择打印目标，无法稳定控制下载流程。自行绘制 PDF 需重复实现复杂排版。

## 5. 如何离线放映

**决定** 生成单文件 UTF-8 HTML，仅含净化后的页面、内联样式与固定播放器。用允许列表重建节点，保留 KaTeX 所需的安全 SVG 几何元素、表格和注音。仅固定脚本获 CSP 哈希授权。长页从顶部开始，内容自然增高，页内滚动和翻页分开。

**依据** server/ssg/scripts/slides.js 面向博客环境，导出不需要站点状态、索引、主题监听或 URL 路由。原始 HTML 和样式即使通过博客净化仍需检查离线资源引用。

**备选** 整页另存会夹带导航和网络依赖。嵌入源 Markdown 后在播放端再次渲染会暴露隐藏配置并增加执行面。
