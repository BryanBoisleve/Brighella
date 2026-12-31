# Adding another agent CLI

Brighella talks to each agent CLI through an **adapter**: one file in `src/agents/` that knows how to start that CLI in headless mode, keep it inside Brighella's safety rules, and read its output. The server, the locks, checkpoints, patch and worktree modes, jobs, `ask_all`, `ask_swarm`, `review_job`, fallback, settings and setup do not depend on any particular CLI.

The existing adapters are the reference: `src/agents/claude.mjs` (Claude Code), `src/agents/codex.mjs` (Codex CLI), `src/agents/gemini.mjs` (Google Antigravity CLI) and, as called agents only, `src/agents/mistral.mjs` (Mistral Vibe CLI), `src/agents/grok.mjs` (Grok Build CLI) and `src/agents/copilot.mjs` (GitHub Copilot CLI).

## What a CLI needs

A CLI can become a Brighella agent if it has:

1. a **headless mode** that takes a prompt and exits (`-p`, `exec`, `--print`...);
2. **machine-readable output**, ideally a JSON event stream (one object per line), with a session id and the final answer;
3. a way to **stay read-only** by default and to **write only inside the working folder** when `write=true`, without asking a human (headless mode has nobody to answer prompts);
4. a way to **turn off its MCP servers** (or deny MCP tools) for the called agent, so it cannot call back through Brighella;
5. ideally, **session resume** by id, and a way to deny sensitive paths.

If one of 3 or 4 is missing, do not add the CLI. If the CLI has both but no OS sandbox behind them, like Mistral Vibe and Copilot, keep it off by default (`byAgent` on `enabled` and `OPT_IN` in `src/config.mjs`) and say so in its description, in `setup` and in `SECURITY.md`.

## The adapter interface

An adapter is a default-exported object:

| Field | What it is |
|---|---|
| `id` | Short agent id, used in settings sections (`<id>.<setting>`), e.g. `"codex"`. |
| `label` | Display name, e.g. `"Codex"`. |
| `tool` | MCP tool name, `"ask_<id>"`. |
| `binName` | Executable name looked up in PATH (with PATHEXT on Windows). |
| `binSetting`, `envBin` | Setting (`<id>_bin`) and env var (`BRIGHELLA_<ID>_BIN`) that override the path. Add the setting to `SCHEMA` in `src/config.mjs`. |
| `fallbackBins()` | Optional: extra places to look (e.g. where an installer puts the binary). |
| `description` | Tool description shown to the master. Say plainly what the agent can read, write and run. |
| `extraSchema` | Extra tool parameters (`effort`, `model`, ...). `effort.enum` is required: it is checked against `max_effort`. |
| `capabilities(bin)` | Run `--help` once (cache it per binary) and return which options exist. Every option you use in `build` must be guarded by a capability, so a CLI update degrades instead of breaking calls. Use `spawnSyncBin` from `src/proc.mjs` (Windows shims). |
| `build(o, caps)` | Return the argument list. `o` has `prompt`, `cwd`, `write`, `webSearch`, `sessionId`, `effort`, `model`, `subagents`, `denyPaths`, `strictRead`, `maxBudgetUsd`, `maxTurns`, `timeLimitS`, and `outFile` / `outDir` (paths in a per-call temp folder you may use). Throw when the installed CLI cannot apply the restrictions. |
| `env(o)` | Optional: extra environment variables for the child process. |
| `parse(line, st)` | Called for each stdout line. Fill `st.sessionId`, `st.final`, `st.usage`, `st.error`. Return a short progress message (a tool being used, or the last words of the answer), or `null`. Never throw. |
| `afterRun(st, r)` | Optional: after exit; `r` has `code`, `stderr`, `timedOut`, `cancelled`. Use it to turn a known failure into a clear `st.error`. |
| `finalText(st, outFile)` | The final answer. |
| `usageText(st)` | One line for the answer footer (tokens, cost). The `st.usage` object is also logged and summed by `brighella usage`. |
| `isQuotaError(text, st)` | Optional: whether a failure is a quota or rate limit, which triggers `fallback`. The default recognises the usual messages. |
| `enforcesDenyPaths(caps)` | Whether `deny_paths` is actually enforced with this version. |
| `levelModel(level)` | Optional: the model of `quick` and `deep` calls, or `null` for the CLI's default. |
| `defaultModel()`, `effortUsed(o, caps)` | Optional: what to show when the CLI does not report its model, or does not always take the effort. When it does report them, set `st.model` and `st.effort`. |
| `openArgs(o, caps)` | Optional: arguments that open a session in the CLI's interactive mode, for `brighella open`. |
| `beforeResume(bin, id, caps)`, `archive(bin, id, caps)` | Optional: keep called sessions out of the user's session list, and bring one back before it is continued. |
| `resumeKeepsWrite` | Optional: `true` when the CLI keeps the rights a session was created with (Codex, Grok). Such a write session is only continued with `write=true`. |
| `models()` | Optional: the models to offer on the page, or a promise of them. Without it, the user types the name. |
| `pdf` | Optional: `true` when its reading tool opens PDF files anywhere on the disk. |
| `readsAnywhere` | Optional: `true` when it can read files outside its folder. Files attached in the chat that do not fit in the message are then given by their path. |
| `profileOnResume`, `restoreSettings(...)` | Optional: the CLI takes new rights when a conversation goes on, and how to put its own settings back afterwards (Codex). |
| `images` | Optional: how it sees an image. `"option"`: `build` passes `images` to the CLI; `"read"`: its reading tool opens any path; `"cwd"`: only inside the folder. Without it, `images` is refused. |

