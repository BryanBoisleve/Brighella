// User settings. Read again on every call, so a change applies without restarting anything.
//
// File: <config dir>/config.json
//   { "global": { ... }, "codex": { ... }, "claude": { ... }, "gemini": { ... }, "mistral": { ... },
//     "grok": { ... }, "copilot": { ... } }
// A section applies when that agent is the one being called: "codex" when Claude or Gemini
// calls Codex, "claude" when Codex or Gemini calls Claude, "gemini" when Claude or Codex calls Gemini.
//
// Precedence, lowest to highest: defaults < file "global" < file "<agent>" <
// env BRIGHELLA_<KEY> < env BRIGHELLA_<AGENT>_<KEY>. Call arguments then apply on top, but
// never beyond the allow_* / max_* caps.
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { configFile } from "./paths.mjs";

export const AGENTS = ["codex", "claude", "gemini", "mistral", "grok", "copilot"];
export const LABELS = { codex: "Codex", claude: "Claude", gemini: "Gemini", mistral: "Mistral", grok: "Grok", copilot: "Copilot" };
// Called agents that are off until the user turns them on, and why.
export const OPT_IN = {
  mistral: "limits enforced by the Vibe CLI, no OS sandbox",
  grok: "OS sandbox; xAI receives what it reads",
  copilot: "limits enforced by the Copilot CLI, no OS sandbox",
};
const emptyFile = () => Object.fromEntries([["global", {}], ...AGENTS.map((a) => [a, {}])]);
export const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];

export const DEFAULT_DENY = [
  "~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "~/.config/gh/**", "~/.netrc",
  "~/.config/gcloud/**", "~/.azure/**", "~/.kube/**", "~/.docker/config.json",
  "~/AppData/Roaming/gh/**", "~/AppData/Roaming/gnupg/**", "~/AppData/Roaming/gcloud/**", "~/AppData/Roaming/GitHub CLI/**", "~/_netrc",
  "**/.env", "**/.env.*", "**/*.pem", "**/*.key",
];

