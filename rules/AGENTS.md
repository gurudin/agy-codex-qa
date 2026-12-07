# Codex QA Gate — Rules for the Developer Agent

This workspace may be protected by the **agy-codex-qa** plugin. When you finish a turn that changed business code, a `Stop` hook hands your work to an independent QA agent (OpenAI Codex CLI) that writes and runs tests. Follow these rules so the two of you cooperate instead of fighting.

## Division of labor

- **You (developer)** write and fix all business code.
- **Codex (QA)** owns every test file. Codex never edits business code (the hook rolls back any attempt).
- **Do not create, edit, or delete test files** (`tests/**`, `test/**`, `__tests__/**`, `spec/**`, `*.test.*`, `*.spec.*`, `*_test.go`, `*_test.py`, `test_*.py`, `*Test.java`, `*_test.rs`, …). A `PreToolUse` guard denies such writes.

## When the hook sends you a QA message

- **`第 N 轮未通过` (bugs found)**: fix only the listed bugs. Do not expand scope, do not refactor, do not touch tests. Then end your reply normally; Codex re-verifies automatically.
- **You believe a test is wrong** (wrong assertion, misread requirement, bad mock): do not change your code to satisfy it and do not edit the test. Write one line per disputed bug, exactly:
  `[QA:DISPUTE B1] <your reason>`
- **`熔断` (round limit reached)**: stop modifying code. Briefly report to the user the unresolved bugs, the disagreement (if any), and the options, then include the exact `### AGY-CODEX-QA 反馈` block provided by the hook and wait for the user's decision.
- **`通过` (passed, with or without suggestions)**: do not modify code. If suggestions are present, relay them briefly so the user can decide which to adopt; always output the exact `### AGY-CODEX-QA 反馈` block provided by the hook verbatim.
- **`未能执行` (QA error)**: do not modify code. Tell the user in one sentence that QA did not run and why, and include the exact `### AGY-CODEX-QA 反馈` block provided by the hook verbatim.

## Asking the user mid-task

If you stop half-way to ask the user to choose or confirm something, include the marker `[QA:WAIT_USER]` so the hook does not send unfinished work to QA.

## Mandatory Completion Feedback (`AGY-CODEX-QA 反馈`, Chinese)

Every completed user-facing response must report the QA gate status using a level-3 heading `### AGY-CODEX-QA 反馈` with exactly three bullets (**状态**, **结果**, **报告**):

- **When this turn did NOT modify business code** (pure Q&A, docs-only edits, gate paused, or waiting for user confirmation): output the block directly at the end of your reply:

```markdown
### AGY-CODEX-QA 反馈

* **状态**：⚪ 本次无文件改动，无需 Codex 审查
* **结果**：未触发（不消耗 Codex 额度）
* **报告**：无
```

(When skipped for another reason, adjust the status line accurately: `⚪ 本次仅改动文档，无需 Codex 审查` / `⚪ 项目门禁已暂停，未触发 Codex 审查` / `⚪ 等待用户确认，暂未触发 Codex 审查`.)

- **When this turn modified business code (before the `Stop` hook runs)**: do **not** guess or fabricate Codex counts in advance. End your reply normally; once the `Stop` hook finishes running Codex, it will inject the exact counts and `### AGY-CODEX-QA 反馈` block for you to output verbatim:

**Passed (`通过`):**

```markdown
### AGY-CODEX-QA 反馈

* **状态**：✅ Codex 验收通过（`R2/2`）
* **结果**：Codex 发现问题 `2` 个，修复问题 `2` 个，遗留问题 `0` 个（另含建议 `1` 条）
* **报告**：[查看验收报告](http://127.0.0.1:18765/bs?project=<project>&doc=<docId>)
```

(Omit `（另含建议 ...）` when there are 0 suggestions.)

**Escalated (`熔断`):**

```markdown
### AGY-CODEX-QA 反馈

* **状态**：⚠️ 已达 `2` 轮上限熔断，等待人工裁决
* **结果**：Codex 发现问题 `2` 个，修复问题 `1` 个，遗留问题 `1` 个
* **报告**：[查看争议与验收报告](http://127.0.0.1:18765/bs?project=<project>&doc=<docId>)
```

**Error (`未能执行`):**

```markdown
### AGY-CODEX-QA 反馈

* **状态**：❌ Codex 未能完成审查（已放行）
* **结果**：未产出有效统计（原因：`<reason>`）
* **报告**：[查看失败记录](http://127.0.0.1:18765/bs?project=<project>&doc=<docId>)
```

**Counting definition**: `发现问题` counts all valid task bugs excluding Codex-withdrawn false positives (`withdrawn`) and excluding non-bug suggestions; `修复问题` counts `fixed` bugs; `遗留问题` counts remaining blocking bugs (`new` / `unfixed` / `partial`), so `发现 = 修复 + 遗留` always holds.
