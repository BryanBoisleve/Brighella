# Security

## What leaves your machine

Brighella runs locally. It sends nothing anywhere itself: it starts the official CLIs (`codex`, `claude`, `agy`, `vibe`, `grok`, `copilot`) with your prompt, and each of them talks to its own provider as it normally does.

- When Claude calls Codex, the prompt Claude writes and every file Codex reads go to OpenAI.
- When Codex calls Claude, the prompt Codex writes and every file Claude reads go to Anthropic.
- When Gemini is called, the prompt and every file it reads go to Google.
- When Mistral is called (off by default), the prompt and every file it reads go to Mistral.
- When Grok is called (off by default), they go to xAI. When Copilot is called (off by default), they go to GitHub and the provider of the model it picks.
- `ask_all` and `ask_team` send the same prompt to every agent they ask, so to every one of those providers. `review_by` and `review_job` send the diff of a change to the reviewer's provider. So do `expect`, a jury with `patch=true`, a relay, a bench task judged by `expect`, recipes that use `{{diff}}`, and the automatic review of `setup --auto-review`, which sends your uncommitted changes, without the files `deny_paths` names.
- `images` sends the images you name.
- The project memory you wrote goes with every call on that project, so to the provider of each agent called there. A text that looks like a key is refused, but that check only knows common formats: put no secret in it.
- The chat of the watch page sends what you write to the provider of the AI you picked, when you press **Send**. **Send to another AI** sends the text of a whole conversation, or a summary you have read, to another provider: the page names it first, and warns when something looks like a key, with the same limits as above. A summary written by the AI that takes over means that its provider gets the whole text. **Several AIs** sends your question and its files to each AI you ticked. Files you attach go with the message.
- `mode="research"` sends the question to each agent, and what they found to the one that writes the report. Their searches go through their own web tools.

So a file one of them would not have sent can reach the other provider. Keep that in mind with private code or data.

## What each agent can read

- **Codex** runs under a Codex permission profile named `brighella` (passed with `-c`, your config files are not changed), based on `:read-only`, or on `:workspace` for write calls. `deny_paths` become `deny` entries of that profile: paths under `~/` or `/` are denied as folders, patterns such as `**/.env` are denied under the project roots. This is enforced by Codex's sandbox, not by asking the model: a script that tries to open a denied file gets `Operation not permitted` (checked by `npm run test:live`). With `strict_read=true` the profile denies the whole disk (`:root`), then allows the system minimum (`:minimal`) and the project (read, or write for write calls): files outside `cwd` are refused by the sandbox (checked live). Without it, other files outside `cwd` stay readable. Codex older than 0.180 has no permission profiles: Brighella then falls back to `-s read-only` / `-s workspace-write`, under which Codex can read any file this user can read; `brighella doctor` tells you which case you are in. (Wrapping Codex in a second macOS sandbox is not an option: it breaks Codex's own sandbox.)
- **Claude** is started with `--permission-prompts none`, so anything that would need a prompt is refused. `deny_paths` (by default `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.config/gcloud`, `~/.azure`, `~/.kube`, `~/.docker/config.json`, `~/.netrc`, `.env` files, `*.pem`, `*.key`) is passed as permission deny rules. With `strict_read=true`, reads are limited to `cwd`.

- **Gemini (Antigravity CLI)** is started with per-session settings (`--settings`, never saved; your own settings stay in force underneath). In headless mode an action that would need a permission prompt ends the run with no answer, so every refusal is an explicit deny rule (deny rules beat allow rules and apply in every mode). Read-only calls deny `write_file(*)` and `command(*)`; reads anywhere are allowed except `deny_paths`. agy rules have no globs and no `~`: home paths are expanded, and patterns such as `**/.env` are matched against the files present in `cwd` when the call starts. Outside `cwd`, only the denied folders and absolute paths are refused, not these name patterns. Exact names (`.env`) and the usual variants of `.env.*` (`.env.local`, `.env.production`...) are also denied in every folder of `cwd` where they do not exist yet, so a file created during the call is covered (checked live). Wildcard patterns such as `*.pem` cannot be listed in advance; in write calls the terminal sandbox still blocks `.env` and `~/.ssh` for shell commands. `mcp(*)` is denied, so the called agent cannot call back.

