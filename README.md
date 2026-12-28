# Brighella

**Claude Code, Codex CLI and Google Antigravity (Gemini) as each other's agents, over MCP.** Any of them can be the master and call the others: Claude Code gets `ask_codex` and `ask_gemini`, Codex gets `ask_claude` and `ask_gemini`, Antigravity gets `ask_claude` and `ask_codex`. The agent being called works for real (reads files, edits them when allowed, keeps its session), with the same safety rules in every direction. Two of the three CLIs are enough. Mistral (Vibe CLI) can be added as a called agent, with weaker protection: it has no OS sandbox and is off by default.

[Version française](README.fr.md) · **Installing with an AI agent? Point it to [docs/INSTALL.md](docs/INSTALL.md).**

```
Claude Code ─ask_codex / ask_gemini─▶ Brighella ─▶ codex exec | agy --print
Codex CLI   ─ask_claude / ask_gemini─▶ Brighella ─▶ claude -p  | agy --print
Antigravity ─ask_claude / ask_codex──▶ Brighella ─▶ claude -p  | codex exec
```

Use it to get a second opinion, hand a side task to the other agent, or let each model do what it is best at, with your existing Claude, ChatGPT and Google plans. No API key, no extra cost beyond your plans' quota.

**New in 0.4:**

- `ask_all`: the same question to several agents at once, answers side by side.
- `ask_swarm`: several tasks in parallel, each with its agent and folder; write tasks in the same repo get their own worktree.
- `patch=true`: the agent edits a throwaway copy and you get a patch to apply.
- `worktree=true`: the agent works on its own git branch.
- `review_by`: the resulting diff goes to another agent for review.
- `fallback`: on a quota error, the task moves to the next agent.
- Mistral (Vibe CLI) as an optional called agent, `ask_mistral`.
- `brighella watch`: a local page with every job and a stop button.
- `brighella usage` (alias `stats`): time, tokens and cost per agent, plus success rate, timeouts, quota errors, median and p90.
- Security questions at install.

## Requirements

