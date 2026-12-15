# AGENTS.md

TydoraWeb 面向 Coding Agent 的协作与操作指南。项目级不可违背原则与 Spec 评审规则见 `.specify/memory/constitution.md`。

## Commands

TS 改动完成前必须通过类型检查；推送和部署前必须通过构建与实测。

本地开发须分别启动 API 与 Vite；以下免密钥配置仅使用 `.cache/` 测试数据，不得将 `BLOG_ROOT` 指向正式 vault。在仓库根目录打开两个终端：

```bash
# 终端 1：本地 API（http://127.0.0.1:3082，免密钥）
BLOG_NO_AUTH=1 \
BLOG_ROOT="$PWD/.cache/dev-blog" \
BLOG_STATIC="$PWD/.cache/dev-static" \
BLOG_SITE_ORIGIN="http://localhost:5173" \
node server/blog-server.mjs

# 终端 2：Vite 工作台（http://localhost:5173/）
npm run dev
```

Windows 本机若缓存 Chrome 无法启动，在终端 1 启动 API 前执行 `export TYDORA_SLIDES_BROWSER='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'`，PDF 打印将使用系统 Edge。Slides 导出依赖 `web/dist/` 中的样式与字体，首次开发或资源缺失时先运行 `npm run build`。

```bash
# 类型检查（strict + noUnusedLocals + noUnusedParameters，必过）
npm run typecheck

# 生产构建
npm run build

# 自动化测试（共享逻辑与服务端）
npm test
```

* 浏览器交互改动须通过 `probes/` 下的 CDP 探针验证；探针必须只读，或仅创建临时数据并在退出时清理。
* 所有行为变更汇报时，须附上可复现的验证命令、输入与实际结果。

## Project Structure

* `src/`：自桌面仓库 `app/tydora-web/src` 按 esbuild 闭包复制的编辑器断耦副本。不自动同步；同步须手动复制依赖闭包并逐项 diff，保留 Web 端独立改动。
* `shared/`：前后端共用的文档格式与模板解析规则。修改后须同时核对编辑器与静态输出。
* `web/`：浏览器端界面与壳层（`web/dist/` 为构建产物，已 gitignore）。
* `server/`：笔记 API、静态博客构建与运行时样式/配置（`blog-server.mjs` 等）。
* `tests/`：共享逻辑与服务端测试。
* `probes/`：CDP 只读/自清理探针；`probes/server/` 为服务器侧 inspect 脚本。
* `deploy/`：部署脚本（`deploy.ps1`、`deploy.sh`、`deploy-remote.sh`）与 nginx 参考配置。
* `docs/`：设计规划与策略文档（含 `web-version-plan.md`、`dependency-policy.md`）。
* `archive/`：历史迁移脚本与验证留底；探针截图按需临时生成，不长期归档。

## Code & Content Constraints

* **显示与内容分离**：未执行内容编辑时，应用/移除显示效果前后的 Markdown 序列化结果必须逐字节一致（含空白与换行）；行内 HTML 属性值禁止出现空白字符紧接 `#hex`。
* **行内语法**：支持 `{{Ruby|本体|读音}}`、`{{Color|id|文字}}`、`{{Hilite|id|文字}}`，嵌套链序固定为 `Hilite`（外）→ `Color` → `Ruby`（内）。非法模板回退为错误块；即时渲染与源码模式判据必须一致，不得误报合法文本。
* **复用与去重**：新增功能前先检索现有模块、调用方和测试，优先复用或扩展。应同步演进的重复代码在当前改动范围内合并；独立的安全检查与测试校验保持分离。仅汇报保留或延后处理的重复代码，注明文件/符号及原因。
* **依赖管理**：新增或升级任何 npm / Cargo 包（含一次性工具）前，必须遵循 `docs/dependency-policy.md`。严禁安装或运行未经验证的包（含 `npx`）。汇报时列明锁定版本、验证来源、lockfile 变更与剩余风险。

## Boundaries & Authorization

* **任务排期**：仅按技术风险安排工作，不得以「上下文余额」拆分或推迟任务。
* **服务器笔记安全（Ask First）**：批量修改服务器 vault 前，必须依次完成 ① 只读 dry-run 并输出逐项前后对比表 → ② 取得用户确认 → ③ 完整备份目标库，缺一不可。大范围删改前须校验锚点与匹配范围、保留改前副本、改后逐项复核，不符即停。
* **提交与部署授权（Ask First）**：默认只修改工作区，不得自行提交或部署。
  * 用户说「提交」= 本地 `commit` + `push`。
  * 用户说「上传并部署」= 本地 `commit` + `push` + 服务器部署。

## Git & Deployment

仅维护 `main` 分支（已废弃 `dev`）。提交遵循 Conventional Commits，主题用中文，正文分条说明。

### 实例边界

prod 与 demo 共用服务器唯一代码克隆 `/opt/TydoraWeb` 与同一份 `web/dist/`，数据与静态目录严格隔离：

| 实例 | Systemd 服务 | 本机端口 | 路由 | 数据目录 | 静态目录 | 鉴权 |
| --- | --- | --- | --- | --- | --- | --- |
| prod | `tydora-blog.service` | `127.0.0.1:3082` | `/`、`/edit/` | `/root/blog` | `/var/www/blog` | 单用户 Token |
| demo | `tydora-blog-demo.service` | `127.0.0.1:3083` | `/demo/`、`/demo/edit/` | `/root/blog-demo` | `/var/www/demo/blog` | `BLOG_NO_AUTH=1` 免登录 |

上表为首次迁移前的目录。完成 `deploy/migrate-print.sh` 后，prod 和 demo 分别使用 `tydora-prod`、`tydora-demo`，数据根改为 `/var/lib/tydora/prod`、`/var/lib/tydora/demo`。以 systemd 有效配置核实当前阶段，禁止向已停用的旧库写入。首次迁移与回退见 `specs/001-export-slides/quickstart.md`，仍须遵循上文授权及备份要求。

### 推送与部署步骤（代理与直连严格分离）

1. 核对范围并完成本地验证：`git status`、`npm run typecheck`、`npm run build` 及浏览器实测。
2. **仅推送走代理**（独立命令）：
   ```powershell
   $env:HTTPS_PROXY='http://127.0.0.1:7890'; git push origin main
   ```
3. **仅部署直连服务器**（另起命令，零代理，禁止带入 push 代理环境）：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File deploy\deploy.ps1
   ```
   （非 Windows 环境使用 `deploy/deploy.sh`；远端由 `deploy/deploy-remote.sh` 拉取 `origin/main`、构建、重启双服务并触发双实例静态重建。）
4. **验收门禁**：重启前两个服务账号均须通过固定版 Chrome 沙箱打印预检。重启后核实四条路由 HTTP 200、两次静态重建成功、prod 鉴权生效、demo 免登录、两个实例 PDF 实测通过及 `DEPLOY DONE`。任一项失败不得宣告部署成功。

### 已知环境坑

* **Windows / MSYS2 SSH**：MSYS2 ssh 不读取 Windows `~/.ssh/config`，现已通过 `core.sshCommand` 指向 Windows OpenSSH 并在 MSYS2 家目录补齐映射，**切勿改动**。可用 `git ls-remote origin main` 检查连通；推送中断时先核对远端提交再决定是否补推。
* **Bundle 锁残留**：若 `%TEMP%\tydora-main.bundle.lock` 残留且确认无运行中的 `git` 进程，直接删除即可。