- **Mistral (Vibe CLI)** has **no OS sandbox**. Its limits are enforced by the Vibe CLI itself, so they hold only as long as Vibe enforces them. That is why `mistral.enabled` is `false` by default and `setup` presents it as such. Brighella writes a strict configuration for each call, in a temporary `VIBE_HOME`:
  - no shell tool is ever allowed (`bash`, `git_bash`, `powershell` and their helpers), nor subagents, MCP servers or connectors;
  - `outside_workdir = "deny"`: the file tools refuse any path outside `cwd`, symbolic links included;
  - `deny_paths` are the denylist of every file tool;
  - read-only calls refuse `write_file` and `edit`; web tools are refused unless `web_search=true`;
  - the folder is not trusted, so a `.vibe/config.toml` inside a project cannot loosen any of this;
  - from your own Vibe settings, only the model, provider and certificate settings are kept. `VIBE_*` environment variables are not passed on. Telemetry is off.

  All of this was checked live with Vibe 3.2.9 (`npm run test:live`), also through Vibe's `run_typescript` tool. Vibe's own sandbox option is experimental and not used. How you signed in (`auth_mechanism.json`, and `~/.vibe/.env` if you have one) is copied for the time of the call; sessions are kept in the state folder.

- **Grok (Grok Build CLI)** runs under its own OS sandbox (Seatbelt on macOS, Landlock and bubblewrap on Linux), with a profile written by Brighella and based on Grok's `strict`. It is off by default. On Windows it has no sandbox, so Brighella refuses to call it.
  - `deny_paths` and, on macOS, `~/Library` are refused by the kernel, for reads and writes. Files outside `cwd` are refused too. The system folders that `strict` leaves open (`/etc`, `/tmp`...) are refused by rules, symbolic links included. If `cwd` is itself inside one of them, a read elsewhere ends the run.
  - Tools are an allowlist: reading tools, edit tools with `write=true`, web tools with `web_search=true`. No shell, subagent or MCP tool.
  - It runs with a `GROK_HOME` of Brighella's own, so none of your Grok settings, hooks, plugins or MCP servers is loaded, nor those of Claude Code and Cursor, which Grok imports by default. The project folder is not trusted. `GROK_*` variables are not passed on; telemetry and trace upload are off.
  - Your sign-in file stays in `~/.grok` and is never copied. The Grok process can read it, its tools cannot.
  - Checked live with Grok 1.0.116 on macOS. The Linux sandbox has not been checked by us.

- **Copilot (GitHub Copilot CLI)** has **no OS sandbox** for its file tools: limits hold only as long as the Copilot CLI enforces them. It is off by default.
  - Tools are an allowlist: `view` and `glob`, plus edit tools with `write=true` and `web_fetch` with `web_search=true`. No shell, subagent or MCP tool, and the CLI is told not to start any process.
  - Paths outside `cwd` are refused, symbolic links and the temporary folder included. `deny_paths` are deny rules, which win over every other rule.
  - It runs with a `COPILOT_HOME` of Brighella's own: no setting, plugin or MCP server of yours is loaded, and the project folder is not trusted. Only the name of the signed-in account is copied; the token stays in the system keychain.
  - Checked live with Copilot 1.0.129 on macOS.

## What each agent can change

