# [任务名称]

> **Status:** Planning / In Progress / Partially Completed / Completed / Blocked
>
> **Created:** YYYY-MM-DD
>
> **Last Updated:** YYYY-MM-DD

---

## 1. Agent 工作规范

1. 本文档是本次开发任务唯一的正式记录，所有需求、计划、技术设计、执行报告和测试结果均整合在本文件中。
2. 本文档完全由 Agent 创建、填写和维护，用户只需提供自然语言需求。
3. 先分析需求、调查现有代码并制定实施计划，再开始开发。
4. 普通、可逆的开发任务默认自主执行，不必反复请求用户批准。
5. 遇到重大设计分歧、不可逆操作或关键需求缺失时，暂停相关操作并向用户确认。
6. 严格区分实施计划与实际执行结果，不得将计划描述为已完成。
7. 测试结果必须真实。未执行、失败和未验证的项目必须明确标记。
8. 每个 Phase 必须在本文件中拥有独立、完整的记录，内容长度不受限制。
9. 根据实际复杂度决定 Phase 数量，不得为了填充模板而人为拆分。
10. 开发过程中持续更新文档，不得覆盖或丢失已经完成的执行记录。

### 1.1 Markdown 标题规范

- H1（`#`）：仅用于文档标题。
- H2（`##`）：用于文档主要章节。
- H3（`###`）：用于各个 Phase。
- H4（`####`）：用于 Phase 内部章节。
- H5（`#####`）：用于具体实施步骤。
- 禁止跳过标题层级。
- 不得随意改变模板的标题结构。

---

## 2. 任务概览

<!-- AGENT-FILL:START | TASK-OVERVIEW -->

### 2.1 Background

描述任务背景、现有问题及修改原因。

### 2.2 Objectives

描述本次任务希望实现的最终目标。

### 2.3 Requirements

整理用户提出的具体需求，保留原始意图。

### 2.4 Scope

**In Scope**
- 本次任务包含的工作。

**Out of Scope**
- 本次任务明确不包含的工作。

### 2.5 Acceptance Criteria

列出整个任务需要满足的核心验收条件。

- [ ] 
- [ ] 

### 2.6 Overall Technical Approach

简要说明总体实现思路。简单任务可以省略。

<!-- AGENT-FILL:END | TASK-OVERVIEW -->

---

## 3. Phase 路线图

<!-- AGENT-FILL:START | PHASE-ROADMAP -->

| Phase | 名称 | 核心目标 | 依赖 | 状态 |
|---|---|---|---|---|
| P01 | | | 无 | Not Started |
| P02 | | | P01 | Not Started |

**状态说明：**

- Not Started：尚未开始。
- In Progress：正在执行。
- Completed：已完成并通过阶段验收。
- Partially Completed：部分完成。
- Blocked：受到阻塞。
- Skipped：不再需要实施。

Phase 可以根据实际情况增加、拆分、合并或调整。调整时同步更新路线图，并在对应 Phase 中记录原因。

<!-- AGENT-FILL:END | PHASE-ROADMAP -->

---

## 4. Phase 详细记录

> 以下结构为重复模板。每个 Phase 都必须拥有独立的完整记录。
>
> 不同 Phase 可以有不同的内容长度和技术深度，但必须保留计划、执行报告和测试结果之间的明确区分。

<!-- AGENT-FILL:START | PHASE-DETAILS -->

### 4.1 Phase P01：[阶段名称]

> **Status:** Planning / In Progress / Completed / Partially Completed / Blocked
>
> **Dependencies:** [前置 Phase，无则填写 None]

#### 4.1.1 Objectives and Scope

说明本阶段的背景、目标、具体任务及预期成果。

明确本阶段包含和不包含的工作。

#### 4.1.2 Investigation

分析现有项目代码及相关实现。

根据实际需要说明：

- 现有实现方式及存在的问题。
- 相关文件、模块和数据结构。
- 涉及的依赖关系及影响范围。

#### 4.1.3 Technical Design

详细描述本阶段准备采用的技术方案。

