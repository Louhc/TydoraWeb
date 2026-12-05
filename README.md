# TydoraWeb

Tydora 之 **Web 版**：浏览器内即时渲染编辑器＋静态博客壳。独立项目，与桌面 Tydora 仓库**复制断耦**（`src/` 为桌面 `app/tydora-web/src` 之闭包副本）。

## 快速开始

```bash
npm install          # postinstall 自动 patch-package + tiptap focus patch
npm run typecheck    # tsc --noEmit（strict 全开）
npm run build        # esbuild → web/dist/{bundle.js,bundle.css,index.html}
npm run tw           # 重生成 web/tw.css（tailwind 子集）
```

## 结构

| 目录 | 职责 |
| --- | --- |
| `src/` | 编辑器核心副本（TipTap/CodeMirror/KaTeX/导出/主题/i18n…） |
| `web/` | web 壳：dashboard、web-editor、web-source-editor、上下文菜单、小红书面板、样式、入口 |
| `server/` | blog-server.mjs：笔记 API（.tydora v1 信封）＋静态博客壳 v2（head 关键 CSS＋boot 转圈＋scrollspy＋进度条） |
| `deploy/` | 部署脚本、nginx 参考 |
| `probes/` | CDP 探针（Chrome 127.0.0.1:9222；自建临时篇验毕自清理） |
| `docs/` | web-version-plan.md |
| `archive/` | 历史迁移脚本与截图证据 |

## 部署（服务器 git clone 模型）

- clone：`/opt/TydoraWeb`（prod＠main）、`/opt/TydoraWeb-dev`（dev＠dev 分支）
- systemd：`tydora-blog.service` / `tydora-blog-dev.service` 跑 clone 内 `server/blog-server.mjs`
- 数据（**不随代码删改**）：`/root/blog`、`/root/blog-dev` 之 vault/meta.json/token（BLOG_ROOT）
- 静态产物：`/var/www/blog`、`/var/www/dev/blog`（BLOG_STATIC）；nginx `/edit/`、`/dev/edit/` alias 指向 clone 之 `web/dist/`
- 流程：push dev → dev clone pull → restart dev → `POST /dev/api/rebuild` → 探针；**用户确认后**才 merge main＋prod pull＋Bearer rebuild

## 与桌面仓库同步

`src/` 为副本：桌面改动需手动重复制（esbuild metafile 闭包法，见 archive 之 scaffold 思路）＋diff 复核；两边各自演进，不共享 git 历史。
