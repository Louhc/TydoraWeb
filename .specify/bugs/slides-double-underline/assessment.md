# Bug Assessment: 导出 Slides 丢失双下划线样式

- **Slug**: slides-double-underline
- **Created**: 2026-12-15T10:12:00+08:00
- **Source**: pasted text
- **Verdict**: valid
- **Severity**: medium

## Report (verbatim or summarized)

> 导出slides的双下划线无法正常显示

Reported without a URL, screenshot, or export format. In this codebase, 「双下划线」 maps to the Slides underline style `Double` (`{{Double|颜色|粗细|文字}}`, toolbar label 「双下划线」), not Markdown `__`.

Assessment snapshot: HEAD `0e56b68` plus uncommitted changes to `shared/slides-export.ts` and `probes/probe-slides-export.mjs`.

## Symptom

在 Slides 导出物（HTML 或 PDF）中，使用「双下划线」样式渲染的文字只剩下文字，双线下划线消失；编辑器内与静态 Slides 页面仍正常显示。期望导出物保留两条下划线，且颜色、粗细与源文档一致。

## Reproduction

1. 在 Slides 文档中加入 `{{Double|red|6|中文双下划线}}`，或选中文字后通过工具栏「下划线样式」选择「双下划线」。
2. 在编辑器中确认该文字显示双下划线。
3. 通过 Slides 导出入口导出 HTML 或 PDF。
4. 打开导出物：文字仍在，但双下划线消失；HTML 中该 `span` 只剩 `class="md-underline"`，不再带 `style`。
5. [NEEDS CLARIFICATION: 用户实际导出格式与下划线宽度；默认宽度与显式宽度是否表现不同。]

## Suspected Code Paths

- `shared/slides-export.ts:29` — `allowedAttr()` 校验导出时保留的属性。HEAD 版本没有下划线相关的 `style` 放行规则；工作区版本新增 `underlineBorder` / `wavyUnderline`（第 16–27 行）并在第 35 行放行。
- `web/features/slides/export/resources.ts:64` — `collect()` 遍历 DOM 属性，只把 `allowedAttr()` 通过的属性写入导出节点；`style` 被拒后直接丢弃（第 66–67 行）。
- `server/slides/print-pdf.mjs:50` — PDF 打印任务在服务端再次用 `allowedAttr()` 校验节点属性，同样会拒绝未识别的下划线样式（第 4 行从 `server/dist/shared.mjs` 导入）。
- `shared/markdown-templates.ts:614` — `buildUnderlineCss()` 为下划线生成正确 CSS；双线为 `border-bottom: max(3px, 宽度) double 颜色; padding-bottom: .12em`（第 630–632 行），说明渲染/生成端不是根因。
- `src/Editor/extensions/underline.ts:85` — 编辑器对应实现，与 `buildUnderlineCss()` 规则一致。
- `probes/probe-slides-export.mjs:695` — 工作区探针在封面加入 `{{Double|red|6|中文双下划线}}`；第 845–857 行检查 PDF 中是否恰好有两条红色水平带。

## Root Cause Hypothesis

高置信度。导出链路的属性白名单 `allowedAttr()` 未能正确放行下划线所需的内联 CSS：`border-bottom`（直线、双线、虚线、圆点）与 `text-decoration-*`（波浪）不在通用 `style` 分支的许可键中，因此 `collect()` 会丢弃 `style`，服务端打印校验也会拒绝同一属性。导出物只保留 `class="md-underline"`，而导出样式表没有按 `data-style` 补齐装饰的规则，最终双下划线不可见。

当前状态有三层差异，修复时必须同时考虑：

