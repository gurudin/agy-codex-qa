#!/usr/bin/env bash
# Real-Codex smoke test for the Stop hook in a throwaway repo.
set -euo pipefail
HOOKS="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d /tmp/codex-qa-smoke.XXXXXX)"
REPO="$WORK/calc"
export AGY_CODEX_QA_HOME="$WORK/hub"
mkdir -p "$REPO/src"
cd "$REPO"
git init -q -b main
git config user.email smoke@x && git config user.name smoke
cat > package.json <<'EOF'
{ "name": "calc", "type": "module", "scripts": { "test": "node --test" } }
EOF
echo 'export const add = (a, b) => 0;' > src/calc.js
git add -A && git commit -qm init
# "Gemini" implements the feature with a deliberate bug.
cat > src/calc.js <<'EOF'
export const add = (a, b) => a + b;
export const divide = (a, b) => a / b;
EOF
TRANSCRIPT="$WORK/transcript.jsonl"
echo '{"type":"PLANNER_RESPONSE","content":"已实现 add 和 divide。"}' > "$TRANSCRIPT"
PAYLOAD=$(cat <<EOF
{"conversationId":"smoke-1","workspacePaths":["$REPO"],"transcriptPath":"$TRANSCRIPT",
 "lastUserInput":"在 src/calc.js 实现 add(a,b) 返回两数之和，divide(a,b) 返回 a/b，除数为 0 时必须抛出 Error('division by zero')",
 "terminationReason":"NO_TOOL_CALL"}
EOF
)
echo "== work dir: $WORK"
echo "$PAYLOAD" | node "$HOOKS/stop-gate.mjs"
echo "== git status after hook"
git status --short
echo "== hook log"
cat "$AGY_CODEX_QA_HOME/hook.log"
