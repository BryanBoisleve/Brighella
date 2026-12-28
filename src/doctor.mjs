// doctor: versions, registration, effective settings with sources, locks, and a self-test.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { effective, SCHEMA } from "./config.mjs";
import { spawnSyncBin, resolveLaunch, which } from "./proc.mjs";
import { activeLocks } from "./lock.mjs";
import { PKG_DIR, VERSION, configFile, stateDir } from "./paths.mjs";
import { BY_ID, AGENT_LIST, MASTERS } from "./agents/index.mjs";
import { AGENTS, LABELS, OPT_IN } from "./config.mjs";
import { signedInAccount } from "./agents/copilot.mjs";
import { worktreesDir } from "./worktree.mjs";
import { readdirSync } from "node:fs";
const { codex, claude, gemini } = BY_ID;
import { SERVER, findBin, codexHooks, pluginInstalled } from "./setup.mjs";

// Versions checked live.
export const TESTED = { codex: "0.180", claude: "2.1", gemini: "1.6", mistral: "3.2", grok: "1.0", copilot: "1.0" };
const INSTALL = {
  mistral: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
  grok: "curl -fsSL https://x.ai/cli/install.sh | bash",
  copilot: "npm install -g @github/copilot",
};

// How each called-only agent is signed in (null: it is not), and how to sign in.
const SIGN_IN = {
  mistral() {
    const vibe = process.env.VIBE_HOME_USER || join(homedir(), ".vibe");
    let how = process.env.MISTRAL_API_KEY ? "MISTRAL_API_KEY" : null;
    try { if (/MISTRAL_API_KEY/.test(readFileSync(join(vibe, ".env"), "utf8"))) how = "~/.vibe/.env"; } catch { /* none */ }
    try { how = JSON.parse(readFileSync(join(vibe, "auth_mechanism.json"), "utf8")).mechanism === "oidc" ? "Mistral account" : "API key"; } catch { /* never signed in with vibe --setup */ }
    return [how, "vibe --setup"];
  },
  grok() {
    const f = process.env.GROK_AUTH_PATH || join(process.env.GROK_HOME || join(homedir(), ".grok"), "auth.json");
    return [existsSync(f) ? "xAI account" : process.env.XAI_API_KEY ? "XAI_API_KEY" : null, "grok login"];
  },
  copilot() {
    const token = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"].find((k) => process.env[k]);
    return [token || (signedInAccount()?.loggedInUsers?.length ? "GitHub account" : null), "copilot login"];
  },
};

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

// Codex runs a hook only once the user trusted it, and asks again when its command changes.
// Codex itself is asked (app-server, hooks/list): "trusted", "untrusted", "modified"...,
// "missing" when it does not list our hook, null when it gives no answer (older Codex).
export function codexHookTrust(bin, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    const l = resolveLaunch(bin, ["app-server"]);
    const p = spawn(l.cmd, l.args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, shell: l.shell });
    let buf = "", over = false;
    const end = (v) => {
      if (over) return;
      over = true;
      clearTimeout(t);
      try { p.stdin.end(); } catch { /* gone */ }
      p.kill();
      resolve(v);
    };
    const t = setTimeout(() => end(null), timeoutMs);
    const send = (m) => p.stdin.write(JSON.stringify(m) + "\n");
    p.on("error", () => end(null));
    p.on("close", () => end(null));
    p.stdin.on("error", () => end(null));
    p.stdout.on("data", (d) => {
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) {
          if (m.error) return end(null);
          send({ method: "initialized" });
          send({ id: 2, method: "hooks/list", params: { cwds: [homedir()] } });
        }
        if (m.id === 2) {
          if (!Array.isArray(m.result?.data)) return end(null);
          const ours = m.result.data.flatMap((x) => x.hooks || []).find((h) => /brighella/.test(h.command || "") && / hook$/.test(h.command));
          return end(!ours ? "missing" : ours.enabled === false ? "disabled" : ours.trustStatus || null);
        }
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "brighella-doctor", version: VERSION }, capabilities: { experimentalApi: true } } });
  });
}

