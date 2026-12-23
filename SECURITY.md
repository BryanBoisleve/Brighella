# Security

## What leaves your machine

Brighella runs locally. It sends nothing anywhere itself: it starts the official CLIs (`codex`, `claude`) with your prompt, and those CLIs talk to OpenAI and Anthropic as they normally do.

- When Claude calls Codex, the prompt Claude writes and every file Codex reads go to OpenAI.
- When Codex calls Claude, the prompt Codex writes and every file Claude reads go to Anthropic.

So a file one of them would not have sent can reach the other provider. Keep that in mind with private code or data.

## What each agent can read

- **Codex reads anything this user can read.** Its sandbox (`read-only` or `workspace-write`) limits writing and network, not reading. Codex CLI has no option to limit reads, and wrapping it in a second macOS sandbox breaks its own sandbox (`sandbox_apply: Operation not permitted`). `deny_paths` and `strict_read` therefore cannot be enforced for Codex. If that matters, do not use `ask_codex` on a machine holding secrets you would not send to OpenAI, or run it in a container.
- **Claude** is started with `--permission-prompts none`, so anything that would need a prompt is refused. `deny_paths` (by default `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.netrc`, `.env` files, `*.pem`, `*.key`) is passed as permission deny rules. With `strict_read=true`, reads are limited to `cwd`.

## What each agent can change

- Read-only calls (the default): no file changes. Codex runs `-s read-only`. Claude only has Read, Grep and Glob.
- `write=true`: Codex runs `-s workspace-write` with network off. Claude gets Edit and Write with `acceptEdits`, which accepts edits inside `cwd` only. Claude gets no shell.
- Brighella never uses `--dangerously-bypass-approvals-and-sandbox` or `bypassPermissions`.
- `setup` pre-approves `ask_claude` and `get_job` in Codex: `codex exec` has no human to approve them. They run with the limits above.

## Other protections

- Loop guard: an agent started by Brighella cannot call back through Brighella (`max_depth`, checked through an environment variable and the process tree).
- The log holds metadata only (time, duration, exit code, options, token usage), never prompts or answers. Full answers are stored in the state folder for `get_job` and deleted after `retention_days`.
- `setup` backs up `~/.claude/settings.json` and `~/.codex/config.toml` before editing them, and only touches its own entries.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability") rather than a public issue.
