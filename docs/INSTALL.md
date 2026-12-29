# Installing Brighella: guide for AI agents

This file is written for an AI coding agent (Claude Code, Codex, Antigravity, or another) that a user asked to install Brighella. Follow the steps in order. Run the checks yourself; stop and ask the user only where a step says so.

Brighella connects these CLIs so that they can call each other over MCP:

| CLI | Binary | Tools it gets (to call the others) | Tool the others call it with |
|---|---|---|---|
| Claude Code | `claude` | `ask_codex`, `ask_gemini` | `ask_claude` |
| Codex CLI | `codex` | `ask_claude`, `ask_gemini` | `ask_codex` |
| Google Antigravity CLI | `agy` | `ask_claude`, `ask_codex` | `ask_gemini` |
| Mistral Vibe CLI (optional) | `vibe` | none: it is only ever called | `ask_mistral` (off by default) |
| Grok Build CLI (optional, not on Windows) | `grok` | none: it is only ever called | `ask_grok` (off by default) |
| GitHub Copilot CLI (optional) | `copilot` | none: it is only ever called | `ask_copilot` (off by default) |

Each connected CLI also gets `ask_all`, `ask_swarm`, `ask_team`, `ask_auto`, `run_recipe`, `review_job`, `list_jobs` and `get_job`. At least two CLIs are needed, one of them Claude Code, Codex or Antigravity.

## 0. Platform

macOS, Linux and Windows are supported. On Windows, use PowerShell (or cmd), or WSL2: with WSL2, install the CLIs inside WSL2 and do every step there.

Windows notes:
- Claude Code needs Git for Windows (it runs its shell commands with Git Bash).
- In the commands below, `~` is `%USERPROFILE%` (PowerShell understands `~`), and the PowerShell equivalent of `command -v x` is `Get-Command x` or `where.exe x`.
- If PowerShell answers that `npx.ps1` (or `codex.ps1`, `claude.ps1`) "cannot be loaded because running scripts is disabled", type `npx.cmd` instead of `npx`, or use cmd. No need to change the execution policy.
- npm installs the CLIs as `.cmd` shims (`codex.cmd`, `claude.cmd`); Brighella finds and starts them itself.

## 1. Check what is already there

Run each line and note the result (macOS, Linux, WSL2):

```sh
node --version                      # needs v20 or newer
command -v claude && claude --version
command -v codex  && codex --version
command -v agy || ls ~/.local/bin/agy                    # the agy installer puts it in ~/.local/bin
agy --version || ~/.local/bin/agy --version
vibe --version || ~/.local/bin/vibe --version           # optional
```

On Windows (PowerShell):

```powershell
node --version
Get-Command claude, codex, agy, vibe, copilot -ErrorAction SilentlyContinue | Select-Object Name, Source
claude --version; codex --version; agy --version
```

Then check that each installed CLI is signed in (same commands on every system):

```sh
claude auth status        # JSON with "loggedIn": true
codex login status        # "Logged in using ..."
agy login --status        # exit code 0 and "Signed in as ..."
```

Do not install or sign in to anything yet.

## 2. Decide with the user (ask)

Tell the user which CLIs are installed and signed in. Then ask:

1. If fewer than two are ready: which CLI(s) to add. Brighella needs at least two.
2. If two are ready but the third is missing: whether to add the third one, or keep two. Two is fine; the missing agent's tools are simply not offered.
3. Whether to turn on the edit lock hook (`--hook`, recommended): the master CLI's own edits (Claude Code, Codex, Antigravity) are then blocked in a folder where an agent is writing for another conversation. With Codex, the user must then trust the hook inside Codex (step 6): tell them now.
4. Whether to add Mistral (Mistral Vibe CLI, `vibe`) as an optional called agent. Say plainly that it has **no OS sandbox**: its limits are enforced by the Vibe CLI only, and the code it reads goes to Mistral. The user signs in with their Mistral account through `vibe --setup`. Do not confuse `vibe` with the `mistral` CLI of Mistral Studio, which is not a coding agent. It stays off until the user turns it on. Same question for Grok (`grok`: OS sandbox, the code it reads goes to xAI) and GitHub Copilot (`copilot`: **no OS sandbox**, the code it reads goes to GitHub and the provider of the model it picks). Both stay off until the user turns them on.
5. **The security settings.** `setup` asks them in a terminal, but you run it without one, so ask the user yourself:
   - Which profile?
     - `careful`: agents only read, no web search, changes come as patches, effort up to medium, 30 calls per hour and 200 per day, Claude reads only inside the folder.
     - `balanced` (default): agents may edit the folder when asked, with a folder lock and an undo checkpoint.
     - `open`: like balanced, effort up to xhigh, 5 tasks at once.
   - Then, only if they want to adjust:
     - May agents edit the folder (`allow_write`)? Use patch mode (`allow_patch`) and worktrees (`allow_worktree`)? Search the web (`allow_web_search`)?
     - Any extra paths agents must never read (`deny_paths`, added to the default list of keys and `.env` files)?
     - Should Claude and Codex read only inside the working folder (`claude.strict_read`, `codex.strict_read`)?
     - Which agents to offer (`<agent>.enabled`; Mistral, Grok and Copilot are off by default)?
     - Highest effort (`max_effort`)? Calls per hour and per day (`max_calls_per_hour`, `max_calls_per_day`)? Tasks at once (`max_parallel`)?
     - Should another agent review every write (`review_by`)? Which agents to try on quota errors (`fallback`)?

