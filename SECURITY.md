# Security

## What leaves your machine

Brighella runs locally. It sends nothing anywhere itself: it starts the official CLIs (`codex`, `claude`) with your prompt, and those CLIs talk to OpenAI and Anthropic as they normally do.

- When Claude calls Codex, the prompt Claude writes and every file Codex reads go to OpenAI.
- When Codex calls Claude, the prompt Codex writes and every file Claude reads go to Anthropic.
- When Gemini is called, the prompt and every file it reads go to Google.

So a file one of them would not have sent can reach the other provider. Keep that in mind with private code or data.

## What each agent can read

- **Codex** runs under a Codex permission profile named `brighella` (passed with `-c`, your config files are not changed), based on `:read-only`, or on `:workspace` for write calls. `deny_paths` become `deny` entries of that profile: paths under `~/` or `/` are denied as folders, patterns such as `**/.env` are denied under the project roots. This is enforced by Codex's sandbox, not by asking the model: a script that tries to open a denied file gets `Operation not permitted` (checked by `npm run test:live`). With `strict_read=true` the profile denies the whole disk (`:root`), then allows the system minimum (`:minimal`) and the project (read, or write for write calls): files outside `cwd` are refused by the sandbox (checked live). Without it, other files outside `cwd` stay readable. Codex older than 0.180 has no permission profiles: Brighella then falls back to `-s read-only` / `-s workspace-write`, under which Codex can read any file this user can read; `brighella doctor` tells you which case you are in. (Wrapping Codex in a second macOS sandbox is not an option: it breaks Codex's own sandbox.)
- **Claude** is started with `--permission-prompts none`, so anything that would need a prompt is refused. `deny_paths` (by default `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.netrc`, `.env` files, `*.pem`, `*.key`) is passed as permission deny rules. With `strict_read=true`, reads are limited to `cwd`.

- **Gemini (Antigravity CLI)** is started with per-session settings (`--settings`, never saved; your own settings stay in force underneath). In headless mode an action that would need a permission prompt ends the run with no answer, so every refusal is an explicit deny rule (deny rules beat allow rules and apply in every mode). Read-only calls deny `write_file(*)` and `command(*)`; reads anywhere are allowed except `deny_paths`. agy rules have no globs and no `~`: home paths are expanded, and patterns such as `**/.env` are matched against the files present in `cwd` when the call starts. Exact names (`.env`) and the usual variants of `.env.*` (`.env.local`, `.env.production`...) are also denied in every folder of `cwd` where they do not exist yet, so a file created during the call is covered (checked live). Wildcard patterns such as `*.pem` cannot be listed in advance; in write calls the terminal sandbox still blocks `.env` and `~/.ssh` for shell commands. `mcp(*)` is denied, so the called agent cannot call back.

## What each agent can change

- Read-only calls (the default): no file changes. Codex runs under its `:read-only`-based profile (`-s read-only` on older Codex). Claude only has Read, Grep and Glob.
- `write=true`: Codex runs under its `:workspace`-based profile (`-s workspace-write` on older Codex), writes limited to `cwd`, network off. Claude gets Edit and Write with `acceptEdits`, which accepts edits inside `cwd` only. Claude gets no shell.
- Gemini: read-only calls deny every write and command. `write=true` uses `accept-edits` (edits inside `cwd`), `allowNonWorkspaceAccess=false` (a write outside `cwd` needs a prompt, which ends the run before anything is written) and the terminal sandbox (`proceed-in-sandbox`: no network, workspace writes only); `unsandboxed(*)` is denied.
- Brighella never uses `--dangerously-bypass-approvals-and-sandbox`, `bypassPermissions` or `--dangerously-skip-permissions`.
- `setup` pre-approves Brighella's tools in Codex (`codex exec` has no human to approve them) and adds `mcp(brighella/*)` to Antigravity's allow rules. They run with the limits above.

## Windows

Brighella's own protections (deny rules, permission profiles, folder lock, checkpoints, loop guard, cancellation of the whole process tree with `taskkill /T`) work the same on Windows. The sandboxes belong to the CLIs: Codex's Windows sandbox and Antigravity's terminal sandbox (Windows 11 24H2 with the August 2026 update or later) only apply where those CLIs support them. `brighella doctor` shows whether Codex's permission profile is active; where a sandbox is missing, the deny rules still apply to the agents' file tools.

## Other protections

- Loop guard: an agent started by Brighella cannot call back through Brighella (`max_depth`, checked through an environment variable and the process tree).
- The log holds metadata only (time, duration, exit code, options, token usage), never prompts or answers. Full answers are stored in the state folder for `get_job` and deleted after `retention_days`.
- `setup` backs up `~/.claude/settings.json` and `~/.codex/config.toml` before editing them, and only touches its own entries.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability") rather than a public issue.
