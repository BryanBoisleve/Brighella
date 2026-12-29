// setup / uninstall: register Brighella in each installed CLI. Each one gets the tools of the
// other installed agents: Claude Code ask_codex + ask_gemini, Codex ask_claude + ask_gemini,
// Antigravity (Gemini) ask_claude + ask_codex, and every one of them ask_mistral, ask_grok and
// ask_copilot when those CLIs are installed (they are only ever called agents). Every server also has ask_all,
// ask_swarm, list_jobs and get_job.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, rmSync, rmdirSync, readdirSync, realpathSync, cpSync, accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, delimiter, isAbsolute } from "node:path";
import { PKG_DIR, VERSION, configDir, dataDir, claudeHome } from "./paths.mjs";
import { effective, ensureFile, setSetting } from "./config.mjs";
import { which, spawnSyncBin } from "./proc.mjs";
import { COMMANDS, commandsDir, writeCommands, removeCommands } from "./commands.mjs";
import { REVIEW_TIMEOUT_S } from "./autoreview.mjs";
import { AGENT_LIST as ALL, BY_ID, MASTERS } from "./agents/index.mjs";

// Masters first (the order setup reports them in), then called-only agents.
const AGENT_LIST = [BY_ID.claude, BY_ID.codex, BY_ID.gemini, ...ALL.filter((a) => !MASTERS.includes(a.id))];
const NAMES = { claude: "Claude Code", codex: "Codex", gemini: "Antigravity (Gemini)", mistral: "Mistral (Vibe CLI)", grok: "Grok (Grok Build CLI)", copilot: "GitHub Copilot (Copilot CLI)" };
const EXTRA_TOOLS = ["ask_all", "ask_swarm", "ask_team", "ask_auto", "run_recipe", "review_job", "list_jobs"];

export const SERVER = "brighella";
const REVIEW_CMD = "review-hook";
const isReviewHook = (h) => (h.hooks || []).some((x) => typeof x.command === "string" && x.command.includes("brighella") && x.command.endsWith(` ${REVIEW_CMD}`));
const HOOK_MATCHER = "Edit|Write|MultiEdit|NotebookEdit";
const claudeSettings = () => join(claudeHome(), "settings.json");
const codexToml = () => join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
const installFile = () => join(configDir(), "install.json");
const agyMcpFile = () => join(homedir(), ".gemini", "config", "mcp_config.json");
const agySettings = () => join(homedir(), ".gemini", "antigravity-cli", "settings.json");
export const codexHooks = () => join(process.env.CODEX_HOME || join(homedir(), ".codex"), "hooks.json");
const agyHooks = () => join(homedir(), ".gemini", "config", "hooks.json");
const AGY_HOOK = "brighella-lock";
const isOurHook = (h) => (h.hooks || []).some((x) => typeof x.command === "string" && x.command.includes("brighella") && x.command.endsWith(" hook"));
const AGY_RULE = `mcp(${"brighella"}/*)`;

// Where the MCP clients start Brighella from. Run through npx (from npm or from GitHub), the
// package sits in a temporary cache, so setup copies it to a stable folder first. A global
// install or a git clone is used in place.
const fromNpxCache = () => /[\\/]_npx[\\/]/.test(PKG_DIR) || process.env.BRIGHELLA_FORCE_COPY === "1";
export const installedDir = () => join(dataDir(), VERSION);
let runDir = PKG_DIR;
// BRIGHELLA_DATA_DIR may be a folder of the user's: only copies of this package are replaced or removed.
const isCopy = (d) => { try { return JSON.parse(readFileSync(join(d, "package.json"), "utf8")).name === "brighella"; } catch { return false; } };
export function prepareInstall(dry) {
  if (!fromNpxCache()) { runDir = PKG_DIR; return null; }
  const dest = installedDir();
  if (!dry) {
    if (existsSync(dest) && readdirSync(dest).length && !isCopy(dest)) throw new Error(`${dest} exists and is not a copy of Brighella: move it, or set BRIGHELLA_DATA_DIR to another folder.`);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    for (const f of ["bin", "src", "package.json", "LICENSE"]) if (existsSync(join(PKG_DIR, f))) cpSync(join(PKG_DIR, f), join(dest, f), { recursive: true });
  }
  runDir = dest;
  return dest;
}
// The Claude Code plugin brings its own server and commands: setup must not add them twice.
export function pluginInstalled() {
  try { return Object.keys(JSON.parse(readFileSync(join(claudeHome(), "plugins", "installed_plugins.json"), "utf8")).plugins || {}).some((k) => k.startsWith(`${SERVER}@`)); }
  catch { return false; }
}
// `self`: the master's own agent id; the server publishes every other agent installed when it starts.
export function launch(self) {
  return { command: nodeBin(), args: [join(runDir, "bin", "brighella.mjs"), "serve", "--self", self] };
}

