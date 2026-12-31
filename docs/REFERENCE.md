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
npx brighella@latest setup     # add --hook for the edit lock (see Safety nets)
npx brighella@latest doctor    # check that everything is in place
```

`@latest` makes npx look for the newest version instead of one it kept. For a fixed version: `brighella@1.4.0`. The GitHub address works too: `npx github:BryanBoisleve/Brighella#semver:x setup`. Run through npx, `setup` copies Brighella to `~/.local/share/brighella/<version>` (Windows: `%LOCALAPPDATA%\brighella\versions\<version>`; the npx cache is temporary), so the clients start it directly, with no download at each start.

`setup` shows what it changes and backs up each file first (`*.bak-brighella`):

- Claude Code: an MCP server `brighella` (user scope) exposing `ask_codex` and `ask_gemini`, and `MCP_TOOL_TIMEOUT` in `~/.claude/settings.json` so long calls are not cut off;
- Codex: an MCP server `brighella` in `~/.codex/config.toml` exposing `ask_claude` and `ask_gemini`, with a matching tool timeout, and its tools pre-approved (`codex exec` cannot ask a human);
- Antigravity: an MCP server `brighella` in `~/.gemini/config/mcp_config.json` exposing `ask_claude` and `ask_codex` (tool timeout 660 s instead of 180), and the rule `mcp(brighella/*)` in `~/.gemini/antigravity-cli/settings.json`;
- a settings file, `~/.config/brighella/config.json` (Windows: `%APPDATA%\brighella\config.json`).

In a terminal, `setup` then asks the **security questions**. First a profile:

- `careful`: agents only read, no web, patch mode for changes, effort up to medium, 30 calls per hour and 200 per day, Claude reads only in the folder.
- `balanced`: the defaults.
- `open`: effort up to xhigh, 5 tasks at once.

Then, if you want, each setting: write, patch, worktree, web search, background, extra denied paths, `strict_read`, which agents to offer, highest effort, calls per hour and per day, parallel tasks, default reviewer and fallback. Ask them again any time with `brighella config security`.

### As a Claude Code plugin

```
/plugin install brighella --marketplace BryanBoisleve/Brighella
```

It brings the server and the `/brighella:` commands to Claude Code only: the other CLIs can be called, but cannot lead. For them, for the edit hook, the automatic review and the security questions, run `setup`: it sees the plugin and does not add the server or the commands a second time.

### After setup

1. **Quit and reopen every CLI window** (Claude Code, Codex, Antigravity). One that was open before setup keeps the old version.
2. **With `--hook`, trust the hook in Codex:** type `/hooks`, open `PreToolUse` and trust "Brighella folder lock". Codex ignores it until you do. If it shows 0 installed, that Codex was not restarted.
3. **Check:** `npx brighella@latest doctor`. It says what is left to do, if anything.

The commands below are written `brighella ...`. Without a global install, use `npx brighella@latest ...`, or `node Brighella/bin/brighella.mjs ...` from a git clone.

### Update

Run `npx brighella@latest setup --yes` again (it keeps your settings), or `git pull` in a git clone. Then reopen the CLIs. With npx the hook's path changes with the version, so Codex asks you to trust it again.

### Options

Only the CLIs found are set up, each with the tools of the others. Options:

