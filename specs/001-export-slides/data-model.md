# Phase 1 · 单次导出的数据与生命周期

所有对象只存在于本次请求或浏览器任务内，无数据库、笔记字段或文件格式迁移。字段名为拟定接口，解析类型沿用 shared/slides-format.ts。

| 对象 | 字段 | 关系与约束 |
| --- | --- | --- |
| ExportSnapshot | jobId、format、markdown、displayTitle、slug、resolvedTheme、instanceBase | 一次点击一个只读副本。format 为 pdf 或 html。resolvedTheme 是启动时实际明暗值，用于替代 auto。slug 只用于本地命名。实例由当前路由确定 |
| RenderedDeck | theme、slides、warnings | 一份快照对应一份有效结果。显式主题优先，最终只允许 light 或 dark。至少一页 |
| RenderedSlide | index、id、startLine、layout、className?、background?、html | 连续零基索引，界面页码为 index + 1，源行从 1 开始。沿用 SLIDE_LAYOUTS、SLIDE_CLASS_NAMES 与 isValidSlideBackground，id 唯一。html 只含本页渲染正文 |
| Resource | kind、canonicalKey、uses、mime、bytes、state | kind 为 image、background 或 font。uses 记录引用页与元素，多页共享一次读取。状态按待取、校验、就绪或失败变化。原 URL 与缓存键不写入成品 |
| Diagnostic | code、severity、page?、line?、reason、remedy | 结构问题定位到源行，资源、公式和溢出定位到有效页。全局失败说明阶段。正文、凭据和完整请求地址不进入提示 |
| ExportFile | format、name、mime、pageCount、blob | 仅完整成功时产生一个，页数等于 slides.length。MIME 为 application/pdf 或 text/html;charset=utf-8 |

## 状态约束

1. 空闲时同步取得互斥锁并抓取快照。两个格式共用锁。重复触发直接忽略。
2. 解析并渲染。先收集空页告警，再判断结构错误和零有效页。空页只在存在有效页时允许继续。对已识别的模板错误保留原错误块。
3. 校验资源并内联，等待字体加载、图像解码及稳定布局。任何必需资源失败终止整份任务。
4. PDF 将净化后的逐页内容和内联图片交给当前实例隔离打印，核验页数与可见文字。HTML 保留完整自然高度并装配播放器。完成页数、资源和安全检查后才可进入交付状态。
5. 只触发一次下载，显示文件已生成及告警。下载启动不代表用户已保存到磁盘。任何阶段失败均不发起下载，显示可操作原因。重试重新采样。
6. finally 释放锁、临时节点、请求、打印上下文和缓存，下载用对象 URL 在浏览器接管后撤销。卸载时中止并丢弃迟到响应。后续编辑不改变既有任务，也不得用旧光标覆盖新操作。

## 命名

取去除首尾空白的显示标题，其次取 slug 最后一段的文档名，最后用 Slides。替换文件名禁用字符（含路径分隔符和控制字符）为下划线，清理末尾空格和点，对系统保留名加下划线前缀。空结果继续回退。追加对应扩展名，避免重复同一后缀。示例为 A/B? → A_B_.pdf。
