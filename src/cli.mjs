// Command line entry point.
import { join } from "node:path";
import { prompter } from "./prompt.mjs";
import { MASTERS } from "./agents/index.mjs";
import { VERSION, configFile } from "./paths.mjs";
import { SCHEMA, AGENTS, LABELS, effective, getSetting, setSetting, resetSetting, resetAll, parseKey, ConfigError } from "./config.mjs";

const HELP = `Brighella ${VERSION}: Claude Code, Codex CLI and Antigravity (Gemini) as each other's agents over MCP, plus Mistral (Vibe CLI) as an agent.

Usage: brighella <command>

  setup [--only claude|codex|gemini] [--hook|--no-hook] [--dry-run]
        [--profile careful|balanced|open] [--yes] [--wizard] [--auto-review|--no-auto-review]
                     Register Brighella in each installed CLI, with the tools of the other agents.
                     Asks the security questions in a terminal; --profile sets them without questions,
                     --yes keeps the current ones, --wizard asks even when input is piped.
                     --auto-review: another agent reviews what Claude Code changed, after each turn.
  doctor             Check versions, sign-in, registration, settings, locks.
  usage [--days N] [--json]   (alias: stats)
                     Calls, failures, timeouts, quota errors, durations, tokens and cost per agent, from the local log (default: 30 days).
  watch [--port N] [--no-open]
                     Local page with every job (all conversations): steps, answers, diffs to apply or undo, replay, ranking and usage.
                     It opens by itself once, at your first call (setting: open_dashboard).
  open <job> [--write]
                     Go on by hand with the session of a call, in the agent's own CLI (Codex: read-only unless --write).
  run <recipe> ["what it is about"] [--level quick|standard|deep]
                     Run a recipe in the current folder and print the answer.
  bench              Your own tasks, given again to each agent: which one does them best. add, run, show, remove, results, history.
  rate <job> good|bad|clear
                     Your own opinion of a finished job. It counts in the choice of ask_auto, in place of the reviews of that job.
  resume <job> ["what you say"] [--plan file]
                     Go on with a relay that waits for you, or that stopped. --plan: your version of its last step.
  memory             What every agent is told about the project of the current folder. add, edit, forget, accept, reject.
  tasks [run|on|off|remove <id>]
                     Your scheduled tasks. They are made on the page, and run by it.
  digest [--days N] [--json]
                     What went well, what failed and why, compared with the days before (default: 7).
  recipes [name]     The recipes, yours included.
  roles [name]       The briefs usable as role=<name>, yours included.
  uninstall [--only claude|codex|gemini]
                     Undo setup. Your settings file is kept.
  config             Interactive settings menu.
  config security [--profile careful|balanced|open]
                     The security questions of setup, again.
  config list [codex|claude|gemini|mistral|grok|copilot]
  config get <key>   Keys: <setting> (all agents) or codex.<setting>, claude.<setting>, gemini, mistral, grok or copilot.<setting>.
  config set <key> <value>
  config reset <key> | --all
  config path
  serve --self claude|codex|gemini   (or --expose ask_codex,ask_gemini)
                     Run the MCP server: --self publishes every other installed agent.
                     Run the MCP server (started by Claude Code or Codex, not by hand).
  hook               Claude Code PreToolUse hook (installed by setup --hook).

"codex.*" settings apply when Codex is the agent being called, "claude.*" for Claude, and so on for gemini, mistral, grok and copilot.
`;

function flag(args, name) { return args.includes(name); }
function opt(args, name) {
  const eq = args.find((a) => a.startsWith(`${name}=`)); // --only=claude
  const i = args.indexOf(name);
  if (!eq && i < 0) return undefined;
  const v = eq ? eq.slice(name.length + 1) : args[i + 1];
  if (!v || (!eq && v.startsWith("--"))) throw new ConfigError(`${name} expects a value`);
  return v;
}

