# agy-codex-qa

Hook-driven QA gate & local dashboard plugin for **Google Antigravity**: Gemini writes production code while local **OpenAI Codex CLI** independently writes tests, verifies bug fixes, and archives QA docs without touching source code.

## Phase 1 (Current): Antigravity Extension UI + Local B/S Hub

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

## Roadmap

- [x] Phase 1: Antigravity Sidecar Extension UI + Local B/S Hub (`~/.codex-qa-hub/`)
- [ ] Phase 2: Antigravity `Stop` Hook (`hooks.json`) + business source snapshot guard + Codex `exec`/`resume` verification loop (first-run baseline freeze, 2-round deadlock breaker, non-blocking suggestions handoff)