1. **HEAD `0e56b68`**：完全没有下划线专用放行规则，五种下划线样式都会被过滤。
2. **当前构建产物**：`server/dist/shared.mjs` 已有一个中间版本，`wavyUnderline` 能匹配波浪线，但 `underlineBorder` 正则缺少 `border-bottom:` 声明前缀，因此直线/双线/虚线/圆点仍被拒绝。实测 `allowedAttr('style', 'border-bottom:max(3px, 6px) double #e03131;padding-bottom:.12em', false)` 返回 `false`，而波浪线样式返回 `true`。这正对应「双下划线无法显示」。
3. **当前工作区源码**：`shared/slides-export.ts` 已补上 `border-bottom:` 前缀（未提交改动）；用当前源码验证五种下划线样式均返回 `true`。但 `web/dist/` 与 `server/dist/shared.mjs` 仍是旧构建产物，所以当前运行的导出仍会复现问题，直到重新构建并部署。

## Proposed Remediation

**Preferred**: 保留工作区对 `shared/slides-export.ts` 的精确放行规则，并补齐回归测试后执行完整构建，让客户端收集逻辑与服务端打印校验同时拿到新逻辑。不要放宽为任意 `border-bottom` / `text-decoration`，只接受 `buildUnderlineCss()` 生成的完整样式格式（双线仅接受 `max(3px, <长度>)` 形式）。若工作区改动被视为实验性草稿，则用同一规则重新实现。

**Alternatives**:
- 放行 `data-style` / `data-color` / `data-width`，并在导出 CSS 中按属性补充 `.md-underline` 装饰规则：需要同时修改白名单与样式表，可能与编辑器的 fallback 规则重复；不如精确放行行内样式直接。
- 把双线改为 `text-decoration-style: double`：会改变现有 `border-bottom` 方案，长注音场景下会重新出现断线问题，不建议。

**Files likely to change**:
- `shared/slides-export.ts`
- `probes/probe-slides-export.mjs`（工作区已改）
- `tests/slides-export.test.mjs` 或 `tests/slides-ssg.test.mjs`
- 重建产物（非源码）：`web/dist/**`、`server/dist/shared.mjs`（通过 `npm run build` 生成）

**Tests to add or update**:
- 用 `buildUnderlineCss()` 生成五种样式（覆盖默认/显式宽度、hex/rgb/var 颜色），断言 `allowedAttr("style", ...)` 全部为 `true`。
- 断言非法或过宽格式（任意 `border-bottom`、额外声明、非 `max()` 双线、注入样式）返回 `false`，保持白名单边界。
- 导出集成测试：`{{Double|red|6|...}}` 经渲染 → 收集 → 导出 HTML 后，下划线 `style` 仍在；PDF 打印任务校验通过。
- 运行现有 `probes/probe-slides-export.mjs`，其中 PDF 双线带计数应为 2。

## Risks & Considerations

- 客户端与服务端各有一份构建产物；只改源码但不执行 `npm run build` 不会修复当前运行实例（本次已出现该情况）。
- 白名单正则与 `buildUnderlineCss()` 的输出格式耦合；若生成器调整空格、单位或声明顺序，正则可能失效。测试应通过共享生成函数构造输入，避免硬编码漂移。
- 放宽样式过滤会扩大 HTML 注入面；必须保持完整值匹配，避免匹配任意 CSS 声明。
- 现有探针用显式 6px 验证两条带；默认宽度（`max(3px, 2px)`，实际 3px）在 PDF 中可能显得很细或接近粗线，需要实测确认是否满足用户对「正常显示」的期望。
- 导出在客户端过滤后还会经过服务端打印校验，两侧需一起更新，否则可能 HTML 导出成功而 PDF 返回 `INVALID_PRINT_JOB`。

## Open Questions

- [NEEDS CLARIFICATION: 用户看到的是双下划线完全消失，还是被渲染成一条粗线？这决定白名单修复是否足够。]
- [NEEDS CLARIFICATION: 用户使用的下划线宽度（默认还是显式）以及导出格式（HTML/PDF）。]
- [NEEDS CLARIFICATION: 是否要求显式测试默认 3px 双线的 PDF 观感，而不只用 6px 探针样本？]
