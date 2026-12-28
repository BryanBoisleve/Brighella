# Brighella reference

Everything the [README](../README.md) leaves out: installation details, tool parameters, what each agent may do, settings and files.

## Requirements

- Node.js 20 or newer
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), signed in
- [Codex CLI](https://github.com/openai/codex) (`codex`), signed in
- [Google Antigravity CLI](https://antigravity.google) (`agy`, Gemini models), signed in with `agy login`
- optional: [Mistral Vibe CLI](https://github.com/mistralai/mistral-vibe) (`vibe`), signed in with `vibe --setup`, as a called agent only
- optional: [Grok Build CLI](https://x.ai/cli) (`grok`), signed in with `grok login`, as a called agent only, on macOS and Linux
- optional: [GitHub Copilot CLI](https://github.com/github/copilot-cli) (`copilot`), signed in with `copilot login`, as a called agent only
- at least two of the three: `setup` only connects the CLIs it finds, each with the tools of the other installed agents (without Antigravity, Claude Code gets only `ask_codex` and Codex only `ask_claude`). Install a missing CLI later and sign in: the others offer it at their next start. Run `setup` again only to make the new CLI a master too.
- macOS, Linux or Windows (PowerShell or cmd; WSL2 works too). On Windows, Claude Code needs Git for Windows.

Why Antigravity and not Gemini CLI: Google is replacing Gemini CLI with Antigravity (see geminicli.com), and Gemini CLI no longer signs in personal Google accounts on the free tier or Google One.

Brighella has no dependencies.

## Install

Asking an AI agent to install it for you? Give it [`docs/INSTALL.md`](INSTALL.md): step-by-step checks, what to ask you, and troubleshooting.

```sh
npx github:BryanBoisleve/Brighella#semver:x setup     # add --hook for the edit lock (see Safety nets)
npx github:BryanBoisleve/Brighella#semver:x doctor    # check that everything is in place
```

`#semver:x` means the latest [release](https://github.com/BryanBoisleve/Brighella/releases), not the code in progress on `main`. For a fixed version, use its tag, e.g. `#v0.4.1`. Once the package is on npm, `npx brighella setup` does the same. Run through npx, `setup` copies Brighella to `~/.local/share/brighella/<version>` (the npx cache is temporary), so the clients start it directly, with no download at each start.

`setup` shows what it changes and backs up each file first (`*.bak-brighella`):

- Claude Code: an MCP server `brighella` (user scope) exposing `ask_codex` and `ask_gemini`, and `MCP_TOOL_TIMEOUT` in `~/.claude/settings.json` so long calls are not cut off;
- Codex: an MCP server `brighella` in `~/.codex/config.toml` exposing `ask_claude` and `ask_gemini`, with a matching tool timeout, and its tools pre-approved (`codex exec` cannot ask a human);
- Antigravity: an MCP server `brighella` in `~/.gemini/config/mcp_config.json` exposing `ask_claude` and `ask_codex` (tool timeout 660 s instead of 180), and the rule `mcp(brighella/*)` in `~/.gemini/antigravity-cli/settings.json`;
- a settings file, `~/.config/brighella/config.json`.

In a terminal, `setup` then asks the **security questions**. First a profile:

- `careful`: agents only read, no web, patch mode for changes, effort up to medium, 30 calls per hour and 200 per day, Claude reads only in the folder.
- `balanced`: the defaults.
- `open`: effort up to xhigh, 5 tasks at once.

Then, if you want, each setting: write, patch, worktree, web search, background, extra denied paths, `strict_read`, which agents to offer, highest effort, calls per hour and per day, parallel tasks, default reviewer and fallback. Ask them again any time with `brighella config security`.

### After setup

1. **Quit and reopen every CLI window** (Claude Code, Codex, Antigravity). One that was open before setup keeps the old version.
2. **With `--hook`, trust the hook in Codex:** type `/hooks`, open `PreToolUse` and trust "Brighella folder lock". Codex ignores it until you do. If it shows 0 installed, that Codex was not restarted.
3. **Check:** `npx github:BryanBoisleve/Brighella#semver:x doctor`. It says what is left to do, if anything.

The commands below are written `brighella ...`. Without a global install, use `npx github:BryanBoisleve/Brighella#semver:x ...`, or `node Brighella/bin/brighella.mjs ...` from a git clone.

### Update

Run `npx github:BryanBoisleve/Brighella#semver:x setup --yes` again (it keeps your settings), or `git pull` in a git clone. Then reopen the CLIs. With npx the hook's path changes with the version, so Codex asks you to trust it again.

### Options

Only the CLIs found are set up, each with the tools of the others. Options:

- `--only claude|codex|gemini`
- `--hook` / `--no-hook`
- `--commands` / `--no-commands`: the `/brighella:` commands of Claude Code (on by default)
- `--dry-run`
- `--profile careful|balanced|open`: no questions
- `--yes`: keep the current settings
- `--wizard`: ask even when input is piped

Mistral, Grok and Copilot are offered when their CLI (`vibe`, `grok`, `copilot`) is found. They are never masters, only agents the others can call, and each stays **off** until you turn it on (see below).

Prefer a git clone or a global install? `git clone https://github.com/BryanBoisleve/Brighella && node Brighella/bin/brighella.mjs setup`: the clients then start Brighella from that folder.

## Use

Just ask, in either tool:

> Ask Codex to review the error handling in src/server.ts and list concrete bugs.

> Use ask_claude to write the tests for parser.py, with write enabled.

Tool parameters (same in both directions):

| Parameter | Meaning |
|---|---|
| `prompt`, `cwd` | Required. Instructions, and the absolute path of the working folder. |
| `write` | Let the agent edit files inside `cwd` (default false: read-only). |
| `role` | A brief put before the prompt: see [Roles](#roles). |
| `web_search` | Let the agent search the web (default false). Codex's shell commands never get network. |
| `session_id` | Continue an earlier session (each answer ends with `[session_id: ...]`). Read-only again unless `write=true`; a Codex session started with `write=true` needs it again. A write session continues in its own folder. |
| `level` | How hard the task is: `quick`, `standard` or `deep`. Sets the model and effort: see [Levels](#levels). |
| `effort` | Reasoning effort, in place of the level's. Capped by your `max_effort` setting. |
| `model` | Model, in place of the level's: e.g. `sonnet` or `haiku` for Claude, a name from `agy models` for Gemini. |
| `subagents` | Codex only: let Codex start its own sub-agents. |
| `timeout_s` | Time limit, capped by your settings. |
| `background` | Return a `job_id` at once; get the result later with `get_job`. |
| `patch` | The agent edits a throwaway copy (a git worktree, or a copy of the folder outside git). Your folder is never touched. You get the diff and a patch file: `git -C <folder> apply <patch>`. |
| `worktree` | Git repos only. The agent edits its own worktree, on branch `brighella/<job>`, with no lock on your folder. You get the branch, the patch file and the commands to take the change or remove the worktree. Continue there with `cwd=<worktree>`, `write=true` and the `session_id`. |
| `review_by` | After a write, patch or worktree call that changed files, the diff goes to this agent for a read-only review, appended to the answer. |
| `fallback` | A list of agents. If this one fails on a quota or rate limit and changed nothing, the same task goes to the next one, and the answer says so. |

More tools, in every server:

- `ask_all(prompt, cwd, agents?)`: the same question to several agents in parallel, read-only. One section comes back per agent, with session ids. Failures are shown per agent, without failing the others.
- `ask_swarm(tasks, max_parallel?)`: several tasks, each `{ agent, prompt, cwd, write?, patch?, worktree?, review_by? }`, at most `max_parallel` at once. It runs in the background when there are more tasks than that.
- `ask_team(mode, prompt, cwd, agents?, rounds?, patch?, role?)`: several agents on one question, together. It never edits your folder.
  - `mode="race"`: all start at once (at most `max_parallel`), the first good answer wins, the others are stopped. With `patch=true`, the first diff wins. The stopped agents still used some quota.
  - `mode="debate"`: 2 to 4 agents answer, then each reads the others' answers and says what it keeps or changes. `rounds` is 2 (default) or 3. It costs agents x rounds calls.
- `review_job(job_id, reviewer?, focus?)`: another agent reviews, read-only, what an earlier write, patch or worktree job changed, and answers KEEP, FIX or DISCARD with the problems at file:line. By default the reviewer is not the author. `review_by` does the same automatically, right after the write.
- `list_jobs`: running and recent jobs of every conversation.
- `get_job(job_id, wait_s?, offset?, cancel?)`: waits for a background job (single, ask_all or swarm), reads the rest of a long answer, or cancels a job, even one started by another conversation.

### Levels

The agent that leads picks a `level` for each task. Without one, a call is `standard`.

| Level | For | Effort | Claude | Codex | Others |
|---|---|---|---|---|---|
| `quick` | Lookups, simple questions, mechanical edits | `low` | `haiku` | newest `luna` model of your account | default model |
| `standard` | Ordinary coding, tests, everyday reviews | your `effort` setting | default model | default model | default model |
| `deep` | Hard bugs, security, architecture | `high`, or `max_effort` if lower | `opus` | newest `astra` model of your account | default model |

- `max_effort` is `medium` by default, so `deep` uses a stronger model but no more than medium effort. To allow more: `brighella config set max_effort high`.
- To choose the models yourself: `brighella config set claude.model_deep sonnet`, or `model_quick`. When `model` is set and these are not, `model` is used at every level.
- A continued session keeps its first model.
- The footer, `brighella watch` and `brighella usage` show what was used. Claude, Codex, Grok and Copilot report their model; for Gemini and Mistral it is the one asked for, or the one in their settings. The effort is the one asked for, except for Codex, which reports it.

### Roles

`role` works on `ask_<agent>`, `ask_all`, `ask_team` and swarm tasks. Built in: `reviewer`, `security`, `tester`, `skeptic`, `architect`, `simplifier`, `debugger`, `teacher`. To add yours, or replace one, write the brief in `~/.config/brighella/roles/<name>.md` (Windows: `%APPDATA%\brighella\roles`). `brighella roles` lists them, `brighella roles <name>` shows one. A role never changes what an agent may read or write.

### Commands in Claude Code

`setup` adds them in `~/.claude/commands/brighella/`; `--no-commands` leaves them out, `uninstall` removes them.

| Command | What it does |
|---|---|
| `/brighella:ask <question>` | Asks every agent, then checks and compares the answers. |
| `/brighella:review [focus]` | Has the others review your uncommitted changes. |
| `/brighella:debate <question>` | Debate between the agents. |
| `/brighella:race <question>` | The first good answer wins. |
| `/brighella:patch [agent] <task>` | A change as a diff, applied only after your yes. |
| `/brighella:split <tasks>` | Splits the work between the agents. |
| `/brighella:jobs` | What is running, finished or failed. |

Watch and measure:

```sh
brighella watch          # local page (127.0.0.1, random token): running jobs, model and effort, last step, swarm tasks, answers, stats, stop button
brighella usage          # calls, success rate, timeouts, quota errors, median and p90 duration, tokens, models, per agent (--days N, --json)
brighella open <job_id>  # go on by hand with the session of a call, in the agent's own CLI
```

`brighella open` works for Codex, Claude and Gemini. For Codex, it gives back the rights Brighella uses, read-only unless you add `--write`. Codex saves only the name of these rights, so a session opened from its own list fails with "Could not load saved permission profile `brighella`". For Claude and Gemini, the session opens with your own settings.

Each answer ends with a footer: files changed (for write calls), model, effort and level, tokens or cost, `job_id`, `session_id`.

## What the called agent may do

| | Codex | Claude | Gemini (Antigravity) | Mistral (Vibe), off by default |
|---|---|---|---|---|
| Read-only call | permission profile based on `:read-only` | tools Read, Grep, Glob | deny rules on every write and command | `write_file`, `edit` and every shell tool disabled |
| `write=true` | profile based on `:workspace`, writes limited to `cwd` | adds Edit, Write; edits accepted inside `cwd` only | `accept-edits`, writes limited to `cwd` | `write_file`, `edit`; `outside_workdir = "deny"` |
| Shell | sandboxed, no network | none | write calls only: terminal sandbox, no network | none (bash, git_bash, powershell never allowed) |
| `web_search=true` | built-in live web search | WebSearch, WebFetch | `read_url`, browser navigation | `web_fetch`, `web_search` |
| `deny_paths` (keys, `.env`, `~/.ssh`...) | refused by the sandbox (Codex 0.180+) | refused by permission rules | refused by deny rules (files found in `cwd`, and absolute paths) | refused by the Vibe CLI (denylist of every file tool) |
| Other reads outside `cwd` | yes; inside `cwd` only with `strict_read` | yes; inside `cwd` only with `strict_read` | read-only calls: yes; write calls: yes | refused by Vibe (`outside_workdir`) |
| MCP servers | your Codex config | none (`--strict-mcp-config`) | none (`mcp(*)` denied) | none (Brighella's own `VIBE_HOME`) |
| Enforced by | the OS sandbox | Claude Code's permission rules | Antigravity's rules and terminal sandbox | the Vibe CLI only |

Mistral detail: Vibe has no OS sandbox, so its limits hold only as long as the Vibe CLI enforces them. Turn it on only for code you are fine sending to Mistral: `brighella config set mistral.enabled true`. Sign in once with `vibe --setup` (your Mistral account, or an API key). Brighella runs Vibe with its own strict settings and keeps only the model, provider and certificate settings of your `~/.vibe/config.toml`. `effort` `low` and `high` set Vibe's thinking level; `medium` leaves the model's default, since some models refuse that level. A resumed session keeps its model and level.

### Grok and Copilot

Both are off by default: `brighella config set grok.enabled true`, `brighella config set copilot.enabled true`.

| | Grok | Copilot |
|---|---|---|
| Read-only call | OS sandbox profile, reading tools only | tools `view`, `glob` |
| `write=true` | the profile opens writes in `cwd`; edit tools added | adds `create`, `edit`; edits accepted inside `cwd` only |
| Shell | none | none, and no process may be started |
| `web_search=true` | `web_search`, `web_fetch` | `web_fetch` |
| `deny_paths` | refused by the OS sandbox | refused by deny rules |
| Other reads outside `cwd` | refused | refused |
| MCP servers, plugins, project settings | none (Brighella's own `GROK_HOME`) | none (Brighella's own `COPILOT_HOME`) |
| Enforced by | the OS sandbox and Grok's rules | the Copilot CLI only |

- Grok searches files with [ripgrep](https://github.com/BurntSushi/ripgrep): without `rg` in PATH it can only read and list them. `doctor` tells you.
- When Grok wants something no rule covers, such as a link that leads outside `cwd`, its CLI ends the run. The answer says so.
- Grok keeps the rights a session was started with: a write session needs `write=true` again.
- Grok is refused on Windows, where its CLI has no sandbox.
- Copilot cannot search inside files here: its search starts another program.
- Free plans have low limits. A refused call counts as a quota error, so `fallback` applies.

Gemini detail: in headless mode, an action that would need a permission prompt ends the run with no answer. Brighella therefore turns everything it refuses into explicit deny rules, which the model sees and works around; a write outside `cwd` still ends the run (nothing is written), and the answer says so.

Anything that would need a permission prompt is refused automatically: nobody is there to answer it. See [SECURITY.md](../SECURITY.md) for what is sent to each provider, and for the limits.

## Safety nets

- **Folder lock.** A write call locks its folder (with its parents and subfolders) for every conversation on the machine. Another write call there waits (up to `lock_wait_s`, 5 min), then gets "Folder busy". Read-only calls are never blocked. Locks are freed when a call ends, fails, is cancelled, or when its process dies.
- **Edit hook (optional, `setup --hook`).** The master's own edits are blocked while an agent is writing in that folder for any conversation: Claude Code (Edit, Write), Codex (`apply_patch`) and Antigravity (`write_file`, `edit_file`). Codex ignores a new hook until you trust it: see [After setup](#after-setup). Shell commands that write files are not covered by the hook.
- **Patch and worktree modes.** The agent never touches your folder: it works in a copy and you decide what to apply. Ignored files (`node_modules`, `.env`...) are not in a worktree. Outside git, the copy leaves out the `deny_paths` file names.
- **Cross review.** `review_by` (or the `review_by` setting) has a second model family read every diff before you take it.
- **Checkpoint.** Before a write call in a git repo, Brighella records a snapshot commit under `refs/brighella/<job>` without touching your index or working tree. The answer lists the files added, modified and deleted, and gives the `git restore` command to undo. Outside git, the changed files are listed (no undo).
- **Cancellation.** Stopping the call in your client kills the agent and its child processes, and frees the lock.
- **No loops.** An agent called by Brighella cannot call back through Brighella (`max_depth`).
- **Long work.** Progress is reported while the agent works (clients that show MCP progress), `background=true` avoids client timeouts, and full answers are kept on disk and read in pages.

## Settings

Change them any time; they apply from the next call, no restart:

```sh
brighella config                              # interactive menu
brighella config list                         # every value and where it comes from
brighella config set codex.allow_write false  # Claude may no longer let Codex write
brighella config set claude.model sonnet      # Codex calls Claude with Sonnet
brighella config set max_calls_per_hour 30    # both directions
brighella config reset codex.allow_write
```

A key without prefix applies to every agent; `codex.<key>`, `claude.<key>`, `gemini.<key>`, `mistral.<key>`, `grok.<key>` and `copilot.<key>` apply when that agent is the one being called. Environment variables override the file: `BRIGHELLA_<KEY>` or `BRIGHELLA_<AGENT>_<KEY>` (for example `BRIGHELLA_CODEX_EFFORT=low`). Call arguments come last, and can never go past the `allow_*` and `max_*` caps.

| Setting | Default | |
|---|---|---|
| `allow_write` | `true` | Allow `write=true`. |
| `allow_web_search` | `true` | Allow `web_search=true`. |
| `allow_background` | `true` | Allow `background=true`. |
| `allow_patch`, `allow_worktree` | `true` | Allow `patch=true`, `worktree=true`. |
| `enabled` | `true` (Mistral, Grok, Copilot: `false`) | Offer this agent's tool. |
| `strict_read` | `false` | Claude and Codex: reads limited to `cwd` (Codex keeps the system files it needs). |
| `deny_paths` | keys, `.env`, `~/.ssh`... | Paths never read or edited, for every agent. |
| `subagents` | `false` | Codex only: sub-agents by default. |
| `effort` / `max_effort` | `medium` / `medium` | Default effort, and the highest a call may ask for. |
| `model` | CLI default | Default model. |
| `model_quick`, `model_deep` | see [Levels](#levels) | Models of `quick` and `deep` calls. |
| `archive_sessions` | `true` | Codex only: archive the sessions Brighella starts, so that they stay out of your Codex list. |
| `max_calls_per_hour`, `max_calls_per_day` | none | Cap per agent, all conversations together. |
| `max_parallel` | `3` | Most agent calls an `ask_all`, `ask_swarm` or `ask_team` runs at once. |
| `swarm_worktree` | `true` | Swarm write tasks in the same repo get their own worktree. |
| `review_by` | none | Agent that reviews every write call's diff. |
| `fallback` | `[]` | Agents to try on quota or rate-limit errors. |
| `max_turns` | `40` | Mistral and Grok: most turns of a run. |
| `max_budget_usd` | none | Claude only, API billing: cap per call. |
| `timeout_s` / `max_timeout_s` | `600` / `600` | Default and highest time limit of a call, lock wait included. |
| `background_max_timeout_s` | `3600` | Highest time limit of a background job. |
| `lock_wait_s` | `300` | Wait for a busy folder. |
| `lock`, `checkpoint` | `true` | Folder lock, checkpoints. |
| `max_depth` | `1` | Allowed nesting of agent calls. |
| `output_max_chars` | `60000` | Longest answer returned at once. |
| `retention_days` | `30` | Kept job outputs, session records, checkpoint refs. |
| `log_level` | `info` | `off`, `error`, `info`, `debug`. Prompts and answers are never logged. |
| `codex_bin`, `claude_bin`, `gemini_bin`, `mistral_bin`, `grok_bin`, `copilot_bin` | found in PATH (`agy`, `vibe`, `grok`: also `~/.local/bin`) | Set by `setup`. |

If you raise `max_timeout_s`, run `brighella setup` again so the clients' timeouts follow.

## Usage report

```sh
brighella usage              # calls, success rate, failures, timeouts, quota errors, median, p90 and total time, tokens and cost per agent, last 30 days
brighella usage --days 7 --json   # alias: brighella stats
```

It reads Brighella's own log (metadata only). Cost appears where the CLI reports it (Claude); subscription plans bill by quota.

## Files

| | |
|---|---|
| `~/.config/brighella/config.json` | settings (`$XDG_CONFIG_HOME`, or `BRIGHELLA_CONFIG_DIR`); Windows: `%APPDATA%\brighella\config.json` |
| `~/.local/state/brighella/` | log (rotated at 5 MB), locks, job outputs and patches, `worktrees/`, `vibe-home/` (`$XDG_STATE_HOME`, or `BRIGHELLA_STATE_DIR`); Windows: `%LOCALAPPDATA%\brighella\state` |
| `~/.local/share/brighella/<version>/` | the copy started by the clients, when set up through npx (`$XDG_DATA_HOME`, or `BRIGHELLA_DATA_DIR`); Windows: `%LOCALAPPDATA%\brighella\versions\<version>` |

The CLIs' own files are under your home folder on every system (`%USERPROFILE%` on Windows): `.claude\settings.json`, `.codex\config.toml`, `.gemini\...`.

## Uninstall

```sh
npx github:BryanBoisleve/Brighella#semver:x uninstall   # removes the registrations, hooks and copy, restores the files setup edited
```

Your settings file is kept; delete `~/.config/brighella` if you want.