function listSettings(agent) {
  const agents = agent ? [agent] : AGENTS;
  for (const a of agents) {
    const { values, sources, problems } = effective(a);
    console.log(`[${a}] when ${LABELS[a]} is the agent being called`);
    for (const [k, s] of Object.entries(SCHEMA)) {
      if (s.agents && !s.agents.includes(a)) continue;
      if (s.scope === "global" && a !== agents[0]) continue;
      console.log(`  ${k.padEnd(25)} ${JSON.stringify(values[k]).padEnd(22)} ${sources[k].padEnd(16)} ${s.desc}`);
    }
    for (const p of problems) console.log(`  ! ignored: ${p}`);
  }
}

async function interactive() {
  const rl = prompter();
  try {
    for (;;) {
      const sec = ((await rl.question("\nSection to edit: [g]lobal (all agents), [c]odex, c[l]aude, ge[m]ini, mi[s]tral, g[r]ok, co[p]ilot (the agent being called), [q]uit: ")) ?? "q").trim().toLowerCase();
      if (!sec || sec === "q") return;
      const section = { g: "global", c: "codex", l: "claude", m: "gemini", s: "mistral", r: "grok", p: "copilot" }[sec];
      if (!section) continue;
      const keys = Object.entries(SCHEMA).filter(([, s]) => (section === "global" || s.scope !== "global") && (section === "global" || !s.agents || s.agents.includes(section))).map(([k]) => k);
      for (;;) {
        const { values, sources } = effective(section === "global" ? null : section);
        console.log(`\n${section}:`);
        keys.forEach((k, i) => console.log(`  ${String(i + 1).padStart(2)}. ${k.padEnd(25)} ${JSON.stringify(values[k]).padEnd(22)} ${sources[k]}`));
        const n = ((await rl.question("Number to change (Enter to go back): ")) ?? "").trim();
        if (!n) break;
        const key = keys[Number(n) - 1];
        if (!key) continue;
        const s = SCHEMA[key];
        console.log(`${key}: ${s.desc}${s.values ? ` Values: ${s.values.join(", ")}.` : ""}${s.type === "list" ? " Comma-separated." : ""}`);
        const v = (await rl.question("New value (Enter to keep, \"reset\" for the default): ")) ?? "";
        if (!v.trim()) continue;
        const full = section === "global" ? key : `${section}.${key}`;
        try {
          if (v.trim() === "reset") { resetSetting(full); console.log("reset."); }
          else console.log(`set to ${JSON.stringify(setSetting(full, v))}.`);
        } catch (e) { console.log(`! ${e.message}`); }
      }
    }
  } finally { rl.close(); }
}

async function config(args) {
  const [sub, ...rest] = args;
  switch (sub) {
    case undefined: return interactive();
    case "path": return console.log(configFile());
    case "security": {
      const { wizard, applyProfile, summary } = await import("./wizard.mjs");
      const prof = opt(rest, "--profile");
      if (prof) { console.log(`Profile ${applyProfile(prof)} applied:\n${summary()}`); return; }
      await wizard({});
      return;
    }
    case "list": {
      if (rest[0] && !AGENTS.includes(rest[0])) throw new ConfigError(`use: config list [${AGENTS.join("|")}]`);
      return listSettings(rest[0]);
    }
    case "get": {
      if (!rest[0]) throw new ConfigError("use: config get <key>");
      const { section, key } = parseKey(rest[0]);
      const v = getSetting(rest[0]);
      const { values, sources } = effective(section === "global" ? null : section);
      return console.log(v === undefined ? `${JSON.stringify(values[key])} (${sources[key]})` : JSON.stringify(v));
    }
    case "set": {
      if (rest.length < 2) throw new ConfigError("use: config set <key> <value>");
      const v = setSetting(rest[0], rest.slice(1).join(" "));
      return console.log(`${rest[0]} = ${JSON.stringify(v)}`);
    }
    case "reset": {
      if (rest[0] === "--all") { resetAll(); return console.log("All settings reset to defaults."); }
      if (!rest[0]) throw new ConfigError("use: config reset <key> | --all");
      resetSetting(rest[0]);
      return console.log(`${rest[0]} reset to default.`);
    }
    default: throw new ConfigError(`unknown config command: ${sub}`);
  }
}

