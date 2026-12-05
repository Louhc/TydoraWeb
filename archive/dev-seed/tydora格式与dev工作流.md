# tydora 格式与 dev 工作流

说明存储格式与环境隔离，供维护与二次开发参考。左上角红色 **DEV** 徽记 = staging 环境，免 token，随便试；**与正式库完全隔离**。

## 导览与快速上手

- [格式总览](/dev/格式总览.html)：标题、列表、表格、代码、数学、行内模板一次看全。
- [日语与排版示例](/dev/日语与排版示例.html)：注音、波浪线、颜色、高亮实战。

- [x] 打开左侧文件树，展开/收合文件夹
- [x] 切换「即时渲染 / 源码」看同一份内容的两种形态
- [ ] 选中文字点工具栏 **B** / 颜色 / 高亮
- [ ] 输入 `$E=mc^2$` 看行内公式即时渲染
- [ ] 点右上「发布」再「看博客」查看静态页

| 按键 | 作用 |
| --- | --- |
| Ctrl+B / Ctrl+I | 粗体 / 斜体 |
| Ctrl+E | 行内代码 |
| Ctrl+Z / Ctrl+Shift+Z | 撤销 / 重做 |
| Ctrl+S | 手动保存（自动保存亦常开） |

## .tydora v1 信封

服务器不存裸 Markdown，而存 JSON 信封（`/root/blog-dev/vault/<slug>.tydora`）：

```json
{
  "format": "tydora",
  "version": 1,
  "title": "格式总览",
  "created": 1760000000000,
  "updated": 1760000000000,
  "body": "# 格式总览\n\n……（TipTap markdown 序列化原文）"
}
```

- `body` 与桌面端序列化**逐字节同源**；读取端拒收 `version != 1`。
- 发布态另存 `meta.json`，不污染 `body`。
- slug = vault 相对路径去扩展名，可含中文、空格、子目录。

## 发布链路

1. 浏览器内 TipTap DOM → `prepareExportElement` → `buildHtmlDoc`（自包含 inline CSS）。
2. `POST /dev/api/publish` → 服务器写静态 HTML 到 `/var/www/dev/blog/`。
3. 重新生成索引 `/dev/index.html`；nginx 直接托管，**无 runtime JS**。

## dev / prod 隔离

| 项 | dev | prod |
| --- | --- | --- |
| 编辑器 | `/dev/edit/`（免 token，DEV 徽记） | `/edit/`（需 token） |
| API | `/dev/api/` → 127.0.0.1:3083 | `/api/` → 127.0.0.1:3082 |
| vault | `/root/blog-dev/vault` | `/root/blog/vault` |
| 静态 | `/var/www/dev/blog` → `/dev/` | `/var/www/blog` → `/` |
| 服务 | `tydora-blog-dev` | `tydora-blog` |

两实例共用同一 `blog-server.mjs`，靠环境变量 `BLOG_ROOT / BLOG_STATIC / BLOG_PORT / BLOG_NO_AUTH` 区分。

## 迁移回正式（promote）

dev 验证无误后，维护者执行：

```bash
bash /root/blog/promote.sh          # 仅编辑器：/dev/edit -> /edit
bash /root/blog/promote.sh --blog   # 连静态博客：/dev/ -> /
```

未执行 promote 前，正式环境冻结不变。

## 边界与约定

- 显示层（装饰/CSS）不碰内容层；节点 ↔ 字面量往返须逐字节一致。
- 行内 HTML 属性值不写「空白 + #hex」，避免被标签规则劈开。
- 批量动 vault 前先 dry-run 对比表＋整份备份＋用户确认。
