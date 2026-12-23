# Security

## What leaves your machine

Brighella runs locally. It sends nothing anywhere itself: it starts the official CLIs (`codex`, `claude`) with your prompt, and those CLIs talk to OpenAI and Anthropic as they normally do.

- When Claude calls Codex, the prompt Claude writes and every file Codex reads go to OpenAI.
- When Codex calls Claude, the prompt Codex writes and every file Claude reads go to Anthropic.

So a file one of them would not have sent can reach the other provider. Keep that in mind with private code or data.

## What each agent can read

- **Codex** runs under a Codex permission profile named `brighella` (passed with `-c`, your config files are not changed), based on `:read-only`, or on `:workspace` for write calls. `deny_paths` become `deny` entries of that profile: paths under `~/` or `/` are denied as folders, patterns such as `**/.env` are denied under the project roots. This is enforced by Codex's sandbox, not by asking the model: a script that tries to open a denied file gets `Operation not permitted` (checked by `npm run test:live`). Limits: other files outside `cwd` stay readable, and `strict_read` is not available for Codex. Codex older than 0.180 has no permission profiles: Brighella then falls back to `-s read-only` / `-s workspace-write`, under which Codex can read any file this user can read; `brighella doctor` tells you which case you are in. (Wrapping Codex in a second macOS sandbox is not an option: it breaks Codex's own sandbox.)
- **Claude** is started with `--permission-prompts none`, so anything that would need a prompt is refused. `deny_paths` (by default `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.netrc`, `.env` files, `*.pem`, `*.key`) is passed as permission deny rules. With `strict_read=true`, reads are limited to `cwd`.

## What each agent can change

- Read-only calls (the default): no file changes. Codex runs under its `:read-only`-based profile (`-s read-only` on older Codex). Claude only has Read, Grep and Glob.
- `write=true`: Codex runs under its `:workspace`-based profile (`-s workspace-write` on older Codex), writes limited to `cwd`, network off. Claude gets Edit and Write with `acceptEdits`, which accepts edits inside `cwd` only. Claude gets no shell.
- Brighella never uses `--dangerously-bypass-approvals-and-sandbox` or `bypassPermissions`.
- `setup` pre-approves `ask_claude` and `get_job` in Codex: `codex exec` has no human to approve them. They run with the limits above.

## Other protections

- Loop guard: an agent started by Brighella cannot call back through Brighella (`max_depth`, checked through an environment variable and the process tree).
- The log holds metadata only (time, duration, exit code, options, token usage), never prompts or answers. Full answers are stored in the state folder for `get_job` and deleted after `retention_days`.
- `setup` backs up `~/.claude/settings.json` and `~/.codex/config.toml` before editing them, and only touches its own entries.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability") rather than a public issue.