export async function main(argv) {
  const [cmd, ...args] = argv;
  try {
    switch (cmd) {
      case "serve": {
        const { BRIGHELLA_TOOLS_URL: url, BRIGHELLA_TOOLS_TOKEN: token } = process.env;
        if (url && token) return (await import("./tools-proxy.mjs")).proxyTools(url, token);
        const { serve } = await import("./server.mjs");
        return serve({ self: opt(args, "--self"), expose: opt(args, "--expose") });
      }
      case "hook": { const { hook } = await import("./hook.mjs"); return hook(); }
      case "review-hook": { const { reviewHook } = await import("./autoreview.mjs"); return reviewHook(); }
      case "setup": {
        const { setup } = await import("./setup.mjs");
        const only = opt(args, "--only");
        if (only && !MASTERS.includes(only)) throw new ConfigError(`--only expects one of ${MASTERS.join(", ")}`);
        return await setup({ only, autoReview: flag(args, "--auto-review") ? true : flag(args, "--no-auto-review") ? false : undefined, dryRun: flag(args, "--dry-run"), commands: flag(args, "--commands") ? true : flag(args, "--no-commands") ? false : undefined, hook: flag(args, "--hook") ? true : flag(args, "--no-hook") ? false : undefined,
          profile: opt(args, "--profile"), yes: flag(args, "--yes"), wizard: flag(args, "--wizard") });
      }
      case "uninstall": {
        const { uninstall } = await import("./setup.mjs");
        const only = opt(args, "--only");
        if (only && !MASTERS.includes(only)) throw new ConfigError(`--only expects one of ${MASTERS.join(", ")}`);
        return uninstall({ only });
      }
      case "open": {
        const { open } = await import("./open.mjs");
        process.exitCode = await open(args.find((x) => !x.startsWith("-")), { write: flag(args, "--write") });
        return;
      }
      case "run": {
        const lv = opt(args, "--level");
        const [name, ...words] = args.filter((x, i) => !x.startsWith("--") && args[i - 1] !== "--level");
        if (!name) throw new ConfigError('use: brighella run <recipe> ["what it is about"]');
        const { launch, installedAgents } = await import("./dispatch.mjs");
        const { cancelAll } = await import("./run.mjs");
        const r = launch(installedAgents(), "run_recipe", { name, input: words.join(" "), cwd: process.cwd(), level: lv, background: false }, { onProgress: (m) => console.error(`  ${m}`) });
        process.on("SIGINT", cancelAll); // stops the agents, then ends with the error
        console.log(await r.job.done);
        return;
      }
      case "resume": {
        const { parseArgs } = await import("./bench-cli.mjs");
        const o = parseArgs(args, { one: ["plan"] });
        const [id, ...words] = o._;
        if (!id) throw new ConfigError('use: brighella resume <job> ["what you say"] [--plan file]');
        const { launch, installedAgents } = await import("./dispatch.mjs");
        const { cancelAll } = await import("./run.mjs");
        const { readFileSync } = await import("node:fs");
        const r = launch(installedAgents(), "ask_team", { mode: "relay", resume: id, note: words.join(" "), plan: o.plan && readFileSync(o.plan, "utf8"), background: AGENTS.every((x) => effective(x).values.allow_background) }, { onProgress: (m) => console.error(`  ${m}`) });
        process.on("SIGINT", cancelAll);
        console.log(await r.job.done);
        return;
      }
      case "memory": { const { memory } = await import("./memory.mjs"); return await memory(args); }
      case "digest": { const { digest } = await import("./digest.mjs"); return digest(args); }
      case "rate": { const { rate } = await import("./ratings.mjs"); return console.log(rate(args[0], args[1])); }
      case "tasks": { const { tasksCli } = await import("./tasks.mjs"); return await tasksCli(args); }
      case "bench": { const { bench } = await import("./bench-cli.mjs"); return await bench(args); }
      case "recipes": {
        const { listRecipes, recipe } = await import("./recipes.mjs");
        if (args[0]) return console.log(JSON.stringify(recipe(args[0]), null, 2));
        const { dir, own, builtIn } = listRecipes();
        const line = (n) => { try { return `  ${n.padEnd(18)} ${recipe(n).description || ""}`; } catch (e) { return `  ${n.padEnd(18)} ! ${e.message}`; } };
        console.log(`Built-in:\n${builtIn.map(line).join("\n")}\nYours (${join(dir, "<name>.json")}):\n${own.map(line).join("\n") || "  none"}`);
        return;
      }
      case "roles": {
        const { listRoles, roleText } = await import("./roles.mjs");
        const { dir, own, builtIn } = listRoles();
        if (args[0]) { const t = roleText(args[0]); if (!t) throw new ConfigError(`unknown role ${args[0]}`); return console.log(t); }
        console.log(`Built-in: ${builtIn.join(", ")}\nYours: ${own.join(", ") || "none"} (text files, ${join(dir, "<name>.md")})\nSee one with \`brighella roles <name>\`.`);
        return;
      }
      case "usage": { const { usage } = await import("./usage.mjs"); return usage(args); }
      case "doctor": { const { doctor } = await import("./doctor.mjs"); process.exitCode = await doctor(); return; }
      case "config": return await config(args);
      case "stats": { const { usage } = await import("./usage.mjs"); return usage(args); }
      case "watch": {
        const { startWatch } = await import("./watch.mjs");
        const { firstTime, forgetPage, isThePage, onePage, openBrowser, runningPage, savePage } = await import("./dashboard.mjs");
        const port = Number(opt(args, "--port") || 0), auto = flag(args, "--auto"), asked = flag(args, "--asked"), open = !flag(args, "--no-open");
        if (open) firstTime(); // the user knows the page now
        const { tasksOn } = await import("./tasks.mjs");
        // One page for everybody, unless a port or a page without a browser is asked for.
        const begin = async () => { const x = await startWatch({ port, open, auto: auto && !asked }); savePage(x); return x; };
        let w = await onePage(begin);
        if (!w && open && !port) {
          const live = await runningPage();
          if (live) {
            const link = await live.link(auto && !asked);
            if (link) openBrowser(link);
            console.log(`Brighella watch is already running: ${live.url}`);
            return;
          }
        }
        w ||= await startWatch({ port, open, auto: auto && !asked }); // its own page: the shared one keeps its place
        // Replayed jobs run in this process: stop their agents and free their folders on the way out.
        const { cancelAll, listJobs } = await import("./run.mjs");
        const { killAll, anyRunning } = await import("./proc.mjs");
        const { releaseAllLocks } = await import("./lock.mjs");
        process.on("exit", forgetPage);
        let closing = false;
        const stop = async () => {
          if (closing) return;
          closing = true;
          cancelAll(); killAll();
          for (const t0 = Date.now(); anyRunning() && Date.now() - t0 < 3000;) await new Promise((r) => setTimeout(r, 50));
          if (anyRunning()) killAll("SIGKILL");
          await new Promise((r) => setTimeout(r, 100));
          releaseAllLocks();
          process.exit(0);
        };
        for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, stop);
        if (auto) {
          // Nobody started it by hand: it ends by itself, ten checks in a row without a tab that asks
          // for anything, and without a job started from the page. Checks and not minutes: after the
          // computer slept, the tab gets the time to ask again.
          const every = Number(process.env.BRIGHELLA_WATCH_CHECK_MS) || 60_000;
          let seen = w.asked(), idle = 0;
          setInterval(() => {
            const busy = w.asked() !== seen || (tasksOn() && isThePage()) || anyRunning() || listJobs({ limit: Infinity, all: true }).some((j) => j.status === "running" && j.pid === process.pid);
            seen = w.asked();
            idle = busy ? 0 : idle + 1;
            if (idle >= 10) stop();
          }, every);
          return;
        }
        console.log(`Brighella watch: ${w.url}\nOpen it in your browser (the token in the URL is needed). Ctrl+C to stop.`);
        return;
      }
      case "--version": case "-v": return console.log(VERSION);
      case undefined: case "help": case "--help": case "-h": return console.log(HELP);
      default: console.error(`unknown command: ${cmd}\n`); console.log(HELP); process.exitCode = 2;
    }
  } catch (e) {
    console.error(`brighella: ${e.message}`);
    process.exitCode = 1;
  }
}
