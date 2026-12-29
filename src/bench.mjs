// brighella bench: your own tasks, given again to each agent from the same commit, to see which one
// does them best. A task is a file, <config>/bench/<name>.json. Each run works in throwaway git
// worktrees. The results stay in <state>/bench/results.jsonl, and ask_auto reads them (pick.mjs).
//
// What decides: the task's own test command when it has one, else its criteria, checked by another
// agent. The command runs on this machine outside any agent's sandbox: only with
// bench_commands=true, only the exact command the user approved, never one an agent proposed.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { configDir, stateDir, privateState } from "./paths.mjs";
import { git, gitTree, GIT_IDENTITY } from "./checkpoint.mjs";
import { isolate, discard, diffOf, gitRoot } from "./worktree.mjs";
import { readRequest } from "./events.mjs";
import { readJob } from "./apply.mjs";
import { parseExpect } from "./expect.mjs";
import { prepare, start, checkResult, outFileOf, newJobId, PLAIN, UserError } from "./run.mjs";
import { openGroup, closeGroup } from "./group.mjs";
import { effective, AGENTS, LABELS } from "./config.mjs";
import { BY_TOOL } from "./agents/index.mjs";
import { depth, runProcess, which } from "./proc.mjs";
import { tokens } from "./stats.mjs";

export const KINDS = ["fix", "feature", "review", "test", "docs", "question"];
const NAME = /^[\w-]{1,40}$/;
export const benchDir = () => join(configDir(), "bench");
const taskFile = (name) => join(benchDir(), `${name}.json`);
const stateFile = (f) => join(stateDir(), "bench", f);
const refOf = (name) => `refs/brighella-bench/${name}`;
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 16);

// Results of a task that was changed since do not count any more.
export const taskHash = (t) => sha([t.cwd, t.commit, t.mode, t.prompt, t.role || null, t.expect || null, t.test || null, t.protect || [], t.test_timeout_s || null, t.id || null]);
const commandHash = (t) => sha([t.cwd, t.test, t.test_timeout_s || null, t.id || null]);

function checkTask(t, where) {
  const bad = (why) => { throw new UserError(`${where}: ${why}`); };
  if (!t || typeof t !== "object" || Array.isArray(t)) bad("it must be a JSON object");
  if (typeof t.cwd !== "string" || !isAbsolute(t.cwd)) bad('"cwd" must be an absolute path');
  if (typeof t.commit !== "string" || !/^[0-9a-f]{40,64}$/.test(t.commit)) bad('"commit" must be a full commit id');
  if (typeof t.prompt !== "string" || !t.prompt.trim()) bad('"prompt" is required');
  if (!["read", "patch"].includes(t.mode)) bad('"mode" must be read or patch');
  if (!KINDS.includes(t.kind)) bad(`"kind" must be one of ${KINDS.join(", ")}`);
  if (t.expect !== undefined) try { parseExpect(t.expect); } catch (e) { bad(e.message); }
  if (t.test !== undefined && (typeof t.test !== "string" || !t.test.trim())) bad('"test" must be a command');
  if (t.test && t.mode === "read") bad("a test command needs a task that changes files (mode patch)");
  if (!t.test && !t.expect) bad("nothing says what a good result is: give a test command, or criteria");
  if (t.test_timeout_s !== undefined && !(t.test_timeout_s > 0 && t.test_timeout_s <= 3600)) bad('"test_timeout_s" must be from 1 to 3600');
  if (t.protect !== undefined && !(Array.isArray(t.protect) && t.protect.every((p) => typeof p === "string" && p && !isAbsolute(p) && !p.split(/[\\/]/).includes("..")))) bad('"protect" must be a list of paths relative to the repository');
  return t;
}

