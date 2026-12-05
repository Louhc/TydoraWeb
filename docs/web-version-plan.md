# Tydora 网页版可行性与实施计划（v1.0）

> 状态：**计划／待评审**。本文只做可行性论证与路线设计，不含代码改动。
> 结论先行：**可行**。前端本已是 Vite+React web 应用；障碍全在「Tauri/Rust 后端耦合」。
> 无论选哪条路线，第一步都是建**平台桥接层**（platform bridge），把后端调用收敛到单一接口。

---

## 1. 现状耦合清单（实测，2026-12-05）

### 1.1 总量
- import `@tauri-apps/*` 的文件：**46 个**。
- `invoke(` 调用：**51 处**，涉及 **25 个** Rust command。
- 多窗口 API（`WebviewWindow` / `getCurrentWindow` / `Window.getByLabel`）：**34 处**。
- **无** `isTauri` / `__TAURI__` 运行时侦测 → 前端假设 Tauri 恒在；直接跑浏览器会在首个 invoke 处抛错。

### 1.2 plugin / api 模块用量
| 模块 | 引用次数 | 网页版对策 |
| --- | --- | --- |
| `@tauri-apps/plugin-fs` | 25 | FS Access API / OPFS / 远端 FS |
| `@tauri-apps/api/core`（invoke） | 22 | 桥接层 → HTTP/WS 或浏览器实现 |
| `@tauri-apps/api/event` | 13 | 桥接层 → EventEmitter / WS push |
| `@tauri-apps/plugin-dialog` | 11 | 自绘 modal / `<input type=file>` / FS Access picker |
| `@tauri-apps/api/window` | 6 | 路由／分页；桌面保留 |
| `@tauri-apps/api/path` | 2 | 桥接层（浏览器无真实路径，用虚拟 path） |
| `plugin-process` / `plugin-updater` / `plugin-clipboard-manager` | 各 1 | 砍／砍／`navigator.clipboard` |
| `api/webviewWindow` / `api/dpi` | 各 1 | 路由／CSS |

### 1.3 invoke command 分组（25 个）
- **多窗口/外壳**（网页版需重构或砍）：`open_mindmap_window`(5)、`open_graph_window`(4)、`open_vault_in_new_window`(2)、`open_file_in_new_window`(2)、`show_main_window`(2)、`open_settings_window`(1)、`notify_main_closing`(1)。
- **OS 集成**（浏览器无等价或需降级）：`open_file_location`(4)、`open_in_terminal`(3)、`open_directory`(3)、`open_url`(2)、`copy_file_to_clipboard`(2)。
- **文件操作**（可桥接）：`open_file`(3)、`duplicate_file`(1)、`move_vault`(1)。
- **终端**（纯浏览器无解）：`spawn_terminal`/`write_terminal`/`resize_terminal`/`kill_terminal`。
- **导出落盘**（渲染可携、落盘需换）：`create_export_file`/`append_export_file`。
- **发布预览**（需远端或砍）：`preview_site`(2)/`stop_preview`(2)。
- **更新**（砍）：`switch_to_github_update`/`install_portable_update`。

### 1.4 已 web-native（无需改或极少改）
- 编辑器：TipTap 3 / CodeMirror 6 / tiptap-markdown / KaTeX / Mermaid / lowlight。
- 可视化：graph / Canvas / mindmap（React Flow + Zustand）。
- 主题 / i18n / localStorage 状态 / search / link-index / tag-index（纯 TS services）。
- **导出渲染**：`renderToPng` / PDF 走 `html2canvas` + `@media print`（纯 DOM，不依赖 Tauri）✓；仅「存盘」一步走 fs/dialog 需换。

---

## 2. 平台桥接层（所有路线的共同第一步）

### 2.1 目标
把分散的 51 invoke + plugin 调用收敛到**单一接口域**，桌面与网页各给一份实现；业务代码只依赖接口，不依赖 `@tauri-apps`。

### 2.2 接口分域（建议 `src/platform/`）
```ts
// src/platform/types.ts —— 域接口（示意）
export interface FsBridge {
  readText(path: string): Promise<string>;
  writeText(path: string, data: string): Promise<void>;
  readDir(path: string): Promise<EntryMeta[]>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<EntryMeta>;
}
export interface VaultBridge { scan(vault: string): Promise<ScanResult>; watch(vault: string, cb: (ev: VaultEvent) => void): Unsubscribe; }
export interface DialogBridge { openFile(opts): Promise<string | null>; saveFile(opts): Promise<string | null>; confirm(msg): Promise<boolean>; }
export interface ClipboardBridge { writeText(t: string): Promise<void>; readText(): Promise<string>; }
export interface TerminalBridge { spawn(id, cwd, shell): Promise<void>; write(id, data): Promise<void>; resize(id, c, r): Promise<void>; kill(id): Promise<void>; onOutput(cb): Unsubscribe; }
export interface FontsBridge { list(): Promise<FontMeta[]>; }
export interface WindowBridge { openRoute(route: string, params?): Promise<void>; /* 桌面=新 WebviewWindow，网页=路由/分页 */ }
export interface ExportSaveBridge { save(bytes: Uint8Array, name: string): Promise<void>; }
export interface PublishBridge { preview(cfg): Promise<Url>; stop(): Promise<void>; }
export interface ShellBridge { openUrl(u): Promise<void>; openLocation(p): Promise<void>; /* 网页降级：下载/复制链接 */ }
```
- `src/platform/tauri/*.ts`：现有 `@tauri-apps` 调用原样搬入（行为不变）。
- `src/platform/web/*.ts`：浏览器实现（FS Access / OPFS / navigator.clipboard / 自绘 modal / 路由 / download anchor / WS）。
- `src/platform/index.ts`：运行时侦测（`"__TAURI_INTERNALS__" in window`）择一导出；**保留桌面行为逐字节不变**。