// Prefer the stable `node` from PATH (e.g. /opt/homebrew/bin/node) over a versioned path that
// breaks on the next upgrade, as long as it is the same Node.
function nodeBin() {
  const fromPath = which("node");
  if (!fromPath) return process.execPath;
  try { if (realpathSync(fromPath) === realpathSync(process.execPath)) return fromPath; } catch { /* keep execPath */ }
  return process.execPath;
}
// Windows: double quotes, understood by cmd and by the Git Bash that Claude Code uses there.
const shellQuote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s
  : process.platform === "win32" ? `"${s.replace(/"/g, '\\"')}"` : `'${s.replace(/'/g, `'\\''`)}'`);
export const hookCommand = () => { const l = launch("x"); return [l.command, ...l.args.slice(0, -3), "hook"].map(shellQuote).join(" "); };
const reviewCommand = () => hookCommand().replace(/hook$/, REVIEW_CMD);

function backup(file) {
  const b = `${file}.bak-brighella`;
  if (existsSync(file) && !existsSync(b)) copyFileSync(file, b);
}

// PowerShell writes a byte-order mark that JSON.parse refuses.
const parseJson = (text) => JSON.parse(text.replace(/^\uFEFF/, ""));
// Read before anything is changed: a file setup cannot edit stops it at once, not halfway.
function checkEditable(files) {
  const bad = [];
  for (const f of files) {
    if (!existsSync(f)) continue;
    try { const t = readFileSync(f, "utf8"); if (f.endsWith(".json") && t.trim()) parseJson(t); accessSync(f, constants.W_OK); }
    catch (e) { bad.push(`${f}: ${e.message}`); }
  }
  if (bad.length) throw new Error(`Nothing was changed. These files cannot be edited, fix them first:\n${bad.join("\n")}`);
}
function readRecord() {
  let r;
  try { r = parseJson(readFileSync(installFile(), "utf8")); } catch { return {}; }
  // One record for each CLAUDE_CONFIG_DIR: `claude` is the current one, the others wait in claudeOthers.
  const home = r.claude && (r.claude.home ?? join(homedir(), ".claude"));
  const others = r.claudeOthers ||= {};
  if (home !== claudeHome()) {
    if (home) others[home] = r.claude;
    r.claude = others[claudeHome()];
    delete others[claudeHome()];
  }
  return r;
}

// JSON edit that keeps the file's indentation and final newline.
function editJson(file, fn) {
  const exists = existsSync(file);
  const text = exists ? readFileSync(file, "utf8") : "";
  const data = exists && text.trim() ? parseJson(text) : {};
  const indent = (text.match(/^\{\n([ \t]+)"/) || [])[1] || "  ";
  const changed = fn(data);
  if (!changed) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, indent) + (exists && !text.endsWith("\n") ? "" : "\n"));
  return true;
}

// ---- Codex TOML: we own the [mcp_servers.brighella] tables and edit nothing else ----
const tq = (s) => JSON.stringify(s); // a TOML basic string is compatible with JSON escaping
export function removeCodexTables(text) {
  const out = [];
  let skip = false;
  for (const line of text.split("\n")) {
    // Any header ends our table: [x], [[x]], with or without a comment after it.
    const h = line.match(/^\s*(\[\[?)\s*((?:"[^"]*"|'[^']*'|[^\]"'])+?)\s*\]\]?\s*(?:#.*)?$/);
    if (h) skip = h[1] === "[" && (h[2] === `mcp_servers.${SERVER}` || h[2].startsWith(`mcp_servers.${SERVER}.`));
    if (!skip) out.push(line);
  }
  return out.join("\n").replace(/\n{3,}$/, "\n\n");
}
export function codexTables({ command, args, env, timeoutS, tools }) {
  const envLine = Object.entries(env).map(([k, v]) => `${k} = ${tq(v)}`).join(", ");
  return [
    `[mcp_servers.${SERVER}]`,
    `command = ${tq(command)}`,
    `args = [${args.map(tq).join(", ")}]`,
    `env = { ${envLine} }`,
    `startup_timeout_sec = 60`,
    `tool_timeout_sec = ${timeoutS}`,
    "",
    ...[...tools, ...EXTRA_TOOLS, "get_job"].flatMap((t) => [`[mcp_servers.${SERVER}.tools.${t}]`, `approval_mode = "approve"`, ""]),
  ].join("\n");
}

function run(bin, args) {
  const r = spawnSyncBin(bin, args, { encoding: "utf8", timeout: 60_000 });
  return { ok: r.status === 0, out: `${r.stdout || ""}${r.stderr || ""}`.trim() };
}

export function findBin(adapter, values = effective(null).values) {
  // A path recorded by an earlier setup may be gone (Node upgrade, CLI moved): look again.
  const set = [process.env[adapter.envBin], values[adapter.binSetting]].map((p) => p && which(adapter.binName, p)).find((p) => p && existsSync(p));
  if (set || process.env[adapter.envBin]) return set || null; // set in the environment: nothing else is tried
  return which(adapter.binName) || (adapter.fallbackBins?.() || []).find((p) => existsSync(p)) || null;
}

function plan(opts) {
  const bins = Object.fromEntries(AGENT_LIST.map((a) => [a.id, findBin(a)]));
  const sides = opts.only ? [opts.only] : [...MASTERS];
  const maxS = Math.max(...AGENT_LIST.map((a) => effective(a.id).values.max_timeout_s));
  // Tools a master gets: the other installed agents.
  const toolsFor = (side) => AGENT_LIST.filter((a) => a.id !== side && bins[a.id]).map((a) => a.tool);
  return { bins, claudeBin: bins.claude, codexBin: bins.codex, geminiBin: bins.gemini, sides, maxS, toolsFor };
}

export async function setup(opts = {}) {
  const say = (s) => console.log(s);
  const { bins, claudeBin, codexBin, geminiBin, sides, maxS, toolsFor } = plan(opts);
  const dry = !!opts.dryRun;
  const record = readRecord();
  for (const a of AGENT_LIST) {
    if (bins[a.id]) continue;
    if (MASTERS.includes(a.id)) say(`! ${a.binName} not found: ${NAMES[a.id]} is skipped. Install it and sign in, then run setup again (or set ${a.envBin}).`);
    else say(`- ${NAMES[a.id]}: ${a.binName} not found, skipped (optional; install it, then run setup again).`);
  }
  if (!MASTERS.some((m) => bins[m]) || Object.values(bins).filter(Boolean).length < 2)
    say("  At least two of the CLIs are needed, one of them Claude Code, Codex or Antigravity: each one is the agent of the others.");
  say(`${dry ? "Dry run, nothing is changed. " : ""}Brighella ${VERSION}`);
  // Everything setup may edit is checked before anything changes.
  if (!dry) checkEditable([...(sides.includes("claude") ? [claudeSettings()] : []), ...(sides.includes("codex") ? [codexToml(), codexHooks()] : []),
    ...(sides.includes("gemini") ? [agyMcpFile(), agySettings(), agyHooks()] : [])]);
  // Written after each CLI, so that an interrupted setup can still be undone.
  const saveRecord = () => { mkdirSync(configDir(), { recursive: true }); writeFileSync(installFile(), JSON.stringify({ ...record, version: VERSION }, null, 2) + "\n"); };
  const copied = prepareInstall(dry);
  if (copied) say(`- files: copied to ${copied} (the npx cache is temporary)`);

  if (!dry) {
    ensureFile();
    for (const a of AGENT_LIST) if (bins[a.id]) setSetting(a.binSetting, bins[a.id]);
  }
  say(`- settings: ${join(configDir(), "config.json")} (change them later with \`brighella config\`)`);
  if (!dry) {
    const { wizard, applyProfile, summary } = await import("./wizard.mjs");
    const found = AGENT_LIST.filter((a) => bins[a.id]).map((a) => a.id);
    if (opts.profile) say(`- security: profile ${applyProfile(opts.profile)}\n${summary()}`);
    else if (opts.yes) say(`- security: current settings kept\n${summary()}`);
    else if (process.stdin.isTTY || opts.wizard) await wizard({ found });
    else say(`- security: current settings kept (no terminal to ask; choose them with \`brighella config security\`)\n${summary()}`);
  }

  // Remembered for each CLI: --only never changes the others.
  const hookFor = (side) => (opts.hook === undefined ? !!(record[side]?.hook ?? record.hook) : opts.hook);
  let wantHook = hookFor("claude");
  if (sides.includes("claude")) {
    if (!claudeBin) say("- Claude Code: skipped (claude not found)");
    else if (!toolsFor("claude").length) say("- Claude Code: skipped (no other agent installed)");
    else {
      const l = launch("claude");
      const json = JSON.stringify({ type: "stdio", command: l.command, args: l.args, env: {} });
      const plugin = pluginInstalled();
      say(plugin ? "- Claude Code: the Brighella plugin is installed, it brings the server and the commands: they are not added a second time"
        : `- Claude Code: MCP server "${SERVER}" (user scope) exposing ${toolsFor("claude").join(", ")}: ${[l.command, ...l.args].join(" ")}`);
      const timeoutMs = String((maxS + 60) * 1000);
      say(`- Claude Code: env MCP_TOOL_TIMEOUT=${timeoutMs} in ${claudeSettings()}`);
      say(`- Claude Code: lock hook on ${HOOK_MATCHER}: ${wantHook ? "on" : "off"}${opts.hook === undefined ? " (use --hook / --no-hook)" : ""}`);
      const wantCommands = opts.commands ?? record.claude?.commands ?? true;
      if (!plugin) say(`- Claude Code: commands ${wantCommands ? `${Object.keys(COMMANDS).map((c) => `/brighella:${c}`).join(", ")} in ${commandsDir()}` : "off"} (--commands / --no-commands)`);
      const wantReview = opts.autoReview ?? record.claude?.autoReview ?? false;
      say(`- Claude Code: automatic review by another agent after each turn that changes code: ${wantReview ? "on (uses that agent's quota)" : "off"} (--auto-review / --no-auto-review)`);
      if (!dry) {
        backup(claudeSettings());
        run(claudeBin, ["mcp", "remove", "-s", "user", SERVER]);
        const r = plugin ? { ok: true } : run(claudeBin, ["mcp", "add-json", "-s", "user", SERVER, json]);
        if (!r.ok) throw new Error(`claude mcp add-json failed: ${r.out}`);
        const rec = record.claude || {};
        rec.home = claudeHome();
        editJson(claudeSettings(), (s) => {
          if (rec.envCreated === undefined) rec.envCreated = !s.env;
          s.env ||= {};
          if (rec.prevTimeout === undefined) rec.prevTimeout = s.env.MCP_TOOL_TIMEOUT ?? null;
          s.env.MCP_TOOL_TIMEOUT = rec.timeout = timeoutMs;
          const pre = s.hooks?.PreToolUse;
          const isOurs = (h) => (h.hooks || []).some((x) => typeof x.command === "string" && x.command.endsWith(" hook") && x.command.includes("brighella"));
          if (pre) s.hooks.PreToolUse = pre.filter((h) => !isOurs(h));
          if (wantHook) {
            if (rec.hooksCreated === undefined) rec.hooksCreated = !s.hooks;
            s.hooks ||= {};
            if (rec.preCreated === undefined) rec.preCreated = !s.hooks.PreToolUse;
            s.hooks.PreToolUse ||= [];
            s.hooks.PreToolUse.push({ matcher: HOOK_MATCHER, hooks: [{ type: "command", command: hookCommand() }] });
          }
          if (s.hooks?.Stop) s.hooks.Stop = s.hooks.Stop.filter((h) => !isReviewHook(h));
          if (wantReview) {
            if (rec.hooksCreated === undefined) rec.hooksCreated = !s.hooks;
            s.hooks ||= {};
            if (rec.stopCreated === undefined) rec.stopCreated = !s.hooks.Stop;
            s.hooks.Stop ||= [];
            s.hooks.Stop.push({ hooks: [{ type: "command", command: reviewCommand(), timeout: REVIEW_TIMEOUT_S, statusMessage: "Brighella: review by another agent" }] });
          }
          cleanupHooks(s, rec);
          return true;
        });
        rec.autoReview = wantReview;
        rec.hook = wantHook;
        rec.commands = wantCommands;
        if (wantCommands && !plugin) { const kept = writeCommands(); if (kept.length) say(`! Not replaced, these files are yours: ${kept.map((k) => `${k}.md`).join(", ")}`); } else removeCommands();
        record.claude = rec;
        saveRecord();
      }
    }
  }

  // Codex and Antigravity start MCP servers with a reduced environment: give the paths we need.
  const system = process.platform === "win32"
    ? [join(process.env.SystemRoot || "C:\\Windows", "System32"), process.env.SystemRoot || "C:\\Windows", join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0")]
    : ["/usr/local/bin", "/usr/bin", "/bin"];
  // The user's PATH too: git, and the CLIs installed later.
  const gitBin = which("git");
  const own = (process.env.PATH || process.env.Path || "").split(delimiter).filter((d) => isAbsolute(d) && !/[\\/](_npx|node_modules)[\\/]/.test(d));
  const path = [...new Set([dirname(nodeBin()), ...Object.values(bins).filter(Boolean).map((b) => dirname(b)), ...(gitBin ? [dirname(gitBin)] : []), ...own, ...system])].join(delimiter);
  // Folders the user moved: the servers must read the same settings and the same sign-ins.
  const moved = Object.fromEntries(["CODEX_HOME", "CLAUDE_CONFIG_DIR", "BRIGHELLA_CONFIG_DIR", "BRIGHELLA_STATE_DIR", "BRIGHELLA_DATA_DIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"]
    .filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  const childEnv = { PATH: path, HOME: homedir(), ...moved, ...(process.platform === "win32" ? { USERPROFILE: homedir(), SystemRoot: process.env.SystemRoot || "C:\\Windows", APPDATA: process.env.APPDATA || "", LOCALAPPDATA: process.env.LOCALAPPDATA || "" } : {}) };

  if (sides.includes("codex")) {
    wantHook = hookFor("codex");
    const tools = toolsFor("codex");
    if (!codexBin) say("- Codex: skipped (codex not found)");
    else if (!tools.length) say("- Codex: skipped (no other agent installed)");
    else {
      const l = launch("codex");
      say(`- Codex: MCP server "${SERVER}" exposing ${tools.join(", ")} in ${codexToml()} (tool_timeout_sec=${maxS + 60}, tools pre-approved)`);
      say(`- Codex: lock hook on apply_patch in ${codexHooks()}: ${wantHook ? "on (Codex ignores it until you trust it, see the last steps)" : "off"}`);
      if (!dry) {
        backup(codexToml());
        const before = existsSync(codexToml()) ? readFileSync(codexToml(), "utf8") : "";
        let text = removeCodexTables(before).replace(/\s*$/, "");
        text = (text ? `${text}\n\n` : "") + codexTables({ command: l.command, args: l.args, env: childEnv, timeoutS: maxS + 60, tools: AGENT_LIST.filter((a) => a.id !== "codex").map((a) => a.tool) });
        mkdirSync(dirname(codexToml()), { recursive: true });
        writeFileSync(codexToml(), text);
        record.codex = { ...(record.codex || {}), createdFile: record.codex?.createdFile ?? !before };
        if (record.codex.hooksPrev === undefined) record.codex.hooksPrev = existsSync(codexHooks()) ? readFileSync(codexHooks(), "utf8") : null;
        backup(codexHooks());
        if (wantHook || existsSync(codexHooks())) editJson(codexHooks(), (d) => {
          d.hooks ||= {};
          d.hooks.PreToolUse = (d.hooks.PreToolUse || []).filter((h) => !isOurHook(h));
          if (wantHook) d.hooks.PreToolUse.push({ matcher: "^apply_patch$", hooks: [{ type: "command", command: hookCommand(), timeout: 30, statusMessage: "Brighella folder lock" }] });
          if (!d.hooks.PreToolUse.length) delete d.hooks.PreToolUse;
          if (!Object.keys(d.hooks).length) delete d.hooks;
          return true;
        });
        record.codex.hook = wantHook;
        saveRecord();
      }
    }
  }

  if (sides.includes("gemini")) {
    wantHook = hookFor("gemini");
    const tools = toolsFor("gemini");
    if (!geminiBin) say("- Antigravity (Gemini): skipped (agy not found)");
    else if (!tools.length) say("- Antigravity (Gemini): skipped (no other agent installed)");
    else {
      const l = launch("gemini");
      say(`- Antigravity (Gemini): MCP server "${SERVER}" exposing ${tools.join(", ")} in ${agyMcpFile()} (timeoutSeconds=${maxS + 60})`);
      say(`- Antigravity (Gemini): permission rule ${AGY_RULE} in ${agySettings()} (Gemini may call them without a prompt)`);
      say(`- Antigravity (Gemini): lock hook on write_file and edit_file in ${agyHooks()}: ${wantHook ? "on" : "off"}`);
      if (!dry) {
        const rec = record.gemini || {};
        for (const f of [agyMcpFile(), agySettings()]) backup(f);
        if (rec.mcpPrev === undefined) rec.mcpPrev = existsSync(agyMcpFile()) ? readFileSync(agyMcpFile(), "utf8") : null;
        if (rec.settingsPrev === undefined) rec.settingsPrev = existsSync(agySettings()) ? readFileSync(agySettings(), "utf8") : null;
        editJson(agyMcpFile(), (d) => {
          d.mcpServers ||= {};
          d.mcpServers[SERVER] = { command: l.command, args: l.args, env: childEnv, timeoutSeconds: maxS + 60 };
          return true;
        });
        editJson(agySettings(), (d) => {
          d.permissions ||= {};
          d.permissions.allow ||= [];
          if (!d.permissions.allow.includes(AGY_RULE)) d.permissions.allow.push(AGY_RULE);
          return true;
        });
        if (rec.hooksPrev === undefined) rec.hooksPrev = existsSync(agyHooks()) ? readFileSync(agyHooks(), "utf8") : null;
        backup(agyHooks());
        if (wantHook || existsSync(agyHooks())) editJson(agyHooks(), (d) => {
          delete d[AGY_HOOK];
          if (wantHook) d[AGY_HOOK] = { PreToolUse: [{ matcher: "^(write_file|edit_file)$", hooks: [{ type: "command", command: hookCommand(), timeout: 10 }] }] };
          return true;
        });
        rec.hook = wantHook;
        record.gemini = rec;
        saveRecord();
      }
    }
  }

  for (const [bin, args, name] of [[claudeBin, ["mcp", "get", "codex-bridge"], "Claude Code"], [codexBin, ["mcp", "get", "claude-bridge"], "Codex"]]) {
    if (bin && run(bin, args).ok) say(`! ${name} still has an older bridge registered ("${args[2]}"). Remove it if Brighella replaces it.`);
  }
  if (!dry) {
    delete record.hook; // before 0.4.4: one value for all
    saveRecord();
    setSetting("hook", MASTERS.some((m) => record[m]?.hook));
    const open = MASTERS.filter((m) => bins[m]).map((m) => NAMES[m]).join(", ");
    const steps = [`Quit and reopen every ${open} window: one that was open before setup keeps the old version.`];
    if (hookFor("codex") && sides.includes("codex") && codexBin && toolsFor("codex").length)
      steps.push('In the reopened Codex, type /hooks, open PreToolUse and trust "Brighella folder lock". If it shows 0 installed, that Codex was not restarted.');
    steps.push(`Check: ${[nodeBin(), join(runDir, "bin", "brighella.mjs"), "doctor"].map(shellQuote).join(" ")}`);
    say("\nInstalled. What is left for you to do:");
    steps.forEach((t, i) => say(`  ${i + 1}. ${t}`));
    const page = effective(null).values.open_dashboard;
    if (page !== "never") say(`At ${page === "once" ? "your first call" : "the first call of each session"}, a page that shows what the agents do opens in your browser${page === "once" ? ", this once" : ""}. Later: /brighella:watch in Claude Code, or \`brighella watch\`. Not wanted: \`brighella config set open_dashboard never\`.`);
    say("(If an AI agent ran this, it must pass these steps on to the user: it cannot do 1 and 2 itself.)\n");
    say("Install another CLI later? Restart the others and they offer it. Run setup again only to make the new CLI a master too.");
  }
}

function cleanupHooks(s, rec) {
  if (s.hooks?.PreToolUse && !s.hooks.PreToolUse.length && rec.preCreated) delete s.hooks.PreToolUse;
  if (s.hooks?.Stop && !s.hooks.Stop.length && rec.stopCreated) delete s.hooks.Stop;
  if (s.hooks && !Object.keys(s.hooks).length && rec.hooksCreated) delete s.hooks;
}

export function uninstall(opts = {}) {
  const say = (s) => console.log(s);
  const { claudeBin, sides } = plan(opts);
  const record = readRecord();
  const left = []; // CLIs with a file that could not be cleaned: their record is kept
  if (sides.includes("claude")) {
    if (claudeBin) { const r = run(claudeBin, ["mcp", "remove", "-s", "user", SERVER]); say(`- Claude Code: ${r.ok ? "server removed" : "server was not registered"}`); }
    if (removeCommands()) say("- Claude Code: /brighella: commands removed");
    const rec = record.claude || {};
    if (existsSync(claudeSettings())) try {
      editJson(claudeSettings(), (s) => {
        if (s.env) {
          // Without a record, or changed since: it is the user's own value.
          const mine = rec.prevTimeout !== undefined && (rec.timeout === undefined || s.env.MCP_TOOL_TIMEOUT === rec.timeout);
          if (mine && rec.prevTimeout === null) delete s.env.MCP_TOOL_TIMEOUT; else if (mine) s.env.MCP_TOOL_TIMEOUT = rec.prevTimeout;
          if (rec.envCreated && !Object.keys(s.env).length) delete s.env;
        }
        if (s.hooks?.PreToolUse) s.hooks.PreToolUse = s.hooks.PreToolUse.filter((h) => !(h.hooks || []).some((x) => String(x.command).includes("brighella") && String(x.command).endsWith(" hook")));
        if (s.hooks?.Stop) s.hooks.Stop = s.hooks.Stop.filter((h) => !isReviewHook(h));
        cleanupHooks(s, rec);
        return true;
      });
      say(`- Claude Code: settings restored in ${claudeSettings()}`);
    } catch (e) { left.push("claude"); say(`! ${claudeSettings()} could not be edited (${e.message}): remove the "brighella hook" entry yourself`); }
    if (!left.includes("claude")) delete record.claude;
  }
  if (sides.includes("codex") && existsSync(codexToml())) {
    const text = removeCodexTables(readFileSync(codexToml(), "utf8"));
    if (record.codex?.createdFile && !text.trim()) rmSync(codexToml());
    else writeFileSync(codexToml(), text.replace(/\s*$/, "\n"));
    say(`- Codex: server removed from ${codexToml()}`);
    if (!restoreJson(codexHooks(), record.codex?.hooksPrev, (d) => {
      if (d.hooks?.PreToolUse) { d.hooks.PreToolUse = d.hooks.PreToolUse.filter((h) => !isOurHook(h)); if (!d.hooks.PreToolUse.length) delete d.hooks.PreToolUse; }
      if (d.hooks && !Object.keys(d.hooks).length) delete d.hooks;
    }, say)) left.push("codex");
    if (!left.includes("codex")) delete record.codex;
  }
  if (sides.includes("gemini")) {
    const rec = record.gemini || {}; // without a record: our entries are removed all the same
    const restore = (file, prev, clean) => { if (!restoreJson(file, prev, clean, say)) left.push("gemini"); };
    restore(agyMcpFile(), rec.mcpPrev, (d) => { if (d.mcpServers) { delete d.mcpServers[SERVER]; if (!Object.keys(d.mcpServers).length) delete d.mcpServers; } });
    restore(agySettings(), rec.settingsPrev, (d) => {
      if (d.permissions?.allow) {
        d.permissions.allow = d.permissions.allow.filter((r) => r !== AGY_RULE);
        if (!d.permissions.allow.length) delete d.permissions.allow;
        if (!Object.keys(d.permissions).length) delete d.permissions;
      }
    });
    restore(agyHooks(), rec.hooksPrev, (d) => { delete d[AGY_HOOK]; });
    if (!left.includes("gemini")) { say("- Antigravity (Gemini): server, permission rule and lock hook removed"); delete record.gemini; }
  }
  if (!record.claude && !record.codex && !record.gemini && !Object.keys(record.claudeOthers || {}).length) {
    rmSync(installFile(), { force: true });
    if (!opts.only && existsSync(dataDir())) {
      // The versions setup copied, nothing else: BRIGHELLA_DATA_DIR may be a folder of the user's.
      const mine = readdirSync(dataDir()).filter((d) => /^\d+\.\d+\.\d+/.test(d) && isCopy(join(dataDir(), d)));
      for (const d of mine) rmSync(join(dataDir(), d), { recursive: true, force: true });
      try { rmdirSync(dataDir()); } catch { /* holds something else */ }
      if (mine.length) say(`- files: removed ${mine.join(", ")} from ${dataDir()}`);
    }
  }
  else writeFileSync(installFile(), JSON.stringify(record, null, 2) + "\n");
  say("Your settings file is kept; delete it with `rm -r " + configDir() + "` if you want.");
}

// Only what Brighella could have left: an entry the user added, even an empty one, is theirs.
const isEmpty = (d) => !d || !Object.keys(d).length;

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

// Removes our entries from a JSON file; writes back the exact previous text when nothing else
// changed, and deletes the file when Brighella created it and it is empty again.
function restoreJson(file, prev, clean, say) {
  if (!existsSync(file)) return true;
  let d;
  try { d = parseJson(readFileSync(file, "utf8") || "{}"); } catch { say(`! ${file} is not valid JSON: left as is, remove the "brighella" entries yourself`); return false; }
  clean(d);
  const emptyBefore = prev === null || prev === undefined || !prev.trim();
  if (emptyBefore && isEmpty(d)) {
    // Without a record we do not know who created the file: it stays, empty.
    if (prev === null) rmSync(file); else writeFileSync(file, prev ?? "{}\n");
    return true;
  }
  let before = null;
  try { before = prev && JSON.parse(prev); } catch { /* not JSON before */ }
  if (before && JSON.stringify(sortKeys(before)) === JSON.stringify(sortKeys(d))) { writeFileSync(file, prev); return true; }
  editJson(file, (x) => { clean(x); return true; });
  return true;
}
