// One call to an agent: checks, lock, checkpoint, run, changes, result. Foreground or background.
import { mkdtempSync, rmSync, existsSync, statSync, realpathSync, mkdirSync, writeFileSync, readFileSync,
  readdirSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { effective, EFFORTS } from "./config.mjs";
import { jobsDir, callsFile } from "./paths.mjs";
import { acquireWriteLock, recordWriteSession, writeSessionDir } from "./lock.mjs";
import { snapshot, changes, formatChanges, diffText } from "./checkpoint.mjs";
import { runProcess, which, depth } from "./proc.mjs";
import { log } from "./log.mjs";

export class UserError extends Error {}

// The agent's binary, or null when it is not installed (an explicit path must exist).
export function agentBin(adapter, cfg = effective(adapter.id).values) {
  const explicit = process.env[adapter.envBin] || cfg[adapter.binSetting];
  const found = which(adapter.binName, explicit) || (adapter.fallbackBins?.() || []).find((p) => existsSync(p));
  return found && existsSync(found) ? found : null;
}

const jobs = new Map(); // id -> job (this process only; finished results are also on disk)

const metaFile = (id) => join(jobsDir(), `${id}.json`);
const outFileOf = (id) => join(jobsDir(), `${id}.md`);

function saveMeta(job) {
  try {
    mkdirSync(jobsDir(), { recursive: true });
    const { id, agent, status, started, ended, error, sessionId, chars, background, review } = job;
    writeFileSync(metaFile(id), JSON.stringify({ id, agent, status, started, ended, error, sessionId, chars, background, review, footer: job.footer }));
  } catch { /* best effort */ }
}

// Rate limit across all conversations: one line per call.
function checkRate(agent, max) {
  if (!max) return;
  const f = callsFile();
  const min = Date.now() - 3_600_000;
  let lines = [];
  try { lines = readFileSync(f, "utf8").split("\n").filter(Boolean); } catch { /* first call */ }
  const recent = lines.filter((l) => Number(l.split("\t")[1]) >= min);
  if (recent.filter((l) => l.split("\t")[0] === agent).length >= max)
    throw new UserError(`Rate limit: max_calls_per_hour (${max}) reached for ${agent}. Change it with \`brighella config set ${agent}.max_calls_per_hour <n>\`.`);
  try {
    mkdirSync(jobsDir(), { recursive: true });
    if (recent.length !== lines.length) writeFileSync(f, recent.map((l) => l + "\n").join(""));
    appendFileSync(f, `${agent}\t${Date.now()}\n`);
  } catch { /* best effort */ }
}

export function prepare(adapter, a) {
  const { values: cfg, problems } = effective(adapter.id);
  for (const p of problems) log("error", { event: "config", problem: p });

  const d = depth();
  if (d >= cfg.max_depth)
    throw new UserError(`Refused: this is a nested call (depth ${d}, max_depth ${cfg.max_depth}). Agents called by Brighella cannot call back.`);

  if (typeof a.prompt !== "string" || !a.prompt.trim()) throw new UserError("prompt is required");
  if (!a.cwd || !isAbsolute(a.cwd) || !existsSync(a.cwd) || !statSync(a.cwd).isDirectory())
    throw new UserError("cwd must be an absolute path to an existing folder");
  const cwd = realpathSync.native(a.cwd); // native: long names on Windows (no RUNNER~1)

  const write = !!a.write, webSearch = !!a.web_search, background = !!a.background;
  const deny = (what, key) => { throw new UserError(`${what} is disabled by your settings (${key}=false). Change it with \`brighella config set ${adapter.id}.${key} true\`.`); };
  if (write && !cfg.allow_write) deny("write=true", "allow_write");
  if (webSearch && !cfg.allow_web_search) deny("web_search=true", "allow_web_search");
  if (background && !cfg.allow_background) deny("background=true", "allow_background");

  // The cap applies to what the master asks for; the user's own default is trusted.
  const allowedEfforts = adapter.extraSchema.effort.enum;
  let effort = a.effort ?? cfg.effort;
  if (a.effort === undefined && !allowedEfforts.includes(effort)) effort = allowedEfforts[allowedEfforts.length - 1]; // e.g. "max" -> Codex "xhigh"
  if (!allowedEfforts.includes(effort)) throw new UserError(`effort must be one of ${allowedEfforts.join(", ")}`);
  if (a.effort !== undefined && EFFORTS.indexOf(effort) > EFFORTS.indexOf(cfg.max_effort))
    throw new UserError(`effort "${effort}" is above max_effort "${cfg.max_effort}". Raise it with \`brighella config set ${adapter.id}.max_effort ${effort}\`.`);

  const cap = background ? cfg.background_max_timeout_s : cfg.max_timeout_s;
  const requested = a.timeout_s ?? cfg.timeout_s;
  if (!Number.isFinite(requested) || requested <= 0) throw new UserError("timeout_s must be a positive number");
  const timeoutMs = Math.min(requested, cap) * 1000;

  const bin = agentBin(adapter, cfg);
  if (!bin) throw new UserError(`${adapter.binName} not found in PATH. Install it or run \`brighella config set ${adapter.binSetting} /path/to/${adapter.binName}\`.`);

  checkRate(adapter.id, cfg.max_calls_per_hour);

  return {
    adapter, cfg, cwd, write, webSearch, background, effort, timeoutMs, bin, depth: d,
    sessionId: a.session_id || null,
    prompt: a.prompt,
    subagents: a.subagents ?? cfg.subagents,
    model: a.model ?? cfg.model,
  };
}

// Starts a job. Returns the job; job.done resolves to the result text or rejects with an Error.
export function start(p, { onProgress } = {}) {
  const id = randomUUID().slice(0, 8);
  const job = { id, agent: p.adapter.id, status: "running", started: Date.now(), background: p.background, cancelRequested: false };
  let proc = null;
  job.cancel = () => { job.cancelRequested = true; proc?.cancel(); };
  jobs.set(id, job);
  saveMeta(job);
  job.done = execute(p, job, onProgress, (pr) => { proc = pr; if (job.cancelRequested) pr.cancel(); })
    .then((text) => { job.status = "done"; return text; },
      (e) => { job.status = job.cancelRequested ? "cancelled" : "failed"; job.error = e.message; throw e; })
    .finally(() => { job.ended = Date.now(); saveMeta(job); });
  job.done.catch(() => {}); // background jobs may never be awaited
  return job;
}

async function execute(p, job, onProgress = () => {}, setProc) {
  const { adapter, cfg } = p;
  const t0 = job.started;
  const lockTarget = p.sessionId ? (writeSessionDir(adapter.id, p.sessionId) ?? (p.write ? p.cwd : null)) : (p.write ? p.cwd : null);
  let release = () => {};
  let waited = 0;
  if (lockTarget && cfg.lock) {
    const lockDeadline = t0 + Math.min(cfg.lock_wait_s * 1000, Math.max(0, p.timeoutMs - 30_000));
    release = await acquireWriteLock(lockTarget, {
      deadline: lockDeadline, ttl: p.timeoutMs + 120_000, agent: adapter.label, job: job.id,
      pollMs: Number(process.env.BRIGHELLA_LOCK_POLL_MS || 2000),
      onWait: (h) => onProgress(`waiting: ${h.agent || "an agent"} from another conversation is writing in ${h.cwd}`),
    });
    waited = Date.now() - t0;
  }
  const tmp = mkdtempSync(join(tmpdir(), "brighella-"));
  try {
    if (job.cancelRequested) throw new Error("Cancelled before start.");
    const snap = lockTarget && cfg.checkpoint ? snapshot(lockTarget, job.id, cfg.retention_days) : null;
    const outFile = join(tmp, "last.txt");
    const o = {
      prompt: p.prompt, cwd: p.cwd, write: p.write || (!!p.sessionId && !!lockTarget), webSearch: p.webSearch, sessionId: p.sessionId,
      effort: p.effort, subagents: p.subagents, model: p.model, outFile,
      denyPaths: cfg.deny_paths, strictRead: cfg.strict_read, maxBudgetUsd: cfg.max_budget_usd,
    };
    const caps = adapter.capabilities(p.bin);
    const args = adapter.build(o, caps);
    const env = { ...process.env, BRIGHELLA_DEPTH: String(p.depth + 1), BRIGHELLA_JOB: job.id };
    delete env.CLAUDECODE; // a nested `claude -p` refuses to start otherwise

    const st = { sessionId: o.newSessionId || p.sessionId || null, final: "", usage: null, error: null, write: o.write };
    const budget = p.timeoutMs - (Date.now() - t0);
    if (budget < 5_000) throw new Error(`No time left after waiting ${Math.round(waited / 1000)} s for the folder.`);
    const proc = runProcess(p.bin, args, {
      cwd: p.cwd, env, timeoutMs: budget,
      onLine: (line) => { const m = adapter.parse(line, st); if (m) onProgress(m); },
    });
    setProc(proc);
    const r = await proc.done;
    adapter.afterRun?.(st, r);
    const answer = adapter.finalText(st, outFile).trim();
    const ch = snap ? changes(snap) : null;
    // What a later review needs: where the snapshot is and which files changed (no prompt text).
    if (snap && snap.kind !== "none") job.review = { cwd: lockTarget, snap: snap.kind === "git" ? { kind: "git", root: snap.root, sha: snap.sha, tree: snap.tree, prefix: snap.prefix, cwd: snap.cwd } : { kind: "fs" }, changes: ch };
    if (!p.sessionId && p.write && st.sessionId) recordWriteSession(adapter.id, st.sessionId, p.cwd);
    job.sessionId = st.sessionId;

    log("info", { event: "call", agent: adapter.id, job: job.id, ms: Date.now() - t0, waitedMs: waited, code: r.code,
      timedOut: r.timedOut, cancelled: r.cancelled, write: p.write, webSearch: p.webSearch, effort: p.effort,
      resumed: !!p.sessionId, background: p.background, usage: st.usage }, cfg.log_level);

    const changed = ch ? formatChanges(ch) : "";
    if (r.cancelled) throw new Error(`Cancelled.${changed ? `\n${changed}` : ""}`);
    if (r.timedOut) throw new Error(`${adapter.label} hit the time limit of ${Math.round(budget / 1000)} s` +
      (waited > 1000 ? ` (after waiting ${Math.round(waited / 1000)} s for the folder)` : "") + `.${changed ? `\n${changed}` : ""}`);
    if (!answer && (r.code !== 0 || st.error)) {
      const tail = (st.error || r.stderr.trim().split("\n").slice(-15).join("\n")).slice(-4000);
      const head = r.code === 0 ? `${adapter.label}:` : `${adapter.label} failed (exit ${r.code}):`;
      throw new Error(`${head} ${tail}${changed ? `\n${changed}` : ""}`);
    }

    const full = answer || `(${adapter.label} returned no final message)`;
    const footer = [changed, adapter.usageText(st), `job_id: ${job.id}`, `[session_id: ${st.sessionId ?? "unknown"}]`].filter(Boolean).join("\n");
    job.chars = full.length;
    job.footer = footer;
    try { mkdirSync(jobsDir(), { recursive: true }); writeFileSync(outFileOf(job.id), full); } catch { /* best effort */ }
    return page(full, 0, cfg.output_max_chars, job.id, footer);
  } finally {
    release();
    rmSync(tmp, { recursive: true, force: true });
  }
}

function page(full, offset, max, id, footer) {
  const part = full.slice(offset, offset + max);
  const end = offset + part.length;
  const more = end < full.length
    ? `\n\n[Answer truncated: characters ${offset}-${end} of ${full.length}. Read the rest with get_job job_id="${id}" offset=${end}.]`
    : "";
  return `${part}${more}\n\n---\n${footer}`;
}

// get_job: status, wait, cancel, or read the answer from an offset.
export async function getJob(a, cfgMax = 60_000) {
  const id = String(a.job_id || "");
  if (!/^[0-9a-f]{8}$/.test(id)) throw new UserError("job_id is required (8 hex characters)");
  const job = jobs.get(id);
  if (a.cancel) {
    if (!job || job.status !== "running") throw new UserError(`Job ${id} is not running in this conversation.`);
    job.cancel();
    try { await job.done; } catch { /* expected */ }
    return `Job ${id} cancelled.`;
  }
  if (job && job.status === "running") {
    const waitMs = Math.min(Math.max(Number(a.wait_s) || 0, 0), 540) * 1000;
    if (waitMs) await Promise.race([job.done.catch(() => {}), new Promise((r) => setTimeout(r, waitMs))]);
    if (job.status === "running")
      return `Job ${id} (${job.agent}) is still running, for ${Math.round((Date.now() - job.started) / 1000)} s. Call get_job again, with wait_s to wait.`;
  }
  let meta = job;
  if (!meta) { try { meta = JSON.parse(readFileSync(metaFile(id), "utf8")); } catch { throw new UserError(`Unknown job ${id}.`); } }
  if (meta.status === "running") return `Job ${id} was started by another process that is still running or stopped without finishing.`;
  if (meta.status !== "done") throw new UserError(`Job ${id} ${meta.status}: ${meta.error || "no details"}`);
  let full;
  try { full = readFileSync(outFileOf(id), "utf8"); } catch { throw new UserError(`The answer of job ${id} is no longer on disk.`); }
  const offset = Math.max(0, Math.floor(Number(a.offset) || 0));
  if (offset > full.length) throw new UserError(`offset ${offset} is past the end (${full.length} characters).`);
  return page(full, offset, cfgMax, id, meta.footer || `job_id: ${id}`);
}

export function pruneJobs(retentionDays) {
  const min = Date.now() - retentionDays * 86_400_000;
  try {
    for (const f of readdirSync(jobsDir())) {
      const p = join(jobsDir(), f);
      try { if (statSync(p).mtimeMs < min) rmSync(p, { force: true }); } catch { /* gone */ }
    }
  } catch { /* no dir */ }
}

export function cancelAll() { for (const j of jobs.values()) if (j.status === "running") j.cancel(); }

// review_job: the diff of a write job, read by another agent in read-only mode.
export function reviewPrompt(id, focus) {
  if (!/^[0-9a-f]{8}$/.test(String(id || ""))) throw new UserError("job_id is required (8 hex characters)");
  let meta = jobs.get(id);
  if (!meta) { try { meta = JSON.parse(readFileSync(metaFile(id), "utf8")); } catch { throw new UserError(`Unknown job ${id}.`); } }
  if (meta.status === "running") throw new UserError(`Job ${id} is still running: review it when it is done.`);
  if (!meta.review) throw new UserError(`Job ${id} has nothing to review: only write calls with checkpoints can be reviewed.`);
  const { cwd, snap, changes: ch } = meta.review;
  const diff = snap.kind === "git" ? diffText(snap) : null;
  const author = meta.agent;
  const parts = [
    `You are reviewing changes that another AI agent (${author}) just made in ${cwd}. Do not edit anything.`,
    focus ? `Focus: ${focus}` : "",
    ch ? formatChanges(ch).replace(/\nUndo:.*$/s, "") : "",
    diff ? `Diff (snapshot before the change -> folder now):\n\`\`\`diff\n${diff || "(no difference)"}\n\`\`\`` : "No git repository: read the changed files listed above.",
    "Look for bugs, security problems, broken behaviour and anything that does not belong. Read the files around the changes when you need context.",
    "Answer with: 1) a verdict on the first line: KEEP, FIX or DISCARD; 2) the problems found, each with file:line and a concrete fix; 3) nothing else.",
  ];
  return { prompt: parts.filter(Boolean).join("\n\n"), cwd, author };
}
