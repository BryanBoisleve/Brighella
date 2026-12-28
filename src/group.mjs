// Groups of agent jobs: ask_all (one question, several agents) and ask_swarm (several tasks).
// A group is a job like the others (get_job, cancel, watch), whose answer gathers its tasks'.
import { resolve } from "node:path";
import { recordEvent, forgetEvents } from "./events.mjs";
import { finished } from "./notify.mjs";
import { previewText } from "./dispatch.mjs";
import { prepare, start, jobs, saveMeta, saveOutput, newJobId, watchCancelFile, page, titleOf, UserError } from "./run.mjs";
import { effective } from "./config.mjs";
import { BY_ID, BY_TOOL } from "./agents/index.mjs";
import { gitRoot } from "./worktree.mjs";
import { choose } from "./pick.mjs";

const MAX_TASKS = 50;

// A group is opened, its jobs are added and removed as they run, and it is closed with a promise of
// { ok, body, footer, error }. group.done then resolves to the text of the answer.
// id, children, started: a relay that goes on.
export function openGroup({ kind, background, title, cwd, id = newJobId(), children = [], started = Date.now() }) {
  const running = new Set();
  const group = { id, agent: kind, kind, mode: kind, status: "running", started, background, cwd, title, children: [...children], cancelRequested: false };
  // Not enumerable: these are not part of the job file.
  const method = (name, value) => Object.defineProperty(group, name, { value });
  // The CLI that waits for a foreground group stops waiting a minute after max_timeout_s.
  method("deadline", background ? Infinity : Date.now() + effective(null).values.max_timeout_s * 1000);
  method("add", (job) => { group.children.push(job.id); running.add(job); if (group.cancelRequested) job.cancel(); saveMeta(group); });
  method("remove", (job) => running.delete(job));
  method("stopOthers", (job) => { for (const j of running) if (j !== job) j.cancel(); });
  method("note", (text) => { group.progress = text; recordEvent(id, text); saveMeta(group); });
  group.cancel = () => { group.cancelRequested = true; for (const j of running) j.cancel(); };
  jobs.set(id, group);
  saveMeta(group);
  watchCancelFile(group);
  return group;
}

// The time limit of a group's next call: its own, or what is left when there is less.
export function stepTime(group, timeoutS, agentId) {
  const left = (group.deadline - Date.now()) / 1000;
  if (left < 10) throw new UserError("no time left in this call: use background=true, which has a longer limit");
  return Math.min(timeoutS ?? effective(agentId).values.timeout_s, left);
}

// after: called once everything about the job is on disk.
export function closeGroup(group, result, { after } = {}) {
  group.done = result.then(({ ok, body, footer, error, waiting }) => {
    const foot = `${footer}${group.cancelRequested ? ", cancelled" : ""}\njob_id: ${group.id}`;
    group.chars = body.length;
    group.footer = foot;
    saveOutput(group.id, body);
    const text = page(body, 0, effective(null).values.output_max_chars, group.id, foot);
    if (group.cancelRequested) { group.status = "cancelled"; throw new Error(`Cancelled.\n\n${text}`); }
    if (!ok) { group.status = "failed"; group.error = error; throw new Error(text); }
    group.status = waiting ? "waiting" : "done"; // waiting: for the user, see relay.mjs
    return text;
  }).catch((e) => { if (group.status === "running") { group.status = "failed"; group.error = e.message; } throw e; })
    .finally(() => { group.ended = Date.now(); saveMeta(group); recordEvent(group.id, group.status); forgetEvents(group.id); finished(group); after?.(); });
  group.done.catch(() => {});
  return group;
}

// items: [{ label, adapter, args }]. Returns the group job; group.done resolves to its text.
export function startGroup({ kind, items, maxParallel, background, onProgress, title, cwd, header, failWhenAllFail = true }) {
  const group = openGroup({ kind, background, title, cwd });
  const results = new Array(items.length);
  let finished = 0;
  const runOne = async (i) => {
    const it = items[i];
    if (group.cancelRequested) { results[i] = { label: it.label, error: "cancelled before start" }; return; }
    let p;
    try { p = prepare(it.adapter, { ...it.args, timeout_s: stepTime(group, it.args.timeout_s, it.adapter.id) }); } catch (e) { results[i] = { label: it.label, error: e.message }; return; }
    p.chosen = it.why;
    const job = start(p, { group: group.id, onProgress: (m) => onProgress?.(`${it.label}: ${m}`) });
    group.add(job);
    try { results[i] = { label: it.label, id: job.id, text: await job.done }; }
    catch (e) { results[i] = { label: it.label, id: job.id, error: e.message }; }
    finally {
      group.remove(job);
      results[i].s = Math.round(((job.ended || Date.now()) - job.started) / 1000);
      finished++;
      group.note(`${finished}/${items.length} finished, last: ${it.label}`);
      onProgress?.(group.progress);
    }
  };
  const queue = items.map((_, i) => i);
  const workers = Array.from({ length: Math.max(1, Math.min(maxParallel, items.length)) }, async () => {
    while (queue.length) await runOne(queue.shift());
  });

  return closeGroup(group, Promise.all(workers).then(() => {
    const ok = results.filter((r) => !r.error).length;
    const sections = results.map((r) => r.error
      ? `## ${r.label} (failed${r.id ? `, job ${r.id}` : ""}${r.s !== undefined ? `, ${r.s} s` : ""})\n${r.error}`
      : `## ${r.label} (job ${r.id}, ${r.s} s)\n${r.text}`);
    return { ok: ok > 0 || !failWhenAllFail, error: "every task failed", body: [header, ...sections].filter(Boolean).join("\n\n"), footer: `${kind}: ${ok}/${items.length} succeeded` };
  }));
}