export async function doctor() {
  let bad = 0;
  const todo = [];
  const ok = (s) => console.log(`ok    ${s}`);
  const warn = (s) => console.log(`warn  ${s}`);
  const fail = (s) => { bad++; console.log(`FAIL  ${s}`); };

  console.log(`Brighella ${VERSION}, Node ${process.versions.node}`);
  if (Number(process.versions.node.split(".")[0]) < 20) fail("Node 20 or newer is required");
  const { values: g } = effective(null);
  let found = 0;
  for (const a of AGENT_LIST) {
    const bin = findBin(a, g);
    if (!bin) {
      if (MASTERS.includes(a.id)) warn(`${a.binName} not found: ${a.label} is not available (install it, or \`brighella config set ${a.binSetting} /path\`)`);
      else console.log(`info  ${a.binName} not found: ${a.label} is optional (\`${INSTALL[a.id]}\`)`);
      continue;
    }
    if (MASTERS.includes(a.id)) found++;
    const v = version(bin);
    const tested = TESTED[a.id];
    if (tested) (v && v.startsWith(tested) ? ok : warn)(`${a.binName} ${v || "?"} at ${bin} (tested with ${tested}.x)`);
    else warn(`${a.binName} ${v || "?"} at ${bin} (version not tested live)`);
    const caps = a.capabilities(bin);
    const missing = Object.entries(caps).filter(([, x]) => !x).map(([k]) => k);
    if (missing.length) warn(`${a.binName}: options not found, Brighella works without them: ${missing.join(", ")}`);
  }

  const anyCalled = AGENT_LIST.some((a) => !MASTERS.includes(a.id) && findBin(a, g));
  if (found < 1 || found + (anyCalled ? 1 : 0) < 2) fail("at least two CLIs are needed, one of them codex, claude or agy");
  for (const a of AGENT_LIST.filter((x) => !MASTERS.includes(x.id) && findBin(x, g))) {
    const [how, signIn] = SIGN_IN[a.id]();
    (how ? ok : warn)(`${a.label}: ${how ? `signed in (${how})` : `not signed in (run \`${signIn}\`)`}`);
    const en = effective(a.id).values.enabled;
    (en ? warn : ok)(`${a.label}: ${en ? `turned on (${OPT_IN[a.id]}): avoid private code you would not send there` : `turned off (\`brighella config set ${a.id}.enabled true\` to offer ${a.tool})`}`);
    if (a.id === "grok" && en && process.platform === "win32") warn("Grok: refused on Windows, where it has no sandbox");
    if (a.id === "grok" && en && !which("rg")) warn("Grok: ripgrep (`rg`) not found, so Grok can read files but not search in them (install ripgrep)");
  }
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
    if (!pluginInstalled()) (r.status === 0 ? ok : warn)(`Claude Code: MCP server "${SERVER}" ${r.status === 0 ? "registered" : "not registered (run `brighella setup`)"}`);
    else if (r.status === 0) warn("Claude Code: registered twice, by the plugin and by setup. Run `brighella setup` again to keep only the plugin");
    else ok("Claude Code: the Brighella plugin is installed");
  }
  const toml = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
  const hasCodex = existsSync(toml) && readFileSync(toml, "utf8").includes(`[mcp_servers.${SERVER}]`);
  (hasCodex ? ok : warn)(`Codex: MCP server "${SERVER}" ${hasCodex ? "registered" : "not registered (run `brighella setup`)"} in ${toml}`);

  let hookFile = "";
  try { hookFile = readFileSync(codexHooks(), "utf8"); } catch { /* hook off */ }
  if (codexBinA && /brighella/.test(hookFile)) {
    const trust = await codexHookTrust(codexBinA);
    if (trust === "trusted") ok("Codex: lock hook installed and trusted");
    else if (trust === null) warn("Codex: lock hook installed, but Codex did not say whether it is trusted (check with /hooks in Codex)");
    else {
      warn(`Codex: lock hook ${trust === "missing" ? "not seen by Codex" : `installed but not active (${trust})`}`);
      todo.push('Reopen Codex, type /hooks, open PreToolUse and trust "Brighella folder lock". Until then Codex ignores the folder lock.');
    }
  }

  for (const expose of AGENT_LIST.map((a) => a.tool)) {
    const tools = await selfTest(expose);
    const good = tools && ["ask_all", "ask_swarm", "ask_team", "review_job", "list_jobs", "get_job"].every((t) => tools.includes(t));
    (good ? ok : fail)(`self-test serve --expose ${expose}: ${tools ? tools.join(", ") : "no answer"}`);
  }

  console.log(`\nSettings: ${configFile()}  (state: ${stateDir()})`);
  for (const agent of AGENTS) {
    const { values, sources, problems } = effective(agent);
    console.log(`\n  When ${LABELS[agent]} is called [${agent}]:`);
    for (const k of Object.keys(SCHEMA)) {
      if (SCHEMA[k].scope === "global" || (SCHEMA[k].agents && !SCHEMA[k].agents.includes(agent))) continue;
      console.log(`    ${k.padEnd(25)} ${JSON.stringify(values[k]).padEnd(22)} ${sources[k]}`);
    }
    for (const p of problems) warn(`setting ignored: ${p}`);
  }
  const cb = findBin(codex, g);
  if (cb) {
    if (codex.capabilities(cb).permissionProfiles) ok("Codex: deny_paths and strict_read enforced by a permission profile");
    else warn("Codex: this version has no permission profiles, so it can read any file, deny_paths included. Upgrade Codex (0.180+). See SECURITY.md.");
  }

  let wts = [];
  try { wts = readdirSync(worktreesDir()).filter((f) => f.endsWith(".json")); } catch { /* none */ }
  console.log(`\nWorktrees kept by worktree=true calls: ${wts.length ? `${wts.length} in ${worktreesDir()}` : "none"}`);

  const locks = activeLocks();
  console.log(`\nLocks: ${locks.length ? "" : "none"}`);
  for (const l of locks) console.log(`  ${l.agent || "?"} writing in ${l.cwd} for ${Math.round((Date.now() - l.ts) / 1000)} s (pid ${l.pid}, job ${l.job})`);
  if (todo.length) console.log(`\nLeft for you to do:\n${todo.map((t) => `  - ${t}`).join("\n")}`);
  console.log(bad ? `\n${bad} problem(s) found.` : todo.length ? "\nNo problem found, but see what is left to do above." : "\nAll good.");
  return bad ? 1 : 0;
}
