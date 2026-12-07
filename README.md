# agy-codex-qa

Hook-driven QA gate & local dashboard plugin for **Google Antigravity**: Gemini writes production code while local **OpenAI Codex CLI** independently writes tests, verifies bug fixes, and archives QA docs without touching source code.

## Phase 1: Antigravity Extension UI + Local B/S Hub

- **Antigravity Right-Side Extension (`扩展 > Codex QA`)**:
  - **Idle state**: Flat native list of recent generated QA documents; click any document to read inline.
  - **Active task state**: Live Codex verification progress bar, 4-stage execution timeline, and streaming output log.
  - **Quick controls**: Project switcher, per-project QA gate toggle, test command config, and one-click jump to the local B/S dashboard.
- **Local B/S Dashboard (`http://127.0.0.1:18765/bs`)**:
  - Mirrors Antigravity's project list (`termlo`, `ai-live`, etc.) with per-project QA gate toggles.
  - Unified QA document library (Markdown viewer + search), run & bug-fix verification timeline, non-blocking Codex suggestions inbox (with one-click prompt copy), and global test-file whitelist rules.
- **Data directory**: `~/.codex-qa-hub/` (keeps business repositories clean; only real test files belong in project repos).

## Local Install (Symlink into Antigravity)

```bash
chmod +x scripts/install-local.sh
./scripts/install-local.sh
```

To preview the standalone server outside Antigravity:

```bash
node sidecars/codex_qa/main.mjs
# Aux Pane preview: http://127.0.0.1:18765/
# Full B/S Hub:     http://127.0.0.1:18765/bs
```

## Phase 2: Codex QA Gate (Antigravity Hooks)

Registered in [`hooks.json`](hooks.json):

| Hook | Script | Purpose |
| :--- | :--- | :--- |
| `Stop` | `hooks/stop-gate.mjs` | When the agent finishes a turn that changed business code, run Codex QA and block / report based on the verdict. |
| `PreInvocation` | `hooks/pre-invocation.mjs` | Record the repo baseline when a user turn starts, so only changes made during the turn are verified (commits included). |
| `PostInvocation` | `hooks/post-invocation.mjs` | Show an inline chat handoff notice (`点击查看进度`) right before `Stop` launches Codex. |
| `PreToolUse` | `hooks/guard-tests.mjs` | Deny the developer agent writing whitelisted test files (tests belong to Codex). |

Stop-hook flow:

1. **Pre-filter** (no Codex cost): abnormal termination, no git workspace, project gate off, no business-code change since the turn baseline (tests/docs ignored), or the agent is asking the user (`[QA:WAIT_USER]` marker or question heuristics) → allow.
2. **Snapshot** every dirty/untracked file into git's object store.
3. **Codex**: round 1 `codex exec` freezes the test plan, writes tests (whitelist only) and runs them; later rounds `codex exec resume <thread>` re-verify only the listed bugs plus regression. Output is forced into [`qa-result.schema.json`](hooks/schemas/qa-result.schema.json).
4. **Boundary guard**: any Codex change outside the test whitelist is restored to the developer's version; Codex commits are undone.
5. **Decision**: bugs in round 1 → `continue` with a bug list; bugs after `maxRounds` (default 2) → `continue` with an escalation (stop and ask the user) and the `AGY-CODEX-QA 反馈` card; 0 bugs → `continue` to output the `AGY-CODEX-QA 反馈` card (and relay non-blocking suggestions if any) without code changes. Codex errors fail open with a one-line notice and failure feedback card.
6. **Archive** report, run timeline and suggestions to `~/.codex-qa-hub/projects/<project>/` (visible in the Aux Pane and B/S hub). Live progress is written to `~/.codex-qa-hub/active_task.json`; hook logs go to `~/.codex-qa-hub/hook.log`.

Developer-agent cooperation rules ship in [`rules/AGENTS.md`](rules/AGENTS.md) (disputes use `[QA:DISPUTE B1] reason`).

Optional settings in `~/.codex-qa-hub/config.json`: `maxRounds`, `testFilePatterns`, `skipWhenAskingUser`, `codexBin`, `codexModel`, `codexSandbox` (default `workspace-write`), `codexTimeoutSec` (default 1500), and per-project `enabled` / `testCommand`.

### Tests

```bash
npm test              # hook state machine with a fake Codex (no quota used)
npm run smoke:codex   # one real Codex run in a throwaway repo
```

## Roadmap

- [x] Phase 1: Antigravity Sidecar Extension UI + Local B/S Hub (`~/.codex-qa-hub/`)
- [x] Phase 2: `Stop` / `PreInvocation` / `PreToolUse` hooks + source snapshot guard + Codex `exec`/`resume` verification loop (first-run baseline freeze, 2-round breaker, non-blocking suggestions handoff)
