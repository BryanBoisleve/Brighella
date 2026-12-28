// Security questions asked by `brighella setup` (and `brighella config security`): a profile,
// then optionally each setting. Non-interactive: --profile careful|balanced|open.
import { AGENTS, LABELS, EFFORTS, DEFAULT_DENY, SCHEMA, effective, getSetting, setSetting, resetSetting, ConfigError, OPT_IN } from "./config.mjs";
import { prompter } from "./prompt.mjs";

// Settings the wizard owns. Applying a profile resets them everywhere first.
const MANAGED_GLOBAL = ["allow_write", "allow_web_search", "allow_background", "allow_patch", "allow_worktree", "max_effort",
  "max_calls_per_hour", "max_calls_per_day", "max_parallel", "review_by", "fallback", "deny_paths"];

export const PROFILES = {
  careful: {
    title: "careful",
    text: "agents only read (no write, no web search), patch mode allowed so you still get diffs, effort up to medium, " +
      "30 calls per hour and 200 per day per agent, 2 tasks at once, Claude reads only inside the folder",
    global: { allow_write: false, allow_web_search: false, allow_worktree: false, max_effort: "medium", max_calls_per_hour: 30, max_calls_per_day: 200, max_parallel: 2 },
    agents: { claude: { strict_read: true } },
  },
  balanced: {
    title: "balanced",
    text: "agents may edit the folder when asked (folder lock, git checkpoint and undo command), patch and worktree modes, " +
      "web search when asked, effort up to medium, 3 tasks at once",
    global: {},
    agents: {},
  },
  open: {
    title: "open",
    text: "like balanced, with effort up to xhigh and 5 tasks at once",
    global: { max_effort: "xhigh", max_parallel: 5 },
    agents: {},
  },
};
const ALIASES = { prudent: "careful", equilibre: "balanced", "équilibré": "balanced", libre: "open", "1": "careful", "2": "balanced", "3": "open" };
export const profileName = (n) => {
  const k = String(n || "").trim().toLowerCase();
  const name = PROFILES[k] ? k : ALIASES[k];
  if (!name) throw new ConfigError(`unknown profile "${n}" (use careful, balanced or open)`);
  return name;
};

function resetManaged() {
  for (const k of MANAGED_GLOBAL) for (const sec of ["global", ...AGENTS]) { if (sec === "global" || SCHEMA[k].scope !== "global") resetSetting(sec === "global" ? k : `${sec}.${k}`); }
  for (const a of AGENTS) resetSetting(`${a}.enabled`);
  resetSetting("claude.strict_read");
}

// Writes a full choice: { global: {...}, agents: { claude: {...}, ... } }.
export function applyChoice(choice) {
  resetManaged();
  for (const [k, v] of Object.entries(choice.global || {})) setSetting(k, v);
  for (const [a, kv] of Object.entries(choice.agents || {})) for (const [k, v] of Object.entries(kv)) setSetting(`${a}.${k}`, v);
}

export function applyProfile(name) {
  const p = PROFILES[profileName(name)];
  applyChoice({ global: { ...p.global }, agents: structuredClone(p.agents) });
  return p.title;
}

export function summary() {
  const g = effective(null).values;
  const on = AGENTS.filter((a) => effective(a).values.enabled).map((a) => LABELS[a]);
  const extra = g.deny_paths.filter((p) => !DEFAULT_DENY.includes(p));
  const missing = DEFAULT_DENY.filter((p) => !g.deny_paths.includes(p));
  return [
    `  write in the folder: ${g.allow_write ? "allowed when asked" : "refused"}; patch: ${g.allow_patch ? "allowed" : "refused"}; worktree: ${g.allow_worktree ? "allowed" : "refused"}`,
    `  web search: ${g.allow_web_search ? "allowed when asked" : "refused"}; background jobs: ${g.allow_background ? "allowed" : "refused"}`,
    `  denied paths: default list${missing.length ? ` without ${missing.join(", ")}` : ""}${extra.length ? ` + ${extra.join(", ")}` : ""}${effective("claude").values.strict_read ? "; Claude reads only inside the folder" : ""}`,
    ...(missing.length ? [`  Restore defaults: brighella config set deny_paths '${JSON.stringify([...new Set([...DEFAULT_DENY, ...g.deny_paths])])}'`] : []),
    `  agents offered: ${on.join(", ") || "none"}`,
    `  effort up to ${g.max_effort}; calls per agent: ${g.max_calls_per_hour ?? "no cap"} per hour, ${g.max_calls_per_day ?? "no cap"} per day; ${g.max_parallel} tasks at once`,
    `  review of every write by: ${g.review_by ? LABELS[g.review_by] : "nobody (unless review_by is passed)"}; fallback on quota errors: ${g.fallback.length ? g.fallback.map((x) => LABELS[x]).join(", ") : "none"}`,
  ].join("\n");
}

const YES = ["y", "yes", "o", "oui", "true", "1"], NO = ["n", "no", "non", "false", "0"];

