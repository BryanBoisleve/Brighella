# Changelog

## 0.4.3

- Mistral tested with the real service, signed in with a Mistral account (no API key needed). Fixed on the way:
  - a session can be continued (Vibe refuses `--thinking` and `--model` on an existing session);
  - `medium` effort is left to the model's default, since some models refuse that level and the call failed;
  - the web tools stayed available without `web_search=true`: they are now off;
  - `deny_paths` are now refused by every file tool. Before, only `.env` files were;
  - the project folder is no longer trusted, so its `.vibe/config.toml` cannot loosen the limits. The user's own Vibe permissions and `VIBE_*` variables are not used either.
- `doctor` recognises a Mistral account sign-in.

## 0.4.2

- `setup` ends with a numbered list of what is left for the user: reopen the CLIs, trust the hook in Codex, run `doctor` (with the exact command). It tells an AI agent to pass the list on.
- `doctor` asks Codex whether the lock hook is trusted, and ends with "Left for you to do" when it is not. Before, it said "All good" while Codex ignored the hook.
- The install commands use the latest release (`#semver:x`), not the current state of `main`.
- New README, shorter, with a picture of the watch page; the details moved to `docs/REFERENCE.md` (and `docs/REFERENCE.fr.md`).
- Docs brought up to date with 0.4: steps after setup, updates, hooks for the three masters, Codex `strict_read`, CLIs added later, Mistral's limits and API key, adapter wiring.

## 0.4.1

- `setup`, `config` and `config security` show what you type: answers were read but not displayed in a terminal.

## 0.4.0

- `ask_all`: the same question to several agents in parallel, read-only. One section per agent; failures are shown per agent.
- `review_job`: another agent reviews, read-only, the diff of a write call against its checkpoint, with a KEEP / FIX / DISCARD verdict.
- `serve --self <agent>`: the server publishes every other agent installed when it starts; a CLI installed later shows up after a restart, without running setup again. `setup` registers this form.
- Lock hook for Codex (`apply_patch`) and Antigravity (`write_file`, `edit_file`) masters too, installed by `setup --hook` (Codex: trust it once with `/hooks`).
- `strict_read` for Codex, through its permission profile.
- Gemini: `.env` names denied in advance in every folder of `cwd`, so files created during a call are covered.
- Progress notifications include the answer text as it comes.
- `docs/ADAPTERS.md`: how to add another agent CLI.
- CI: a separate macOS workflow (manual and weekly) that never blocks PRs.
- `ask_swarm`: up to 50 tasks, each with its agent, folder and prompt, at most `max_parallel` at once. It goes to the background when there are more tasks than that. Write tasks in the same git repo get their own worktree (`swarm_worktree`).
- `patch=true`: the agent edits a throwaway copy and you get the diff and a patch file to `git apply`; your folder is never touched. In git the copy is a worktree; outside git, a copy without `node_modules` and without the files matching `deny_paths`.
- `worktree=true`: the agent edits its own worktree, on branch `brighella/<job>`, with no folder lock. You get the commit, the patch, and the commands to take it or remove it. Worktrees are pruned after `retention_days`; their branches are kept.
- `review_by`: like `review_job` but automatic: after a write, patch or worktree call that changed files, the diff goes to another agent for a read-only review, appended to the answer (also a setting).
- `fallback`: on a quota, rate-limit or credit error, with nothing changed, the task moves to the next agent of the list, and the answer says so (also a setting).
- Mistral (Mistral Vibe CLI) as a called agent: tool `ask_mistral`. It is off by default (`enabled`) because Vibe has no OS sandbox.
  - Brighella runs it with its own `VIBE_HOME`: no MCP servers, telemetry off, `outside_workdir = "deny"`, no shell (bash, git_bash, powershell), no subagents, and no write tools for read-only calls.
  - Sessions use `--session-id` / `--resume`; `max_turns` caps each run.
- `list_jobs` (MCP) and `brighella watch`: a local page (127.0.0.1, random token, Host check) with running and recent jobs of every conversation. It shows their last step, swarm tasks, answers and stats, and has a stop button that works across processes (`<job>.cancel`). `get_job cancel=true` also stops a job of another conversation.
- `brighella usage [--days N] [--json]` (alias `stats`): calls, success rate, failures, timeouts, quota errors, median, p90 and total time, tokens (cached and thinking too) and cost, per agent, from the log.
- Security questions at install: `setup` asks for a profile (`careful`, `balanced`, `open`), then each setting if wanted.
  - `--profile` answers without questions, `--yes` keeps the current settings, `--wizard` asks with piped input.
  - `brighella config security` asks again.
- New settings: `enabled`, `allow_patch`, `allow_worktree`, `max_calls_per_day`, `max_parallel`, `swarm_worktree`, `review_by`, `fallback`, `max_turns`, `mistral_bin`.
- Windows: two write calls starting at the same moment could fail on the folder lock instead of waiting (`EPERM` while the other process removes its mutex folder); they now wait.
- A `cwd` inside a denied path is refused for every agent.
- The server sends usage instructions to MCP clients; the log records each call's status, whether it was a quota error, its mode and the number of files changed.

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