Do not install a CLI without the user's yes.

## 3. Install a missing CLI (only if the user said yes)

| CLI | Install | Docs |
|---|---|---|
| Claude Code | `npm install -g @anthropic-ai/claude-code` | https://docs.claude.com/en/docs/claude-code |
| Codex CLI | `npm install -g @openai/codex` | https://github.com/openai/codex |
| Antigravity CLI | macOS/Linux: `curl -fsSL https://antigravity.google/cli/install.sh \| bash`; Windows: follow the Windows instructions on the docs page | https://antigravity.google/docs/cli/reference.md |
| Mistral Vibe CLI (optional) | macOS/Linux: `curl -LsSf https://mistral.ai/vibe/install.sh \| bash`; any platform: `uv tool install mistral-vibe` | https://github.com/mistralai/mistral-vibe |
| Grok Build CLI (optional) | macOS/Linux: `curl -fsSL https://x.ai/cli/install.sh \| bash`; also install [ripgrep](https://github.com/BurntSushi/ripgrep#installation), which it needs to search files | https://x.ai/cli |
| GitHub Copilot CLI (optional) | `npm install -g @github/copilot` | https://github.com/github/copilot-cli |

The Antigravity installer adds `~/.local/bin` to the shell profile; a shell that was already open may not see `agy` yet. Brighella also looks in `~/.local/bin` on its own.

Do not use Gemini CLI (`@google/gemini-cli`): Google is replacing it with Antigravity, and it no longer signs in personal Google accounts on the free tier or Google One.

## 4. Sign-in (the user does this)

Signing in opens a browser, so the user must do it. Give them the command and wait until they confirm:

| CLI | Command |
|---|---|
| Claude Code | `claude auth login` (or start `claude` and follow the prompt) |
| Codex CLI | `codex login` |
| Antigravity CLI | `agy login` |
| Mistral Vibe CLI (optional) | `vibe --setup`, in their own terminal (account sign-in). If they use an API key instead, never ask them to paste it in the chat. |
| Grok Build CLI (optional) | `grok login` |
| GitHub Copilot CLI (optional) | `copilot login` |

Then run the status commands from step 1 again.

## 5. Run setup

Show the user what will change first:

```sh
npx -y brighella@latest setup --dry-run
```

Then run it with the profile the user chose (add `--hook` if the user chose the edit lock, and `--auto-review` only if they want another agent to review every turn of Claude Code: it uses quota):

```sh
npx -y brighella@latest setup --hook --profile balanced
```

Then apply each adjustment the user asked for, for example:

```sh
npx -y brighella@latest config set allow_web_search false
npx -y brighella@latest config set deny_paths "~/.ssh/**,~/.aws/**,~/.gnupg/**,~/.config/gh/**,~/.config/gcloud/**,~/.azure/**,~/.kube/**,~/.docker/config.json,~/.netrc,~/AppData/Roaming/gh/**,~/AppData/Roaming/gnupg/**,~/AppData/Roaming/gcloud/**,~/AppData/Roaming/GitHub CLI/**,~/_netrc,**/.env,**/.env.*,**/*.pem,**/*.key,~/clients/**"
npx -y brighella@latest config set mistral.enabled true
npx -y brighella@latest config set review_by gemini
```

If the user prefers to answer the questions themselves, tell them to run `npx -y brighella@latest config security` in their own terminal.

What `setup` does, so you can explain it:

- It finds the installed CLIs and configures only those. Each one gets the tools of the other installed agents. A missing CLI is skipped with a message, not an error.
- It copies Brighella to `~/.local/share/brighella/<version>/` (Windows: `%LOCALAPPDATA%\brighella\versions\<version>`; the npx cache is temporary) and registers that copy:
  - Claude Code: MCP server `brighella` (user scope) and `MCP_TOOL_TIMEOUT` in `~/.claude/settings.json`, and the `/brighella:` commands in `~/.claude/commands/brighella/` (`--no-commands` leaves them out);
  - Codex: `[mcp_servers.brighella]` in `~/.codex/config.toml`, tools pre-approved;
  - Antigravity: `brighella` in `~/.gemini/config/mcp_config.json` (tool timeout 660 s) and the rule `mcp(brighella/*)` in `~/.gemini/antigravity-cli/settings.json`;
  - with `--hook`: the edit lock in `~/.claude/settings.json`, `~/.codex/hooks.json` and `~/.gemini/config/hooks.json`.
- It backs up every file it edits as `<file>.bak-brighella` and only touches its own entries.
- It creates the settings file `~/.config/brighella/config.json` (Windows: `%APPDATA%\brighella\config.json`).

If the user cloned the repository instead, run `node bin/brighella.mjs setup` from the clone: the CLIs then start Brighella from that folder, and `git pull` updates it.

## 6. Restart and verify

**You cannot do steps 1 and 2 yourself. Give them to the user, word for word, and wait until they confirm:**

1. Quit and reopen every Claude Code, Codex and Antigravity window. A window that was open before setup keeps the old version. This includes the one you are running in: tell the user to finish here first, or to come back with "check the Brighella installation".
2. Only with `--hook` and Codex: in the reopened Codex, type `/hooks`. `PreToolUse` must show 1 installed. Open it and trust "Brighella folder lock". If it shows 0, that Codex was not restarted.

Then run:

```sh
npx -y brighella@latest doctor
```

Expected: `ok` for each installed CLI (version, sign-in, MCP server registered), `ok` for each self-test, and `All good.` at the end. If it ends with `Left for you to do:` instead, pass that list on to the user and run `doctor` again afterwards. With Mistral, Grok or Copilot turned on, a `warn` line reminds what that means: this is expected. `warn` lines for a CLI the user chose not to install are normal. A `FAIL` line must be fixed (see below).

Optional real check, a few seconds of quota: in a CLI that has Brighella, ask "Use ask_codex (or ask_claude, ask_gemini) with cwd set to the current folder and the prompt: reply with exactly: ok". The answer should contain `ok` and end with a `[session_id: ...]` line.

## 7. After installation

- Update: run `npx -y brighella@latest setup --yes` again (settings are kept), or `git pull` in a git clone. Then do step 6 again: with npx the hook's path changes with the version, so Codex asks to trust it again.
- The commands below are written `brighella ...`: without a global install, use `npx -y brighella@latest ...`.
- A CLI installed later: sign in to it, and the other CLIs offer it at their next start (no setup needed for that). Run `setup` again to make the new CLI a master too, and after raising `max_timeout_s`.
- Watch jobs live: a local page to follow, stop and replay jobs, and apply their changes. It opens by itself once, at the first call; later, `/brighella:watch` in Claude Code or `brighella watch`. At each session or never: `brighella config set open_dashboard always` or `never`. Its **Chat** tab continues the conversations of each CLI; it asks before reading them (`chat`: `ask`, `on`, `off`). Usage numbers: `brighella usage`.
- Security questions again: `brighella config security`.
- Settings, any time, no restart: `brighella config` (interactive), `brighella config list`, `brighella config set <key> <value>`. With an npx install, call it as `node ~/.local/share/brighella/<version>/bin/brighella.mjs config` (Windows: `node "$env:LOCALAPPDATA\brighella\versions\<version>\bin\brighella.mjs" config`) or `npx -y brighella@latest config`.
- Remove everything: `npx -y brighella@latest uninstall` (restores the edited files; the settings file is kept).

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `doctor`: `FAIL Node 20 or newer is required` | Upgrade Node.js. |
| `doctor`: `FAIL at least two CLIs are needed` | Install and sign in to a second CLI (steps 3 and 4), then `setup`. |
| Windows: `codex`/`claude` not found although installed | The npm global folder (`npm prefix -g`) is not in PATH: add it, open a new terminal, run `setup` again. |
| `agy not found` although it is installed | It is in `~/.local/bin`, outside PATH: open a new shell, or `brighella config set gemini_bin ~/.local/bin/agy`, then `setup`. |
| `warn ... not signed in` | The user signs in (step 4). |
| A tool is missing in a CLI after setup | The CLI was not restarted, or the other agent was not installed when `setup` ran: restart it, or run `setup` again. |
| Codex: `/hooks` shows 0 installed under `PreToolUse` | That Codex window was opened before `setup`, or `setup` ran without `--hook`. Quit Codex, reopen it, look again. Still 0: an old Codex daemon may be running. `codex app-server daemon restart` restarts it (it may interrupt running Codex work, so ask first), then reopen Codex. |
| `doctor`: `lock hook installed but not active` | The user has not trusted the hook, or it changed with an update: `/hooks` in Codex (step 6). |
| `setup` reports an older bridge (`codex-bridge`, `claude-bridge`) | A previous, unrelated bridge is registered. Ask the user before removing it (`claude mcp remove -s user codex-bridge`, `codex mcp remove claude-bridge`). |
| Codex: `Could not load saved permission profile brighella` | That session was started by Brighella and opened from the Codex list. Open it with `brighella open <job_id or session_id>`. Since 1.0.0 these sessions stay out of the list. |
| A call returns `Folder busy` | Another conversation has an agent writing in that folder. Wait, or work in another folder. |
| A Gemini call returns `Gemini stopped before finishing` | Gemini tried something Brighella does not allow in that mode (a write in a read-only call, or outside `cwd`). Retry with `write=true`, or narrow the task. |
| A call returns `Refused: this is a nested call` | An agent called by Brighella tried to call another agent. Intended: only the master calls agents. |