// found: agent ids whose CLI is installed (others are still listed, off by default).
export async function wizard({ found = AGENTS } = {}) {
  const rl = prompter();
  const say = (s) => console.log(s);
  const ask = async (q, def) => { const a = await rl.question(`${q} [${def}]: `); return a === null ? null : a.trim(); };
  const yesNo = async (q, def) => {
    for (let i = 0; i < 3; i++) {
      const a = (await ask(q, def ? "Y/n" : "y/N"));
      if (a === null || a === "") return def;
      if (YES.includes(a.toLowerCase())) return true;
      if (NO.includes(a.toLowerCase())) return false;
      say("  Please answer y or n.");
    }
    return def;
  };
  const value = async (q, def, parse) => {
    for (let i = 0; i < 3; i++) {
      const a = await ask(q, def === null || def === "" ? "empty" : def);
      if (a === null || a === "") return parse(String(def ?? ""));
      try { return parse(a); } catch (e) { say(`  ${e.message}`); }
    }
    return parse(String(def ?? ""));
  };
  try {
    say("\nSecurity settings: what the agents you call through Brighella may do.");
    say("You can change them at any time with `brighella config security` or `brighella config`.\n");
    const names = Object.keys(PROFILES);
    names.forEach((n, i) => say(`  ${i + 1}. ${PROFILES[n].title.padEnd(9)} ${PROFILES[n].text}`));
    // Already chosen once: Enter changes nothing.
    const chosen = MANAGED_GLOBAL.some((k) => ["global", ...AGENTS].some((sec) => (sec === "global" || SCHEMA[k].scope !== "global") && getSetting(sec === "global" ? k : `${sec}.${k}`) !== undefined))
      || getSetting("claude.strict_read") !== undefined || AGENTS.some((a) => getSetting(`${a}.enabled`) !== undefined);
    let name = "balanced";
    for (let i = 0; i < 3; i++) {
      const a = await ask("Profile, 1 to 3", chosen ? "keep your current settings" : "2");
      if (chosen && !a) { say("\nKept:"); say(summary()); return "current"; }
      if (a === null || a === "") break;
      try { name = profileName(a); break; } catch (e) { say(`  ${e.message}`); }
    }
    const p = PROFILES[name];
    const choice = { global: { ...p.global }, agents: structuredClone(p.agents) };
    const g = (k) => (k in choice.global ? choice.global[k] : SCHEMA[k].default);
    if (await yesNo(`Profile "${p.title}". Adjust each setting?`, false)) {
      choice.global.allow_write = await yesNo("Allow write=true (the agent edits your folder, with a lock and an undo checkpoint)?", g("allow_write"));
      choice.global.allow_patch = await yesNo("Allow patch=true (the agent edits a throwaway copy, you get a diff)?", g("allow_patch"));
      choice.global.allow_worktree = await yesNo("Allow worktree=true (the agent edits its own git worktree and branch)?", g("allow_worktree"));
      choice.global.allow_web_search = await yesNo("Allow web search when asked?", g("allow_web_search"));
      choice.global.allow_background = await yesNo("Allow background jobs?", g("allow_background"));
      const extra = await value("Extra paths agents may never read or edit, comma-separated (the default list is kept)", "", (s) => s.split(",").map((x) => x.trim()).filter(Boolean));
      if (extra.length) choice.global.deny_paths = [...DEFAULT_DENY, ...extra];
      const strict = await yesNo("Claude: read only inside the working folder (strict_read)?", !!choice.agents.claude?.strict_read);
      choice.agents.claude = { ...(choice.agents.claude || {}), strict_read: strict };
      say("Agents to offer:");
      for (const a of AGENTS) {
        const weak = OPT_IN[a];
        const note = `${found.includes(a) ? "" : " (not installed now)"}${weak ? `, ${weak}` : ""}`;
        const en = await yesNo(`  ${LABELS[a]}${note}?`, !weak);
        choice.agents[a] = { ...(choice.agents[a] || {}), enabled: en };
      }
      choice.global.max_effort = await value(`Highest effort an agent may be asked for (${EFFORTS.slice(1).join(", ")})`, g("max_effort"),
        (s) => { if (!EFFORTS.includes(s)) throw new ConfigError(`one of ${EFFORTS.join(", ")}`); return s; });
      const cap = (label) => (s) => { if (!s.trim() || s === "empty") return null; const n = Number(s); if (!Number.isInteger(n) || n < 1) throw new ConfigError(`${label}: a whole number, or empty for no cap`); return n; };
      choice.global.max_calls_per_hour = await value("Most calls per hour per agent (empty: no cap)", g("max_calls_per_hour"), cap("calls per hour"));
      choice.global.max_calls_per_day = await value("Most calls per day per agent (empty: no cap)", g("max_calls_per_day"), cap("calls per day"));
      choice.global.max_parallel = await value("Most tasks at once in a panel or swarm", g("max_parallel"),
        (s) => { const n = Number(s); if (!Number.isInteger(n) || n < 1) throw new ConfigError("a whole number of at least 1"); return n; });
      choice.global.review_by = await value(`Agent that reviews every write (${AGENTS.join(", ")}, or empty)`, g("review_by") ?? "",
        (s) => { if (!s || s === "empty") return null; if (!AGENTS.includes(s)) throw new ConfigError(`one of ${AGENTS.join(", ")}`); return s; });
      choice.global.fallback = await value("Agents to try on quota errors, in order, comma-separated (or empty)", (g("fallback") || []).join(","),
        (s) => { const l = s === "empty" ? [] : s.split(",").map((x) => x.trim()).filter(Boolean); if (!l.every((x) => AGENTS.includes(x))) throw new ConfigError(`agents among ${AGENTS.join(", ")}`); return l; });
    }
    applyChoice(choice);
    say("\nSaved:");
    say(summary());
    return name;
  } finally { rl.close(); }
}
