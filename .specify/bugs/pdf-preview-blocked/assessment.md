# Bug Assessment: PDF 内嵌预览被 CSP 拦截

- **Slug**: pdf-preview-blocked
- **Created**: 2026-12-16
- **Source**: pasted text
- **Verdict**: valid
- **Severity**: medium

## Report (verbatim or summarized)

> 图片 1 出现 bug，但是能在新标签页打开

截图中，导出 PDF 弹窗的内嵌预览显示“该内容被屏蔽了。请联系网站所有者以解决此问题。”，而“在新标签页打开 PDF”可用。

## Symptom

Slides 导出成功并生成 PDF blob 后，弹窗内 `<iframe>` 无法加载该 blob，新标签页和下载功能不受影响。预期是弹窗内直接显示 PDF 预览。

## Reproduction

1. 请求 `https://louhc.cn/edit/?file=Privacy%20Wallet`，确认响应 CSP 没有 `frame-src`，只有 `default-src 'self'`。
2. 在本地用同一份线上 CSP 承载页面，再加载 `URL.createObjectURL(pdfBlob)` 作为 iframe 来源。
3. Edge 控制台报告：`Framing 'blob:…' violates … "default-src 'self'" … Note that 'frame-src' was not explicitly set, so 'default-src' is used as a fallback.`，预览区域显示屏蔽图标。
4. 仅换用仓库当前 `EDITOR_HTML_CSP`（含 `frame-src 'self' blob:`），同一个 PDF 正常显示。

对照截图：`blocked.png` 与 `allowed.png`。

## Suspected Code Paths

- `web/features/slides/export/SlideExportDialog.tsx:6-18,92-93,110-111` — 生成 PDF blob URL 并赋给预览 iframe；实现本身正常。
- `server/http-utils.mjs:32-34` — 当前 Node 编辑器 CSP 已包含 `frame-src 'self' blob:`。
- `deploy/nginx/homepage.conf:93-100,114-121` — 当前 prod 与 demo 编辑器 Nginx CSP 已包含相同允许规则。
- `deploy/deploy-remote.sh:32-47` — 常规部署构建并重启服务，但不同步 Nginx 配置。
- `deploy/apply-nginx-fix.sh:20-23,39-40` — 独立应用 Nginx 配置的脚本；现有 CSP 断言只检查响应头存在，没有检查 `frame-src` 内容。

## Root Cause Hypothesis

置信度：高。线上 `/edit/` 与 `/demo/edit/` 的 Nginx 响应仍使用旧 CSP，未显式设置 `frame-src`，因此 blob iframe 按 CSP 回退规则受到 `default-src 'self'` 限制。新标签页不作为子框架加载，所以可正常打开。仓库当前配置已经修复该指令，但常规部署路径不会应用 Nginx 配置，导致源码与线上配置不一致。

## Proposed Remediation

**Preferred**: 使用仓库当前 `deploy/nginx/homepage.conf` 更新线上 Nginx 配置，经 `nginx -t` 后 reload；随后验证 prod 与 demo 的 `/edit/` 响应均含 `frame-src 'self' blob:`，并实测 PDF 内嵌预览。仓库已有 `deploy/apply-nginx-fix.sh` 可执行该配置更新，但远程部署须另行取得用户授权。

在 `deploy/apply-nginx-fix.sh` 中把 CSP 检查加强为精确验证两个编辑器路由的 `frame-src 'self' blob:`，避免只检查响应头存在而误报成功。增加回归测试，锁定 Node 常量与 Nginx 参考配置中的 frame 规则，并用浏览器验证旧 CSP 阻止、当前 CSP 放行 blob PDF。

**Alternatives**:
- 改用项目已有 `pdfjs-dist` 自绘预览，可不依赖浏览器 PDF 插件，但改动范围明显更大，不能解决当前“已修配置未应用”的部署偏差。

**Files likely to change**:
- `deploy/apply-nginx-fix.sh`
- `deploy/nginx/homepage.conf`（当前已具备所需配置，无需再次修改）
- `server/http-utils.mjs`（当前已具备所需配置，无需再次修改）
- `tests/slides-export.test.mjs` 或现有部署/安全测试

**Tests to add or update**:
- 验证 Node 与 Nginx 编辑器 CSP 均含 `frame-src 'self' blob:`，且公开博客 CSP 不因此放宽。
- 浏览器对照测试：线上旧 CSP 产生 frame 拦截日志，当前 CSP 无拦截且 PDF 可见。
- 应用 Nginx 配置脚本必须验证 prod 与 demo 的编辑器 CSP，而非只打印任意一个 CSP 头。

## Risks & Considerations

- Nginx reload 属于远程配置变更，需按项目授权流程执行；先备份并通过 `nginx -t`。
- `frame-src 'self' blob:` 只放宽编辑器子框架来源，不应同步到公开博客页。
- 修复后需硬刷新编辑器，避免旧 HTML/响应缓存干扰验收。

## Open Questions

- 无。线上修复尚需用户授权部署。
