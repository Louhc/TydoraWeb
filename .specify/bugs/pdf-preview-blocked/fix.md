# Bug Fix: PDF 内嵌预览被 CSP 拦截

- **Slug**: pdf-preview-blocked
- **Fixed**: 2026-12-16
- **Assessment**: ./assessment.md
- **Status**: partial

## Summary

仓库中的编辑器 CSP 已包含正确修复；本次加强了 Nginx 配置应用脚本的双实例验收，并添加回归测试。线上 Nginx 仍返回旧 CSP，远程配置应用需要用户另行授权，因此整体状态为 partial。

## Changes

| File | Change | Notes |
|------|--------|-------|
| `deploy/apply-nginx-fix.sh` | modified | 分别请求 `/edit/`、`/demo/edit/`，缺少 `frame-src 'self' blob:` 时终止，不再只检查任意 CSP 头是否存在 |
| `tests/slides-export.test.mjs` | added test | 锁定 Node/Nginx 编辑器 CSP、公开博客边界及部署脚本双路由检查 |
| `.specify/bugs/pdf-preview-blocked/blocked.png` | added | 线上旧 CSP 的真实 PDF 拦截复现 |
| `.specify/bugs/pdf-preview-blocked/allowed.png` | added | 当前 CSP 下同一 PDF 正常渲染 |

## Tests Added or Updated

- `tests/slides-export.test.mjs::editor CSP allows blob PDF previews and nginx deployment verifies both editor routes` — 验证编辑器允许 blob 子框架，博客 CSP 未被放宽，Nginx 两个编辑器 location 与部署验收均包含所需规则。

## Local Verification

- `node --test --test-name-pattern='editor CSP allows' tests/slides-export.test.mjs` → 1/1 通过。
- `bash -n deploy/apply-nginx-fix.sh` → 通过。
- `npm run build` → 通过，Vite 与 server shared 构建成功。
- `TYDORA_SLIDES_BROWSER='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' node --test tests/slides-export.test.mjs` → 20/20 通过。
- 真实 PDF 浏览器对照：线上旧 CSP 产生 `Framing 'blob:…' violates … "default-src 'self'"`，预览被拦截；仓库当前 CSP 无拦截日志，PDF 正文可见。
- `curl` 复核线上 `/edit/` → 仍缺少 `frame-src`，证实远程配置尚未应用。

## Deviations from Assessment

- 未修改 `server/http-utils.mjs` 与 `deploy/nginx/homepage.conf`，因为两者在评估前已包含正确规则。
- 未执行远程 Nginx 配置应用与 reload；项目规定部署须先取得用户明确授权。

## Follow-ups

- 用户授权“上传并部署”后，提交并部署当前改动，在服务器运行 `deploy/apply-nginx-fix.sh`。
- 部署后验证 prod/demo 响应头、PDF 内嵌预览、新标签页与下载，并硬刷新编辑器复测。
