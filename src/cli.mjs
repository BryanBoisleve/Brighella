// Command line entry point.
import { createInterface } from "node:readline";
import { VERSION, configFile } from "./paths.mjs";
import { SCHEMA, AGENTS, effective, getSetting, setSetting, resetSetting, resetAll, parseKey, ConfigError } from "./config.mjs";

const HELP = `Brighella ${VERSION}: Claude Code, Codex CLI and Antigravity (Gemini) as each other's agents, over MCP.

Usage: brighella <command>

  setup [--only claude|codex|gemini] [--hook|--no-hook] [--dry-run]
                     Register Brighella in each installed CLI, with the tools of the other agents.
  doctor             Check versions, registration, settings, locks.
  usage [--days N] [--json]
                     Calls, time, tokens and cost per agent, from the log (default: 30 days).
  uninstall [--only claude|codex|gemini]
                     Undo setup. Your settings file is kept.
  config             Interactive settings menu.
  config list [codex|claude|gemini]
  config get <key>   Keys: <setting> (all agents) or codex.<setting>, claude.<setting>, gemini.<setting>.
  config set <key> <value>
  config reset <key> | --all
  config path
  serve --self claude|codex|gemini   (or --expose ask_codex,ask_gemini)
                     Run the MCP server: --self publishes every other installed agent.
                     Run the MCP server (started by Claude Code or Codex, not by hand).
  hook               Claude Code PreToolUse hook (installed by setup --hook).

"codex.*" settings apply when Codex is the agent being called, "claude.*" for Claude, "gemini.*" for Gemini.
`;

function flag(args, name) { return args.includes(name); }
function opt(args, name) { const i = args.indexOf(name); return i > -1 ? args[i + 1] : undefined; }

function listSettings(agent) {
  const agents = agent ? [agent] : AGENTS;
  for (const a of agents) {
    const { values, sources, problems } = effective(a);
    console.log(`[${a}] when ${{ codex: "Codex", claude: "Claude", gemini: "Gemini" }[a]} is the agent being called`);
    for (const [k, s] of Object.entries(SCHEMA)) {
      if (s.agents && !s.agents.includes(a)) continue;
      if (s.scope === "global" && a !== agents[0]) continue;
      console.log(`  ${k.padEnd(25)} ${JSON.stringify(values[k]).padEnd(22)} ${sources[k].padEnd(16)} ${s.desc}`);
    }
    for (const p of problems) console.log(`  ! ignored: ${p}`);
  }
}

// Line queue: works with a keyboard and with piped input (rl.question drops early lines).
function prompter() {
  const rl = createInterface({ input: process.stdin, terminal: process.stdin.isTTY });
  const lines = [], waiters = [];
  let closed = false;
  rl.on("line", (l) => (waiters.length ? waiters.shift()(l) : lines.push(l)));
  rl.on("close", () => { closed = true; while (waiters.length) waiters.shift()(null); });
  return {
    question(q) {
      process.stdout.write(q);
      if (lines.length) return Promise.resolve(lines.shift());
      if (closed) return Promise.resolve(null);
      return new Promise((r) => waiters.push(r));
    },
    close: () => rl.close(),
  };
}

async function interactive() {
  const rl = prompter();
  try {
    for (;;) {
      const sec = ((await rl.question("\nSection to edit: [g]lobal (all agents), [c]odex, c[l]aude, ge[m]ini (the agent being called), [q]uit: ")) ?? "q").trim().toLowerCase();
      if (!sec || sec === "q") return;
      const section = { g: "global", c: "codex", l: "claude", m: "gemini" }[sec];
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
        const { serve } = await import("./server.mjs");
        return serve({ self: opt(args, "--self"), expose: opt(args, "--expose") });
      }
      case "hook": { const { hook } = await import("./hook.mjs"); return hook(); }
      case "setup": {
        const { setup } = await import("./setup.mjs");
        const only = opt(args, "--only");
        if (only && !AGENTS.includes(only)) throw new ConfigError(`--only expects one of ${AGENTS.join(", ")}`);
        return setup({ only, dryRun: flag(args, "--dry-run"), hook: flag(args, "--hook") ? true : flag(args, "--no-hook") ? false : undefined });
      }
      case "uninstall": {
        const { uninstall } = await import("./setup.mjs");
        const only = opt(args, "--only");
        if (only && !AGENTS.includes(only)) throw new ConfigError(`--only expects one of ${AGENTS.join(", ")}`);
        return uninstall({ only });
      }
      case "usage": { const { usage } = await import("./usage.mjs"); return usage(args); }
      case "doctor": { const { doctor } = await import("./doctor.mjs"); process.exitCode = await doctor(); return; }
      case "config": return await config(args);
      case "--version": case "-v": return console.log(VERSION);
      case undefined: case "help": case "--help": case "-h": return console.log(HELP);
      default: console.error(`unknown command: ${cmd}\n`); console.log(HELP); process.exitCode = 2;
    }
  } catch (e) {
    console.error(`brighella: ${e.message}`);
    process.exitCode = 1;
  }
}
