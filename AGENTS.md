# Repository Agent Rules (`AGENTS.md`)

## Git Commit & Push Policy

1. **Commit After Every Modification**: Whenever files in this repository are created, modified, or deleted, stage and commit the changes before finishing the task.
2. **English Commit Messages**: Always write clear, concise commit messages in **English** (e.g., Conventional Commits style such as `feat: ...`, `fix: ...`, `docs: ...`, `chore: ...`).
3. **Push to Remote**: Immediately push the commit(s) to the configured remote branch (`git push`).
4. **Mandatory Completion Feedback**: At the end of every response after making changes, explicitly report to the user whether the changes have been committed and pushed to Git (including the commit hash, commit message, and branch, or the exact error if commit/push failed).