export const fitEffort = (adapter, e) => (e !== undefined && adapter.extraSchema.effort.enum.includes(e) ? e : undefined);

function available(exposed) {
  return exposed.filter((a) => effective(a.id).values.enabled);
}

function pick(exposed, id, where) {
  const ad = BY_ID[id] || BY_TOOL[id]; // "codex" or "ask_codex"
  const ok = available(exposed);
  if (!ad || !ok.includes(ad)) throw new UserError(`${where}: agent "${id}" is not available here (available: ${ok.map((a) => a.id).join(", ") || "none"}).`);
  return ad;
}

// "auto": the one the user's own results favour (pick.mjs).
export function pickAgent(exposed, id, where, a = {}) {
  if (id !== "auto") return { ad: pick(exposed, id, where) };
  const { order: [ad], why } = choose(available(exposed), a);
  return { ad, why };
}

// Agents named by the caller, or every available one.
export function pickAgents(exposed, agents, where) {
  const ids = Array.isArray(agents) && agents.length ? [...new Set(agents)] : available(exposed).map((x) => x.id);
  return [...new Set(ids.map((id) => pick(exposed, id, where)))];
}

// ask_all: the same question to several agents, in parallel, read-only.
export function panel(exposed, a, { onProgress } = {}) {
  if (typeof a.prompt !== "string" || !a.prompt.trim()) throw new UserError("prompt is required");
  const adapters = pickAgents(exposed, a.agents, "ask_all");
  if (!adapters.length) throw new UserError("ask_all: no agent is available (all turned off?).");
  const items = adapters.map((ad) => ({
    label: ad.label, adapter: ad,
    args: { prompt: a.prompt, cwd: a.cwd, role: a.role, level: a.level, effort: fitEffort(ad, a.effort), timeout_s: a.timeout_s, web_search: a.web_search, background: !!a.background, images: a.images, short: a.short },
  }));
  if (a.preview) return previewText(items);
  const header = `ask_all: the same question went to ${adapters.map((x) => x.label).join(", ")}, read-only. ` +
    "Compare the answers, check each claim against the code, and say where they disagree.";
  return startGroup({ kind: "ask_all", items, maxParallel: Math.min(items.length, effective(null).values.max_parallel), background: !!a.background, onProgress,
    title: titleOf(a.prompt), cwd: a.cwd, header });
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
  const roots = tasks.map((t) => (t && t.write && !t.patch && t.worktree !== false && typeof t.cwd === "string" ? gitRoot(resolve(t.cwd)) : null));
  const count = {};
  for (const r of roots) if (r) count[r] = (count[r] || 0) + 1;

  const items = tasks.map((t, i) => {
    if (!t || typeof t !== "object") throw new UserError(`tasks[${i}] must be an object`);
    const auto = !!(t.worktree === undefined && g.swarm_worktree && roots[i] && count[roots[i]] > 1);
    const { ad, why } = pickAgent(exposed, t.agent, `tasks[${i}]`, { ...t, worktree: auto || t.worktree });
    return {
      label: `Task ${i + 1}: ${ad.label}${t.label ? `, ${String(t.label).slice(0, 60)}` : ""}${auto ? " (worktree)" : ""}`,
      adapter: ad, why,
      args: {
        prompt: t.prompt, cwd: t.cwd, role: t.role, level: t.level, model: t.model, write: !!t.write, patch: !!t.patch, worktree: auto ? true : !!t.worktree,
        effort: fitEffort(ad, t.effort), web_search: !!t.web_search, review_by: t.review_by, timeout_s: t.timeout_s ?? a.timeout_s,
        background: !!a.background, expect: t.expect, max_tries: t.max_tries, short: t.short ?? a.short,
      },
    };
  });
  if (a.preview) return previewText(items);
  return startGroup({ kind: "swarm", items, maxParallel, background: !!a.background, onProgress,
    title: `${tasks.length} tasks`, cwd: tasks[0]?.cwd, header: null });
}
