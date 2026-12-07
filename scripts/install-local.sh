#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/agy-codex-qa"

mkdir -p "${HOME}/.gemini/config/plugins"

if [ -L "${TARGET_DIR}" ] || [ -e "${TARGET_DIR}" ]; then
  rm -rf "${TARGET_DIR}"
fi

ln -s "${REPO_DIR}" "${TARGET_DIR}"
echo "Linked ${REPO_DIR} -> ${TARGET_DIR}"
echo "Open Antigravity > 个性化定制 (Customizations) or 扩展 > Codex QA to verify."
