# Changelog

## 1.5.0

- **Files of any type in the chat**, 100 MB at most. Every AI gets the text of Word, Excel, PowerPoint and OpenDocument files. The text of a PDF goes to the AIs that cannot open it. Photos of an iPhone (HEIC) are turned into JPEG on macOS. For audio, video and the rest, Claude, Codex and Gemini are told where the file is.
- **Archives are opened**: zip, tar, gz, 7z, rar, xz, bz2 and zst (the last five need `bsdtar` on Linux). The AI gets their list and their text, with the documents, PDF and archives they hold.
- Files of an archive that `deny_paths` protects are left out, and a rule written for one AI is applied to what you attach for it.
- A text over 200 KB is no longer refused: Claude, Codex and Gemini open it. On Windows, where a message is shorter, this starts at about 16 KB.

## 1.4.0

**More in the chat**
- **Files**: paste, drop or pick pictures, PDF and text files.
- **Several AIs**: one question, the answers side by side, and you go on with the one you prefer.
- **No quota left?** The page offers to go on with another AI, with your message and a summary written by the AI that takes over.
- **Search in the messages** of every AI, on your disk, without quota.
- Named choices of tools, "Mail and calendar" for instance, to tick them again in one click. Each action still asks.
- Model and folder are real lists, with **Other...** to type a name. Copilot and Grok now give their models.

**Scheduled tasks**
- An AI does the same thing on the days and at the hour you choose. It can propose a change, which waits for your yes: nothing is written before. Also `brighella tasks`.

## 1.3.0

**Your tools and skills, with every AI**
- **Use my tools and skills** in the chat: tick your MCP servers and skills, and any of the six AIs can use them, wherever you set them up. A server of Codex works with Mistral, a skill of Claude Code with Copilot.
- The services you signed in to through Claude Code (Gmail, Google Drive...) work too: Claude does it for the others, on your Claude plan.
- The page asks you before each action that is not known to only read: **Allow**, **Allow in this conversation** or **Refuse**.

**A simpler chat**
- One conversation view with the writing box at the bottom. Model, effort and rights are in the panel on the left, which can be hidden. No more dates or "You". Enter sends.
- **Send to another AI**: the whole conversation, or a summary written by the first AI, which you can change before it goes.
- Your own Grok conversations can be continued, once you have read what changes and accepted.
- What you are writing stays with its conversation when you look at another one.


## 1.2.0