// scope "global": only in the "global" section. agents: the setting only matters for those agents.
// byAgent: a different default for some agents.
export const SCHEMA = {
  enabled:            { type: "bool", default: true, byAgent: { mistral: false, grok: false, copilot: false }, desc: "Offer this agent's tool (Mistral, Grok and Copilot: off until you turn them on)." },
  allow_write:        { type: "bool", default: true, desc: "Allow calls with write=true (agent may edit files in cwd)." },
  allow_web_search:   { type: "bool", default: true, desc: "Allow calls with web_search=true." },
  allow_background:   { type: "bool", default: true, desc: "Allow calls with background=true." },
  allow_patch:        { type: "bool", default: true, desc: "Allow calls with patch=true (the agent edits a throwaway copy, you get a diff)." },
  allow_worktree:     { type: "bool", default: true, desc: "Allow calls with worktree=true (the agent edits its own git worktree and branch)." },
  strict_read:        { type: "bool", default: false, agents: ["claude", "codex"], desc: "The agent may only read inside cwd (plus system files for Codex). Gemini already reads outside cwd only in read-only calls." },
  deny_paths:         { type: "list", default: DEFAULT_DENY, desc: "Paths the agent may never read or edit (Codex: needs Codex 0.180+ permission profiles)." },
  subagents:          { type: "bool", default: false, agents: ["codex"], desc: "Let Codex start its own sub-agents (uses more quota)." },
  effort:             { type: "enum", values: EFFORTS, default: "medium", desc: "Default reasoning effort." },
  max_effort:         { type: "enum", values: EFFORTS, default: "medium", desc: "Highest effort a call may ask for." },
  model:              { type: "string", nullable: true, default: null, desc: "Model to use (null: the CLI's default)." },
  model_quick:        { type: "string", nullable: true, default: null, desc: "Model of level=quick calls (null: a light model when Brighella knows one, unless \"model\" is set)." },
  model_deep:         { type: "string", nullable: true, default: null, desc: "Model of level=deep calls (null: the strongest model Brighella knows, unless \"model\" is set)." },
  archive_sessions:   { type: "bool", default: true, agents: ["codex"], desc: "Archive the Codex sessions Brighella starts, so that they do not fill your Codex session list." },
  max_calls_per_hour: { type: "int", nullable: true, min: 1, default: null, desc: "Cap on calls per hour, all conversations together (null: no cap)." },
  max_calls_per_day:  { type: "int", nullable: true, min: 1, default: null, desc: "Cap on calls per 24 hours, all conversations together (null: no cap)." },
  max_parallel:       { type: "int", min: 1, default: 3, scope: "global", desc: "Most agent calls an ask_all or ask_swarm runs at the same time." },
  swarm_worktree:     { type: "bool", default: true, scope: "global", desc: "ask_swarm: write tasks in a git repo get their own worktree, so they never wait for each other." },
  review_by:          { type: "enum", values: AGENTS, nullable: true, default: null, desc: "Agent that reviews the diff after every write call (null: no review unless review_by is passed)." },
  fallback:           { type: "list", default: [], desc: "Agents to try, in order, when this one fails for quota or rate limit and changed nothing." },
  max_turns:          { type: "int", min: 1, default: 40, agents: ["mistral", "grok"], desc: "Most turns of a Mistral or Grok run." },
  max_budget_usd:     { type: "number", nullable: true, min: 0, default: null, agents: ["claude"], desc: "Spending cap per Claude call, in USD (API billing only)." },
  timeout_s:          { type: "int", min: 10, default: 600, desc: "Default time limit of a call, lock wait included." },
  max_timeout_s:      { type: "int", min: 10, default: 600, desc: "Highest timeout_s for a foreground call. Keep it under the client's MCP timeout." },
  background_max_timeout_s: { type: "int", min: 10, default: 3600, desc: "Highest timeout_s for a background call." },
  lock_wait_s:        { type: "int", min: 0, default: 300, desc: "How long a write call waits for a folder locked by another conversation." },
  lock:               { type: "bool", default: true, desc: "Lock folders during write calls." },
  checkpoint:         { type: "bool", default: true, desc: "Snapshot the folder before a write call and report what changed." },
  max_depth:          { type: "int", min: 0, default: 1, desc: "How deep agents may call each other (1: master -> agent only)." },
  max_tries:          { type: "int", min: 1, default: 2, desc: "expect: most tries of an agent before its result is returned as it is." },
  short_answers:      { type: "bool", default: false, desc: "Return a summary of each answer; the full answer is read with get_job." },
  quota_wait_max_h:   { type: "int", min: 1, default: 6, desc: "wait_on_quota: longest wait for a quota to come back, in hours." },
  auto_review_by:     { type: "enum", values: AGENTS, nullable: true, default: null, scope: "global", desc: "Automatic review (setup --auto-review): the reviewer (null: the first other agent)." },
  auto_review_per_day: { type: "int", min: 1, default: 20, scope: "global", desc: "Automatic review: most reviews per day." },
  bench_commands:     { type: "bool", default: false, scope: "global", desc: "brighella bench: run the test commands you wrote and approved, outside any agent sandbox." },
  bench_max_calls:    { type: "int", min: 1, default: 30, scope: "global", desc: "brighella bench: most calls of one run, checks included." },
  memory_suggest:     { type: "bool", default: false, scope: "global", desc: "Let the agents suggest a line for the project memory. Nothing is used before you accept it." },
  keep_prompts:       { type: "bool", default: true, scope: "global", desc: "Keep what was asked with each job, on this machine only, so that the watch page can replay it." },
  notify:             { type: "bool", default: false, scope: "global", desc: "Desktop notification when a job longer than a minute ends." },
  chat:               { type: "enum", values: ["ask", "on", "off"], default: "ask", scope: "global", desc: "The chat of the watch page, which reads the conversations of your CLIs and continues them: ask (the page asks you first), on, off." },
  open_dashboard:     { type: "enum", values: ["once", "always", "never"], default: "once", scope: "global", desc: "The watch page opens by itself: once ever, at the first call; at the first call of each session; or never." },
  output_max_chars:   { type: "int", min: 1000, default: 60000, desc: "Longest answer returned at once; the rest is read with get_job offset." },
  retention_days:     { type: "int", min: 1, default: 30, desc: "Days to keep job outputs, session records and checkpoints." },
  log_level:          { type: "enum", values: ["off", "error", "info", "debug"], default: "info", desc: "Log detail. Prompts and answers are never logged." },
  hook:               { type: "bool", default: false, scope: "global", desc: "Set by `setup --hook`: Claude Code edits respect the locks." },
  codex_bin:          { type: "string", nullable: true, default: null, scope: "global", desc: "Path to the codex binary (null: found in PATH)." },
  claude_bin:         { type: "string", nullable: true, default: null, scope: "global", desc: "Path to the claude binary (null: found in PATH)." },
  gemini_bin:         { type: "string", nullable: true, default: null, scope: "global", desc: "Path to the agy binary, Google Antigravity CLI (null: found in PATH or ~/.local/bin)." },
  mistral_bin:        { type: "string", nullable: true, default: null, scope: "global", desc: "Path to the vibe binary, Mistral Vibe CLI (null: found in PATH or ~/.local/bin)." },
  grok_bin:           { type: "string", nullable: true, default: null, scope: "global", desc: "Path to the grok binary, xAI's Grok Build CLI (null: found in PATH, ~/.grok/bin or ~/.local/bin)." },
  copilot_bin:        { type: "string", nullable: true, default: null, scope: "global", desc: "Path to the copilot binary, GitHub Copilot CLI (null: found in PATH)." },
};

export class ConfigError extends Error {}

export function parseValue(key, raw) {
  const s = SCHEMA[key];
  if (!s) throw new ConfigError(`unknown setting: ${key}`);
  if (typeof raw !== "string") return validate(key, raw);
  const t = raw.trim();
  if (s.nullable && ["null", "none", ""].includes(t.toLowerCase())) return null;
  switch (s.type) {
    case "bool": {
      const v = t.toLowerCase();
      if (["true", "yes", "on", "1"].includes(v)) return true;
      if (["false", "no", "off", "0"].includes(v)) return false;
      throw new ConfigError(`${key} expects true or false, got "${raw}"`);
    }
    case "int": case "number": return validate(key, Number(t));
    case "list": {
      if (t.startsWith("[")) {
        try { return validate(key, JSON.parse(t)); } catch (e) { if (e instanceof ConfigError) throw e; throw new ConfigError(`${key}: invalid JSON list`); }
      }
      return validate(key, t ? t.split(",").map((x) => x.trim()).filter(Boolean) : []);
    }
    default: return validate(key, t);
  }
}

