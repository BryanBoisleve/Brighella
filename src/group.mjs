// Groups of agent jobs: ask_all (one question, several agents) and ask_swarm (several tasks).
// A group is a job like the others (get_job, cancel, watch), whose answer gathers its tasks'.
import { resolve } from "node:path";
import { prepare, start, jobs, saveMeta, saveOutput, newJobId, watchCancelFile, page, UserError } from "./run.mjs";
import { effective } from "./config.mjs";
import { BY_ID, BY_TOOL } from "./agents/index.mjs";
import { gitRoot } from "./worktree.mjs";

const MAX_TASKS = 50;

// items: [{ label, adapter, args }]. Returns the group job; group.done resolves to its text.
export function startGroup({ kind, items, maxParallel, background, onProgress, title, cwd, header, failWhenAllFail = true }) {
  const id = newJobId();
  const group = { id, agent: kind, kind, mode: kind, status: "running", started: Date.now(), background, cwd, title, children: [], cancelRequested: false };
  const running = new Set();
  group.cancel = () => { group.cancelRequested = true; for (const j of running) j.cancel(); };
  jobs.set(id, group);
  saveMeta(group);
  watchCancelFile(group);

  const results = new Array(items.length);
  let finished = 0;
  const runOne = async (i) => {
    const it = items[i];
    if (group.cancelRequested) { results[i] = { label: it.label, error: "cancelled before start" }; return; }
    let p;
    try { p = prepare(it.adapter, it.args); } catch (e) { results[i] = { label: it.label, error: e.message }; return; }
    const job = start(p, { group: id, onProgress: (m) => onProgress?.(`${it.label}: ${m}`) });
    group.children.push(job.id);
    saveMeta(group);
    running.add(job);
    try { results[i] = { label: it.label, id: job.id, text: await job.done }; }
    catch (e) { results[i] = { label: it.label, id: job.id, error: e.message }; }
    finally {
      running.delete(job);
      results[i].s = Math.round(((job.ended || Date.now()) - job.started) / 1000);
      finished++;
      group.progress = `${finished}/${items.length} finished, last: ${it.label}`;
      saveMeta(group);
      onProgress?.(group.progress);
    }
  };
  const queue = items.map((_, i) => i);
  const workers = Array.from({ length: Math.max(1, Math.min(maxParallel, items.length)) }, async () => {
    while (queue.length) await runOne(queue.shift());
  });

  group.done = Promise.all(workers).then(() => {
    const ok = results.filter((r) => !r.error).length;
    const sections = results.map((r) => r.error
      ? `## ${r.label} (failed${r.id ? `, job ${r.id}` : ""}${r.s !== undefined ? `, ${r.s} s` : ""})\n${r.error}`
      : `## ${r.label} (job ${r.id}, ${r.s} s)\n${r.text}`);
    const body = [header, ...sections].filter(Boolean).join("\n\n");
    const footer = `${kind}: ${ok}/${items.length} succeeded${group.cancelRequested ? ", cancelled" : ""}\njob_id: ${id}`;
    group.chars = body.length;
    group.footer = footer;
    saveOutput(id, body);
    const { values } = effective(null);
    const text = page(body, 0, values.output_max_chars, id, footer);
    if (group.cancelRequested) { group.status = "cancelled"; throw new Error(`Cancelled.\n\n${text}`); }
    if (failWhenAllFail && ok === 0) { group.status = "failed"; group.error = "every task failed"; throw new Error(text); }
    group.status = "done";
    return text;
  }).finally(() => { group.ended = Date.now(); saveMeta(group); });
  group.done.catch(() => {});
  return group;
}

const fitEffort = (adapter, e) => (e !== undefined && adapter.extraSchema.effort.enum.includes(e) ? e : undefined);

function available(exposed) {
  return exposed.filter((a) => effective(a.id).values.enabled);
}

function pick(exposed, id, where) {
  const ad = BY_ID[id] || BY_TOOL[id]; // "codex" or "ask_codex"
  const ok = available(exposed);
  if (!ad || !ok.includes(ad)) throw new UserError(`${where}: agent "${id}" is not available here (available: ${ok.map((a) => a.id).join(", ") || "none"}).`);
  return ad;
}

// ask_all: the same question to several agents, in parallel, read-only.
export function panel(exposed, a, { onProgress } = {}) {
  if (typeof a.prompt !== "string" || !a.prompt.trim()) throw new UserError("prompt is required");
  const ids = Array.isArray(a.agents) && a.agents.length ? [...new Set(a.agents)] : available(exposed).map((x) => x.id);
  if (!ids.length) throw new UserError("ask_all: no agent is available (all turned off?).");
  const adapters = [...new Set(ids.map((id) => pick(exposed, id, "ask_all")))];
  const items = adapters.map((ad) => ({
    label: ad.label, adapter: ad,
    args: { prompt: a.prompt, cwd: a.cwd, effort: fitEffort(ad, a.effort), timeout_s: a.timeout_s, web_search: a.web_search, background: !!a.background },
  }));
  const header = `ask_all: the same question went to ${adapters.map((x) => x.label).join(", ")}, read-only. ` +
    "Compare the answers, check each claim against the code, and say where they disagree.";
  return startGroup({ kind: "ask_all", items, maxParallel: Math.min(items.length, effective(null).values.max_parallel), background: !!a.background, onProgress,
    title: a.prompt.replace(/\s+/g, " ").slice(0, 120), cwd: a.cwd, header });
}

// ask_swarm: several tasks, each with its agent, folder and prompt, at most max_parallel at once.
export function swarm(exposed, a, { onProgress } = {}) {
  const tasks = a.tasks;
  if (!Array.isArray(tasks) || !tasks.length) throw new UserError("tasks is required: a list of { agent, prompt, cwd }");
  if (tasks.length > MAX_TASKS) throw new UserError(`at most ${MAX_TASKS} tasks per swarm`);
  const { values: g } = effective(null);
  const cap = g.max_parallel;
  const maxParallel = Math.max(1, Math.min(Number(a.max_parallel) || cap, cap));

  // Write tasks in the same repo would wait for each other's lock: give them worktrees.
  const roots = tasks.map((t) => (t && t.write && !t.patch && t.worktree === undefined && typeof t.cwd === "string" ? gitRoot(resolve(t.cwd)) : null));
  const count = {};
  for (const r of roots) if (r) count[r] = (count[r] || 0) + 1;

  const items = tasks.map((t, i) => {
    if (!t || typeof t !== "object") throw new UserError(`tasks[${i}] must be an object`);
    const ad = pick(exposed, t.agent, `tasks[${i}]`);
    const auto = g.swarm_worktree && roots[i] && count[roots[i]] > 1;
    return {
      label: `Task ${i + 1}: ${ad.label}${t.label ? `, ${String(t.label).slice(0, 60)}` : ""}${auto ? " (worktree)" : ""}`,
      adapter: ad,
      args: {
        prompt: t.prompt, cwd: t.cwd, write: !!t.write, patch: !!t.patch, worktree: auto ? true : !!t.worktree,
        effort: fitEffort(ad, t.effort), web_search: !!t.web_search, review_by: t.review_by, timeout_s: t.timeout_s ?? a.timeout_s,
        background: !!a.background,
      },
    };
  });
  return startGroup({ kind: "swarm", items, maxParallel, background: !!a.background, onProgress,
    title: `${tasks.length} tasks`, cwd: tasks[0]?.cwd, header: null });
}
