# Brighella

**Claude Code, Codex CLI and Google Antigravity (Gemini) as each other's agents, over MCP.** Any of them can be the master and call the others: Claude Code gets `ask_codex` and `ask_gemini`, Codex gets `ask_claude` and `ask_gemini`, Antigravity gets `ask_claude` and `ask_codex`. The agent being called works for real (reads files, edits them when allowed, keeps its session), inside a sandbox, with the same safety rules in every direction. Two of the three CLIs are enough.

[Version française](README.fr.md) · **Installing with an AI agent? Point it to [docs/INSTALL.md](docs/INSTALL.md).**

```
Claude Code ─ask_codex / ask_gemini─▶ Brighella ─▶ codex exec | agy --print
Codex CLI   ─ask_claude / ask_gemini─▶ Brighella ─▶ claude -p  | agy --print
Antigravity ─ask_claude / ask_codex──▶ Brighella ─▶ claude -p  | codex exec
```

Use it to get a second opinion, hand a side task to the other agent, or let each model do what it is best at, with your existing Claude, ChatGPT and Google plans. No API key, no extra cost beyond your plans' quota.

## Requirements

- Node.js 20 or newer
- [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`), signed in
- [Codex CLI](https://github.com/openai/codex) (`codex`), signed in
- [Google Antigravity CLI](https://antigravity.google) (`agy`, Gemini models), signed in with `agy login`
- at least two of the three: `setup` only connects the CLIs it finds, each with the tools of the other installed agents (without Antigravity, Claude Code gets only `ask_codex` and Codex only `ask_claude`). Install a missing CLI later and sign in: the other CLIs offer it at their next start (the server publishes the agents installed when it starts). Run `setup` again only to make the new CLI a master too.
- macOS, Linux or Windows (PowerShell or cmd; WSL2 works too). On Windows, Claude Code needs Git for Windows.

Why Antigravity and not Gemini CLI: Google is replacing Gemini CLI with Antigravity (see geminicli.com), and Gemini CLI no longer signs in personal Google accounts on the free tier or Google One.

Brighella has no dependencies.

## Install

Asking an AI agent to install it for you? Give it [`docs/INSTALL.md`](docs/INSTALL.md): step-by-step checks, what to ask you, and troubleshooting.

```sh
npx github:BryanBoisleve/Brighella setup     # add --hook for the edit lock in Claude Code (see below)
npx github:BryanBoisleve/Brighella doctor    # check that everything is in place
```

Once the package is on npm, `npx brighella setup` does the same. Run through npx, `setup` copies Brighella to `~/.local/share/brighella/<version>` (the npx cache is temporary), so the clients start it directly, with no download at each start.

`setup` shows what it changes and backs up each file first (`*.bak-brighella`):

- Claude Code: an MCP server `brighella` (user scope) exposing `ask_codex` and `ask_gemini`, and `MCP_TOOL_TIMEOUT` in `~/.claude/settings.json` so long calls are not cut off;
- Codex: an MCP server `brighella` in `~/.codex/config.toml` exposing `ask_claude` and `ask_gemini`, with a matching tool timeout, and its tools pre-approved (`codex exec` cannot ask a human);
- Antigravity: an MCP server `brighella` in `~/.gemini/config/mcp_config.json` exposing `ask_claude` and `ask_codex` (tool timeout 660 s instead of 180), and the rule `mcp(brighella/*)` in `~/.gemini/antigravity-cli/settings.json`;
- a settings file, `~/.config/brighella/config.json`.

Restart the CLIs afterwards. Only the CLIs found are set up, each with the tools of the others. Options: `--only claude|codex|gemini`, `--hook` / `--no-hook`, `--dry-run`.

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

`get_job(job_id, wait_s?, offset?, cancel?)` waits for a background job, reads the rest of a long answer, or cancels a job.

Two more tools, built on the agents above:

- `ask_all(prompt, cwd, agents?)`: the same question to several agents at once, in parallel and read-only, one section per agent (each with its `session_id`). Useful to compare answers or look for a consensus. Offered when at least two agents are available.
- `review_job(job_id, reviewer?, focus?)`: another agent reviews, read-only, the diff of a write call against the checkpoint taken before it, and answers KEEP, FIX or DISCARD with the problems at file:line. Example: let Codex write the code, then `review_job` with Claude before you keep it.

Each answer ends with a footer: files changed (for write calls), tokens or cost, `job_id`, `session_id`.

## What the called agent may do

| | Codex | Claude | Gemini (Antigravity) |
|---|---|---|
| Read-only call | permission profile based on `:read-only` | tools Read, Grep, Glob | deny rules on every write and command |
| `write=true` | profile based on `:workspace`, writes limited to `cwd` | adds Edit, Write; edits accepted inside `cwd` only | `accept-edits`, writes limited to `cwd` |
| Shell | sandboxed, no network | none | write calls only: terminal sandbox, no network |
| `web_search=true` | built-in live web search | WebSearch, WebFetch | `read_url`, browser navigation |
| `deny_paths` (keys, `.env`, `~/.ssh`...) | refused by the sandbox (Codex 0.180+) | refused by permission rules | refused by deny rules (files found in `cwd`, and absolute paths) |
| Other reads outside `cwd` | yes; inside `cwd` only with `strict_read` | yes; inside `cwd` only with `strict_read` | read-only calls: yes; write calls: yes |
| MCP servers | your Codex config | none (`--strict-mcp-config`) | none (`mcp(*)` denied) |

Gemini detail: in headless mode, an action that would need a permission prompt ends the run with no answer. Brighella therefore turns everything it refuses into explicit deny rules, which the model sees and works around; a write outside `cwd` still ends the run (nothing is written), and the answer says so.

Anything that would need a permission prompt is refused automatically: nobody is there to answer it. See [SECURITY.md](SECURITY.md) for what is sent to OpenAI and Anthropic, and for the limits.

## Safety nets

- **Folder lock.** A write call locks its folder (with its parents and subfolders) for every conversation on the machine. Another write call there waits (up to `lock_wait_s`, 5 min), then gets "Folder busy". Read-only calls are never blocked. Locks are freed when a call ends, fails, is cancelled, or when its process dies.
- **Edit hook (optional, `setup --hook`).** The master's own edits are blocked while an agent is writing in that folder for any conversation: Claude Code (Edit, Write), Codex (`apply_patch`) and Antigravity (`write_file`, `edit_file`). Codex asks you to trust a new hook once: run `/hooks` in Codex after setup. Shell commands that write files are not covered by the hook.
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

A key without prefix applies to every agent; `codex.<key>`, `claude.<key>` and `gemini.<key>` apply when that agent is the one being called. Environment variables override the file: `BRIGHELLA_<KEY>` or `BRIGHELLA_<AGENT>_<KEY>` (for example `BRIGHELLA_CODEX_EFFORT=low`). Call arguments come last, and can never go past the `allow_*` and `max_*` caps.

| Setting | Default | |
|---|---|---|
| `allow_write` | `true` | Allow `write=true`. |
| `allow_web_search` | `true` | Allow `web_search=true`. |
| `allow_background` | `true` | Allow `background=true`. |
| `strict_read` | `false` | Claude and Codex: reads limited to `cwd` (Codex keeps the system files it needs). |
| `deny_paths` | keys, `.env`, `~/.ssh`... | Paths never read or edited, for every agent. |
| `subagents` | `false` | Codex only: sub-agents by default. |
| `effort` / `max_effort` | `medium` / `medium` | Default effort, and the highest a call may ask for. |
| `model` | CLI default | Default model. |
| `max_calls_per_hour` | none | Cap per direction, all conversations together. |
| `max_budget_usd` | none | Claude only, API billing: cap per call. |
| `timeout_s` / `max_timeout_s` | `600` / `600` | Default and highest time limit of a call, lock wait included. |
| `background_max_timeout_s` | `3600` | Highest time limit of a background job. |
| `lock_wait_s` | `300` | Wait for a busy folder. |
| `lock`, `checkpoint` | `true` | Folder lock, checkpoints. |
| `max_depth` | `1` | Allowed nesting of agent calls. |
| `output_max_chars` | `60000` | Longest answer returned at once. |
| `retention_days` | `30` | Kept job outputs, session records, checkpoint refs. |
| `log_level` | `info` | `off`, `error`, `info`, `debug`. Prompts and answers are never logged. |
| `codex_bin`, `claude_bin`, `gemini_bin` | found in PATH (`agy`: also `~/.local/bin`) | Set by `setup`. |

If you raise `max_timeout_s`, run `brighella setup` again so the clients' timeouts follow.

## Usage report

```sh
brighella usage              # calls, failures, time, tokens and cost per agent, last 30 days
brighella usage --days 7 --json
```

It reads Brighella's own log (metadata only). Cost appears where the CLI reports it (Claude); subscription plans bill by quota.

## Files

| | |
|---|---|
| `~/.config/brighella/config.json` | settings (`$XDG_CONFIG_HOME`, or `BRIGHELLA_CONFIG_DIR`); Windows: `%APPDATA%\brighella\config.json` |
| `~/.local/state/brighella/` | log (rotated at 5 MB), locks, job outputs (`$XDG_STATE_HOME`, or `BRIGHELLA_STATE_DIR`); Windows: `%LOCALAPPDATA%\brighella\state` |
| `~/.local/share/brighella/<version>/` | the copy started by the clients, when set up through npx (`$XDG_DATA_HOME`, or `BRIGHELLA_DATA_DIR`); Windows: `%LOCALAPPDATA%\brighella\versions\<version>` |

The CLIs' own files are under your home folder on every system (`%USERPROFILE%` on Windows): `.claude\settings.json`, `.codex\config.toml`, `.gemini\...`.

## Uninstall

```sh
npx github:BryanBoisleve/Brighella uninstall   # removes both registrations and the copy, restores settings.json and config.toml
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

MIT. Brighella is not affiliated with Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic; Codex and ChatGPT are trademarks of OpenAI.
