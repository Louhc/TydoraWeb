import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildPhasePrompt,
  changedPathsSinceSnapshot,
  collectPhasePlan,
  deploymentOutputPassed,
  parseRotatedToken,
  phaseThinkingEffort,
  quotaKindFromError,
  selectQuotaReset,
  turnAssistantResult,
  turnsAssistantResult,
} from "../scripts/run-doc-phases.mjs";

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), "tydora-phase-orchestrator-"));
  mkdirSync(path.join(root, "docs"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("collectPhasePlan keeps document order and skips completed phases", (t) => {
  const root = fixture(t);
  writeFileSync(path.join(root, "docs", "template.md"), "# Template\n");
  writeFileSync(
    path.join(root, "docs", "b.md"),
    `# B

### 4.1 Phase P01：已完成
> **Status:** Completed

### 4.2 Phase P02：待执行
> **Status:** Planning
`,
  );
  writeFileSync(
    path.join(root, "docs", "a.md"),
    `# A

### 4.1 Phase P01：第一
> **Status:** Not Started

### 4.2 Phase P02：第二
> **Status:** In Progress
`,
  );

  const plan = collectPhasePlan(root);
  assert.deepEqual(
    plan.map(({ document, id, skipped }) => ({ document, id, skipped })),
    [
      { document: "docs/a.md", id: "P01", skipped: false },
      { document: "docs/a.md", id: "P02", skipped: false },
      { document: "docs/b.md", id: "P01", skipped: true },
      { document: "docs/b.md", id: "P02", skipped: false },
    ],
  );
  assert.equal(plan.filter((phase) => !phase.skipped).length, 3);
});

test("buildPhasePrompt isolates one phase and requires an explicit result", (t) => {
  const root = fixture(t);
  writeFileSync(
    path.join(root, "docs", "plan.md"),
    `# Plan

### 4.1 Phase P01：唯一阶段
> **Status:** Planning

#### 4.1.1 Objectives and Scope
只修改当前阶段。
`,
  );
  const [phase] = collectPhasePlan(root);
  const prompt = buildPhasePrompt(phase, root);

  assert.match(prompt, /只执行 docs\/plan\.md 中的 Phase P01/);
  assert.match(prompt, /不要提前实施后续 Phase/);
  assert.match(prompt, /不要自行 commit、push 或部署/);
  assert.match(prompt, /每个文档任务的全部 Phase 完成后统一提交、推送和部署/);
  assert.match(prompt, /PHASE_RESULT: COMPLETED/);
  assert.match(prompt, /只修改当前阶段/);
});

test("quotaKindFromError only accepts quota windows that reset automatically", () => {
  assert.equal(quotaKindFromError("You've reached your 5-hour usage limit"), "limit5h");
  assert.equal(quotaKindFromError("You've reached your weekly (7-day) usage limit"), "limit7d");
  assert.equal(quotaKindFromError("You've reached your monthly usage limit for this billing cycle"), "monthTotal");
  assert.equal(quotaKindFromError("Your credit balance is insufficient"), null);
  assert.equal(quotaKindFromError("The engine is currently overloaded"), null);
  assert.equal(quotaKindFromError("Your current subscription does not have access to k3.1-pro"), null);
});

test("selectQuotaReset selects the matching future reset in object and array shapes", () => {
  const now = Date.parse("2026-12-11T00:00:00.000Z");
  const resetAt = "2026-12-11T05:00:00.000Z";
  assert.equal(selectQuotaReset({
    kind: "ok",
    quota: { usages: { limit5h: { usedRatio: 1, resetAt } } },
  }, "limit5h", now), resetAt);
  assert.equal(selectQuotaReset({
    kind: "ok",
    quota: { usages: [{ kind: "limit7d", usedRatio: 1, resetAt }] },
  }, "limit7d", now), resetAt);
  assert.equal(selectQuotaReset({
    kind: "ok",
    quota: { usages: { monthCode: { usedRatio: 1, resetAt } } },
  }, "monthTotal", now), resetAt);
  assert.equal(selectQuotaReset({
    kind: "ok",
    quota: { usages: { limit5h: { usedRatio: 1, resetAt: "2026-12-10T23:00:00.000Z" } } },
  }, "limit5h", now), null);
  assert.equal(selectQuotaReset({ kind: "error", message: "unavailable" }, "limit5h", now), null);
});

test("turnAssistantResult reads only assistant output from the completed turn", () => {
  const turn = {
    items: [
      { type: "user_message", text: "PHASE_RESULT: COMPLETED" },
      { type: "assistant_message", text: "正在执行" },
      { type: "assistant_message", text: "已完成\nPHASE_RESULT: COMPLETED" },
    ],
  };
  assert.equal(turnAssistantResult(turn), "COMPLETED");
  assert.equal(turnAssistantResult({ items: [{ type: "user_message", text: "PHASE_RESULT: COMPLETED" }] }), null);
  assert.equal(turnAssistantResult({ items: [{ type: "assistant_message", text: "PHASE_RESULT: BLOCKED" }] }), "BLOCKED");
});

test("changedPathsSinceSnapshot excludes pre-existing untouched user changes", () => {
  const before = { "AGENTS.md": "user", "docs/plan.md": "old", "deleted.md": null };
  const after = { "AGENTS.md": "user", "docs/plan.md": "new", "deleted.md": null, "new.ts": "created" };
  assert.deepEqual(changedPathsSinceSnapshot(before, after), ["docs/plan.md", "new.ts"]);
  assert.deepEqual(changedPathsSinceSnapshot({ "old.ts": "same" }, {}), ["old.ts"]);
});

test("deploymentOutputPassed requires completion and all four routes", () => {
  const valid = `/              -> 200\n/edit/         -> 200\n/demo/         -> 200\n/demo/edit/    -> 200\nDEPLOY DONE\n`;
  assert.equal(deploymentOutputPassed(valid), true);
  assert.equal(deploymentOutputPassed(valid.replace("/demo/         -> 200", "/demo/         -> 500")), false);
  assert.equal(deploymentOutputPassed(valid.replace("DEPLOY DONE", "DONE")), false);
});

test("parseRotatedToken parses the official CLI output without persisting it", () => {
  assert.equal(parseRotatedToken("The previous token is now invalid.\nNew server token: test-token-123\n"), "test-token-123");
  assert.equal(parseRotatedToken("\u001b[1mNew server token:\u001b[22m token-with-ansi\n"), "token-with-ansi");
  assert.equal(parseRotatedToken("rotation failed"), null);
});

test("turnsAssistantResult finds the final marker after background notification turns", () => {
  const turns = [
    { items: [{ type: "assistant_message", text: "首轮完成，等待探针清理" }] },
    { items: [{ type: "assistant_message", text: "清理完成\nPHASE_RESULT: COMPLETED" }] },
  ];
  assert.equal(turnsAssistantResult(turns), "COMPLETED");
  assert.equal(turnsAssistantResult([turns[0]]), null);
});

test("buildPhasePrompt scopes UX-014 recovery to the regression", () => {
  const prompt = buildPhasePrompt({
    document: "docs/tydora-ux-review.md",
    id: "P03",
    title: "论文笔记阅读体验优化",
    section: "### Phase P03",
    recoveryUx014: true,
  });
  assert.match(prompt, /UX-014/);
  assert.match(prompt, /只处理移动端重载后页码已恢复但目标 PDF 未正确滚动和渲染的问题/);
  assert.match(prompt, /不重做整个 Phase/);
});

test("collectPhasePlan accepts Completed with an execution-note suffix", (t) => {
  const root = fixture(t);
  writeFileSync(
    path.join(root, "docs", "plan.md"),
    `# Plan\n\n### 4.1 Phase P01：回归修复\n> **Status:** Completed（含 UX-014 回归修复）\n`,
  );
  const [phase] = collectPhasePlan(root);
  assert.equal(phase.skipped, true);
});

test("phaseThinkingEffort applies Max only to the requested design phases", () => {
  for (const [document, id, expected] of [
    ["docs/yaml-metadata-plan.md", "P03", "max"],
    ["docs/yaml-metadata-plan.md", "P04", "max"],
    ["docs/slides-ux-plan.md", "P02", "max"],
    ["docs/slides-ux-plan.md", "P03", "max"],
    ["docs/slides-ux-plan.md", "P04", "max"],
    ["docs/yaml-metadata-plan.md", "P02", "high"],
    ["docs/slides-ux-plan.md", "P01", "high"],
    ["docs/slides-ux-plan.md", "P05", "high"],
  ]) {
    assert.equal(phaseThinkingEffort({ document, id }), expected);
  }
});
