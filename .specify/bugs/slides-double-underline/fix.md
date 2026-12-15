# Bug Fix: 导出 Slides 丢失双下划线样式

- **Slug**: slides-double-underline
- **Fixed**: 2026-12-15T10:29:00+08:00
- **Assessment**: ./assessment.md
- **Status**: applied

## Summary

保留并核验了 `shared/slides-export.ts` 中对 `buildUnderlineCss()` 完整下划线样式的精确白名单放行规则，补齐回归测试，并重建 `web/dist` 与 `server/dist/shared.mjs`，使客户端收集与服务端 PDF 校验同时保留双线、直线、虚线、圆点及波浪线样式。

## Changes

| File | Change | Notes |
|------|--------|-------|
| `shared/slides-export.ts` | modified | 工作区既有草案：`allowedAttr()` 新增 `border-bottom` 与 `text-decoration-*` 完整样式放行，双线仅接受 `max(3px, <长度>) double`；本次核对并保留。 |
| `probes/probe-slides-export.mjs` | modified | 工作区既有草案：封面加入 `{{Double|red|6|中文双下划线}}` 样本，并断言 PDF 首屏红色水平带恰为 2 条；本次运行通过。 |
| `tests/slides-export.test.mjs` | modified | 新增 2 个回归测试：下划线白名单正反例，以及渲染 → `collect()` → PDF 任务校验链路。 |
| `web/dist/**`、`server/dist/shared.mjs`、`server/dist/build-id.json` | regenerated | 通过 `npm run build` 重建，客户端与服务端构建产物同步拿到新规则。 |

## Diff Highlights (optional)

```ts
const underlineBorder = new RegExp(
  String.raw`^border-bottom:(?:max\(3px, *${lineWidth}\) double|${lineWidth} (?:solid|dashed|dotted)) ${lineColor};padding-bottom:\.12em$`, "i",
);
if (name === "style" && (underlineBorder.test(value) || wavyUnderline.test(value))) return true;
```

## Tests Added or Updated

- `tests/slides-export.test.mjs::Slides export accepts only complete underline styles emitted by buildUnderlineCss` — 覆盖五种样式、默认/显式宽度、hex/rgb/rgba/var 颜色，并拒绝缺失声明、非 `max()` 双线、过宽 `max()`、额外声明与非法颜色。
- `tests/slides-export.test.mjs::Slides export keeps double and wavy underline styles through collection and PDF validation` — 用实际 Markdown 模板渲染，经浏览器 `collect()` 后 `style` 仍在，并通过 `validatePrintJob()`。
- `probes/probe-slides-export.mjs` — `visualMatrix` 的 PDF 像素检查要求首屏恰好 2 条红色水平带。

## Local Verification

- Commands run:
  - `npm run typecheck` → 通过（0 错误）。
  - `npm run build` → 通过；最终 `server/dist/shared.mjs` 构建 id 为 `0e56b68-20261215022802`。
  - `node --test --test-name-pattern "underline" tests/slides-export.test.mjs` → 2 通过，0 失败（Windows 下设置 `TYDORA_SLIDES_BROWSER` 指向系统 Edge）。
  - `npm test` → 232 通过，0 失败，耗时约 98 秒。
  - `node probes/probe-slides-export.mjs` → 退出码 0；四次 `visual-*` 变体全部通过，PDF 双下划线带断言通过（`bands === 2`）。
- Manual checks: 无独立人工检查，浏览器行为由上述探针覆盖。

## Deviations from Assessment

无。评估中的 `[NEEDS CLARIFICATION]` 未阻断本次修复：白名单规则修复与导出格式、默认/显式宽度无关，按评估首选方案执行。

## Follow-ups

- 保留的重复：`shared/slides-export.ts` 下划线白名单正则与 `shared/markdown-templates.ts::buildUnderlineCss()` 的 CSS 格式约定需保持同步；因白名单必须独立校验不可信输入，未合并，回归测试已通过生成函数覆盖主流格式。
- 单元测试中的 style 空白规范化镜像了 `web/features/slides/export/resources.ts::collect()` 的管线行为，若采集端规范化规则变化需同步更新。
- 如需进一步确认默认宽度双线在 PDF 中的观感，可增加默认 3px 样本的视觉基线。
