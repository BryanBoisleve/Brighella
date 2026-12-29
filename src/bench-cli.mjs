// The `brighella bench` commands. Counting the calls and approving a command are asked here.
import { prompter } from "./prompt.mjs";
import { UserError, cancelAll } from "./run.mjs";
import { installedAgents } from "./dispatch.mjs";
import { effective } from "./config.mjs";
import { depth } from "./proc.mjs";
import { addTask, approve, benchDir, benchHistory, benchSummary, blocked, formatHistory, formatSummary, isApproved, latestResults, listTasks, planBench, readTask, removeTask, runBench, KINDS } from "./bench.mjs";

const USE = `use:
  brighella bench                          your tasks and the results
  brighella bench add <job>|--prompt "..." [--name n] [--kind ${KINDS.join("|")}] [--expect "..."]...
                     [--test "command"] [--protect path]... [--patch] [--commit c]
  brighella bench run [task...] [--agents codex,gemini] [--level quick|standard|deep] [--yes]
  brighella bench show <task> | remove <task> | results [--json] | history [--json]`;

// { _: words, name: value }, `many` options as lists. An unknown option is refused.
export function parseArgs(args, { one = [], many = [], flags = [] }) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--([\w-]+)(?:=([\s\S]*))?$/);
    if (!m) { out._.push(args[i]); continue; }
    const [, k, v] = m;
    if (flags.includes(k)) { out[k] = true; continue; }
    if (!one.includes(k) && !many.includes(k)) throw new UserError(`unknown option --${k}`);
    const val = v ?? args[++i];
    if (val === undefined || val === "") throw new UserError(`--${k} expects a value`);
    if (many.includes(k)) (out[k] ||= []).push(val); else out[k] = val;
  }
  return out;
}

const describe = (t) => [`${t.name}: ${t.kind}, ${t.mode === "patch" ? "changes files" : "read-only"}`, `  folder: ${t.cwd} at ${t.commit.slice(0, 10)}`, `  task: ${t.prompt.replace(/\s+/g, " ").slice(0, 200)}`,
  ...(t.test ? [`  test: ${t.test}${isApproved(t) ? "" : " (not approved yet)"}`] : []), ...(t.protect ? [`  protected: ${t.protect.join(", ")}`] : []), ...(t.expect ? t.expect.map((x) => `  expects: ${x}`) : [])].join("\n");

export async function bench(args) {
  const [sub, ...rest] = args;
  if (!sub || sub === "list") {
    const { tasks, problems } = listTasks();
    console.log(tasks.map(describe).join("\n\n") || `No bench task yet. Keep a job you know the good result of: brighella bench add <job>\n\n${USE}`);
    for (const p of problems) console.log(`! ${p}`);
    if (tasks.length) console.log(`\n${formatSummary()}\n\nTo change a task, edit its file in ${benchDir()}.`);
    return;
  }
  if (sub === "add") {
    const o = parseArgs(rest, { one: ["name", "kind", "test", "prompt", "commit", "cwd"], many: ["expect", "protect"], flags: ["patch"] });
    const { task, notes } = addTask({ ...o, job: o._[0] });
    console.log(`Kept.\n${describe(task)}`);
    for (const n of notes) console.log(`Note: ${n}`);
    console.log(`\nTry it: brighella bench run ${task.name}`);
    return;
  }
  if (sub === "show") return console.log(describe(readTask(rest[0])));
  if (sub === "remove") { removeTask(rest[0]); return console.log(`${rest[0]} removed. Its past results do not count any more.`); }
  if (sub === "results") return console.log(rest.includes("--json") ? JSON.stringify({ summary: benchSummary(), results: latestResults() }, null, 2) : formatSummary());
  if (sub === "history") return console.log(rest.includes("--json") ? JSON.stringify(benchHistory(), null, 2) : formatHistory());
  if (sub !== "run") throw new UserError(USE);

  const o = parseArgs(rest, { one: ["agents", "level"], flags: ["yes"] });
  if (depth() > 0) throw new UserError("Refused: an agent cannot start a bench.");
  const opts = { names: o._, agents: o.agents?.split(",").map((x) => x.trim()).filter(Boolean), level: o.level };
  let plan;
  const rl = prompter();
  const yes = async (q) => /^(y|yes|o|oui)$/i.test(((await rl.question(q)) ?? "").trim());
  const adapters = installedAgents();
  try {
    planBench(adapters, opts); // names and agents are right, before any question
    if (effective(null).values.bench_commands) for (const t of o._.length ? o._.map(readTask) : listTasks().tasks) {
      if (!t.test || isApproved(t)) continue;
      // A yes that lasts must come from a person, not from a pipe.
      if (!process.stdin.isTTY) { console.log(`The test command of ${t.name} is not approved yet: run this in a terminal to read and approve it.`); continue; }
      console.log(`\nThe test of ${t.name} runs this command on your machine, on code an agent wrote, outside its sandbox:\n\n  ${t.test}\n\nin a throwaway copy of ${t.cwd}${t.protect ? `, with ${t.protect.join(", ")} put back first` : ""}.`);
      if (await yes("Allow this command, now and for the next runs? [y/N] ")) approve(t);
    }
    plan = planBench(adapters, opts);
    for (const s of plan.skipped) console.log(`Not run: ${s.name}, ${s.why}`);
    if (!plan.tasks.length) throw new UserError("nothing to run");
    console.log(`\n${plan.tasks.length} task(s): ${plan.tasks.map((t) => t.name).join(", ")}\nAgents: ${plan.agents.map((x) => x.label).join(", ")}, level ${plan.level}\nCalls on your quota: ${plan.calls}${plan.checks ? `, and up to ${plan.checks} checks by another agent` : ""} (bench_max_calls: ${plan.cap})`);
    if (!plan.over && !o.yes && !(await yes("Start? [y/N] "))) return console.log("Nothing was started.");
  } finally { rl.close(); }
  const group = runBench(adapters, { ...opts, plan }, { onProgress: (m) => console.error(`  ${m}`) });
  process.on("SIGINT", cancelAll);
  console.log(await group.done);
  console.log(`\n${formatSummary()}`);
}