export function readTask(name) {
  if (typeof name !== "string" || !NAME.test(name)) throw new UserError("a task name is letters, digits, - and _ (at most 40)");
  let text;
  try { text = readFileSync(taskFile(name), "utf8"); } catch { throw new UserError(`Unknown bench task "${name}". \`brighella bench\` lists them.`); }
  let t;
  try { t = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { throw new UserError(`${taskFile(name)} is not valid JSON (${e.message})`); }
  return { ...checkTask(t, taskFile(name)), name };
}

// { tasks, problems }: a broken file never hides the others.
export function listTasks() {
  const tasks = [], problems = [];
  let files = [];
  try { files = readdirSync(benchDir()).filter((f) => f.endsWith(".json") && NAME.test(f.slice(0, -5))).sort(); } catch { /* none */ }
  for (const f of files) { try { tasks.push(readTask(f.slice(0, -5))); } catch (e) { problems.push(e.message); } }
  return { tasks, problems };
}

function guessKind(role, mode) {
  return { reviewer: "review", security: "review", tester: "test", debugger: "fix", teacher: "question" }[role] || (mode === "patch" ? "fix" : "question");
}

// From an earlier job, or from what the user typed. Returns { task, notes }.
export function addTask({ job, name, kind, expect, test, protect, prompt, cwd, commit, patch }) {
  const notes = [];
  let role, mode = patch ? "patch" : "read";
  if (job) {
    const m = readJob(job), r = readRequest(job);
    if (!r) throw new UserError(`What job ${job} was asked is not on this machine: keep_prompts was off, or the job is too old.`);
    if (!BY_TOOL[r.tool] && r.tool !== "ask_auto") throw new UserError(`Job ${job} asked several agents. Take one of its tasks${m.children?.length ? ` (${m.children.slice(0, 6).join(", ")})` : ""}.`);
    const a = r.args;
    prompt ??= a.prompt; cwd ??= a.cwd; role = a.role; expect ??= a.expect;
    if (a.write || a.patch || a.worktree) mode = "patch";
    if (a.session_id) notes.push("That job continued an earlier session, which the agents will not have.");
    if (a.images?.length) notes.push("The images of that job are not kept with the task.");
    commit ??= m.base;
    if (!commit && mode === "patch") throw new UserError(`Job ${job} was made by an older version, which did not record the code it started from. Name it with --commit <commit>.`);
  }
  if (typeof prompt !== "string" || !prompt.trim()) throw new UserError("give the job to keep, or --prompt \"...\"");
  cwd = realpathSync.native(cwd || process.cwd());
  const root = gitRoot(cwd);
  if (!root) throw new UserError(`${cwd} is not in a git repository: a bench task starts from a commit.`);
  name ??= (job ? `task-${job}` : `task-${newJobId()}`);
  if (!NAME.test(name)) throw new UserError("a task name is letters, digits, - and _ (at most 40)");
  if (existsSync(taskFile(name))) throw new UserError(`There is already a bench task "${name}".`);
  if (commit) {
    try { commit = git(root, ["rev-parse", "--verify", "-q", "--end-of-options", `${commit}^{commit}`]); } catch { throw new UserError(`Commit ${commit} is not in ${root}.`); }
  } else {
    const { tree, head } = gitTree(root);
    commit = git(root, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", `brighella bench ${name}`], GIT_IDENTITY);
    notes.push(`${job ? "What a read-only job read is not recorded: this task" : "It"} starts from the folder as it is now, uncommitted changes included.${job ? " Another start: --commit." : ""}`);
  }
  const task = checkTask(JSON.parse(JSON.stringify({
    id: randomUUID(), cwd, commit, mode, kind: kind || guessKind(role, mode), prompt, role,
    expect: expect?.length ? parseExpect(expect) : undefined, test: test || undefined, protect: protect?.length ? protect : undefined,
  })), name);
  if (test && !protect?.length) notes.push("No protected file: an agent could change the tests to pass them. Name them with --protect (test folder, package.json...).");
  git(root, ["update-ref", refOf(name), commit]); // git must not clean it away
  mkdirSync(benchDir(), { recursive: true });
  writeFileSync(taskFile(name), JSON.stringify(task, null, 2) + "\n", { mode: 0o600 });
  return { task: { ...task, name }, notes };
}

export function removeTask(name) {
  if (!NAME.test(String(name)) || !existsSync(taskFile(name))) throw new UserError(`Unknown bench task "${name}".`);
  let cwd = null;
  try { cwd = JSON.parse(readFileSync(taskFile(name), "utf8")).cwd; } catch { /* broken file: only removed */ }
  rmSync(taskFile(name));
  if (approvals()[name]) changeApprovals(({ [name]: _, ...l }) => l);
  try { git(cwd, ["update-ref", "-d", refOf(name)]); } catch { /* the repository is gone */ }
}

// ---------- the user's yes to a command ----------

const approvals = () => { try { return JSON.parse(readFileSync(stateFile("approved.json"), "utf8")); } catch { return {}; } };
export const isApproved = (t) => approvals()[t.name] === commandHash(t);
export const approve = (t) => changeApprovals((l) => ({ ...l, [t.name]: commandHash(t) }));
function changeApprovals(change) {
  privateState();
  mkdirSync(dirname(stateFile("x")), { recursive: true });
  const f = stateFile("approved.json"), tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(change(approvals())), { mode: 0o600 });
  renameSync(tmp, f);
}

// Why this task cannot run now, or null.
export function blocked(t) {
  if (!existsSync(t.cwd)) return `its folder is gone (${t.cwd})`;
  if (!t.test) return null;
  if (!effective(null).values.bench_commands) return "it has a test command, and bench_commands is off (`brighella config set bench_commands true`)";
  if (!isApproved(t)) return "its test command is new or has changed: approve it with `brighella bench run` in a terminal";
  return null;
}

// Variables that look like keys do not reach a test command.
const SECRET_VAR = /key|token|secret|passw|credential|auth|cookie|session/i;
export const testEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET_VAR.test(k) && k !== "CLAUDECODE"));