**A chat on the watch page**
- A **Chat** tab: pick an AI, see the conversations of its CLI, read them, go on with one or start a new one. It is the same conversation on both sides: what you write in the CLI appears on the page, and what you write on the page is there when you reopen the conversation in the CLI.
- Works with Claude Code, Codex, Antigravity, Vibe, Copilot and Grok (Grok's own conversations can be read and passed on, not continued).
- **Continue with another AI**: a whole conversation goes to another AI, which takes it from there. You see how much is sent, and to which provider, first.
- The page asks you before it reads your conversations (`chat`: `ask`, `on` or `off`). It does not write in a conversation that is open in a window, nor when something was added since you looked. Read-only unless you tick **Can edit files**.

**Research by several agents**
- `ask_team mode="research"`, or the recipe `research`: several agents search the web without seeing each other, then one writes a single report. Brighella lists the addresses, says which agents gave each one, and flags those of the report that no search gave.

**Your own opinion counts**
- **Good** / **Bad** on each job, or `brighella rate <job>`. `ask_auto` and the statistics use it before the automatic reviews.
- `brighella bench history`, and a chart on the page: how each agent's results change over time. Two runs are only compared on the tasks they share.

**Fixes**
- Copilot: `effort` is only passed with a model you named; the call failed otherwise.
- Grok: when its sign-in has expired, Brighella lets the Grok CLI renew it, or tells you to run `grok login`.

## 1.1.1

- The watch page opens by itself in your browser, **once**, at your first call, so that you know it exists. `open_dashboard` changes that: `once`, `always` (at the first call of each session) or `never`; the page has the same choice at the bottom.
- `/brighella:watch` in Claude Code, or "open the Brighella page" in the other CLIs, opens it again.
- One page for every conversation: `brighella watch` shows the one that is already running. The page that opened by itself stops after about ten minutes without a tab. It never opens on a CI machine, in a remote session, without a display, or from an agent called by another.
- A job that met all your criteria suggests **Keep as a test**, and `brighella digest` says how many results `ask_auto` still needs to compare your agents.
- `brighella watch` no longer stops with an error on a Linux without `xdg-open`.

## 1.1.0

**Which agent is best at your work**
- `brighella bench`: keep tasks of your own whose good result you know, and give them again to each agent, from the same code. Another agent judges the points you listed, or a test command of yours does (off by default, approved by you, in a throwaway copy).
- `ask_auto` and `/brighella:auto`: the task goes to the agent that did best on your own work, and the answer says why. With fewer than 3 results it says so and keeps the usual order. An agent known to be out of quota is left out until its quota is back. `agent: "auto"` works in `ask_swarm` and in the steps of a relay.
- `brighella digest`: what worked, what failed and why, compared with the period before. Computed on your machine, no call.

**Relays that wait for you**
- `approve_plan`, or `pause` on a step: the relay stops for you to read and change the plan, then goes on.
- A relay that was cut (computer switched off, quota used up) goes on from its last finished step.
- `brighella resume <job>`, `resume` in `ask_team`, or the watch page.

**Project memory**
- `brighella memory`: a short text that every agent gets when it works on this project. It is kept outside the repository. Agents can suggest a line if you allow it (`memory_suggest`), and you accept it or not.

**The watch page**
- A **Show charts** button: calls per day, success, speed and tokens per agent, bench results. The tables stay one click away.
- Relays that wait for you, the bench, the project memory and what is worth a look in your usage.

## 1.0.1

- Windows: `notify` works there too.
- `images` works with Gemini, in read-only, write and patch calls.
- Windows: the undo and apply commands work when a file name holds a `$`, such as `$id.tsx`.
- The commands that set `deny_paths` use a plain list, which PowerShell passes correctly. The JSON form lost its quotes there.
- The new features of 1.0.0 were checked with the real Gemini.

## 1.0.0

**Results you can rely on**
- `expect`: a list of points that must be true at the end. Another agent checks each one, and the first agent tries again with what is missing (`max_tries`). What is still not met, or not checked, is always shown.
- `ask_team mode="jury"`: the agents mark each other's answers or patches without knowing the author. The ranking is computed, and ties are said.
- `ask_team mode="relay"`: plan, code and review in turn, or your own steps, in a worktree of its own.
- `setup --auto-review`: another agent reviews what Claude Code changed at the end of each turn. Off by default, with a daily limit.

**Less to type**
- Recipes: `run_recipe`, `brighella run`, `/brighella:recipe`. Four are included, and yours go in a JSON file.
- New commands in Claude Code: `/brighella:jury`, `/brighella:relay`, `/brighella:recipe`.
- `images`: show screenshots to Codex, Claude, Mistral, Grok and Copilot.
- `short`, `preview` and `wait_on_quota`, to spend less and lose nothing when the quota runs out.

**A page that does more**
- `brighella watch` shows the steps, changes and request of each job, replays it with any agent, and applies or undoes its change in one click.
- It ranks the agents on your own tasks: races and juries won, reviews, points met, changes applied. Also in `brighella usage`.
- Desktop notifications when a long job ends (`notify`, off by default).

**Install**
- On npm: `npx brighella@latest setup`. The GitHub address still works.
- As a Claude Code plugin: `/plugin install brighella --marketplace BryanBoisleve/Brighella`.
- Run `setup --yes` again after updating (it keeps your settings), for the new commands and so that Codex does not refuse `run_recipe`.

**Changed**
- What each job was asked is now kept on your machine, readable by you only, to replay it. `keep_prompts=false` turns this off.
- Tool descriptions are much shorter: your agent spends fewer tokens on them.
- An agent stopped because it lost a race no longer lowers its success rate.
- The undo command puts back only the files the call changed. It used to put back the whole folder, your later work included.
- `setup` asked again in a terminal keeps your settings when you press Enter.
- A session that edited files is continued only in the exact folder it worked in.
- A team call you wait for now ends within `max_timeout_s` as a whole. Use `background=true` for long ones.

**Safety**
- `deny_paths` now also covers, by default, the credentials of Google Cloud, Azure, Kubernetes and Docker. If you changed `deny_paths`, add them yourself.
- Absolute paths in `deny_paths` were ignored by Claude. They are refused now. A patch or worktree call stops when the copy would hold files of a denied folder.
- Answers, patches and job files are readable by you only, even when no server has started yet.
- Two conversations at the same time can no longer pass `max_calls_per_hour` together, and each new try of `expect` counts.
- `uninstall` removes only what `setup` added, and `setup` follows `CLAUDE_CONFIG_DIR`.

**The right model and effort for each task**
- `level` on every ask tool: `quick`, `standard` or `deep`. The agent that leads picks it for each task, and it sets the model and effort of the called agent. Your own `model` setting is kept, and `max_effort` still caps the effort.
- New settings `model_quick` and `model_deep`, to choose these models yourself.
- `brighella watch`, `brighella usage`, `list_jobs` and the footer of every answer show the model, effort and level.
- A continued session keeps the model it was started with. It used to go back to the CLI's default model.
- `model` now also works for Codex.

**Codex sessions**
- Codex sessions started by Brighella no longer fill the Codex session list: they are archived after each call, and can still be continued. Turn it off with `archive_sessions`. Your own sessions are never archived.
- `brighella open <job_id>` goes on by hand with the session of a call. Opening one from the Codex list failed with "Could not load saved permission profile `brighella`".

## 0.5.0

**Two more agents to call**
- Grok (xAI's Grok Build CLI): tool `ask_grok`, under Grok's OS sandbox. macOS and Linux.
- GitHub Copilot (Copilot CLI): tool `ask_copilot`.
- Both are off by default, are only ever called, get no shell, and run without your own settings, plugins and MCP servers. See [SECURITY.md](SECURITY.md).

**Working together**
- `ask_team`: `mode="race"` (the first good answer or patch wins, the others are stopped) and `mode="debate"` (agents answer, then answer each other).
- `role` on every ask tool: eight ready-made briefs, plus your own text files. `brighella roles` lists them.
- Claude Code commands: `/brighella:ask`, `review`, `debate`, `race`, `patch`, `split`, `jobs`. Setup adds them, `--no-commands` leaves them out.
- Run `setup` again after updating, for these commands and so that Codex does not refuse `ask_team`.

**Settings and checks**
- New settings: `grok_bin`, `copilot_bin`. `max_turns` now also applies to Grok.
- `doctor` shows whether each of these agents is signed in and turned on.
- A path given in `BRIGHELLA_<AGENT>_BIN` that does not exist now means "not installed": no other place is tried.

## 0.4.4

Fixes from an independent review of 0.4.3 by Codex, Claude, Gemini and Mistral, run through Brighella itself. Each has a test.

**Answers and calls**
- An error is always reported as one. A quota message or half an answer could be returned as a normal result, and `fallback` was not used.
- Cancelling during a fallback stopped the whole server, with its other jobs.
- `review_job` works on a call that had `review_by`.
- A call that times out, fails or is cancelled gives the partial answer and the `session_id`. A finished answer is saved before its review.
- Reviews and fallbacks share the time limit of the call. Cancelling a call that waits for a folder is immediate. A cancelled swarm keeps the results of its finished tasks.
- `get_job` with `wait_s` follows jobs of other conversations.
- Accents and emoji are no longer damaged when they fall between two chunks of output.

**Safety**
- Settings that cannot be read, or a limit with a wrong value, stop the calls. Before, the defaults were used.
- Continuing a session: it stays in its folder, and is read-only unless `write=true`. Codex keeps the rights a session was created with, so a Codex write session needs `write=true`.
- No `fallback` when the first agent changed files that git ignores. The answer lists these files.
- Nothing in a repository runs through Brighella's own git commands: no hook, no filter of its `.git/config`, no signing.
- A folder stays locked while its agent runs, even if the server was killed. A server that stops kills its agents first.
- Claude Code and Antigravity are refused when their CLI lacks the options that restrict them.
- Printed commands are safe to paste whatever the folder is called.
- The state folder is readable by its user only. What a killed server left behind is removed at the next start.
- Worktrees with uncommitted work, or used recently, are never removed.

**Install**
- `setup` and `uninstall` could delete tables the user had added to Codex's `config.toml` after Brighella's.
- `setup` checks every file before changing anything. `uninstall` keeps files the user edited, goes on when one file is broken, and works without its record.
- Codex and Antigravity start Brighella with the user's PATH, git, `CODEX_HOME` and the `BRIGHELLA_*_DIR` / `XDG_*` folders.
- Windows: a setup run through npx copies Brighella out of the temporary cache. Prompts never go through cmd.exe.
- A CLI that moved is found again. The hook choice is remembered for each CLI. `--only=claude` and `--profile=careful` work.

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