根据实际需要展开：

- 架构与模块设计。
- 数据结构与数据流。
- 接口与组件设计。
- 页面布局与交互设计。
- 关键实现逻辑及技术决策。

#### 4.1.4 Implementation Plan

按照实际开发顺序拆分实施步骤。

##### Step 1：[步骤名称]

**Objective**

说明该步骤的目标。

**Implementation**

详细说明准备如何实现，包括必要的代码逻辑、设计要求和技术细节。

**Expected Result**

说明预期完成的效果。

**Completion Criteria**

说明如何判断该步骤完成。

##### Step 2：[步骤名称]

按照相同结构继续展开。

> Step 数量不固定。复杂步骤可以进一步细分，允许使用代码、公式、流程图和表格。

#### 4.1.5 Execution Report

> 只记录实际执行的工作，不得直接复制实施计划。

##### Step 1：[步骤名称]

**Actual Changes**

详细说明实际完成的修改、实现逻辑及关键技术细节。

**Modified Files**

记录实际修改的文件及其变化。

**Result**

说明实际完成情况。

##### Step 2：[步骤名称]

按照相同结构记录实际执行结果。

**Additional Findings and Deviations**

记录开发过程中发现的问题、与原计划的偏差及解决方式。

**Unresolved Issues**

记录尚未解决的问题。没有则填写 None。

#### 4.1.6 Testing and Verification

记录实际执行的测试及其结果。

| Test | Result | Notes |
|---|---|---|
| | Passed / Failed / Not Run / Unverified | |

必要时补充测试命令、关键输出、截图及详细验证过程。

#### 4.1.7 Phase Conclusion

- **Final Status:** Completed / Partially Completed / Blocked / Failed
- **Completed:** 实际完成的工作。
- **Remaining:** 尚未完成的工作。
- **Handoff:** 对后续 Phase 有影响的交付成果、接口约定或注意事项。

---

### 4.2 Phase P02：[阶段名称]

按照 4.1 的完整结构继续记录。

---

### 4.3 Phase P03：[阶段名称]

按照 4.1 的完整结构继续记录。

---

> 后续 Phase 按照相同结构继续追加，编号依次递增。Phase 数量不设上限。

<!-- AGENT-FILL:END | PHASE-DETAILS -->

---

## 5. 全局测试与集成验证

<!-- AGENT-FILL:START | GLOBAL-VERIFICATION -->

### 5.1 Integration Testing

记录跨 Phase 的集成测试及验证结果。

### 5.2 Regression Testing

记录对原有功能的回归测试结果。

### 5.3 Overall Acceptance

对照任务概览中的验收标准，检查整个任务是否完成。

| Acceptance Criteria | Result | Notes |
|---|---|---|
| | Passed / Failed / Unverified | |

### 5.4 Verification Conclusion

总结整体测试覆盖情况、发现的问题及尚未验证的内容。

<!-- AGENT-FILL:END | GLOBAL-VERIFICATION -->

---

## 6. 最终交付报告

<!-- AGENT-FILL:START | FINAL-DELIVERY -->

### 6.1 Delivery Summary

总结本次任务实际交付的功能和修改。

### 6.2 Technical Changes

概述重要的架构、数据结构、接口或代码变化。

### 6.3 Known Issues

记录遗留问题和已知限制。

### 6.4 Deployment Notes

仅在涉及部署、配置调整或数据迁移时记录必要说明。

### 6.5 Final Status

**Overall Status:** Completed / Partially Completed / Blocked / Failed

**Completion Summary:**

说明最终完成情况。

**Remaining Work:**

列出尚未完成的工作。

**Final Conclusion:**

给出最终交付结论。

<!-- AGENT-FILL:END | FINAL-DELIVERY -->

---

> **最终维护要求：** 本文档必须准确反映任务的实际状态。新增 Phase 时直接追加到第四章；修改计划时保留必要的变更说明；完成阶段后同步更新路线图。所有计划、实施记录和测试报告均由 Agent 负责维护。