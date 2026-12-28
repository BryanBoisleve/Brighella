// setup / uninstall: register Brighella in each installed CLI. Each one gets the tools of the
// other installed agents: Claude Code ask_codex + ask_gemini, Codex ask_claude + ask_gemini,
// Antigravity (Gemini) ask_claude + ask_codex, and every one of them ask_mistral when the Vibe CLI
// is installed (Mistral is only ever a called agent). Every server also has ask_all,
// ask_swarm, list_jobs and get_job.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, rmSync, realpathSync, cpSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, delimiter } from "node:path";
import { PKG_DIR, VERSION, configDir, dataDir } from "./paths.mjs";
import { effective, ensureFile, setSetting } from "./config.mjs";
import { which, spawnSyncBin } from "./proc.mjs";
import { AGENT_LIST as ALL, BY_ID, MASTERS } from "./agents/index.mjs";

// Masters first (the order setup reports them in), then called-only agents.
const AGENT_LIST = [BY_ID.claude, BY_ID.codex, BY_ID.gemini, ...ALL.filter((a) => !MASTERS.includes(a.id))];
const NAMES = { claude: "Claude Code", codex: "Codex", gemini: "Antigravity (Gemini)", mistral: "Mistral (Vibe CLI)" };
const EXTRA_TOOLS = ["ask_all", "ask_swarm", "review_job", "list_jobs"];