- Read-only calls (the default): no file changes. Codex runs under its `:read-only`-based profile (`-s read-only` on older Codex). Claude only has Read, Grep and Glob.
- `write=true`: Codex runs under its `:workspace`-based profile (`-s workspace-write` on older Codex), writes limited to `cwd`, network off. Claude gets Edit and Write with `acceptEdits`, which accepts edits inside `cwd` only. Claude gets no shell.
- Gemini: read-only calls deny every write and command. `write=true` uses `accept-edits` (edits inside `cwd`), `allowNonWorkspaceAccess=false` (a write outside `cwd` needs a prompt, which ends the run before anything is written) and the terminal sandbox (`proceed-in-sandbox`: no network, workspace writes only); `unsandboxed(*)` is denied.
- Mistral: read-only calls disable `write_file`, `edit` and every shell tool. `write=true` allows file edits inside `cwd` (`outside_workdir = "deny"`), still without shell.
- Grok and Copilot: read-only calls have no edit tool, and Grok's sandbox profile refuses writes. `write=true` allows file edits inside `cwd`, still without shell.
- `patch=true` and `worktree=true`: the agent works in an isolated copy under the state folder, never in your folder, and gets no lock on it.
  - In a git repo, the copy is a git worktree checked out at a commit of your folder's current state. Uncommitted and untracked files are included; ignored files such as `node_modules` or `.env` are not.
  - Outside git (patch only), the copy is a plain copy of the folder, without `node_modules` and the like, and without the files whose names match `deny_paths` (`.env`, `*.pem`, `*.key`...).
  - A folder inside the repository that `deny_paths` names is not protected in a copy, whose path is different: the call is refused when the copy would hold its files.
  - A copy with symbolic links pointing outside the folder is refused: the agent could reach your files through them.
  - A patch copy is deleted after the call. A worktree is kept for you (its branch `brighella/<job>` stays) and removed after `retention_days`.
  - Nothing is applied to your folder unless you apply the patch or take the commit yourself.
- A session is continued read-only unless `write=true`, and only in its own folder when it was a write session. Codex and Grok keep the rights a session was created with: Brighella refuses to continue one of their write sessions, or one it does not know, without `write=true`.
- `ask_team` never edits your folder: read-only calls, or patch copies for a race. In a debate, the answers of an agent are given to the others as material to judge, but a model can still be influenced by what it reads.
- A jury reads or makes patches, never edits your folder. A relay that writes works in a worktree. The checker of `expect` is read-only, but what it writes about a missing point is given back to the agent that does the work, as a hint to verify.
- `review_by` and the automatic review: the reviewer is always called read-only.
- `fallback`: a task moves to another agent only when the first one changed nothing, files ignored by git included (`node_modules` and the like are not looked at).
- Brighella runs git itself, outside the agents' sandbox, for checkpoints, patches and worktrees. Hooks, `core.fsmonitor`, signing, external diff tools and the filters of the repository's own configuration are turned off. Filters of your global git configuration (git-lfs) still run.
- A relay that waits for you, or that was cut, keeps its state (the request, the results of its steps) in the state folder until it ends, and at most `retention_days`, `keep_prompts=false` included. With `keep_prompts=false`, a relay whose step failed counts as ended: it cannot go on. `approve_plan` stops the relay, but the agent that leads is the one that passes on your answer: it is told to wait for you, and nothing proves that it did. Only `brighella resume` and the watch page come from you directly.
- If your settings cannot be read, calls are refused instead of using the defaults.
- Brighella never uses `--dangerously-bypass-approvals-and-sandbox`, `bypassPermissions` or `--dangerously-skip-permissions`.
- `setup` asks the security questions (profile `careful`, `balanced` or `open`, then each setting if you want) and writes your answers to the settings file. Without a terminal it keeps your current settings and says so.
- `setup` pre-approves Brighella's tools in Codex (`codex exec` has no human to approve them) and adds `mcp(brighella/*)` to Antigravity's allow rules. They run with the limits above.

## The chat of the watch page

The **Chat** tab reads the conversations your CLIs keep on this machine, and can start a call in one of them. So the address of the page gives more than before to whoever holds it: your conversations, and your quota.

