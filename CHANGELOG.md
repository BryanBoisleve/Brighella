# Changelog

## 0.4.0

- `ask_all`: the same question to several agents at once, in parallel and read-only, one section per agent.
- `review_job`: another agent reviews, read-only, the diff of a write call against its checkpoint, with a KEEP / FIX / DISCARD verdict.
- `serve --self <agent>`: the server publishes every other agent installed when it starts; a CLI installed later shows up after a restart, without running setup again. `setup` registers this form.
- Lock hook for Codex (`apply_patch`) and Antigravity (`write_file`, `edit_file`) masters too, installed by `setup --hook` (Codex: trust it once with `/hooks`).
- `strict_read` for Codex, through its permission profile.
- Gemini: `.env` names denied in advance in every folder of `cwd`, so files created during a call are covered.
- `brighella usage`: calls, time, tokens and cost per agent, from the log.
- Progress notifications include the answer text as it comes.
- `docs/ADAPTERS.md`: how to add another agent CLI.
- CI: a separate macOS workflow (manual and weekly) that never blocks PRs.

## 0.3.0

- Native Windows support (PowerShell, cmd): CLIs found through `PATHEXT`, npm `.cmd` shims started with node directly (no shell, prompts never go through cmd.exe quoting), cancellation with `taskkill /T`, loop guard through PowerShell, settings in `%APPDATA%`, state in `%LOCALAPPDATA%`, case-insensitive folder locks, Windows-friendly hook command and PATH, Windows equivalents in the default `deny_paths`.
- CI on Linux and Windows (Node 20 and 22); test runner without shell globs; tests that simulate Windows on any system.

## 0.2.1

- `docs/INSTALL.md`: installation guide written for AI agents (checks, what to ask the user, sign-in, setup, verification, troubleshooting), linked from the README.
- `doctor` checks that Claude Code and Codex are signed in, like Antigravity.
- `setup` says to run it again after installing a missing CLI; PATH written with the platform's separator.
- Documented: what happens when a CLI is missing, and Windows (use WSL2).

## 0.2.0

- Third agent: Google Antigravity CLI (`agy`, Gemini models), tool `ask_gemini`. All three CLIs can call each other: Claude Code gets `ask_codex` + `ask_gemini`, Codex `ask_claude` + `ask_gemini`, Antigravity `ask_claude` + `ask_codex`. Two CLIs are enough.
- `serve --expose` takes a comma-separated list of tools.
- Gemini safety through per-session settings: explicit deny rules (headless permission prompts end the run), terminal sandbox for write calls, `deny_paths` expanded to absolute paths, no MCP for the called agent; a run stopped by a permission prompt returns a clear error.
- `setup`, `doctor`, `uninstall` and settings (`gemini.*`, `gemini_bin`) cover Antigravity; `agy` is also found in `~/.local/bin`.
- Effort `none` accepted (Gemini).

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