export const SERVER = "brighella";
const HOOK_MATCHER = "Edit|Write|MultiEdit|NotebookEdit";
const claudeSettings = () => join(homedir(), ".claude", "settings.json");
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
const fromNpxCache = () => PKG_DIR.includes(`${"/"}_npx${"/"}`) || process.env.BRIGHELLA_FORCE_COPY === "1";
export const installedDir = () => join(dataDir(), VERSION);
let runDir = PKG_DIR;
export function prepareInstall(dry) {
  if (!fromNpxCache()) { runDir = PKG_DIR; return null; }
  const dest = installedDir();
  if (!dry) {
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    for (const f of ["bin", "src", "package.json", "LICENSE"]) if (existsSync(join(PKG_DIR, f))) cpSync(join(PKG_DIR, f), join(dest, f), { recursive: true });
  }
  runDir = dest;
  return dest;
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

function backup(file) {
  const b = `${file}.bak-brighella`;
  if (existsSync(file) && !existsSync(b)) copyFileSync(file, b);
}

// JSON edit that keeps the file's indentation and final newline.
function editJson(file, fn) {
  const exists = existsSync(file);
  const text = exists ? readFileSync(file, "utf8") : "";
  const data = exists && text.trim() ? JSON.parse(text) : {};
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
    const h = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (h) skip = h[1].trim() === `mcp_servers.${SERVER}` || h[1].trim().startsWith(`mcp_servers.${SERVER}.`);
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
  return which(adapter.binName, process.env[adapter.envBin] || values[adapter.binSetting])
    || (adapter.fallbackBins?.() || []).find((p) => existsSync(p)) || null;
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
  const record = existsSync(installFile()) ? JSON.parse(readFileSync(installFile(), "utf8")) : {};
  for (const a of AGENT_LIST) {
    if (bins[a.id]) continue;
    if (MASTERS.includes(a.id)) say(`! ${a.binName} not found: ${NAMES[a.id]} is skipped. Install it and sign in, then run setup again (or set ${a.envBin}).`);
    else say(`- ${NAMES[a.id]}: ${a.binName} not found, skipped (optional; install it, then run setup again).`);
  }
  if (!MASTERS.some((m) => bins[m]) || Object.values(bins).filter(Boolean).length < 2)
    say("  At least two of the CLIs are needed, one of them Claude Code, Codex or Antigravity: each one is the agent of the others.");
  say(`${dry ? "Dry run, nothing is changed. " : ""}Brighella ${VERSION}`);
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

  const wantHook = opts.hook === undefined ? !!(record.hook ?? record.claude?.hook) : opts.hook;
  if (sides.includes("claude")) {
    if (!claudeBin) say("- Claude Code: skipped (claude not found)");
    else if (!toolsFor("claude").length) say("- Claude Code: skipped (no other agent installed)");
    else {
      const l = launch("claude");
      const json = JSON.stringify({ type: "stdio", command: l.command, args: l.args, env: {} });
      say(`- Claude Code: MCP server "${SERVER}" (user scope) exposing ${toolsFor("claude").join(", ")}: ${[l.command, ...l.args].join(" ")}`);
      const timeoutMs = String((maxS + 60) * 1000);
      say(`- Claude Code: env MCP_TOOL_TIMEOUT=${timeoutMs} in ${claudeSettings()}`);
      say(`- Claude Code: lock hook on ${HOOK_MATCHER}: ${wantHook ? "on" : "off"}${opts.hook === undefined ? " (use --hook / --no-hook)" : ""}`);
      if (!dry) {
        run(claudeBin, ["mcp", "remove", "-s", "user", SERVER]);
        const r = run(claudeBin, ["mcp", "add-json", "-s", "user", SERVER, json]);
        if (!r.ok) throw new Error(`claude mcp add-json failed: ${r.out}`);
        backup(claudeSettings());
        const rec = record.claude || {};
        editJson(claudeSettings(), (s) => {
          if (rec.envCreated === undefined) rec.envCreated = !s.env;
          s.env ||= {};
          if (rec.prevTimeout === undefined) rec.prevTimeout = s.env.MCP_TOOL_TIMEOUT ?? null;
          s.env.MCP_TOOL_TIMEOUT = timeoutMs;
          const pre = s.hooks?.PreToolUse;
          const isOurs = (h) => (h.hooks || []).some((x) => typeof x.command === "string" && x.command.endsWith(" hook") && x.command.includes("brighella"));
          if (pre) s.hooks.PreToolUse = pre.filter((h) => !isOurs(h));
          if (wantHook) {
            if (rec.hooksCreated === undefined) rec.hooksCreated = !s.hooks;
            s.hooks ||= {};
            if (rec.preCreated === undefined) rec.preCreated = !s.hooks.PreToolUse;
            s.hooks.PreToolUse ||= [];
            s.hooks.PreToolUse.push({ matcher: HOOK_MATCHER, hooks: [{ type: "command", command: hookCommand() }] });
          } else cleanupHooks(s, rec);
          return true;
        });
        rec.hook = wantHook;
        record.claude = rec;
        setSetting("hook", wantHook);
      }
    }
  }

  // Codex and Antigravity start MCP servers with a reduced environment: give the paths we need.
  const system = process.platform === "win32"
    ? [join(process.env.SystemRoot || "C:\\Windows", "System32"), process.env.SystemRoot || "C:\\Windows", join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0")]
    : ["/usr/local/bin", "/usr/bin", "/bin"];
  const path = [...new Set([dirname(nodeBin()), ...Object.values(bins).filter(Boolean).map((b) => dirname(b)), ...system])].join(delimiter);
  const childEnv = { PATH: path, HOME: homedir(), ...(process.platform === "win32" ? { USERPROFILE: homedir(), SystemRoot: process.env.SystemRoot || "C:\\Windows", APPDATA: process.env.APPDATA || "", LOCALAPPDATA: process.env.LOCALAPPDATA || "" } : {}) };

  if (sides.includes("codex")) {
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
      }
    }
  }

  if (sides.includes("gemini")) {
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
        record.gemini = rec;
      }
    }
  }

  for (const [bin, args, name] of [[claudeBin, ["mcp", "get", "codex-bridge"], "Claude Code"], [codexBin, ["mcp", "get", "claude-bridge"], "Codex"]]) {
    if (bin && run(bin, args).ok) say(`! ${name} still has an older bridge registered ("${args[2]}"). Remove it if Brighella replaces it.`);
  }
  if (!dry) {
    mkdirSync(configDir(), { recursive: true });
    writeFileSync(installFile(), JSON.stringify({ ...record, hook: wantHook, version: VERSION }, null, 2) + "\n");
    const open = MASTERS.filter((m) => bins[m]).map((m) => NAMES[m]).join(", ");
    const steps = [`Quit and reopen every ${open} window: one that was open before setup keeps the old version.`];
    if (wantHook && sides.includes("codex") && codexBin && toolsFor("codex").length)
      steps.push('In the reopened Codex, type /hooks, open PreToolUse and trust "Brighella folder lock". If it shows 0 installed, that Codex was not restarted.');
    steps.push(`Check: ${[nodeBin(), join(runDir, "bin", "brighella.mjs"), "doctor"].map(shellQuote).join(" ")}`);
    say("\nInstalled. What is left for you to do:");
    steps.forEach((t, i) => say(`  ${i + 1}. ${t}`));
    say("(If an AI agent ran this, it must pass these steps on to the user: it cannot do 1 and 2 itself.)\n");
    say("Install another CLI later? Restart the others and they offer it. Run setup again only to make the new CLI a master too.");
  }
}

function cleanupHooks(s, rec) {
  if (s.hooks?.PreToolUse && !s.hooks.PreToolUse.length && rec.preCreated) delete s.hooks.PreToolUse;
  if (s.hooks && !Object.keys(s.hooks).length && rec.hooksCreated) delete s.hooks;
}

