// Recipes: a ready-made call, with the user's words put in it. A recipe is a JSON file,
// { "description", "tool", "args" }, where the texts may contain {{input}}, {{cwd}} and {{diff}}.
// The user's own are in <config>/recipes/<name>.json and win over the built-in ones. A recipe goes
// through the same settings and limits as any other call.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./paths.mjs";
import { AGENTS, effective } from "./config.mjs";
import { UserError } from "./errors.mjs";
import { workingDiff } from "./checkpoint.mjs";
import { cutBytes } from "./text.mjs";
import { promptLimit } from "./run.mjs";

export const BUILT_IN = {
  "pre-release": {
    description: "Every agent reviews the uncommitted changes before a release.",
    tool: "ask_all",
    args: { role: "reviewer", level: "deep", prompt: "These changes are about to be released. Find what would hurt a user: bugs, regressions, security problems, broken documentation. {{input}}\n\nThe changes:\n```diff\n{{diff}}\n```" },
  },
  "build-and-check": {
    description: "Plan, code and review by different agents, in a separate worktree.",
    tool: "ask_team",
    args: { mode: "relay", level: "standard", prompt: "{{input}}" },
  },
  "second-opinion": {
    description: "The agents debate a decision.",
    tool: "ask_team",
    args: { mode: "debate", level: "deep", prompt: "{{input}}" },
  },
  "research": {
    description: "Several agents search the web, one writes a report with the sources and what is disputed.",
    tool: "ask_team",
    args: { mode: "research", level: "standard", prompt: "{{input}}" },
  },
  "find-bug": {
    description: "Each agent looks for the cause of a bug, then they score each other's answers.",
    tool: "ask_team",
    args: { mode: "jury", level: "deep", role: "debugger", prompt: "{{input}}" },
  },
};

const TOOLS = /^ask_(all|swarm|team|codex|claude|gemini|mistral|grok|copilot)$/;
const NAME = /^[\w-]{1,40}$/;
export const recipesDir = () => join(configDir(), "recipes");

function own(name) {
  let text;
  try { text = readFileSync(join(recipesDir(), `${name}.json`), "utf8"); } catch { return null; }
  let d;
  try { d = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { throw new UserError(`Recipe ${name}: ${join(recipesDir(), `${name}.json`)} is not valid JSON (${e.message})`); }
  if (!d || !TOOLS.test(d.tool || "") || !d.args || typeof d.args !== "object" || Array.isArray(d.args)) throw new UserError(`Recipe ${name}: it needs "tool" (an ask_ tool) and "args" (an object)`);
  return d;
}

export function listRecipes() {
  let mine = [];
  try { mine = readdirSync(recipesDir()).filter((f) => f.endsWith(".json") && NAME.test(f.slice(0, -5))).map((f) => f.slice(0, -5)).sort(); } catch { /* none */ }
  return { dir: recipesDir(), own: mine, builtIn: Object.keys(BUILT_IN) };
}

export function recipe(name) {
  const found = typeof name === "string" && NAME.test(name) ? own(name) || (Object.hasOwn(BUILT_IN, name) ? BUILT_IN[name] : null) : null;
  if (!found) { const l = listRecipes(); throw new UserError(`Unknown recipe "${name}". Recipes: ${[...new Set([...l.own, ...l.builtIn])].join(", ")}. Add your own in ${l.dir}, for example ${join(l.dir, "my-recipe.json")}.`); }
  return found;
}

// The tool to call and its arguments.
export function fillRecipe(name, { input = "", cwd, level, background }) {
  const r = recipe(name);
  const raw = JSON.stringify(r.args);
  if (raw.includes("{{input}}") && !String(input).trim() && !raw.includes("{{diff}}")) throw new UserError(`Recipe ${name} needs input: what is it about?`);
  let diff = "";
  if (raw.includes("{{diff}}")) {
    diff = workingDiff(cwd, [...new Set([null, ...AGENTS].flatMap((x) => effective(x).values.deny_paths))], 600_000)?.text;
    if (!diff) throw new UserError(`Recipe ${name} works on uncommitted changes, and there are none in ${cwd} (or it is not a git repository).`);
  }
  diff = cutBytes(diff, promptLimit() * 0.8 - Buffer.byteLength(raw) - Buffer.byteLength(String(input)), "\n[diff cut here: read the files for the rest]");
  const values = { input: String(input), cwd, diff };
  // One pass: what the user or the diff contains is never filled in again.
  const fill = (v) => (typeof v === "string" ? v.replace(/\{\{(input|cwd|diff)\}\}/g, (_, k) => values[k])
    : Array.isArray(v) ? v.map(fill) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v);
  const args = fill(r.args);
  if (r.tool !== "ask_swarm") args.cwd ??= cwd;
  else if (Array.isArray(args.tasks)) args.tasks = args.tasks.map((t) => ({ cwd, ...t }));
  if (level) args.level = level;
  if (background !== undefined) args.background = background;
  return { tool: r.tool, args };
}