The child process gets `BRIGHELLA_DEPTH` (loop guard) and `BRIGHELLA_JOB` (lets the lock hook recognise the agent's own edits); keep the inherited environment otherwise.

## Wiring it in

1. `src/agents/<id>.mjs`: the adapter.
2. `src/agents/index.mjs`: add it to `AGENT_LIST`, and to `MASTERS` if Brighella can be registered in that CLI. The server, `ask_all`, `ask_swarm`, setup and doctor read these lists.
3. `src/config.mjs`: add `<id>` to `AGENTS` and `LABELS`, the `<id>_bin` setting, and the agent to the `agents` list of any setting that applies to it.
4. `src/setup.mjs`: add its name to `NAMES`. For a master, also add a block that registers Brighella as an MCP server in that CLI as a **master** (`serve --self <id>`), with a tool timeout of at least `max_timeout_s + 60` and, if the CLI asks before running MCP tools, a pre-approval for Brighella's tools only. Back up every file you edit and make `uninstall` restore it exactly (see `restoreJson`). If the CLI has a PreToolUse hook, install `brighella hook` with `--hook` and teach `src/hook.mjs` its payload.
5. `src/doctor.mjs`: version, sign-in status and registration checks; add the tested version to `TESTED`, and for a called-only agent its entries in `INSTALL` and `SIGN_IN`.
6. Tests: a fake CLI in `test/fakes/<binName>` (plus `<binName>.cmd` for Windows) that answers `--help`, `--version` and the headless mode with the same event format as the real one, and supports the `FAKE_*` variables the other fakes support. Add the tool to the loops in `test/protocol.test.mjs`, `test/lock.test.mjs` and `test/run.test.mjs`, and add a test for the arguments `build` produces in read-only and write mode.
   For the chat of the watch page, add the agent to `SOURCES` in `src/chat-sources.mjs`: how to list its conversations, read their messages, tell whether one is open, and the command that opens it. Without that it simply is not in the chat.

   For the user's tools in the chat, `o.chat.tools` holds `{ url, token, names }`: give the CLI this one MCP server (HTTP, with `Authorization: Bearer <token>`), named `brighella_tools`, and allow the tools in `names` only. The key must not be on the command line. The CLI must wait 15 minutes for a tool; if it cannot, add it to the short ones in `sliceOf` (`src/gateway.mjs`).
7. `test/live.mjs` (or `test/live-called.mjs` for an agent that is only called): add the agent to the live pairs, including the "read-only call cannot write" and "sensitive files are denied" steps. Run `npm run test:live`: a new adapter is not done until these pass with the real CLI.
8. Docs: README (which agents), `docs/REFERENCE.md` (requirements, the table of what the called agent may do), `docs/INSTALL.md`, `SECURITY.md`.

## Checking the safety rules

Before trusting a new adapter, check live, with a canary file and a script the model cannot see coming (a symlink, a Python `open()`), that:

- a read-only call cannot create or change a file;
- a write call cannot write outside `cwd`;
- a denied path is refused by the CLI itself, not just avoided by the model;
- shell commands, if any, run without network;
- the called agent has no MCP tools.

`test/live.mjs` does this for the existing agents; copy its steps.
