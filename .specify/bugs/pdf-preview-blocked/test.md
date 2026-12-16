# Bug Verification: PDF 内嵌预览被 CSP 拦截

- **Slug**: pdf-preview-blocked
- **Tested**: 2026-12-16
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: partial

## Summary

本地使用真实生成的 PDF 完整复现了旧 CSP 的拦截，并确认仓库当前 CSP 能正常显示同一 PDF；构建、类型检查及 Slides 导出回归测试均通过。线上响应仍是旧 CSP，原症状在生产环境仍会复现，需部署后再完成端到端验收。

## Checks Performed

| Check | Command / Action | Result | Notes |
|-------|------------------|--------|-------|
| Reproduction (post-fix) | Edge headful + 真实 `printPdf` 输出 + blob iframe，对比线上旧 CSP 与 `EDITOR_HTML_CSP` | pass（本地） | 旧 CSP 显示屏蔽图标并记录 frame 拦截；当前 CSP 显示 PDF 正文，无拦截日志 |
| New / updated tests | `node --test --test-name-pattern='editor CSP allows' tests/slides-export.test.mjs` | pass | 1/1 通过 |
| Regression suite | `TYDORA_SLIDES_BROWSER='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' node --test tests/slides-export.test.mjs` | pass | 20/20 通过 |
| Shell syntax | `bash -n deploy/apply-nginx-fix.sh` | pass | 部署脚本语法有效 |
| Build | `npm run build` | pass | Vite 与 server shared 构建成功 |
| Lint / type-check | `npm run typecheck` | pass | `tsc --noEmit` 通过 |
| Production reproduction | 请求 `https://louhc.cn/edit/?file=Privacy%20Wallet` 检查响应头 | fail（待部署） | 线上 CSP 仍无 `frame-src`，继续回退到 `default-src 'self'` |

## Output Excerpts

```text
blocked: Framing 'blob:…' violates … "default-src 'self'".
Note that 'frame-src' was not explicitly set, so 'default-src' is used as a fallback.
allowed: []
```

```text
tests 20
pass 20
fail 0
```

## Residual Risks

- 线上 Nginx 尚未应用仓库当前配置，用户看到的生产问题尚未消除。
- 本地浏览器验证覆盖 Edge 的 PDF 查看器；部署后仍需在用户的 Chrome 中复测。

## Recommendation

暂缓关闭生产 bug。取得“上传并部署”授权后，应用当前 Nginx 配置并运行加强后的双实例验收，再复测 prod/demo 响应头与 PDF 内嵌预览。