// cmd.exe answers 1 for a command it does not know, as a test that fails does.
const CMD_WORDS = new Set("assoc break call cd chdir cls color copy date del dir echo endlocal erase exit for ftype goto if md mkdir mklink move path pause popd prompt pushd rd rem ren rename rmdir set setlocal shift start time title type ver verify vol".split(" "));
export function unknownOnWindows(command, cwd, platform = process.platform) {
  if (platform !== "win32") return false;
  const m = command.trim().match(/^"([^"]+)"|^([^\s"&|<>()%^]+)(?=\s|$)/), word = m?.[1] || m?.[2];
  return !!word && !CMD_WORDS.has(word.toLowerCase()) && !which(word) && !which(resolve(cwd, word));
}

async function runTest(t, iso, { onProc } = {}) {
  // The protected files as they were, whatever the agent did to them. Staged first, so that the
  // files it added in a protected folder go away too.
  if (t.protect?.length) {
    git(iso.wt, ["add", "-A"]);
    for (const p of t.protect) {
      const known = git(iso.wt, ["--literal-pathspecs", "ls-tree", "-r", "--name-only", iso.base, "--", p]);
      if (known) git(iso.wt, ["--literal-pathspecs", "restore", `--source=${iso.base}`, "--staged", "--worktree", "--", p]);
      else if (git(iso.wt, ["--literal-pathspecs", "ls-files", "--", p])) git(iso.wt, ["--literal-pathspecs", "rm", "-rfq", "--", p]);
      git(iso.wt, ["--literal-pathspecs", "clean", "-fdxq", "--", p]);
    }
  }
  const out = [];
  const proc = runProcess(t.test, [], { cwd: iso.agentCwd, env: testEnv(), timeoutMs: (t.test_timeout_s || 300) * 1000, shell: true, onLine: (l) => { out.push(l.slice(0, 500)); if (out.length > 40) out.shift(); } });
  onProc?.(proc);
  const r = await proc.done;
  const tail = [...out, ...r.stderr.trim().split("\n").slice(-20)].filter(Boolean).slice(-20).join("\n");
  return { pass: r.code === 0 && !r.timedOut && !r.cancelled, broken: r.code === -1, missing: [-1, 126, 127, 9009].includes(r.code) || (r.code !== 0 && unknownOnWindows(t.test, iso.agentCwd)), timedOut: r.timedOut, cancelled: r.cancelled, tail };
}

// ---------- running ----------

// The agents that check the criteria: the same one for everybody, another one for its own work.
function checkerFor(author, wanted) {
  return wanted.find((x) => x !== author) || null;
}

// What a run would do: { tasks, skipped, agents, calls }. Nothing is started.
export function planBench(adapters, { names, agents, level } = {}) {
  const all = names?.length ? { tasks: names.map(readTask), problems: [] } : listTasks();
  if (!all.tasks.length) throw new UserError(`No bench task yet${all.problems.length ? `:\n${all.problems.join("\n")}` : ". Keep one of your jobs: `brighella bench add <job>`, or the button of the watch page."}`);
  const who = agents?.length ? [...new Set(agents)].map((id) => adapters.find((x) => x.id === id) || (() => { throw new UserError(`agent "${id}" is not available here (available: ${adapters.map((x) => x.id).join(", ") || "none"})`); })()) : adapters;
  if (!who.length) throw new UserError("no agent is available");
  const tasks = [], skipped = all.problems.map((why) => ({ name: "?", why }));
  for (const t of all.tasks) { const why = blocked(t); if (why) skipped.push({ name: t.name, why }); else tasks.push(t); }
  const calls = tasks.length * who.length, checks = tasks.filter((t) => !t.test).length * who.length;
  const cap = effective(null).values.bench_max_calls;
  return { tasks, skipped, agents: who, level: level || "standard", calls, checks, cap, over: calls + checks > cap };
}

