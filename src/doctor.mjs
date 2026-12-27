// doctor: versions, registration, effective settings with sources, locks, and a self-test.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { effective, SCHEMA } from "./config.mjs";
import { which, spawnSyncBin } from "./proc.mjs";
import { activeLocks } from "./lock.mjs";
import { PKG_DIR, VERSION, configFile, stateDir } from "./paths.mjs";
import codex from "./agents/codex.mjs";
import claude from "./agents/claude.mjs";
import gemini from "./agents/gemini.mjs";
import { SERVER, findBin } from "./setup.mjs";

export const TESTED = { codex: "0.180", claude: "2.1", gemini: "1.6" };

function version(bin) {
  const r = spawnSyncBin(bin, ["--version"], { encoding: "utf8", timeout: 20_000 });
  return r.status === 0 ? (r.stdout.match(/\d+\.\d+\.\d+/) || [r.stdout.trim()])[0] : null;
}

function selfTest(expose) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [join(PKG_DIR, "bin", "brighella.mjs"), "serve", "--expose", expose], { stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    const t = setTimeout(() => { p.kill(); resolve(null); }, 5000);
    p.stdout.on("data", (d) => {
      buf += d;
      const line = buf.split("\n").find((l) => l.includes('"id":2'));
      if (line) { clearTimeout(t); p.kill(); try { resolve(JSON.parse(line).result.tools.map((x) => x.name)); } catch { resolve(null); } }
    });
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "doctor", version: "0" } } }) + "\n");
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
  });
}

export async function doctor() {
  let bad = 0;
  const ok = (s) => console.log(`ok    ${s}`);
  const warn = (s) => console.log(`warn  ${s}`);
  const fail = (s) => { bad++; console.log(`FAIL  ${s}`); };

  console.log(`Brighella ${VERSION}, Node ${process.versions.node}`);
  if (Number(process.versions.node.split(".")[0]) < 20) fail("Node 20 or newer is required");
  const { values: g } = effective(null);
  let found = 0;
  for (const a of [codex, claude, gemini]) {
    const bin = findBin(a, g);
    if (!bin) { warn(`${a.binName} not found: ${a.label} is not available (install it, or \`brighella config set ${a.binSetting} /path\`)`); continue; }
    found++;
    const v = version(bin);
    const tested = TESTED[a.id];
    (v && v.startsWith(tested) ? ok : warn)(`${a.binName} ${v || "?"} at ${bin} (tested with ${tested}.x)`);
    const caps = a.capabilities(bin);
    const missing = Object.entries(caps).filter(([, x]) => !x).map(([k]) => k);
    if (missing.length) warn(`${a.binName}: options not found, Brighella works without them: ${missing.join(", ")}`);
  }

  if (found < 2) fail("at least two of codex, claude and agy are needed");
  const geminiBin = findBin(gemini, g);
  if (geminiBin) {
    const r = spawnSyncBin(geminiBin, ["login", "--status"], { encoding: "utf8", timeout: 30_000 });
    (r.status === 0 ? ok : warn)(`Antigravity: ${r.status === 0 ? (r.stdout.trim() || "signed in") : "not signed in (run `agy login`)"}`);
    const f = join(homedir(), ".gemini", "config", "mcp_config.json");
    let reg = false;
    try { reg = !!JSON.parse(readFileSync(f, "utf8") || "{}").mcpServers?.[SERVER]; } catch { /* missing or empty */ }
    (reg ? ok : warn)(`Antigravity: MCP server "${SERVER}" ${reg ? "registered" : "not registered (run `brighella setup`)"} in ${f}`);
  }
  const claudeBin = findBin(claude, g);
  if (claudeBin) {
    const a = spawnSyncBin(claudeBin, ["auth", "status"], { encoding: "utf8", timeout: 30_000 });
    let signed = false;
    try { signed = JSON.parse(a.stdout).loggedIn === true; } catch { signed = a.status === 0 && !/not logged in/i.test(a.stdout); }
    (signed ? ok : warn)(`Claude Code: ${signed ? "signed in" : "not signed in (run `claude` and sign in, or `claude auth login`)"}`);
  }
  const codexBinA = findBin(codex, g);
  if (codexBinA) {
    const a = spawnSyncBin(codexBinA, ["login", "status"], { encoding: "utf8", timeout: 30_000 });
    const out = `${a.stdout || ""}${a.stderr || ""}`.trim();
    const signed = a.status === 0 && !/not logged in/i.test(out);
    (signed ? ok : warn)(`Codex: ${signed ? out.split("\n")[0] : "not signed in (run `codex login`)"}`);
  }
  if (claudeBin) {
    const r = spawnSyncBin(claudeBin, ["mcp", "get", SERVER], { encoding: "utf8", timeout: 30_000 });
    (r.status === 0 ? ok : warn)(`Claude Code: MCP server "${SERVER}" ${r.status === 0 ? "registered" : "not registered (run `brighella setup`)"}`);
  }
  const toml = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
  const hasCodex = existsSync(toml) && readFileSync(toml, "utf8").includes(`[mcp_servers.${SERVER}]`);
  (hasCodex ? ok : warn)(`Codex: MCP server "${SERVER}" ${hasCodex ? "registered" : "not registered (run `brighella setup`)"} in ${toml}`);

  for (const expose of ["ask_codex", "ask_claude", "ask_gemini"]) {
    const tools = await selfTest(expose);
    (tools ? ok : fail)(`self-test serve --expose ${expose}: ${tools ? tools.join(", ") : "no answer"}`);
  }

  console.log(`\nSettings: ${configFile()}  (state: ${stateDir()})`);
  for (const agent of ["codex", "claude", "gemini"]) {
    const { values, sources, problems } = effective(agent);
    console.log(`\n  When ${{ codex: "Codex", claude: "Claude", gemini: "Gemini" }[agent]} is called [${agent}]:`);
    for (const k of Object.keys(SCHEMA)) {
      if (SCHEMA[k].scope === "global" || (SCHEMA[k].agents && !SCHEMA[k].agents.includes(agent))) continue;
      console.log(`    ${k.padEnd(25)} ${JSON.stringify(values[k]).padEnd(22)} ${sources[k]}`);
    }
    for (const p of problems) warn(`setting ignored: ${p}`);
  }
  const cb = findBin(codex, g);
  if (cb) {
    if (codex.capabilities(cb).permissionProfiles) ok("Codex: deny_paths enforced by a permission profile (other files outside cwd stay readable; strict_read is Claude only)");
    else warn("Codex: this version has no permission profiles, so it can read any file, deny_paths included. Upgrade Codex (0.180+). See SECURITY.md.");
  }

  const locks = activeLocks();
  console.log(`\nLocks: ${locks.length ? "" : "none"}`);
  for (const l of locks) console.log(`  ${l.agent || "?"} writing in ${l.cwd} for ${Math.round((Date.now() - l.ts) / 1000)} s (pid ${l.pid}, job ${l.job})`);
  console.log(bad ? `\n${bad} problem(s) found.` : "\nAll good.");
  return bad ? 1 : 0;
}