export function validate(key, v) {
  const s = SCHEMA[key];
  if (!s) throw new ConfigError(`unknown setting: ${key}`);
  if (v === null) {
    if (s.nullable) return null;
    throw new ConfigError(`${key} cannot be null`);
  }
  const bad = (what) => { throw new ConfigError(`${key} expects ${what}, got ${JSON.stringify(v)}`); };
  switch (s.type) {
    case "bool": if (typeof v !== "boolean") bad("true or false"); break;
    case "int": if (!Number.isInteger(v)) bad("an integer"); if (s.min !== undefined && v < s.min) bad(`a value >= ${s.min}`); break;
    case "number": if (typeof v !== "number" || !Number.isFinite(v)) bad("a number"); if (s.min !== undefined && v < s.min) bad(`a value >= ${s.min}`); break;
    case "enum": if (!s.values.includes(v)) bad(`one of ${s.values.join(", ")}`); break;
    case "list": if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) bad("a list of strings");
      if (key === "fallback" && !v.every((x) => AGENTS.includes(x))) bad(`a list of agents among ${AGENTS.join(", ")}`); break;
    case "string": if (typeof v !== "string" || !v) bad("a non-empty string"); break;
  }
  return v;
}

// Splits "codex.allow_write" into { section: "codex", key: "allow_write" }.
export function parseKey(full) {
  const [a, b] = full.includes(".") ? full.split(".", 2) : ["global", full];
  if (!["global", ...AGENTS].includes(a)) throw new ConfigError(`unknown section "${a}" (use global, ${AGENTS.join(", ")})`);
  if (!SCHEMA[b]) throw new ConfigError(`unknown setting: ${b}`);
  if (a !== "global" && SCHEMA[b].scope === "global") throw new ConfigError(`${b} can only be set globally`);
  return { section: a, key: b };
}

export function readFile() {
  const f = configFile();
  if (!existsSync(f)) return emptyFile();
  let raw;
  try { raw = JSON.parse(readFileSync(f, "utf8").replace(/^\uFEFF/, "")); } catch (e) {
    throw new ConfigError(`${f} is not valid JSON (${e.message}). Fix it or run \`brighella config reset --all\`.`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError(`${f} must contain a JSON object`);
  return Object.fromEntries(Object.keys(emptyFile()).map((k) => [k, raw[k] || {}]));
}

function writeFile(data) {
  const f = configFile();
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  renameSync(tmp, f);
}

// strict_read is only for the agents that have it.
export const readsStrictly = (agent, values) => !!values.strict_read && SCHEMA.strict_read.agents.includes(agent);

// Effective settings for one agent, with the source of each value.
// Invalid values in the file or env are skipped and reported in `problems`, never fatal.
export function effective(agent, { strict = false } = {}) {
  let file;
  const problems = [];
  try { file = readFile(); } catch (e) { if (strict) throw e; problems.push(e.message); file = emptyFile(); }
  const values = {}, sources = {};
  for (const [key, s] of Object.entries(SCHEMA)) {
    values[key] = s.byAgent && agent in s.byAgent ? s.byAgent[agent] : s.default; sources[key] = "default";
    const layers = [["file:global", file.global[key]], [`file:${agent}`, s.scope === "global" ? undefined : file[agent]?.[key]]];
    for (const [src, v] of layers) {
      if (v === undefined) continue;
      try { values[key] = validate(key, v); sources[key] = src; } catch (e) { problems.push(`${src}: ${e.message}`); }
    }
    const envs = [`BRIGHELLA_${key.toUpperCase()}`];
    if (agent && s.scope !== "global") envs.push(`BRIGHELLA_${agent.toUpperCase()}_${key.toUpperCase()}`);
    for (const name of envs) {
      if (process.env[name] === undefined) continue;
      try { values[key] = parseValue(key, process.env[name]); sources[key] = `env:${name}`; } catch (e) { problems.push(`env ${name}: ${e.message}`); }
    }
  }
  return { values, sources, problems };
}

export function getSetting(full) {
  const { section, key } = parseKey(full);
  const file = readFile();
  return file[section][key];
}

export function setSetting(full, raw) {
  const { section, key } = parseKey(full);
  const value = parseValue(key, raw);
  const file = readFile(); // throws on a broken file: never overwrite it
  file[section][key] = value;
  writeFile(file);
  return value;
}

export function resetSetting(full) {
  const { section, key } = parseKey(full);
  const file = readFile();
  delete file[section][key];
  writeFile(file);
}

export function resetAll() { writeFile(emptyFile()); }

export function ensureFile() { if (!existsSync(configFile())) resetAll(); }
