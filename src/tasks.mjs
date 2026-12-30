// Tasks the user schedules on the watch page: an agent is asked the same thing at the days and hours
// they chose. It reads, or proposes a change that waits for their yes: nothing is written in the folder
// before that. No tool lets an agent make, change or start one.
// The watch page runs them. It stays in the background while there are some, and the next session of a
// CLI starts it again after the computer was restarted. Nothing is installed in the system.
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { AGENTS, effective, EFFORTS } from "./config.mjs";
import { launch } from "./dispatch.mjs";
import { UserError } from "./errors.mjs";
import { log } from "./log.mjs";
import { withMutexSync } from "./mutex.mjs";
import { privateState, stateDir } from "./paths.mjs";
import { pidAlive } from "./lock.mjs";
import { listJobs, newJobId } from "./run.mjs";
import { readJob } from "./apply.mjs";

const MOST = 50;
const LATE_MS = 12 * 3_600_000; // the computer was off: done when it is back, unless it is too late
const file = () => join(stateDir(), "tasks.json");
export function readTasks() {
  let text;
  try { text = readFileSync(file(), "utf8"); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
  const l = JSON.parse(text);
  if (!Array.isArray(l)) throw new Error("not a list");
  return l;
}
function change(f) {
  privateState();
  return withMutexSync(`${file()}.mutex`, () => {
    let l;
    try { l = readTasks(); } catch (e) { throw new UserError(`Your scheduled tasks cannot be read (${file()}: ${e.message}).`); }
    const r = f(l), t = `${file()}.${process.pid}.tmp`;
    writeFileSync(t, JSON.stringify(l, null, 2), { mode: 0o600 });
    renameSync(t, file());
    return r;
  });
}
const one = (l, id) => l.find((t) => t.id === id) || (() => { throw new UserError("This task is no longer there."); })();

// ---------- when ----------

// The last time it should have run, up to now.
export function lastSlot({ days, at }, now = Date.now()) {
  const [h, m] = at.split(":").map(Number);
  for (let i = 0; i <= 7; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i); d.setHours(h, m, 0, 0);
    if (d <= now && days.includes(d.getDay())) return d.getTime();
  }
  return 0;
}
export function nextSlot({ days, at }, now = Date.now()) {
  const [h, m] = at.split(":").map(Number);
  for (let i = 0; i <= 7; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i); d.setHours(h, m, 0, 0);
    if (d > now && days.includes(d.getDay())) return d.getTime();
  }
  return null;
}
// "run", "missed", or null: nothing to do now.
export function dueNow(t, now = Date.now()) {
  if (!t.on) return null;
  const slot = lastSlot(t.when, now);
  if (!slot || slot <= Math.max(t.since, t.slot || 0)) return null;
  return now - slot > LATE_MS ? "missed" : "run";
}

// ---------- the list ----------