export function runBench(adapters, opts = {}, { onProgress } = {}) {
  // The tasks and agents the user said yes to, with the settings and approvals as they are now.
  const yes = opts.plan;
  const plan = planBench(adapters, yes ? { names: yes.tasks.map((t) => t.name), agents: yes.agents.map((x) => x.id), level: yes.level } : opts);
  if (depth() > 0) throw new UserError("Refused: an agent cannot start a bench.");
  if (!plan.tasks.length) throw new UserError(`Nothing to run:\n${plan.skipped.map((s) => `- ${s.name}: ${s.why}`).join("\n")}`);
  if (plan.over) throw new UserError(`This run needs up to ${plan.calls + plan.checks} calls, above bench_max_calls (${plan.cap}). Name fewer tasks or agents, or raise the setting.`);
  const group = openGroup({ kind: "bench", background: true, title: `${plan.tasks.length} task${plan.tasks.length > 1 ? "s" : ""}: ${plan.tasks.map((t) => t.name).join(", ")}`.slice(0, 120), cwd: plan.tasks[0].cwd });
  const checkers = adapters.map((x) => x.id);
  const results = [], notes = plan.skipped.map((s) => `${s.name}: not run, ${s.why}`);
  const total = plan.calls;
  // One test command at a time: two runs of the same tests can fight for a port or a file.
  let turn = Promise.resolve();
  const alone = (f) => { const r = turn.then(f); turn = r.catch(() => {}); return r; };
  const testing = new Set();
  const baseCancel = group.cancel;
  group.cancel = () => { baseCancel(); for (const p of testing) p.cancel(); };
  const test = (t, iso) => alone(async () => {
    if (group.cancelRequested) return { cancelled: true };
    let mine;
    try { return await runTest(t, iso, { onProc: (p) => { mine = p; testing.add(p); } }); } finally { testing.delete(mine); }
  });
  const copyOf = (t, denyPaths) => isolate(t.cwd, newJobId(), { from: t.commit, denyPaths });

  // A test that passes before any work proves nothing, and one that cannot start would blame the agents.
  const usable = async (t) => {
    if (!t.test) return true;
    let iso = null;
    try {
      iso = copyOf(t, effective(null).values.deny_paths);
      group.note(`${t.name}: trying its test on the starting code`);
      const r = await test(t, iso);
      if (r.cancelled) return false;
      if (r.missing) { notes.push(`${t.name}: not run, its test command does not start:\n${r.tail}`); return false; }
      if (r.timedOut) { notes.push(`${t.name}: not run, its test hits its time limit on the starting code already. Set "test_timeout_s" in its file.`); return false; }
      if (r.pass) { notes.push(`${t.name}: not run, its test already passes on the starting code, so it proves nothing.`); return false; }
      return true;
    } catch (e) { notes.push(`${t.name}: not run, ${e.message}`); return false; }
    finally { if (iso) discard(iso); }
  };

  const one = async (t, ad) => {
    const res = { task: t.name, hash: taskHash(t), kind: t.kind, agent: ad.id, level: plan.level, pass: null, by: null };
    let iso = null, job = null;
    try {
      iso = copyOf(t, effective(ad.id).values.deny_paths);
      const args = { ...PLAIN, prompt: t.prompt, role: t.role, cwd: iso.agentCwd, level: plan.level, write: t.mode === "patch", background: true };
      const p = prepare(ad, args, { inWorktree: true });
      p.cfg = { ...p.cfg, checkpoint: false }; // a throwaway copy: nothing to undo, no reference left in the repository
      job = start(p, { group: group.id, onProgress: (m) => onProgress?.(`${t.name}, ${ad.label}: ${m}`) });
      group.add(job);
      const t0 = Date.now();
      try { await job.done; } finally { res.ms = Date.now() - t0; }
      Object.assign(res, { job: job.id, model: job.model, effort: job.effort, tokens: job.tokens });
      const diff = t.mode === "patch" ? diffOf(iso) : null;
      if (t.mode === "patch" && !diff) return Object.assign(res, { pass: false, by: "no change", why: "it changed no file" });
      if (t.test) {
        const r = await test(t, iso);
        if (r.cancelled) return Object.assign(res, { why: "cancelled" });
        if (r.broken) return Object.assign(res, { why: `the test could not start: ${r.tail}`.slice(0, 300) });
        return Object.assign(res, { pass: r.pass, by: "test", why: r.pass ? "" : r.timedOut ? "the test hit its time limit" : r.tail.split("\n").slice(-3).join(" / ").slice(0, 300) });
      }
      const checker = checkerFor(ad.id, checkers);
      if (!checker) return Object.assign(res, { why: "no other agent to check it" });
      const { checks } = await checkResult({ ...p, expect: parseExpect(t.expect), reviewBy: checker }, job, {
        answer: readFileSync(outFileOf(job.id), "utf8"), diff, ch: null, cwd: iso.agentCwd, leftMs: 600_000,
      });
      const met = checks.filter((c) => c.verdict === "PASS").length, unknown = checks.some((c) => c.verdict === "NOT CHECKED");
      const failed = checks.filter((c) => c.verdict === "FAIL");
      // One criterion missed is enough to fail; one that nobody checked is never a success.
      return Object.assign(res, { by: LABELS[checker], met, total: checks.length, pass: failed.length ? false : unknown ? null : true, why: (failed[0] || checks.find((c) => c.verdict !== "PASS"))?.why || "" });
    } catch (e) {
      Object.assign(res, { job: job?.id, model: job?.model, effort: job?.effort });
      // Too slow is a failure of the agent. A quota, a sign-in or a refused call says nothing about its work.
      return Object.assign(res, { pass: e.timedOut ? false : null, by: e.timedOut ? "time limit" : null, why: String(e.message).split("\n")[0].slice(0, 300) });
    } finally { if (job) group.remove(job); if (iso) discard(iso); } // only now: cancelling also stops its checker
  };

  return closeGroup(group, (async () => {
    const run = { id: group.id, ts: new Date().toISOString() };
    const ready = [];
    for (const t of plan.tasks) if (!group.cancelRequested && await usable(t)) ready.push(t);
    // Each agent does its tasks one by one, the agents work side by side.
    const queue = [...plan.agents];
    await Promise.all(Array.from({ length: Math.min(effective(null).values.max_parallel, queue.length) }, async () => {
      while (queue.length) {
        const ad = queue.shift();
        for (const t of ready) {
          if (group.cancelRequested) return;
          const r = await one(t, ad);
          if (group.cancelRequested) Object.assign(r, { pass: null, by: null, why: "cancelled" });
          results.push(r);
          if (r.pass !== null) saveResult({ ...run, ...r });
          group.note(`${results.length}/${total}: ${ad.label} on ${t.name}, ${r.pass === null ? "not counted" : r.pass ? "passed" : "failed"}`);
          onProgress?.(group.progress);
        }
      }
    }));
    const table = ready.length ? resultsText(ready, plan.agents.map((x) => x.id), results) : "No task could run.";
    return { ok: ready.length > 0, error: "no task could run", body: [table, notes.length ? `Notes:\n${notes.map((x) => `- ${x}`).join("\n")}` : ""].filter(Boolean).join("\n\n"),
      footer: `bench: ${results.filter((r) => r.pass).length} passed, ${results.filter((r) => r.pass === false).length} failed, ${results.filter((r) => r.pass === null).length} not counted` };
  })());
}

