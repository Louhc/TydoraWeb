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

## 上传部署执行手册（快速通道，代理必读）

语义：「上传并部署」= commit 当前改动，push 到 github 并部署到服务器。

### 环境事实

- Windows 原生 + pwsh：**每条命令独立新进程**，环境变量不跨命令残留——网络隔离靠「push 与部署分成两条命令」实现，无需全局改配置。
- git 为 MSYS2（`D:\msys64`），已配置 `http(s).proxy=127.0.0.1:7890`；GitHub SSH 走 `~/.ssh/github` + `ssh.github.com:443`（见 `~/.ssh/config`）。仓库已设 `core.sshCommand=C:/Windows/System32/OpenSSH/ssh.exe`，强制 git 用 Windows OpenSSH（读 Windows `~/.ssh/config`），不受 PATH 中 MSYS2 ssh 抢先的影响。
- 服务器 ssh/scp 用 `~/.ssh/aliyun`（或 `$env:ALIYUN_KEY`），一律 `-o BatchMode=yes`：失败立即报错，绝不挂起等输入。
- 本机为 Clash 系 fake-IP 代理：域名可能被解析到 `198.18.x.x`；对服务器的 ssh/scp 直连 IP `120.77.70.138`，不受影响。
- 服务器链路：caddy(80/443) → nginx(3081) → prod(3082)/demo(3083)。

### 固定步骤（按序执行）

1. **状态一条命令摸清**：`git status; git log --oneline -3; git remote -v`。确认待推提交与未提交改动。
2. **门槛**：`npm run typecheck` 与 `npm run build` 必跑并通过；无依赖的检查/构建可并行发出。
3. **推送（独立命令，带代理）**：
   `$env:HTTP_PROXY='http://127.0.0.1:7890'; $env:HTTPS_PROXY='http://127.0.0.1:7890'; git push origin main`
4. **部署（另一条独立命令，零代理环境变量）**：
   `powershell -NoProfile -ExecutionPolicy Bypass -File deploy\deploy.ps1`
   **必须先 push 成功再部署**：bundle 缺失时 `deploy-remote.sh` 回退直拉 `origin/main`，先推后兜底才成立。
5. **验证以脚本输出为准**：四路由（`/`、`/edit/`、`/demo/`、`/demo/edit/`）200、prod/demo rebuild `ok:true`、prod `authRequired:true` / demo `authRequired:false`、301 无 `:3081` 泄漏、末尾 `DEPLOY DONE`。全绿即完成，不必另起公网探测。

### 已知坑与处置（遇到按此办理，不要反复瞎试）

- **MSYS2 ssh 不读 Windows 配置**：`D:\msys64\usr\bin\ssh.exe` 不读 `C:\Users\<用户>\.ssh\config`，会直连 `github.com:22` 被远端关闭，报 `Could not read from remote repository`。处置：确认 `git config core.sshCommand` 为 `C:/Windows/System32/OpenSSH/ssh.exe`（本仓库已设，勿改回）；链路验证用 `git ls-remote origin main`，秒回即通。**推送被中断后先 `git ls-remote` 核对远端是否已有该提交，再决定补推，不盲目重推。**
- **bundle stale 锁**：`%TEMP%\tydora-main.bundle.lock` 存在且无 git 进程（`Get-Process git`）→ 是上次中断的残留，直接删除；再 `git bundle create $env:TEMP\tydora-main.bundle main` 实测成功后删掉测试 bundle。`deploy.ps1` 本身不清锁：锁在则 bundle 失败、scp 无货、走 GitHub 回退。
- **公网 HTTPS 探测假警报**：Windows PowerShell 5.1 的 `Invoke-WebRequest` 默认 TLS 旧，报「基础连接已关闭」≠ 服务器故障。复核用 `curl.exe --tlsv1.2`，或服务器侧 `curl -sk --resolve louhc.cn:443:127.0.0.1 https://louhc.cn/`；解析到 `198.18.x.x` 即本机代理问题，与部署无关。
- **不空等**：构建约 1–2 分钟、部署全程约 3–5 分钟，给足超时；超时转后台再收结果，不反复重试同一命令。
- **代理不串流**：push 的 `*_PROXY` 只存在于 push 那条命令的进程里；部署命令不得设置任何代理环境变量，也不把 push 与部署写进同一条命令。