### 2.3 增量迁移步骤
1. 建接口 + tauri 实现（纯搬移，不改语义）；`npx tsc --noEmit` 绿 + 桌面回归。
2. 逐域把业务文件的 `@tauri-apps` import 换成 `platform`（每域一提交，可独立编译）。
3. 加 web 实现与侦测；先跑「只读/编辑」最小闭环（vault=OPFS 或导入 zip）。
4. 按路线补终端/发布/多窗口等域。

---

## 3. 三路线对比

| 维度 | A 纯浏览器 | B Web+自建后端 | C 混合本地 agent |
| --- | --- | --- | --- |
| vault | FS Access API（Chromium）/ OPFS / 导入导出 zip | 服务端磁盘（复用 tydora-core） | 本地 Rust daemon 磁盘 |
| watch | 轮询（FS Access 无 watch） | notify→WS push | notify→WS push |
| 终端 | **砍**或 wasm shell | portable-pty→WS | portable-pty→WS |
| fonts | Local Font Access（Chromium）/ web fonts | fontdb 服务端 | fontdb 本地 |
| 发布 publish | 砍或远端 | 服务端 markdown-publish | 本地 daemon |
| 多窗口 | 路由/分页 | 路由/分页 | 路由/分页 |
| 部署 | 静态托管，最简 | 需服务器+鉴权 | 静态 UI+用户自跑 agent |
| 浏览器支援 | Chromium 全功能；Safari/Firefox 降级 OPFS | 全浏览器 | 全浏览器（需 agent） |
| 安全课题 | 低（沙箱内） | **高**（鉴权/路径穿越/多租户） | 中（localhost CORS/ token） |
| 工作量 | 中 | 大 | 中-大 |
| 能力完整度 | 缺终端/发布/系统字体 | 最全 | 最全 |

**推荐**：先桥接（M0），再 **A** 做「轻网页版」快速上线验证；若需终端/协作/发布则演进 **B/C**（桥接层使演进只换 web 实现、不动业务）。

---

## 4. 里程碑

- **M0 桥接层**：接口+tauri 实现+逐域迁移；桌面零回归。产出 `src/platform/`。
- **M1 A-min**：OPFS/导入 zip vault + 编辑/搜索/图谱/导出（download anchor）+ 路由化多窗口；砍终端/更新/发布。静态可部署。
- **M2 A-full**：FS Access（Chromium）真目录 + 轮询 watch + Local Font Access + navigator.clipboard 全接。
- **M3 B/C（可选）**：axum 服务复用 tydora-core/pty/notify；invoke→HTTP/WS；鉴权与路径安全；终端/发布回归。

---

## 5. 风险与未决

- **FS Access API** 仅 Chromium 系且需用户授权、无 watch → Safari/Firefox 必须 OPFS/上传降级；watch 用轮询（成本/延迟权衡）。
- **终端**纯浏览器无 PTY → 明确砍或远端；勿承诺 wasm 全功能 shell。
- **多窗口语义**（34 处）→ 路由化需重新设计「独立编辑窗/图谱窗/ mindmap 窗」的共享状态（现经 localStorage+事件总线，网页同域可复用）。
- **autosave 冲突**：网页多分页同 vault 需锁/合并策略（桌面单实例假设失效）。
- **安全（B/C）**：路径穿越、鉴权、多租户隔离、WS 终端的命令注入面。
- **bundle**：mermaid 3.2MB / lowlight 1.15MB / codemirror 871KB → 网页需路由级懒加载瘦身。
- **导出落盘**：`create/append_export_file` 分块写为桌面堆损坏 workaround；网页改 download anchor / FS Access  writable，无需分块。

---

## 6. 验收 / 证据要求（沿用 AGENTS.md）

- 每迁移域：`npx tsc --noEmit` 绿；桌面行为回归（harness 断言真实效果）。
- 桥接层：序列化逐字节不变（显示/内容层硬约束）。
- 网页最小闭环：harness（headless Chromium）断言 OPFS vault 读/写/搜索/导出真实生效。
- 临时 harness 归 `%TEMP%`，仓库不留残留。