function resultsText(tasks, agents, results) {
  const lines = [];
  for (const t of tasks) {
    lines.push(`${t.name} (${t.kind})`);
    for (const id of agents) {
      const r = results.find((x) => x.task === t.name && x.agent === id);
      if (!r) continue;
      lines.push(`  ${LABELS[id].padEnd(8)} ${r.pass === null ? "NOT COUNTED" : r.pass ? "PASS" : "FAIL"}${r.total ? ` ${r.met}/${r.total}` : ""}${r.by ? `, by ${r.by}` : ""}${r.ms ? `, ${Math.round(r.ms / 1000)} s` : ""}${r.job ? `, job ${r.job}` : ""}${r.pass || !r.why ? "" : `\n           ${r.why}`}`);
    }
  }
  return lines.join("\n");
}

// ---------- results ----------

function saveResult(r) {
  privateState();
  mkdirSync(dirname(stateFile("x")), { recursive: true });
  const { why, ...rest } = r;
  appendFileSync(stateFile("results.jsonl"), JSON.stringify(rest) + "\n", { mode: 0o600 });
}

// Every result on the tasks as they are today, oldest first.
function results() {
  let lines = [];
  try { lines = readFileSync(stateFile("results.jsonl"), "utf8").split("\n").filter(Boolean); } catch { return []; }
  const now = new Map(listTasks().tasks.map((t) => [t.name, { kind: t.kind, hash: taskHash(t) }]));
  const out = [];
  for (const l of lines) {
    let r;
    try { r = JSON.parse(l); } catch { continue; }
    const t = now.get(r.task);
    if (!t || r.hash !== t.hash || typeof r.pass !== "boolean" || !AGENTS.includes(r.agent)) continue;
    out.push({ ...r, kind: t.kind });
  }
  return out;
}

