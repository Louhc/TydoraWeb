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
- `archive/`：历史迁移脚本与验证留底；探针截图按需生成，不作为长期归档。

## 部署模型（2026-12-06 起，单分支 + Demo 展示）

- **单分支工作流**：废弃 `dev` 分支，仅维护 `main`。所有改动在本地完成 `npm run typecheck`、`npm run build` 与浏览器实测验证后，再推送 `origin/main` 并部署服务器（`deploy/deploy.ps1` 或 `deploy/deploy.sh`）。
- **网络环境分离**：向 GitHub 执行 `git push` 时使用本机 `7890` 端口的 VPN/代理；服务器同步与部署（`deploy/deploy.ps1`、`deploy/deploy.sh`、对服务器的 `scp`/`ssh`）不要使用该 VPN/代理，直连服务器。分开执行两类命令，不把 push 的代理环境带入部署。
- **唯一代码克隆**：服务器仅保留 `/opt/TydoraWeb`（追踪 `origin/main`），`prod` 与 `demo` 共享同一份服务端代码与 `web/dist/`，确保功能完全一致。
- **双实例数据隔离**：
  - **prod**：`tydora-blog.service`（`127.0.0.1:3082`），路由 `/` 与 `/edit/`，数据 `/root/blog`，静态 `/var/www/blog`，启用单用户 Token 登录鉴权。
  - **demo**：`tydora-blog-demo.service`（`127.0.0.1:3083`），路由 `/demo/` 与 `/demo/edit/`，数据 `/root/blog-demo`，静态 `/var/www/demo/blog`，`BLOG_NO_AUTH=1` 纯展示免登录（与 prod 功能一致、数据独立）。
- **一键同步部署**：`deploy/deploy-remote.sh` 拉取 `origin/main` → 构建 → 同时重启 `tydora-blog.service` 与 `tydora-blog-demo.service` → 分别触发 prod 与 demo 静态重建。

## 上传部署指南

「上传并部署」= commit 当前改动 + push + 部署。

根本坑：MSYS2 ssh 不读 Windows `~/.ssh/config`，直连 github.com:22 被断。已双修勿改：`core.sshCommand` 指 Windows OpenSSH，msys 家目录 config 补同映射；`git ls-remote origin main` 秒回即通；推送中断先核对远端再补推。

步骤：
1. `git status` 摸清待推提交。
2. `npm run typecheck`、`npm run build` 必过。
3. 推送（独立命令带代理）：`$env:HTTPS_PROXY='http://127.0.0.1:7890'; git push origin main`。
4. 部署（另一命令零代理、直连服务器）：`powershell -NoProfile -ExecutionPolicy Bypass -File deploy\deploy.ps1`。先推后部署，bundle 缺失时远端回退拉 origin/main。
5. 验证脚本输出：四路由 200、rebuild ok、prod 鉴权 / demo 免登录、DEPLOY DONE。

网络分离：push 走 7890，部署直连 IP，两条命令分开。bundle 锁 `%TEMP%\tydora-main.bundle.lock` 残留且无 git 进程即删。