export function uninstall(opts = {}) {
  const say = (s) => console.log(s);
  const { claudeBin, sides } = plan(opts);
  const record = existsSync(installFile()) ? JSON.parse(readFileSync(installFile(), "utf8")) : {};
  if (sides.includes("claude")) {
    if (claudeBin) { const r = run(claudeBin, ["mcp", "remove", "-s", "user", SERVER]); say(`- Claude Code: ${r.ok ? "server removed" : "server was not registered"}`); }
    const rec = record.claude || {};
    if (existsSync(claudeSettings())) {
      editJson(claudeSettings(), (s) => {
        if (s.env) {
          if (rec.prevTimeout === null || rec.prevTimeout === undefined) delete s.env.MCP_TOOL_TIMEOUT; else s.env.MCP_TOOL_TIMEOUT = rec.prevTimeout;
          if (rec.envCreated && !Object.keys(s.env).length) delete s.env;
        }
        if (s.hooks?.PreToolUse) s.hooks.PreToolUse = s.hooks.PreToolUse.filter((h) => !(h.hooks || []).some((x) => String(x.command).includes("brighella") && String(x.command).endsWith(" hook")));
        cleanupHooks(s, rec);
        return true;
      });
      say(`- Claude Code: settings restored in ${claudeSettings()}`);
    }
    delete record.claude;
  }
  if (sides.includes("codex") && existsSync(codexToml())) {
    const text = removeCodexTables(readFileSync(codexToml(), "utf8"));
    if (record.codex?.createdFile && !text.trim()) rmSync(codexToml());
    else writeFileSync(codexToml(), text.replace(/\s*$/, "\n"));
    say(`- Codex: server removed from ${codexToml()}`);
    restoreJson(codexHooks(), record.codex?.hooksPrev ?? null, (d) => {
      if (d.hooks?.PreToolUse) { d.hooks.PreToolUse = d.hooks.PreToolUse.filter((h) => !isOurHook(h)); if (!d.hooks.PreToolUse.length) delete d.hooks.PreToolUse; }
      if (d.hooks && !Object.keys(d.hooks).length) delete d.hooks;
    }, say);
    delete record.codex;
  }
  if (sides.includes("gemini") && record.gemini) {
    const rec = record.gemini;
    const restore = (file, prev, clean) => {
      if (!existsSync(file)) return;
      let d;
      try { d = JSON.parse(readFileSync(file, "utf8") || "{}"); } catch { return say(`! ${file} is not valid JSON: left as is`); }
      clean(d);
      // Back to the exact previous file when nothing else was added since.
      const emptyBefore = prev === null || !prev.trim();
      if (emptyBefore && isEmptyDeep(d)) { if (prev === null) rmSync(file); else writeFileSync(file, prev); return; }
      let before = null;
      try { before = prev && JSON.parse(prev); } catch { /* not JSON before */ }
      if (before && JSON.stringify(sortKeys(before)) === JSON.stringify(sortKeys(d))) { writeFileSync(file, prev); return; }
      editJson(file, (x) => { clean(x); return true; });
    };
    restore(agyMcpFile(), rec.mcpPrev, (d) => { if (d.mcpServers) { delete d.mcpServers[SERVER]; if (!Object.keys(d.mcpServers).length) delete d.mcpServers; } });
    restore(agySettings(), rec.settingsPrev, (d) => {
      if (d.permissions?.allow) {
        d.permissions.allow = d.permissions.allow.filter((r) => r !== AGY_RULE);
        if (!d.permissions.allow.length) delete d.permissions.allow;
        if (!Object.keys(d.permissions).length) delete d.permissions;
      }
    });
    restoreJson(agyHooks(), rec.hooksPrev ?? null, (d) => { delete d[AGY_HOOK]; }, say);
    say("- Antigravity (Gemini): server, permission rule and lock hook removed");
    delete record.gemini;
  }
  if (!record.claude && !record.codex && !record.gemini) {
    rmSync(installFile(), { force: true });
    if (existsSync(dataDir())) { rmSync(dataDir(), { recursive: true, force: true }); say(`- files: removed ${dataDir()}`); }
  }
  else writeFileSync(installFile(), JSON.stringify(record, null, 2) + "\n");
  say("Your settings file is kept; delete it with `rm -r " + configDir() + "` if you want.");
}

function isEmptyDeep(v) {
  if (v === null || v === undefined) return true;
  if (Array.isArray(v)) return v.every(isEmptyDeep);
  if (typeof v === "object") return Object.values(v).every(isEmptyDeep);
  return false;
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

// Removes our entries from a JSON file; writes back the exact previous text when nothing else
// changed, and deletes the file when Brighella created it and it is empty again.
function restoreJson(file, prev, clean, say) {
  if (!existsSync(file)) return;
  let d;
  try { d = JSON.parse(readFileSync(file, "utf8") || "{}"); } catch { return say(`! ${file} is not valid JSON: left as is`); }
  clean(d);
  const emptyBefore = prev === null || prev === undefined || !prev.trim();
  if (emptyBefore && isEmptyDeep(d)) { if (prev === null || prev === undefined) rmSync(file); else writeFileSync(file, prev); return; }
  let before = null;
  try { before = prev && JSON.parse(prev); } catch { /* not JSON before */ }
  if (before && JSON.stringify(sortKeys(before)) === JSON.stringify(sortKeys(d))) { writeFileSync(file, prev); return; }
  editJson(file, (x) => { clean(x); return true; });
}