function checked(b) {
  const s = (x) => (typeof x === "string" ? x.trim() : ""), bad = (m) => { throw new UserError(m); };
  const t = { name: s(b.name).replace(/\s+/g, " ").slice(0, 80), prompt: s(b.prompt), agent: s(b.agent), model: s(b.model), effort: s(b.effort), cwd: s(b.cwd), patch: b.patch === true, web: b.web === true,
    when: { at: s(b.at), days: [...new Set((Array.isArray(b.days) ? b.days : []).map(Number))].sort() } };
  if (!t.prompt) bad("Write what is to be done.");
  if (t.prompt.length > 20_000) bad("This is too long.");
  t.name ||= t.prompt.replace(/\s+/g, " ").slice(0, 60);
  if (!AGENTS.includes(t.agent)) bad("Choose an AI.");
  if (t.effort && !EFFORTS.includes(t.effort)) bad("unknown effort");
  if (!isAbsolute(t.cwd) || !existsSync(t.cwd) || !statSync(t.cwd).isDirectory()) bad("Choose a folder that exists.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t.when.at)) bad("Choose an hour.");
  if (!t.when.days.length || !t.when.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) bad("Choose at least one day.");
  return t;
}
export function saveTask(b) {
  const t = checked(b);
  return change((l) => {
    if (b.id) { const o = one(l, b.id); return Object.assign(o, t, { since: Date.now() }).id; }
    if (l.length >= MOST) throw new UserError(`At most ${MOST} tasks.`);
    const n = { id: newJobId(), ...t, on: true, since: Date.now(), last: null };
    l.push(n);
    return n.id;
  });
}
export const turnTask = (id, on) => change((l) => { const t = one(l, id); if (on && !t.on) t.since = Date.now(); t.on = !!on; }); // what was missed meanwhile is not made up for
export const removeTask = (id) => change((l) => { l.splice(l.indexOf(one(l, id)), 1); });

const jobOf = (id) => { try { return readJob(id); } catch { return null; } };
// Between the moment a run is claimed and its job, `by` is the process that starts it.
const cut = (t) => !!t.last?.by && !pidAlive(t.last.by);
// The run of an hour whose agent never started, because the process that prepared it died: made up for, once.
function neverRan(t) {
  const l = t.last;
  if (!l?.slot || l.again || l.slot <= t.since || (l.by && !cut(t))) return false;
  const m = jobOfRun(t);
  return m ? m.status === "running" && !pidAlive(m.pid) && !m.agentPid : !!l.by;
}
const jobOfRun = (t) => (t.last.job ? jobOf(t.last.job) : listJobs({ limit: Infinity, all: true }).filter((j) => j.run === `${t.id} ${t.last.slot}`).map((j) => jobOf(j.id))[0]);
const isRunning = (t) => { if (t.last?.by) return !cut(t); const m = t.last?.job && jobOf(t.last.job); return !!m && m.status === "running" && pidAlive(m.pid); };
export function listTasks() {
  return readTasks().map((t) => { const m = t.last?.job && jobOf(t.last.job); return { ...t, next: t.on ? nextSlot(t.when) : null, status: t.last?.error ? "failed" : cut(t) ? "lost" : isRunning(t) ? "running" : m ? (m.status === "running" ? "lost" : m.status) : t.last ? "done" : null }; });
}
export function tasksOn() { try { return readTasks().some((t) => t.on); } catch { return false; } }

// ---------- running ----------

const ALONE = "\n\n(This is a scheduled task: nobody is there to answer a question or to give a permission. Do what you can, and say what is missing.)";
export function runTask(adapters, id, { slot } = {}) {
  // Taken first: two pages never run it twice.
  const t = change((l) => {
    const x = one(l, id);
    const again = slot && x.last?.slot === slot && neverRan(x);
    if (slot && !((slot > (x.slot || 0) || again) && x.on)) return null;
    if (isRunning(x)) { if (slot) { x.slot = slot; return null; } throw new UserError("This task is already running."); }
    if (slot) x.slot = slot;
    x.last = { t: Date.now(), by: process.pid, ...(slot ? { slot } : {}), ...(again ? { again } : {}) };
    return { ...x };
  });
  if (!t) return null;
  let job = null, error = null;
  try {
    const adapter = adapters.find((a) => a.id === t.agent);
    if (!adapter) throw new UserError("This agent is not installed, or turned off.");
    ({ job } = launch(adapters, adapter.tool, { prompt: t.prompt + ALONE, cwd: t.cwd, patch: t.patch, web_search: t.web, background: effective(t.agent).values.allow_background, ...(t.model ? { model: t.model } : {}), ...(t.effort ? { effort: t.effort } : {}) }, { task: t.name, run: slot ? `${id} ${slot}` : undefined }));
  } catch (e) { error = e.message; }
  change((l) => { const x = l.find((y) => y.id === id); if (x) x.last = { t: Date.now(), ...(slot ? { slot } : {}), ...(t.last.again ? { again: true } : {}), ...(job ? { job: job.id } : { error }) }; });
  log("info", { event: "task", task: id, agent: t.agent, job: job?.id, late: slot ? Date.now() - slot : undefined, error: error ? "not started" : undefined });
  if (error && !slot) throw new UserError(error);
  return job;
}

// The page: looks every half minute. Returns what stops it.
export function keepTasks(adapters) {
  const look = () => {
    let l = [];
    try { l = readTasks(); } catch (e) { log("error", { event: "task", error: e.message }); return; }
    for (const t of l) try {
      const due = dueNow(t) || (t.on && t.last?.slot === lastSlot(t.when) && Date.now() - t.last.slot <= LATE_MS && neverRan(t) ? "run" : null);
      if (!due && t.last?.slot && cut(t)) { const m = jobOfRun(t); if (m) change((all) => { const x = one(all, t.id); if (cut(x)) x.last = { t: x.last.t, slot: x.last.slot, job: m.id }; }); } // it had started after all
      if (due === "run") runTask(adapters(), t.id, { slot: lastSlot(t.when) });
      else if (due === "missed") change((all) => { const x = one(all, t.id); x.slot = lastSlot(x.when); x.missed = x.slot; });
    } catch (e) { log("error", { event: "task", task: t.id, error: e.message }); }
  };
  const timer = setInterval(look, Number(process.env.BRIGHELLA_TASKS_MS) || 30_000);
  look();
  return () => clearInterval(timer);
}

export async function tasksCli(args) {
  const [what, id] = args;
  const { installedAgents } = await import("./dispatch.mjs");
  if (what === "run") return console.log(await runTask(installedAgents(), id).done);
  if (what === "on" || what === "off") { turnTask(id, what === "on"); return console.log(what === "on" ? "On. The Brighella page runs it: `brighella watch`, or your next Claude Code, Codex or Antigravity session, starts it." : "Paused."); }
  if (what === "remove") { removeTask(id); return console.log("Removed."); }
  if (what !== undefined) throw new UserError("use: brighella tasks [run|on|off|remove <id>]");
  const l = listTasks(), D = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  console.log(l.map((t) => `${t.id}  ${t.on ? "on " : "off"}  ${t.when.at} ${t.when.days.length === 7 ? "every day" : t.when.days.map((d) => D[d]).join(" ")}  ${t.agent}  ${t.name}${t.last ? `  (last: ${t.status}${t.last.job ? `, job ${t.last.job}` : ""}${t.last.error ? `, ${t.last.error}` : ""})` : ""}`).join("\n") || "No scheduled task. Make one on the page: `brighella watch`.");
}
