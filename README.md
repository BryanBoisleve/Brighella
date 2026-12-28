# Brighella

**Your AI coding agents, working as a team.** Claude Code, Codex and Gemini can ask each other for a second opinion, share out the work and review each other's code, without leaving the terminal and with the subscriptions you already have.

[![CI](https://github.com/BryanBoisleve/Brighella/actions/workflows/ci.yml/badge.svg)](https://github.com/BryanBoisleve/Brighella/actions/workflows/ci.yml) [![Node 20+](https://img.shields.io/badge/node-20%2B-2f7d4f)](package.json) [![No dependencies](https://img.shields.io/badge/dependencies-0-2f7d4f)](package.json) [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Get started](#get-started) · [What you can ask](#what-you-can-ask) · [Safety](#safety) · [Reference](docs/REFERENCE.md) · [Version française](README.fr.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/watch-dark.png">
  <img src=".github/assets/watch-light.png" alt="The Brighella watch page: a Codex job and a swarm of three agents running with stop buttons, recent jobs, and usage per agent" width="100%">
</picture>

<sub>`brighella watch` follows every agent of every conversation, live, with a stop button. Shown with sample data.</sub>

## Why

One model has blind spots, and it rarely finds them by rereading itself. You may well pay for two or three AI plans, and only ever use one at a time. Brighella connects them:

- **A real second opinion.** Another model family reads the same code and tells you where it disagrees.
- **More done at once.** Hand out the tests, the refactor and the bug hunt, each to a different agent.
- **Work that goes on.** When one agent hits its quota, the task can move to the next one.

You stay in your favourite CLI. It is the one that calls the others.

## Get started

You need [Node.js 20+](https://nodejs.org) and at least two of [Claude Code](https://docs.claude.com/en/docs/claude-code), [Codex CLI](https://github.com/openai/codex) and [Google Antigravity CLI](https://antigravity.google) (Gemini), signed in. macOS, Linux and Windows.

```sh
npx github:BryanBoisleve/Brighella#semver:x setup --hook
```

Setup asks a few security questions, connects the CLIs it finds, and tells you what is left to do: reopen your CLIs, and approve one hook in Codex.

**Or let your agent install it.** Paste this into Claude Code, Codex or Antigravity:

> Install Brighella for me by following https://github.com/BryanBoisleve/Brighella/blob/main/docs/INSTALL.md

Then try it:

> Use ask_all to ask the other agents what could break in this project.

## What you can ask

Just say it in plain words. Your agent picks the right tool.

| You say | What happens |
|---|---|
| *"Ask Codex and Gemini if this migration is safe."* | Both read the code at the same time and answer side by side. |
| *"Have Codex fix this bug, as a patch."* | Codex works on a copy. You get a diff to apply, and your folder is not touched. |
| *"Let Claude write the tests, and have Gemini review them."* | Claude writes, Gemini reads the diff and answers KEEP, FIX or DISCARD. |
| *"Split these three tasks between the agents."* | They run in parallel. Several writing in the same git repo each get their own worktree. |
| *"Have them debate: should this return null or throw?"* | Each one answers, reads the others, and says what it keeps or changes. |
| *"Race them on this bug, as a patch."* | All start at once. The first diff wins, and the others are stopped. |
| *"Ask Codex, and fall back to Gemini if it is out of quota."* | The task moves on by itself if nothing was changed, and the answer says so. |

A real answer, from Claude Code asking the two others *"what is the main risk of running an AI coding agent without a sandbox?"*:

> **Codex:** It could access sensitive data or make harmful changes to your system without sufficient isolation.
>
> **Gemini:** It can accidentally or maliciously execute arbitrary commands that damage your system, delete files, or expose sensitive data and credentials.

## Features

- **Any of the three can lead.** Claude Code, Codex and Antigravity each get the others as tools, and sessions can be continued.
- **Panels and swarms:** `ask_all` for one question to everyone, `ask_swarm` for many tasks at once.
- **Races and debates:** `ask_team` for the fastest good answer, or for agents that answer each other.
- **The right model for each task:** `quick`, `standard` or `deep` sets the model and effort, and every answer shows what was used.
- **Roles:** `reviewer`, `security`, `tester`, `skeptic` and more, or your own in a text file.
- **Commands in Claude Code:** `/brighella:ask`, `/brighella:review`, `/brighella:debate`, `/brighella:race`, `/brighella:patch`, `/brighella:split`, `/brighella:jobs`.
- **Three ways to edit:** in your folder with an undo command, as a patch, or on a separate git branch.
- **Cross review:** on demand, or automatically after every change.
- **Live page and numbers:** `brighella watch` to follow and stop jobs, `brighella usage` for calls, failures, time, tokens and models per agent.
- **Your limits:** calls per hour and per day, reasoning effort, tasks at once, forbidden paths.
- **Light:** no dependencies, no server to host, no account to create.

## Safety

Letting agents call agents only makes sense if they cannot make a mess.

- **Read-only by default.** An agent edits only when asked to, and only inside the folder it was given.
- **Secrets stay closed.** `.env` files, SSH and cloud keys are refused to every agent (Codex: 0.180 or newer; Gemini: `.env` files inside the folder it works in).
- **No collisions.** Two agents called through Brighella never write in the same folder at the same time, even from two conversations: the second one waits.
- **Undo.** In a git repo, a snapshot is taken before each call that edits your folder, and the answer gives the command to go back.
- **No loops.** A called agent cannot call others in turn.

What an agent reads goes to its own provider, as when you use its CLI directly. The exact guarantees and limits of each one are in [SECURITY.md](SECURITY.md).

## Which agents

| | Leads | Can be called | |
|---|---|---|---|
| Claude Code | yes | yes | |
| Codex CLI | yes | yes | |
| Google Antigravity (Gemini) | yes | yes | |
| Grok | no | yes | Off by default. OS sandbox. macOS and Linux. |
| GitHub Copilot | no | yes | Off by default: its limits are enforced by the Copilot CLI, not by an OS sandbox. |
| Mistral Vibe | no | yes | Off by default: its limits are enforced by the Vibe CLI, not by an OS sandbox. |

Turn one on with `npx github:BryanBoisleve/Brighella#semver:x config set grok.enabled true` (or `copilot`, `mistral`).

Another one in mind? [docs/ADAPTERS.md](docs/ADAPTERS.md) explains how to add it.

## Questions

**Does it cost anything?** Brighella is free and open source. Calls count against the quota of the plans you already have. No API key is needed: each CLI uses your own sign-in.

**Does it send my code somewhere?** Brighella itself sends nothing. It starts the official CLIs on your machine, and each one talks to its own provider.

**Can I change my mind?** `npx github:BryanBoisleve/Brighella#semver:x config security` asks the questions again. `npx github:BryanBoisleve/Brighella#semver:x uninstall` removes everything and restores the files it edited.

## Documentation

- [Reference](docs/REFERENCE.md): every parameter, setting and file, updates
- [Security](SECURITY.md): what each agent can read, change and send
- [Installation guide for AI agents](docs/INSTALL.md)
- [Adding another agent](docs/ADAPTERS.md)
- [Changelog](CHANGELOG.md)

## Contributing

Bug reports, ideas and new adapters are welcome in the [issues](https://github.com/BryanBoisleve/Brighella/issues). If Brighella is useful to you, a star helps others find it.

```sh
npm test            # fake CLIs, no quota used
npm run test:live   # the real CLIs, uses a little quota
```

CI runs on Linux and Windows (Node 20 and 22). macOS is tested locally, and by a separate weekly workflow.

## License

MIT. Brighella is not affiliated with Anthropic, OpenAI, Google, xAI, GitHub or Mistral AI. Claude and Claude Code are trademarks of Anthropic; Codex and ChatGPT are trademarks of OpenAI.
