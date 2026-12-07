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
- **`熔断` (round limit reached)**: stop modifying code. Briefly report to the user the unresolved bugs, the disagreement (if any), and the options, then wait for the user's decision.
- **`通过` with suggestions**: do not modify code. Relay the suggestions to the user briefly; the user decides which to adopt.
- **`未能执行`**: do not modify code. Tell the user in one sentence that QA did not run and why.

## Asking the user mid-task

If you stop half-way to ask the user to choose or confirm something, end the message with the marker `[QA:WAIT_USER]` so the hook does not send unfinished work to QA.
