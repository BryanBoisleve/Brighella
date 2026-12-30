// One question of the user, from the chat, to several AIs at once: a new conversation with each, read
// side by side, and any of them can be gone on with. Read-only: they share one folder.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { namesOf } from "./attach.mjs";
import { effective } from "./config.mjs";
import { allowed, send, settling } from "./chats.mjs";
import { UserError } from "./errors.mjs";
import { pidAlive } from "./lock.mjs";
import { privateState, stateDir } from "./paths.mjs";
import { bareAnswer, jobs, newJobId, outFileOf, requestCancel, titleOf } from "./run.mjs";
import { readEvents } from "./events.mjs";
import { readJob } from "./apply.mjs";

const dir = () => join(stateDir(), "chats", "several");
const fileOf = (id) => { if (!/^[0-9a-f]{8}$/.test(String(id))) throw new UserError("unknown question"); return join(dir(), `${id}.json`); };
const stopFile = (id) => fileOf(id).replace(/json$/, "stop"); // seen by the process that asks the others, whichever it is
const live = new Map(); // those whose calls this process starts
function save(g) {
  privateState();
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const f = fileOf(g.id), t = `${f}.${process.pid}.tmp`;
  writeFileSync(t, JSON.stringify(g), { mode: 0o600 });
  renameSync(t, f);
}
const load = (id) => { if (live.has(id)) return live.get(id); try { return JSON.parse(readFileSync(fileOf(id), "utf8")); } catch { throw new UserError("This question is no longer there."); } };

// b: { to: [{ agent, model }], text, cwd, web, files }
export function askSeveral(adapters, b) {
  allowed();
  const to = (Array.isArray(b.to) ? b.to : []).map((x) => ({ agent: String(x?.agent), model: String(x?.model || "").trim() }));
  if (typeof b.text !== "string" || !b.text.trim()) throw new UserError("The message is empty.");
  if (to.length < 2) throw new UserError("Choose at least two AIs.");
  if (new Set(to.map((x) => x.agent)).size !== to.length || !to.every((x) => adapters.some((a) => a.id === x.agent))) throw new UserError("This list of AIs has changed. Look at it again.");
  const keep = effective(null).values.keep_prompts, most = effective(null).values.max_parallel;
  const g = { id: newJobId(), files: namesOf(b.files), title: titleOf(b.text), text: keep ? b.text : "(request not kept)", cwd: b.cwd || homedir(), t: Date.now(), owner: process.pid, items: to.map((x) => ({ ...x, job: null, error: null })) };
  live.set(g.id, g);
  save(g);
  const next = () => {
    const x = !existsSync(stopFile(g.id)) && g.items.find((i) => !i.job && !i.error);
    if (!x) return;
    let done = Promise.resolve();
    try {
      x.job = send(adapters, { agent: x.agent, model: x.model, text: b.text, files: b.files, cwd: b.cwd, web: b.web }).job;
      done = jobs.get(x.job).done.catch(() => {});
    } catch (e) { x.error = e.message; }
    save(g);
    // A stop of another page may have come meanwhile, before it could see this job.
    if (x.job && existsSync(stopFile(g.id))) try { requestCancel(x.job); } catch { /* it has ended */ }
    done.then(next);
  };
  for (let i = 0; i < Math.min(most, to.length); i++) next();
  return { id: g.id };
}

export function readSeveral(id) {
  allowed();
  const g = load(id);
  return { id: g.id, title: g.title, text: g.text, files: (g.files || []).map((name) => ({ name })), cwd: g.cwd, at: g.t, items: g.items.map((x) => {
    const out = { agent: x.agent, model: x.model, job: x.job, status: "failed", error: x.error || "" };
    if (x.error) return out;
    if (!x.job) return { ...out, ...(existsSync(stopFile(g.id)) ? { status: "cancelled" } : pidAlive(g.owner) ? { status: "waiting" } : { error: "The page was closed before this one was asked." }) };
    let m;
    try { m = readJob(x.job); } catch { return { ...out, error: "This answer is no longer kept by Brighella. It is still in the conversations of the CLI." }; }
    Object.assign(out, { model: m.model || x.model, started: m.started, ended: m.ended, chat: m.sessionId || null });
    if (m.status === "running" && !pidAlive(m.pid)) return { ...out, error: "The page was closed before the end." };
    if (m.status === "running" || settling(m.agent, m.sessionId, x.job)) return { ...out, status: "running", step: readEvents(x.job).at(-1)?.text || "" };
    if (m.status !== "done") return { ...out, status: m.status, error: String(m.error || m.status).split("\n\n---\n")[0].slice(0, 1_500) };
    try { return { ...out, status: "done", text: bareAnswer(readFileSync(outFileOf(x.job), "utf8")).slice(0, 200_000) }; } catch { return { ...out, error: "The answer could not be read." }; }
  }) };
}

export function listSeveral({ q = "", limit = 60 } = {}) {
  allowed();
  const before = Date.now() - effective(null).values.retention_days * 86_400_000, words = q.toLowerCase().split(/\s+/).filter(Boolean), out = [];
  let files = [];
  try { files = readdirSync(dir()).filter((f) => /^[0-9a-f]{8}\.json$/.test(f)); } catch { /* none yet */ }
  for (const f of files) {
    let g;
    try { g = JSON.parse(readFileSync(join(dir(), f), "utf8")); } catch { continue; }
    if (g.t < before) { for (const x of [f, f.replace(/json$/, "stop")]) rmSync(join(dir(), x), { force: true }); continue; }
    if (words.every((w) => `${g.title} ${g.cwd}`.toLowerCase().includes(w))) out.push({ id: g.id, title: g.title, cwd: g.cwd, at: g.t });
  }
  out.sort((a, b) => b.at - a.at);
  return { chats: out.slice(0, limit), more: out.length > limit, hidden: 0 };
}

export function stopSeveral(id) {
  allowed();
  load(id);
  writeFileSync(stopFile(id), "", { mode: 0o600 });
  // read after the stop is written: a job that is not there yet sees it
  for (const x of load(id).items) if (x.job) try { requestCancel(x.job); } catch { /* it has ended */ }
}
