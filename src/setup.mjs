// setup / uninstall: register Brighella in Claude Code (exposes ask_codex) and Codex (exposes ask_claude).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, rmSync, realpathSync, cpSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { PKG_DIR, VERSION, configDir, dataDir } from "./paths.mjs";
import { effective, ensureFile, setSetting } from "./config.mjs";
import { which } from "./proc.mjs";

export const SERVER = "brighella";
const HOOK_MATCHER = "Edit|Write|MultiEdit|NotebookEdit";
const claudeSettings = () => join(homedir(), ".claude", "settings.json");
const codexToml = () => join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
const installFile = () => join(configDir(), "install.json");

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
export function launch(expose) {
  return { command: nodeBin(), args: [join(runDir, "bin", "brighella.mjs"), "serve", "--expose", expose] };
}

// Prefer the stable `node` from PATH (e.g. /opt/homebrew/bin/node) over a versioned path that
// breaks on the next upgrade, as long as it is the same Node.
function nodeBin() {
  const fromPath = which("node");
  if (!fromPath) return process.execPath;
  try { if (realpathSync(fromPath) === realpathSync(process.execPath)) return fromPath; } catch { /* keep execPath */ }
  return process.execPath;
}
const shellQuote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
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
export function codexTables({ command, args, env, timeoutS }) {
  const envLine = Object.entries(env).map(([k, v]) => `${k} = ${tq(v)}`).join(", ");
  return [
    `[mcp_servers.${SERVER}]`,
    `command = ${tq(command)}`,
    `args = [${args.map(tq).join(", ")}]`,
    `env = { ${envLine} }`,
    `startup_timeout_sec = 60`,
    `tool_timeout_sec = ${timeoutS}`,
    "",
    `[mcp_servers.${SERVER}.tools.ask_claude]`,
    `approval_mode = "approve"`,
    "",
    `[mcp_servers.${SERVER}.tools.get_job]`,
    `approval_mode = "approve"`,
    "",
  ].join("\n");
}

function run(bin, args) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 60_000 });
  return { ok: r.status === 0, out: `${r.stdout || ""}${r.stderr || ""}`.trim() };
}

function plan(opts) {
  const { values } = effective(null);
  const claudeBin = which("claude", process.env.BRIGHELLA_CLAUDE_BIN || values.claude_bin);
  const codexBin = which("codex", process.env.BRIGHELLA_CODEX_BIN || values.codex_bin);
  const sides = opts.only ? [opts.only] : ["claude", "codex"];
  const maxS = Math.max(effective("codex").values.max_timeout_s, effective("claude").values.max_timeout_s);
  return { claudeBin, codexBin, sides, maxS };
}

export function setup(opts = {}) {
  const say = (s) => console.log(s);
  const { claudeBin, codexBin, sides, maxS } = plan(opts);
  const dry = !!opts.dryRun;
  const record = existsSync(installFile()) ? JSON.parse(readFileSync(installFile(), "utf8")) : {};
  if (!claudeBin) say("! claude not found in PATH: install Claude Code, or set BRIGHELLA_CLAUDE_BIN.");
  if (!codexBin) say("! codex not found in PATH: install Codex CLI, or set BRIGHELLA_CODEX_BIN.");
  if (!claudeBin || !codexBin) say("  Both CLIs are needed: each one is the agent of the other.");
  say(`${dry ? "Dry run, nothing is changed. " : ""}Brighella ${VERSION}`);
  const copied = prepareInstall(dry);
  if (copied) say(`- files: copied to ${copied} (the npx cache is temporary)`);

  if (!dry) {
    ensureFile();
    if (claudeBin) setSetting("claude_bin", claudeBin);
    if (codexBin) setSetting("codex_bin", codexBin);
  }
  say(`- settings: ${join(configDir(), "config.json")} (change them later with \`brighella config\`)`);

  if (sides.includes("claude")) {
    if (!claudeBin) say("- Claude Code: skipped (claude not found)");
    else {
      const l = launch("ask_codex");
      const json = JSON.stringify({ type: "stdio", command: l.command, args: l.args, env: {} });
      say(`- Claude Code: MCP server "${SERVER}" (user scope) exposing ask_codex: ${[l.command, ...l.args].join(" ")}`);
      const timeoutMs = String((maxS + 60) * 1000);
      say(`- Claude Code: env MCP_TOOL_TIMEOUT=${timeoutMs} in ${claudeSettings()}`);
      const wantHook = opts.hook === undefined ? !!record.claude?.hook : opts.hook;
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

  if (sides.includes("codex")) {
    if (!codexBin) say("- Codex: skipped (codex not found)");
    else {
      const l = launch("ask_claude");
      // Codex starts MCP servers with a reduced environment: give the paths we need.
      const path = [...new Set([dirname(nodeBin()), claudeBin && dirname(claudeBin), dirname(codexBin), "/usr/local/bin", "/usr/bin", "/bin"].filter(Boolean))].join(":");
      say(`- Codex: MCP server "${SERVER}" exposing ask_claude in ${codexToml()} (tool_timeout_sec=${maxS + 60}, ask_claude and get_job pre-approved)`);
      if (!dry) {
        backup(codexToml());
        const before = existsSync(codexToml()) ? readFileSync(codexToml(), "utf8") : "";
        let text = removeCodexTables(before).replace(/\s*$/, "");
        text = (text ? `${text}\n\n` : "") + codexTables({ command: l.command, args: l.args, env: { PATH: path, HOME: homedir() }, timeoutS: maxS + 60 });
        mkdirSync(dirname(codexToml()), { recursive: true });
        writeFileSync(codexToml(), text);
        record.codex = { ...(record.codex || {}), createdFile: record.codex?.createdFile ?? !before };
      }
    }
  }

  for (const [bin, args, name] of [[claudeBin, ["mcp", "get", "codex-bridge"], "Claude Code"], [codexBin, ["mcp", "get", "claude-bridge"], "Codex"]]) {
    if (bin && run(bin, args).ok) say(`! ${name} still has an older bridge registered ("${args[2]}"). Remove it if Brighella replaces it.`);
  }
  if (!dry) {
    mkdirSync(configDir(), { recursive: true });
    writeFileSync(installFile(), JSON.stringify({ ...record, version: VERSION }, null, 2) + "\n");
    say("Done. Restart Claude Code and Codex, then run `brighella doctor`.");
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
    delete record.codex;
  }
  if (!record.claude && !record.codex) {
    rmSync(installFile(), { force: true });
    if (existsSync(dataDir())) { rmSync(dataDir(), { recursive: true, force: true }); say(`- files: removed ${dataDir()}`); }
  }
  else writeFileSync(installFile(), JSON.stringify(record, null, 2) + "\n");
  say("Your settings file is kept; delete it with `rm -r " + configDir() + "` if you want.");
}