- Node.js 20 or newer
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), signed in
- [Codex CLI](https://github.com/openai/codex) (`codex`), signed in
- [Google Antigravity CLI](https://antigravity.google) (`agy`, Gemini models), signed in with `agy login`
- optional: [Mistral Vibe CLI](https://github.com/mistralai/mistral-vibe) (`vibe`), with an API key (`vibe --setup`, or `MISTRAL_API_KEY`), as a called agent only
- at least two of the three: `setup` only connects the CLIs it finds, each with the tools of the other installed agents (without Antigravity, Claude Code gets only `ask_codex` and Codex only `ask_claude`). Install a missing CLI later and sign in: the others offer it at their next start. Run `setup` again only to make the new CLI a master too.
- macOS, Linux or Windows (PowerShell or cmd; WSL2 works too). On Windows, Claude Code needs Git for Windows.

Why Antigravity and not Gemini CLI: Google is replacing Gemini CLI with Antigravity (see geminicli.com), and Gemini CLI no longer signs in personal Google accounts on the free tier or Google One.

Brighella has no dependencies.

## Install

Asking an AI agent to install it for you? Give it [`docs/INSTALL.md`](docs/INSTALL.md): step-by-step checks, what to ask you, and troubleshooting.

```sh
npx github:BryanBoisleve/Brighella setup     # add --hook for the edit lock (see Safety nets)
npx github:BryanBoisleve/Brighella doctor    # check that everything is in place
```

Once the package is on npm, `npx brighella setup` does the same. Run through npx, `setup` copies Brighella to `~/.local/share/brighella/<version>` (the npx cache is temporary), so the clients start it directly, with no download at each start.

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
3. **Check:** `npx github:BryanBoisleve/Brighella doctor`. It says what is left to do, if anything.

The commands below are written `brighella ...`. Without a global install, use `npx github:BryanBoisleve/Brighella ...`, or `node Brighella/bin/brighella.mjs ...` from a git clone.

### Update

Run `npx github:BryanBoisleve/Brighella setup --yes` again (it keeps your settings), or `git pull` in a git clone. Then reopen the CLIs. With npx the hook's path changes with the version, so Codex asks you to trust it again.

### Options

Only the CLIs found are set up, each with the tools of the others. Options:

- `--only claude|codex|gemini`
- `--hook` / `--no-hook`
- `--dry-run`
- `--profile careful|balanced|open`: no questions
- `--yes`: keep the current settings
- `--wizard`: ask even when input is piped

Mistral is set up when the `vibe` CLI is found. It is never a master, only an agent the others can call, and it stays **off** until you turn it on (see below).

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
| `web_search` | Let the agent search the web (default false). Codex's shell commands never get network. |
| `session_id` | Continue an earlier session (each answer ends with `[session_id: ...]`). |
| `effort` | Reasoning effort, capped by your `max_effort` setting. |
| `model` | Claude and Gemini: e.g. `sonnet` or `haiku`; for Gemini, a name from `agy models`. |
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
- `review_job(job_id, reviewer?, focus?)`: another agent reviews, read-only, what an earlier write, patch or worktree job changed, and answers KEEP, FIX or DISCARD with the problems at file:line. By default the reviewer is not the author. `review_by` does the same automatically, right after the write.
- `list_jobs`: running and recent jobs of every conversation.
- `get_job(job_id, wait_s?, offset?, cancel?)`: waits for a background job (single, ask_all or swarm), reads the rest of a long answer, or cancels a job, even one started by another conversation.

Watch and measure:

```sh
brighella watch          # local page (127.0.0.1, random token): running jobs, last step, swarm tasks, answers, stats, stop button
brighella usage          # calls, success rate, timeouts, quota errors, median and p90 duration, tokens, per agent (--days N, --json)
```

Each answer ends with a footer: files changed (for write calls), tokens or cost, `job_id`, `session_id`.

## What the called agent may do

| | Codex | Claude | Gemini (Antigravity) | Mistral (Vibe), off by default |
|---|---|---|---|---|
| Read-only call | permission profile based on `:read-only` | tools Read, Grep, Glob | deny rules on every write and command | `write_file`, `edit` and every shell tool disabled |
| `write=true` | profile based on `:workspace`, writes limited to `cwd` | adds Edit, Write; edits accepted inside `cwd` only | `accept-edits`, writes limited to `cwd` | `write_file`, `edit`; `outside_workdir = "deny"` |
| Shell | sandboxed, no network | none | write calls only: terminal sandbox, no network | none (bash, git_bash, powershell never allowed) |
| `web_search=true` | built-in live web search | WebSearch, WebFetch | `read_url`, browser navigation | Vibe's web tools |
| `deny_paths` (keys, `.env`, `~/.ssh`...) | refused by the sandbox (Codex 0.180+) | refused by permission rules | refused by deny rules (files found in `cwd`, and absolute paths) | **not enforced by a sandbox**: Brighella refuses a `cwd` inside a denied folder; Vibe asks (so refuses) before `.env` files |
| Other reads outside `cwd` | yes; inside `cwd` only with `strict_read` | yes; inside `cwd` only with `strict_read` | read-only calls: yes; write calls: yes | refused by Vibe (`outside_workdir`) |
| MCP servers | your Codex config | none (`--strict-mcp-config`) | none (`mcp(*)` denied) | none (Brighella's own `VIBE_HOME`) |
| Enforced by | the OS sandbox | Claude Code's permission rules | Antigravity's rules and terminal sandbox | the Vibe CLI only; network is open |

Mistral detail: Vibe has no OS sandbox, so its limits hold only as long as the Vibe CLI enforces them. Turn it on only for code you are fine sending to Mistral: `brighella config set mistral.enabled true`. A headless run needs an API key: saved with `vibe --setup`, or `MISTRAL_API_KEY` in your environment or in `~/.vibe/.env`. It has not been tested against the real Mistral service yet. Brighella runs Vibe with its own `VIBE_HOME` (state folder): your `~/.vibe/config.toml` minus its MCP servers, telemetry off, and your `.env` copied in.

Gemini detail: in headless mode, an action that would need a permission prompt ends the run with no answer. Brighella therefore turns everything it refuses into explicit deny rules, which the model sees and works around; a write outside `cwd` still ends the run (nothing is written), and the answer says so.

Anything that would need a permission prompt is refused automatically: nobody is there to answer it. See [SECURITY.md](SECURITY.md) for what is sent to each provider, and for the limits.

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

A key without prefix applies to every agent; `codex.<key>`, `claude.<key>`, `gemini.<key>` and `mistral.<key>` apply when that agent is the one being called. Environment variables override the file: `BRIGHELLA_<KEY>` or `BRIGHELLA_<AGENT>_<KEY>` (for example `BRIGHELLA_CODEX_EFFORT=low`). Call arguments come last, and can never go past the `allow_*` and `max_*` caps.

| Setting | Default | |
|---|---|---|
| `allow_write` | `true` | Allow `write=true`. |
| `allow_web_search` | `true` | Allow `web_search=true`. |
| `allow_background` | `true` | Allow `background=true`. |
| `allow_patch`, `allow_worktree` | `true` | Allow `patch=true`, `worktree=true`. |
| `enabled` | `true` (Mistral: `false`) | Offer this agent's tool. |
| `strict_read` | `false` | Claude and Codex: reads limited to `cwd` (Codex keeps the system files it needs). |
| `deny_paths` | keys, `.env`, `~/.ssh`... | Paths never read or edited, for every agent. |
| `subagents` | `false` | Codex only: sub-agents by default. |
| `effort` / `max_effort` | `medium` / `medium` | Default effort, and the highest a call may ask for. |
| `model` | CLI default | Default model. |
| `max_calls_per_hour`, `max_calls_per_day` | none | Cap per agent, all conversations together. |
| `max_parallel` | `3` | Most agent calls an `ask_all` or `ask_swarm` runs at once. |
| `swarm_worktree` | `true` | Swarm write tasks in the same repo get their own worktree. |
| `review_by` | none | Agent that reviews every write call's diff. |
| `fallback` | `[]` | Agents to try on quota or rate-limit errors. |
| `max_turns` | `40` | Mistral only: most turns of a run. |
| `max_budget_usd` | none | Claude only, API billing: cap per call. |
| `timeout_s` / `max_timeout_s` | `600` / `600` | Default and highest time limit of a call, lock wait included. |
| `background_max_timeout_s` | `3600` | Highest time limit of a background job. |
| `lock_wait_s` | `300` | Wait for a busy folder. |
| `lock`, `checkpoint` | `true` | Folder lock, checkpoints. |
| `max_depth` | `1` | Allowed nesting of agent calls. |
| `output_max_chars` | `60000` | Longest answer returned at once. |
| `retention_days` | `30` | Kept job outputs, session records, checkpoint refs. |
| `log_level` | `info` | `off`, `error`, `info`, `debug`. Prompts and answers are never logged. |
| `codex_bin`, `claude_bin`, `gemini_bin`, `mistral_bin` | found in PATH (`agy`, `vibe`: also `~/.local/bin`) | Set by `setup`. |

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
npx github:BryanBoisleve/Brighella uninstall   # removes the registrations, hooks and copy, restores the files setup edited
```

Your settings file is kept; delete `~/.config/brighella` if you want.

## Develop

```sh
npm test            # protocol, locks, cancellation, checkpoints, jobs, settings, setup: fake CLIs, no quota used
npm run test:live   # real round trips in both directions (uses a little quota)
```

CI runs `npm test` on Linux and Windows (Node 20 and 22) on every push. GitHub's hosted macOS runners are often unavailable, so macOS has its own workflow (`macos.yml`), run by hand (`gh workflow run macos.yml`) and every Monday, and is also tested locally before each release (`npm test` and `npm run test:live`).

Want another agent CLI? See [`docs/ADAPTERS.md`](docs/ADAPTERS.md): the adapter interface, how to wire it in, and the safety checks it must pass.

Brighella reads the options each CLI offers (`--help`) and skips the ones it does not find, so a CLI update degrades gracefully instead of breaking calls. `brighella doctor` shows the versions it was tested with.

## License

MIT. Brighella is not affiliated with Anthropic, OpenAI, Google or Mistral AI. Claude and Claude Code are trademarks of Anthropic; Codex and ChatGPT are trademarks of OpenAI.
