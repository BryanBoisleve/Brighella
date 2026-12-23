# Changelog

## 0.1.0

First public version.

- Both directions: `ask_codex` for Claude Code, `ask_claude` for Codex CLI, with the same parameters and safety rules.
- Read-only by default; `write`, `web_search`, `session_id`, `effort`, `model`, `subagents`, `timeout_s`, `background`.
- `get_job`: wait for background jobs, read long answers in pages, cancel.
- Per-folder write lock across conversations, optional Claude Code edit hook.
- Git checkpoint before write calls, list of changed files and undo command.
- Cancellation kills the agent's whole process group and frees the lock.
- Progress notifications, rate limit, loop guard.
- Sensitive paths (`deny_paths`) denied for both agents: Claude through permission rules, Codex through a permission profile enforced by its sandbox (Codex 0.180+, `-s` fallback before).
- Settings file with `brighella config`, applied without restart; `setup`, `doctor`, `uninstall`.