- `--only claude|codex|gemini`
- `--hook` / `--no-hook`
- `--commands` / `--no-commands`: the `/brighella:` commands of Claude Code (on by default)
- `--auto-review` / `--no-auto-review`: see [Automatic review](#automatic-review) (off by default)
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
| `effort` | Reasoning effort, in place of the level's. More than your `max_effort` is refused. |
| `model` | Model, in place of the level's: e.g. `sonnet` or `haiku` for Claude, a name from `agy models` for Gemini. |
| `subagents` | Codex only: let Codex start its own sub-agents. |
| `timeout_s` | Time limit, capped by your settings. |
| `background` | Return a `job_id` at once; get the result later with `get_job`. |
| `patch` | The agent edits a throwaway copy (a git worktree, or a copy of the folder outside git). Your folder is never touched. You get the diff and a patch file: `git -C <folder> apply <patch>`. |
| `worktree` | Git repos only. The agent edits its own worktree, on branch `brighella/<job>`, with no lock on your folder. You get the branch, the patch file and the commands to take the change or remove the worktree. Continue there with `cwd=<worktree>`, `write=true` and the `session_id`. |
| `review_by` | After a write, patch or worktree call that changed files, the diff goes to this agent for a read-only review, appended to the answer. |
| `fallback` | A list of agents. If this one fails on a quota or rate limit and changed nothing, the same task goes to the next one, and the answer says so. |
| `expect` | Up to 10 points that must be true at the end: see [Checked results](#checked-results). |
| `max_tries` | With `expect`: most tries of this call. Your `max_tries` setting is the default and the limit. |
| `images` | Up to 5 images (png, jpg, gif, webp), as absolute paths. `deny_paths` applies. |
| `short` | The answer comes back as a summary; `get_job` gives the whole of it. |
| `preview` | Sends nothing: shows the agent, model, effort, rights and size, and warns when the prompt looks like it holds a key. |
| `wait_on_quota` | With `background`: if the quota is used up, wait for it to come back and go on, `quota_wait_max_h` at most. Your `fallback` setting is then not used; agents named in the call with `fallback` still go first. The job stops waiting if its CLI is closed; replay it from `brighella watch`. |

More tools, in every server:

- `ask_all(prompt, cwd, agents?)`: the same question to several agents in parallel, read-only. One section comes back per agent, with session ids. Failures are shown per agent, without failing the others.
- `ask_auto(prompt, cwd, level, kind, ...)`: one task for the agent that did best on your own work: see [Bench and automatic choice](#bench-and-automatic-choice). `kind` is `fix`, `feature`, `review`, `test`, `docs` or `question`. It also takes `role`, `write`, `patch`, `worktree`, `expect`, `preview` and `background`.
- `ask_swarm(tasks, max_parallel?)`: several tasks, each `{ agent, prompt, cwd, write?, patch?, worktree?, review_by? }`, at most `max_parallel` at once. `agent` can be `"auto"`. It runs in the background when `allow_background` is on and there are more tasks than that.
- `ask_team(mode, prompt, cwd, agents?, rounds?, patch?, role?)`: several agents on one question, together. It never edits your folder. Without `background=true`, the whole of it must fit in `max_timeout_s`. `preview` works here too.
  - `mode="race"`: all start at once (at most `max_parallel`), the first good answer wins, the others are stopped. With `patch=true`, the first diff wins. The stopped agents still used some quota.
  - `mode="debate"`: 2 to 4 agents answer, then each reads the others' answers and says what it keeps or changes. `rounds` is 2 (default) or 3. It costs agents x rounds calls.
  - `mode="jury"`: 2 to 4 agents answer (or make a patch, with `patch=true`), then mark each other's answers from 0 to 10 for being correct, complete and simple, without knowing who wrote what. An agent's mark for itself is not counted. Brighella computes the ranking and says when it is a tie. It costs agents x 2 calls.
  - `mode="research"`: 2 to 4 agents search the web, each without seeing the others, then one writes a single report: the answer, what several confirmed, what they disagree on, what is not verified, the sources. Brighella then lists the addresses, says which agents gave each one, and flags those of the report that no search gave. That tells you who cited a source, not that it is right. It costs one call per agent, plus one, and needs `allow_web_search`.
  - `mode="relay"`: steps in order, each one reading the results before it. By default plan, code, review; or give `steps`, 2 to 6 of `{ agent, prompt, role?, level?, write?, pause? }`, where `agent` can be `"auto"`. In a git repo the steps share a worktree on a branch of its own. A failed step stops the relay and keeps what was done. To approve the plan, or to go on after a stop: see [Relays that wait](#relays-that-wait).
- `run_recipe(name, input?, cwd)`: see [Recipes](#recipes).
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

### Checked results

`expect` takes a list of points, such as `["parse('') returns null", "no new dependency"]`. When the agent is done, another one checks each point against the answer and the diff, read-only, and gives `PASS` or `FAIL` with a reason. A point without a clear verdict counts as `NOT CHECKED`, never as met. If a point fails, the agent gets the list and continues its session, `max_tries` times in all. The answer starts with the table, including what is still not met. The checker is `review_by` if you set it, or else the first other agent installed.

It is the opinion of a second model, not a proof: it runs no test.

### Bench and automatic choice

Which agent is best at *your* work? Give each of them the same tasks, from the same code, and count.

```sh
brighella bench add <job_id> --name fix-dates --expect "parse('') returns null"
brighella bench add <job_id> --test "npm test" --protect test      # judged by a command of yours
brighella bench add --prompt "Where is the cache cleared?" --kind question --expect "names src/cache.mjs"
brighella bench run                       # every task, on every agent: the number of calls is shown first
brighella bench run fix-dates --agents codex,gemini --level deep
brighella bench                           # tasks and results. Also: show, remove, results --json
brighella bench history                   # how the results change over time (--json)
```

- `add` takes the request of an earlier job and the code it started from (its commit is kept until `remove`). For a read-only job, whose code is not recorded, that is the folder as it is now: name another start with `--commit`. **Keep as a test** on the watch page does the same, without a test command.
- With `--test`, the command decides: exit code 0 passes. It runs on the starting code first: when it already passes there, cannot run or hits its time limit, the task is left out and no call is made. `--protect` puts files back as they were before the test, so that no agent passes by changing them. A test command needs `bench_commands=true` and your approval in the terminal: read [SECURITY.md](../SECURITY.md#the-bench-and-its-test-commands) first.
- Without `--test`, another agent checks each `--expect` point. A point it could not check is not a pass.
- An agent that runs out of time or changes nothing fails the task. One that is out of quota is not counted.
- One result counts per agent and task, the last one. `bench history` shows the earlier ones too: the success of each run, and the model used. Two runs are compared only on the tasks both had, unchanged since. Changing a task drops its old results. A run makes at most `bench_max_calls` calls (30), checks included.
- No agent can start the bench: it is only in the terminal and on the watch page.

`ask_auto` leaves out the agents that are off, that lead, that cannot do the task, or that are known to be out of quota. It then compares the others on the bench tasks of this `kind`, or on the whole bench, or on reviews and `expect` points of the last 90 days. It uses the first of these where two agents have at least 3 results each (for the bench: on the same tasks), and prefers the faster one when they are equal. An agent with fewer results ranks in the middle: after a good one, before one that mostly fails. Without enough results it keeps the usual order and says so. The next agents take over on a quota error. No model is called to choose, and `preview` shows the choice. A handful of results is a hint, not a proof: the counts are always given.

### Relays that wait

With `approve_plan=true`, or `pause: true` on a step (which stops *before* the next one), a relay stops, shows what was done and waits. You then go on in one of these ways:

- tell your agent, which calls `ask_team` with `mode="relay"`, `resume=<job_id>` and what you said as `note`;
- `brighella resume <job_id> "keep it small"`, with `--plan file` to replace the last step by your version;
- the watch page, where the plan can be edited.

A relay that was cut (terminal closed, computer switched off, quota used up, failed step) goes on the same way, from its last finished step. What a step had written when it was cut is taken out of the worktree and kept under `refs/brighella/<job>-interrupted`. It cannot go on when its worktree is gone or was changed since, or while it is still running. With `keep_prompts=false`, only a relay that waits for you or that was cut can go on, not one whose step failed.

### Project memory

A short text (4,000 bytes at most) that every agent gets with each call on the project: how to run the tests, what not to touch, the conventions.

```sh
cd my-project
brighella memory add "Tests run with npm test. Never edit dist/."
brighella memory            # show. Also: edit, forget <line>, forget --all
```

It is kept in `~/.config/brighella/memory/`, outside the repository, and is shared by the project's worktrees. Agents that mark answers in a jury do not get it. With `memory_suggest=true`, an agent can end its answer with a suggestion. It waits, unused, until you say `brighella memory accept <id>` or `reject <id>`, or press the button on the watch page.

### Recipes

A recipe is a call prepared once.

| Recipe | What it does |
|---|---|
| `pre-release` | Every agent reviews the uncommitted changes. |
| `build-and-check` | A relay: plan, code, review. |
| `second-opinion` | A debate on a decision. |
| `find-bug` | Several agents look for the cause of a bug, and a jury ranks their answers. |
| `research` | Several agents search the web, and one writes a single report with the sources. |

Use `/brighella:recipe` in Claude Code, ask your agent for it, or run `brighella run <name> "what it is about"` in a terminal. `brighella recipes` lists them, `brighella recipes <name>` shows one.

Yours go in `~/.config/brighella/recipes/<name>.json` (Windows: `%APPDATA%\brighella\recipes`):

```json
{
  "description": "Two agents look for security holes in the current changes",
  "tool": "ask_all",
  "args": { "agents": ["codex", "claude"], "role": "security", "level": "deep", "prompt": "Review this diff. {{input}}\n\n{{diff}}" }
}
```

`tool` is any `ask_` tool, with its usual parameters. `{{input}}` is what you typed, `{{cwd}}` the folder, `{{diff}}` the uncommitted changes, without the files `deny_paths` names. One with your name replaces the built-in one.

### Automatic review

`brighella setup --auto-review` adds a Stop hook to Claude Code. When Claude ends a turn that left uncommitted changes in a git repo, another agent reads them. If all is well, you see nothing. If not, Claude gets the problems and goes on. It is off by default because each review uses that agent's quota.

- One review per turn in which Claude edited something or ran a command, never twice for the same changes, and `auto_review_per_day` at most (20).
- `auto_review_by` picks the reviewer. When it cannot be called, the first other agent does it.
- If the review fails or takes more than 5 minutes, Claude stops as usual.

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
| `/brighella:jury <question>` | The agents mark each other's answers, best one first. |
| `/brighella:relay <task>` | Plan, code, review, in a worktree of its own. Ask to approve the plan first if you want. |
| `/brighella:auto <task>` | The agent that did best on your own work does it. |
| `/brighella:recipe [name] <text>` | Runs a recipe. |
| `/brighella:patch [agent] <task>` | A change as a diff, applied only after your yes. |
| `/brighella:split <tasks>` | Splits the work between the agents. |
| `/brighella:jobs` | What is running, finished or failed. |
| `/brighella:watch` | Opens the page that shows what the agents do. |

Watch and measure:

```sh
brighella watch          # local page (127.0.0.1, random token): see below
brighella usage          # calls, success rate, timeouts, quota errors, median and p90 duration, tokens, models, per agent (--days N, --json)
brighella digest         # what worked, what failed and why, against the period before (--days 7, --json)
brighella tasks          # your scheduled tasks: see below
brighella resume <job_id> # go on with a relay
brighella open <job_id>  # go on by hand with the session of a call, in the agent's own CLI
```

The page opens by itself once, at the first call that starts an agent. After that, use `/brighella:watch`, ask your agent to open the Brighella page, or run `brighella watch`. To have it at each session, or never, set `open_dashboard` or use the choice at the bottom of the page. Every conversation shares one page. The one that opened by itself stops after about ten minutes without a tab, unless a job started from it is still running or a [scheduled task](#scheduled-tasks) is on; a tab left open says "Not connected" then.

On the page of `brighella watch`, **Show charts** draws the calls per day, the success, speed and tokens of each agent, and the bench. Point at a bar, or reach it with the Tab key, for its numbers. Relays that wait for you are at the top; the bench and the project memory are at the bottom.

Open a job to see its answer, its changes, its steps (**Play** runs through them) and what it was asked. From there:

- **Apply the change** of a patch or worktree job, and **Undo the change**. Both are refused, without touching any file, when these files have changed since.
- **Replay** it with the same agent or another one, at another level. You see the preview first. A call that edited files is replayed as a patch.
- **Keep as a test** adds the job to the [bench](#bench-and-automatic-choice).
- **Good** / **Bad** gives your own opinion, as `brighella rate <job_id> good|bad|clear` does. It replaces the automatic review of that job in the counts and in `ask_auto`. No agent can rate.
- **On your own tasks** counts, per agent and model, races and juries won, reviews that ended with KEEP, FIX or DISCARD, points of `expect` met, and changes applied. With few cases it says little: the counts are always shown.

A job started from the page runs inside `brighella watch`: stopping it with Ctrl+C stops the job.

### Chat

The **Chat** tab of the watch page shows the conversations of each CLI on this machine: Claude Code, Codex, Antigravity, Vibe, Grok and Copilot, those that are turned on. The page asks before it reads them the first time (`chat`). Conversations of the websites (chatgpt.com, claude.ai, gemini.google.com) are not there.

- **It is one conversation, not a copy.** What you write in the CLI appears on the page after a few seconds. What you write on the page is there when you open the conversation in the CLI again: **Copy command** gives you the command (for PowerShell on Windows).
- **One window at a time.** While the conversation is open in a terminal, the page shows it but does not write in it. When Brighella cannot tell (on Windows, for some CLIs), it asks you. Codex can keep a conversation for a few minutes after you close it. If something was added since you looked, the message is not sent and the page shows what is new.
- **Rights.** The AI can read the folder of the conversation, not edit it, unless you choose **Can edit files**. The limits are those of any call (`deny_paths`, `max_effort`, calls per hour...), and the footer of the answer gives the command to undo. The project memory and `short_answers` are not added: the AI gets your words only.
- **Send to another AI** starts a new conversation there. You choose what is sent:
  - **the whole conversation**: what you and the first AI said, without what its tools returned. Above 300,000 bytes, the middle is left out and the page says how many messages. It also says when an entry was too large to be read;
  - **a summary**, written by the AI of the conversation: the goal, the decisions, what is done, what is left. It takes one more call to that AI, in a session of its own. You read it, and change it if you want, before it goes. Details can be lost;
  - **a summary written by the AI that takes over**, for when the first one has no quota left. It then reads the whole conversation once.

  You first see the size and the provider that will receive it, with a warning if something looks like a key. The first conversation does not change.
- **No quota left?** The page says when it is back, if the CLI told it, and offers the other AIs. Your message goes with you: in a new conversation it is simply asked to the other AI, otherwise the conversation goes too, with a summary written by the one that takes over.
- **Files.** Paste, drop or pick files of any type, ten per message, five of them pictures, 100 MB each (10 MB for a png, jpg, gif or webp).
  - *Text, Word, Excel, PowerPoint, OpenDocument*: the text goes in the message, with every AI. The pictures and the layout of a document do not. A formula of Excel is given by its last result, or as it is written when it has none. The text of a document is cut after 2 million characters, and the message says so.
  - *PDF*: Claude gets the file (its text with `strict_read`). The others get its text, taken out by macOS or by `pdftotext` (poppler) where it is installed. Without either, and for a scanned PDF, the others are only told where it is, like the last case below.
  - *Archives*: zip, tar and gz everywhere; 7z, rar, xz, bz2, zst and cab with the `tar` that comes with macOS and Windows, or with `bsdtar` (libarchive-tools) on Linux. The AI gets the names of what is inside (500 at most) and the text of its files, 100 KB together, the short ones first. Word, Excel, PowerPoint and PDF files in it are read too, and archives in it, three levels deep. Files named in `deny_paths` are left out, however deep, and the archive itself is then not given. An archive that cannot be opened (damaged, locked by a password, more than 20,000 files...) is refused: Brighella could not tell whether it holds protected files.
  - *Pictures*: png, jpg, gif and webp, with Codex, Claude, Gemini and Copilot. On macOS, HEIC, TIFF and BMP are turned into JPEG. Mistral and Grok only open pictures that are in the folder.
  - *Anything else* (audio, video, databases...), and texts too long for the message: Claude, Codex and Gemini are told where the file is. Whether they can open it depends on the type: Codex can run commands on it. Mistral, Grok and Copilot only open what is in the folder, and the page says so instead of sending. So do Claude and Codex with `strict_read`.
  - All the texts of a message share 200 KB on macOS, 84 KB on Linux and 16 KB on Windows, where a command line is shorter.
  - `.doc` and `.rtf` are read on macOS only. An `.rtf` elsewhere is sent as it is.

  A file whose name is in `deny_paths` is refused. Copies are kept with the jobs, for `retention_days`.
- **Search in the messages.** Type in the search box, then **Search in the messages of every AI**. It reads the conversations on your disk, without quota, whatever the accents and capitals. It stops after 20 seconds or 40 conversations, the latest first, and says so.
- **The page.** Model, effort, rights and folder are in the panel on the left, which can be hidden. **Other...** lets you type a model that is not in the list. Enter sends, Shift + Enter starts a new line.
- Nothing is sent, so no quota is used, before you press **Send**.

| CLI | On the page | Good to know |
|---|---|---|
| Claude Code | read, continue, new | A conversation started on the page is not in the list of `/resume`: use the command. |
| Codex | read, continue, new | Brighella lowers the rights for its message, then puts back the conversation's own settings. If that fails, the page says so and tries again at its next start. A conversation that uses a permission profile of yours can only be read and passed on. One started on the page may be filed by Codex with those of programs: use the command. |
| Antigravity | read, continue, new | |
| Vibe | read, continue, new | The model is the one of your Vibe settings. |
| Copilot | read, continue, new | |
| Grok | read, continue, new | Grok only goes on with a conversation in the sandbox it was started with. For your own conversations, the page says what that changes and asks you to accept, once for each: Grok then runs with your own Grok settings and hooks, and the limits are kept by its rules, without the sandbox of the system behind them. Those started on the page keep the sandbox, and stay on the page. |

Conversations started by programs, Brighella's calls included, are hidden until you ask for them. The format of these files belongs to each CLI and can change: a conversation Brighella cannot read is not shown as if it were complete.

#### One question to several AIs

Choose **Several AIs** in the list of AIs, tick at least two, with a model for each if you want, and ask. The answers come side by side: **Go on with** opens the conversation of the one you prefer. Each answer is one call, and as many run at once as `max_parallel` allows. They can read the folder, not edit it, and do not get your tools. The question is a new conversation in each CLI. To have the agents judge each other's answers, see [juries](#use).

#### Your tools and skills in the chat

By default, an AI called from the chat has none of your MCP servers, except Codex, which loads its own. Tick **Use my tools and skills** in the panel, then what this AI may use. **Every AI can use those of the others**: a server set up in Codex works with Mistral, a skill of Claude Code with Copilot.

| What | Which AIs | How |
|---|---|---|
| Servers with a command, or an address with a key in the settings of a CLI | the six | The page starts or reaches the server itself. |
| Services you signed in to through Claude Code (claude.ai connectors such as Gmail or Google Drive, plugins) | the six | Claude Code keeps the sign-in, so Claude does it. Claude uses them directly. The other AIs ask Claude through the page: that is one more call on your Claude plan, and Anthropic sees the request. |
| Skills of the CLIs, and of the Claude Code plugins that are on | the six | The AI looks for a skill and reads it. Its scripts are not run. |

- **You say yes to each action.** A tool that its server declares as read-only runs at once. For any other, the page shows the tool and what it will be given, with **Allow**, **Allow in this conversation** and **Refuse**. For the services of Claude, reading asks too, unless your own Claude Code permissions already allow the tool. Without an answer after ten minutes, the action is not done.
- These servers act **outside the folder**, whatever the rights of the message: sending a mail is not editing a file.
- What a tool returns goes to the provider of the AI that uses it.
- The choice is made again for each conversation. Nothing is ticked in advance. **Keep this choice for another time** gives it a name, "Mail and calendar" for instance, to tick it again in one click. It never gives a yes in advance.
- Not possible: servers that use the old SSE transport, those another CLI than Claude Code is signed in to with its own account, and the servers of a project (`.mcp.json`). Your own Grok conversations cannot use your tools: send them to a new one.
- Gemini gets them through the Brighella server of Antigravity: it needs `brighella setup`, with 1.3.0 or newer.
- With a service of Claude ticked, Claude does not load the settings of the project, which could allow a tool without asking. It is told to read `CLAUDE.md`.

### Scheduled tasks

On the page, **Scheduled tasks** has an AI do the same thing on the days and at the hour you choose: read the commits of the day before, look something up each Monday. Choose the AI, the model, the folder, and whether it can search the web.

- **It can propose changes, if you tick it.** It then works on a copy of the project (a git repository is needed). The change waits at the top of the page: read it, then **Apply** or **No, thanks**. Nothing is written in the folder before.
- It never gets your MCP servers or skills. An agent can neither make nor start a task: only you, on the page or with `brighella tasks`.
- **The page runs them**, so your computer must be on. While a task is on, the page stays in the background once opened. After a restart, your next Claude Code, Codex or Antigravity session starts it again, without a window. Nothing is installed in the system.
- A task missed by less than 12 hours runs when the page is back. Later than that, it is marked as missed. It never runs twice for the same hour.
- Each run uses your quota, with your usual limits. `notify` tells you when one is over, whatever its duration.

```sh
brighella tasks             # the list
brighella tasks run <id>    # now. Also: on, off, remove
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
- **Patch and worktree modes.** The agent never touches your folder: it works in a copy and you decide what to apply. Ignored files (`node_modules`, `.env`...) are not in a worktree. Outside git, the copy leaves out the `deny_paths` files. A call is refused when git tracks files of a denied folder: they would be in the copy.
- **Cross review.** `review_by` (or the `review_by` setting) has a second model family read every diff before you take it.
- **Checkpoint.** Before a write call in a git repo, Brighella records a snapshot commit under `refs/brighella/<job>` without touching your index or working tree. The answer lists the files added, modified and deleted, and gives the `git restore` command that puts these files back. Outside git, the changed files are listed (no undo).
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
| `max_tries` | `2` | With `expect`: most tries of a call. |
| `short_answers` | `false` | `short` by default. |
| `quota_wait_max_h` | `6` | Longest wait of `wait_on_quota`. |
| `auto_review_by` | none | Reviewer of the [automatic review](#automatic-review): by default, the first other agent installed. |
| `auto_review_per_day` | `20` | Most automatic reviews in a day. |
| `keep_prompts` | `true` | Keep what each job was asked, to replay it. Deleted after `retention_days`. |
| `notify` | `false` | A desktop notification when a job of more than a minute ends (Windows: as a toast; Linux: needs `notify-send`). |
| `open_dashboard` | `once` | The watch page opens by itself: `once` ever, `always` (first call of each session) or `never`. |
| `chat` | `ask` | The [chat](#chat) of the watch page: `ask` (the page asks you first), `on` or `off`. |
| `bench_commands` | `false` | Let `brighella bench` run the test commands you wrote and approved. |
| `bench_max_calls` | `30` | Most calls of one bench run, checks included. |
| `memory_suggest` | `false` | Let agents suggest a line for the [project memory](#project-memory). |
| `max_turns` | `40` | Mistral and Grok: most turns of a run. |
| `max_budget_usd` | none | Claude only, API billing: cap per call. |
| `timeout_s` / `max_timeout_s` | `600` / `600` | Default and highest time limit of a call, lock wait included. |
| `background_max_timeout_s` | `3600` | Highest time limit of a background job. |
| `lock_wait_s` | `300` | Wait for a busy folder. |
| `lock`, `checkpoint` | `true` | Folder lock, checkpoints. |
| `max_depth` | `1` | Allowed nesting of agent calls. |
| `output_max_chars` | `60000` | Longest answer returned at once. |
| `retention_days` | `30` | Kept job outputs, session records, checkpoint refs. |
| `log_level` | `info` | `off`, `error`, `info`, `debug`. Prompts and answers are never in the log. |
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
| `~/.config/brighella/bench/`, `memory/` | bench tasks, project memory |
| `~/.local/state/brighella/` | log (rotated at 5 MB), locks, job requests, steps, outputs and patches, bench results (kept until you delete them), `worktrees/`, `vibe-home/` (`$XDG_STATE_HOME`, or `BRIGHELLA_STATE_DIR`); Windows: `%LOCALAPPDATA%\brighella\state` |
| `~/.local/share/brighella/<version>/` | the copy started by the clients, when set up through npx (`$XDG_DATA_HOME`, or `BRIGHELLA_DATA_DIR`); Windows: `%LOCALAPPDATA%\brighella\versions\<version>` |

The CLIs' own files are under your home folder on every system (`%USERPROFILE%` on Windows): `.claude\settings.json`, `.codex\config.toml`, `.gemini\...`.

## Uninstall

```sh
npx brighella@latest uninstall   # removes the registrations, hooks and copy, restores the files setup edited
```

Your settings file is kept; delete `~/.config/brighella` (Windows: `%APPDATA%\brighella`) if you want.
