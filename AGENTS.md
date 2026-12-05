# AGENTS.md — TydoraWeb 协作约定

继承桌面 Tydora 仓库之核心规则，适用于本独立项目：

1. **不以「上下文余额」排期**；只以技术风险决定动手与否。
2. **提交**：用户说「提交」= commit + push；其余不自行提交。Conventional Commits，主题中文，正文分条。
3. **代码门槛**：TS 改动完成前必跑 `npm run typecheck`（tsc --noEmit，strict + noUnusedLocals 全开）并通过；行为改动须有探针/测试证据（probes/ 内 CDP 探针）。
4. **不先斩后奏**：用户笔记（服务器 vault）任何批量修改先 dry-run 对比表＋确认＋整份备份；大范围删改先锚点校验、改前留底、改后复核。
5. **编辑器硬约束**：显示层不碰内容层（序列化逐字节一致）；行内 HTML 属性值不写「空白 + #hex」。
6. **行内语法**：`{{Ruby|本体|读音}}`、`{{Color|id|文字}}`、`{{Hilite|id|文字}}`，链序 Hilite 外 → Color → Ruby 最内；解析不了退错误块，两 mode 判据一致且不误报。

## 项目结构

- `src/`：自桌面仓库 `app/tydora-web/src` 按 esbuild 闭包复制之编辑器源码（**断耦副本**，桌面仓库改动不自动同步；同步靠手动重复制＋diff）。
- `web/`：web 壳（entry/dashboard/web-editor/web-source-editor/web-context-menu/web-xhs-panel）、web.css、tw.css（tailwind 产物）、index.html、dist/（构建产物，gitignore）。
- `server/`：blog-server.mjs（静态博客壳＋笔记 API）、blog-shell.css、themes.css、protected.json。
- `deploy/`：服务器部署脚本与 nginx 参考配置。
- `probes/`：CDP 只读/自清理探针；`probes/server/` 服务器侧 inspect 脚本。
- `docs/`：web-version-plan.md 等。
- `archive/`：历史迁移脚本与截图证据。

## 部署模型（2026-12-06 起）

服务器以 **git clone** 消费本仓库：`/opt/TydoraWeb`（prod，main）与 `/opt/TydoraWeb-dev`（dev，dev 分支）。
systemd 直接跑 clone 内 `server/blog-server.mjs`；nginx alias 指向 clone 内 `web/dist/`。
**数据与代码分离**：vault/meta.json/token 留 `/root/blog`、`/root/blog-dev`（BLOG_ROOT），不随 clone 删改。
dev 先行：push dev → 服务器 dev clone pull → restart dev → rebuild dev → 探针；用户确认后才 merge main＋prod pull。