// The last result of each agent on each task.
export function latestResults(list = results()) {
  return [...new Map(list.map((r) => [`${r.agent} ${r.task}`, r])).values()];
}

// How each agent did over time: [{ agent, label, tasks, points: [{ run, ts, pass, n, models }], others }].
// Two runs are compared only on the same tasks: those of the agent's last run. A run that did not
// have them all is only counted, in others.
export function benchHistory(list = results()) {
  const out = [];
  for (const agent of AGENTS) {
    const runs = new Map();
    for (const r of list) if (r.agent === agent && r.id) { const x = runs.get(r.id) || { run: r.id, ts: r.ts, by: new Map() }; x.by.set(r.task, r); runs.set(r.id, x); }
    if (!runs.size) continue;
    const all = [...runs.values()].sort((a, b) => String(a.ts).localeCompare(String(b.ts))), tasks = [...all.at(-1).by.keys()];
    const same = all.filter((x) => tasks.every((t) => x.by.has(t)));
    out.push({ agent, label: LABELS[agent], tasks, others: all.length - same.length, points: same.map((x) => {
      const l = tasks.map((t) => x.by.get(t));
      return { run: x.run, ts: x.ts, pass: l.filter((r) => r.pass).length, n: l.length, models: [...new Set(l.map((r) => r.model || "CLI default"))] };
    }) });
  }
  return out;
}

export function formatHistory(list = benchHistory()) {
  if (!list.length) return "No result yet: `brighella bench run`.";
  return list.map((a) => [`${a.label}, on the ${a.tasks.length} task${a.tasks.length > 1 ? "s" : ""} of its last run (${a.tasks.join(", ")})`,
    ...a.points.map((p, i) => `  ${new Date(p.ts).toLocaleString().padEnd(24)} ${p.pass}/${p.n}  ${p.models.join(", ")}${i && String(a.points[i - 1].models) !== String(p.models) ? "  (another model)" : ""}`),
    ...(a.others ? [`  ${a.others} other run${a.others > 1 ? "s" : ""} did not have all these tasks`] : [])].join("\n")).join("\n\n");
}

// By agent, then by kind: { agent, label, model, pass, n, medianMs, kinds: { fix: { pass, n } } }.
export function benchSummary(results = latestResults()) {
  const by = {};
  for (const r of results) {
    const a = (by[r.agent] ||= { agent: r.agent, label: LABELS[r.agent], models: [], pass: 0, n: 0, ms: [], kinds: {} });
    const k = (a.kinds[r.kind] ||= { pass: 0, n: 0 });
    a.n++; k.n++;
    if (r.pass) { a.pass++; k.pass++; }
    if (r.ms) a.ms.push(r.ms);
    if (r.model && !a.models.includes(r.model)) a.models.push(r.model);
  }
  return Object.values(by).map(({ ms, ...a }) => ({ ...a, medianMs: ms.sort((x, y) => x - y)[Math.floor(ms.length / 2)] ?? null }))
    .sort((a, b) => b.pass / b.n - a.pass / a.n || b.n - a.n);
}

export function formatSummary(list = benchSummary()) {
  if (!list.length) return "No result yet: `brighella bench run`.";
  const kinds = KINDS.filter((k) => list.some((a) => a.kinds[k]));
  const rows = [["agent", "all", ...kinds, "median", "model"], ...list.map((a) => [a.agent, `${a.pass}/${a.n}`, ...kinds.map((k) => (a.kinds[k] ? `${a.kinds[k].pass}/${a.kinds[k].n}` : "-")), a.medianMs === null ? "-" : `${Math.round(a.medianMs / 1000)} s`, a.models.join(", ") || "CLI default"])];
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return `${rows.map((r) => r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd()).join("\n")}\n\nLast result of each agent on each task as it is now.`;
}