- `chat` is `ask` by default: nothing is read until you agree on the page. `off` turns it off, and the page cannot turn it back on.
- Brighella does not copy your conversations. It keeps which ones it started, with a title taken from your first words, and the settings of a Codex conversation until they are put back. Your messages sent from the page, and their answers, are kept like any job (`keep_prompts`, `retention_days`).
- No MCP tool gives access to the chat. An agent still cannot continue a Codex or Grok session it does not know.
- A message is read-only unless you choose **Can edit files**, even in a conversation whose own rights are wider, and has the limits of any other call. For Codex, that means changing the settings of the conversation for the time of the message, then putting them back through Codex's own server. When Brighella cannot read these settings, or when they use a profile of your own, it does not write in the conversation. If they could not be put back, the page says so.
- Vibe and Copilot get the same limits as in other calls, on your own conversations. For your own Grok conversations, Grok refuses Brighella's sandbox, so the page warns you and asks you to accept, once for each. The tools stay limited by Grok's rules (no shell, no edit unless you allow it, `deny_paths` refused), but nothing in the system stops them if a rule fails, and your own Grok settings and hooks are loaded.
- A conversation passed to another AI is presented to it as something to know, not to obey. A model can still be influenced by what it reads.
- Brighella does not write in a conversation it sees open elsewhere. When it cannot tell, it asks. A window you open at the very moment a message leaves can still miss it.

- What you attach is copied in the state folder and deleted after `retention_days`. The names in `deny_paths` are refused, but only the name is looked at: Brighella does not search a file for secrets.
- The search reads the conversations on your disk and sends nothing.

### Scheduled tasks

They call an AI when nobody is watching, so they get less than a message you send:

- Only the page and `brighella tasks` can make, change or start one. No MCP tool can. An agent that leads with the right to run any command could still do it, as it could with `cron`.
- They read, or propose a change made on a copy, which waits for your **Apply**. They never write in the folder and never get your MCP servers or skills.
- What a task reads (commits, web pages) can hold instructions meant for the AI. Read a proposed change before you apply it.
- While one is on, the watch page stays in the background, and a new session of a CLI starts it again. Pause or remove the tasks to go back to a page that stops by itself.

### Your tools and skills

**Use my tools and skills** lets the AI act outside the folder, with your MCP servers. It is off for each new conversation, and gives only what you tick.

- The agents reach the page at `/mcp` on 127.0.0.1, with a key made for one message, which stops working when the message ends. A request from a web page is refused. The key is passed in a private file or an environment variable, never on a command line.
- A tool that its server does not declare as read-only waits for your yes on the page, with what it will be given. Brighella believes this declaration: only tick servers you trust. An action the agent has stopped waiting for is dropped, not done later. A yes for a conversation is for that tool of that server, as it is set up now.
- Read what you accept. A page or a mail the AI has read can contain instructions meant to make it use your tools, and **Allow in this conversation** covers the next uses of that tool, whatever they contain.
- The servers run with your rights, as they do in your CLIs, not in the sandbox of the agent. Brighella never offers itself as a tool there.
- Brighella does not read, copy or pass on any sign-in kept by a CLI. The services you signed in to through Claude Code are used by Claude Code. It then asks through the page, unless your own Claude Code settings already allow the tool; the settings of the project are not loaded.
- The page gets the names of your servers, not their commands, addresses or keys.
- The log keeps which tool was used, not what it was given.

## The bench and its test commands

`brighella bench` can judge an agent's work by running a command you wrote, such as `npm test`. **That command runs code an agent wrote, on your machine, outside the agent's sandbox**, with your rights and your network. So:

- It is off by default (`bench_commands`). No MCP tool can start the bench, add a task or change this setting, and the watch page cannot add or approve a command.
- You approve each command in a terminal, where it is shown: a piped answer is refused. If the command, its folder or its time limit changes, it does not run until you approve it again.
- It runs in a throwaway copy of the project, with a time limit, and without the environment variables whose name looks like a key, token or password. The files you `--protect` are put back as they were first, so an agent cannot pass by editing the tests.
- The copy is not a sandbox: the code can still read your files and reach the network. Use it on projects and tasks where you would run the agent's code yourself.

An agent with write access to your settings folder could change all of this. Brighella gives none: agents write inside `cwd` only. Do not use your settings folder as `cwd`. The agent that leads is different: it has the rights you gave it in its own CLI, and Brighella cannot limit them. If it may run any command, it can also run `brighella`.

## Project memory

It is kept in your settings folder, not in the repository, so a project you clone cannot bring instructions of its own through it. With `memory_suggest` (off by default), an agent can propose a line. It is shown to you and sent to no agent before you accept it: read it first, since what an agent proposes can come from a file it read.

## Windows

Brighella's own protections (deny rules, permission profiles, folder lock, checkpoints, loop guard, cancellation of the whole process tree with `taskkill /T`) work the same on Windows. The sandboxes belong to the CLIs: Codex's Windows sandbox and Antigravity's terminal sandbox (Windows 11 24H2 with the August 2026 update or later) only apply where those CLIs support them. `brighella doctor` shows whether Codex's permission profile is active; where a sandbox is missing, the deny rules still apply to the agents' file tools.

File modes do not exist there: the state folder is private because it sits in `%LOCALAPPDATA%`, which Windows keeps for your account. Keep that in mind if you move it with `BRIGHELLA_STATE_DIR`.

## Other protections

- The automatic review (off by default) is a hook that runs when Claude Code ends a turn. What the reviewer writes is given to Claude, which may then edit files with the rights your session has. So text hidden in a repository could try to influence Claude through the reviewer, as it could directly. Nothing is reviewed inside an agent called by Brighella.
- Loop guard: an agent started by Brighella cannot call back through Brighella (`max_depth`, checked through an environment variable and the process tree).
- `brighella watch` listens on 127.0.0.1 only, on a random port, behind a random token in the URL, and checks the `Host` header (DNS rebinding). Its actions (stop, replay, apply, undo, go on with a relay, bench, memory, rating, chat, scheduled tasks) also need the token in a header and the page's own `Origin`, so another site cannot press them. The page loads nothing from outside, and what agents wrote is shown as text. Anyone who has the full address of the page and can reach it, so a program running as you, can use it until `brighella watch` stops: closing the tab is not enough. The browser is started with an address that works once and for a minute, because other accounts of the machine can read command lines. On a machine shared with people you do not trust, one of them could still be faster than your browser, which then shows "This address works only once": stop that page, or set `open_dashboard` to `never`.
- That page opens by itself once, at your first call (`open_dashboard`: `once`, `always` or `never`). It then runs in the background, and stops after about ten minutes without a tab and without a job started from it, unless a scheduled task is on. Its address, token included, is kept in `watch.json` in the state folder, readable by your user only (on Windows, see above), so that every conversation opens the same page. This file is refused to every agent and left out of its copies, like the paths of `deny_paths` and with the same limits. It does not open when Brighella sees a CI machine, a remote session, a Linux without a display, or an agent called by another; it relies for this on the variables your CLI passes to its MCP servers.
- **Apply** runs `git apply` on the patch of that job in the folder it was made from, only when every file it touches is exactly as it was when the job started. **Undo** asks the same of the files it left. **Replay** never edits your folder: a call that did is replayed as a patch.
- The log holds metadata only (time, duration, exit code, options, token usage), never prompts or answers. The state folder is readable by your user only. Full answers are stored there for `get_job`, with what each job was asked (`keep_prompts=false` turns this off) and its steps. All of it is deleted after `retention_days`.
- Notifications (off by default) give the agent and the result, never the task. On Windows they go through Windows PowerShell, with a fixed script; the text is never part of it.
- The edit hook (`setup --hook`) is a safety net, not a sandbox. It covers the masters' edit tools, not files written by shell commands, and lets the edit through if it fails. Codex runs it only once you trusted it with `/hooks`; `brighella doctor` tells you when it is not trusted.
- `setup` backs up every file it edits (`*.bak-brighella`): Claude Code's `settings.json`, Codex's `config.toml` and `hooks.json`, Antigravity's `mcp_config.json`, `settings.json` and `hooks.json`. It only touches its own entries.

## Reporting a vulnerability

Please open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability") rather than a public issue.
