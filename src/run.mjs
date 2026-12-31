// One call to an agent: checks, lock, checkpoint or isolated copy, run, changes, review,
// fallback, result. Foreground or background. Jobs are also what panels and swarms are made of.
import { roleText, listRoles } from "./roles.mjs";
import { mkdtempSync, rmSync, existsSync, statSync, realpathSync, mkdirSync, writeFileSync, readFileSync,
  readdirSync, appendFileSync, renameSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { effective, EFFORTS, AGENTS, readsStrictly } from "./config.mjs";
import { configFile } from "./paths.mjs";
import { jobsDir, callsFile, callsDir, lookDir, privateState, pageFile } from "./paths.mjs";
import { deniedFolder, deniedName } from "./deny.mjs";
import { withMutexSync } from "./mutex.mjs";
import { cutBytes, fit } from "./text.mjs";
import { UserError } from "./errors.mjs";
import { parseExpect, checkPrompt, readVerdicts, retryPrompt, formatExpect } from "./expect.mjs";
import { checkImages, placeImages, imageNote } from "./images.mjs";
import { recordEvent, forgetEvents, saveRequest } from "./events.mjs";
import { finished } from "./notify.mjs";
import { resetDelayMs } from "./quota.mjs";
import { quotaHit, quotaOk } from "./pick.mjs";
import { tokens } from "./stats.mjs";
import { memoryFor, SUGGEST, suggest, takeSuggestion } from "./memory.mjs";
import { acquireWriteLock, recordWriteSession, writeSessionDir, pidAlive, normPath } from "./lock.mjs";
import { snapshot, changes, formatChanges, diffText, undoOf, git } from "./checkpoint.mjs";
import { isolate, collect, discard, formatIsolated } from "./worktree.mjs";
import { runProcess, which, depth } from "./proc.mjs";
import { BY_ID } from "./agents/index.mjs";
import { log } from "./log.mjs";

export { UserError };

// The agent's binary, or null when it is not installed (an explicit path must exist).
export function agentBin(adapter, cfg = effective(adapter.id).values) {
  const explicit = process.env[adapter.envBin] || cfg[adapter.binSetting];
  const found = which(adapter.binName, explicit) || (adapter.fallbackBins?.() || []).find((p) => existsSync(p));
  return found && existsSync(found) ? found : null;
}

export const jobs = new Map(); // id -> job (this process only; finished results are also on disk)

const metaFile = (id) => join(jobsDir(), `${id}.json`);
export const outFileOf = (id) => join(jobsDir(), `${id}.md`);
export const cancelFileOf = (id) => join(jobsDir(), `${id}.cancel`);

export function saveMeta(job) {
  try {
    mkdirSync(jobsDir(), { recursive: true });
    const { id, agent, kind, status, started, ended, error, sessionId, chars, background, cwd, title, mode, group, children, progress, review, model, effort, level, askedModel, expect, author, applied, base, chosen, agentPid, fromChat } = job;
    // Written aside, then renamed: list_jobs and the watch page never read half a file.
    const f = metaFile(id), t = `${f}.${process.pid}.tmp`;
    writeFileSync(t, JSON.stringify({ id, agent, kind, status, started, ended, error, sessionId, chars, background, cwd, title,
      mode, group, children, progress, review, model, effort, level, askedModel, expect, author, applied, base, chosen, agentPid, fromChat, pid: process.pid, quota: job.quota, task: job.task, run: job.run, footer: job.footer }), { mode: 0o600 });
    renameSync(t, f);
  } catch { /* best effort */ }
}

export function saveOutput(id, full) {
  try { mkdirSync(jobsDir(), { recursive: true }); writeFileSync(outFileOf(id), full, { mode: 0o600 }); } catch { /* best effort */ }
}

// Every job starts here: its files are for this user only.
export const newJobId = () => { privateState(); return randomUUID().slice(0, 8); };
// What the lists show of a request, or nothing of it with keep_prompts=false.
export const titleOf = (prompt, keep = effective(null).values.keep_prompts) => (keep ? prompt.replace(/\s+/g, " ").slice(0, 120) : "(request not kept)");

// A watch window (another process) asks a job to stop by writing <id>.cancel.
export function watchCancelFile(job) {
  const t = setInterval(() => {
    if (job.status !== "running") return clearInterval(t);
    if (existsSync(cancelFileOf(job.id))) {
      rmSync(cancelFileOf(job.id), { force: true });
      log("info", { event: "cancel", job: job.id, from: "file" });
      job.cancel();
    }
  }, Number(process.env.BRIGHELLA_CANCEL_POLL_MS || 1000));
  t.unref();
  return t;
}

export function requestCancel(id) {
  if (!/^[0-9a-f]{8}$/.test(id)) throw new UserError("job_id is required (8 hex characters)");
  const job = jobs.get(id);
  if (job && job.status === "running") { job.cancel(); return "cancelled"; }
  let meta;
  try { meta = JSON.parse(readFileSync(metaFile(id), "utf8")); } catch { throw new UserError(`Unknown job ${id}.`); }
  if (meta.status !== "running") throw new UserError(`Job ${id} is not running (${meta.status}).`);
  if (!pidAlive(meta.pid)) throw new UserError(`Job ${id} belonged to a process that is gone.`);
  mkdirSync(jobsDir(), { recursive: true });
  writeFileSync(cancelFileOf(id), String(Date.now()));
  return "requested";
}

// Rate limits across all conversations: one line per run of a CLI, kept 24 hours. Counted under a
// mutex: two conversations never share the last call allowed.
function checkRate(agent, maxHour, maxDay) {
  const f = callsFile(), capped = maxHour || maxDay;
  try {
    mkdirSync(jobsDir(), { recursive: true });
    withMutexSync(`${f}.mutex`, () => {
      const now = Date.now();
      let lines = [];
      try { lines = readFileSync(f, "utf8").split("\n").filter(Boolean); } catch (e) { if (e.code !== "ENOENT") throw e; }
      const recent = lines.filter((l) => Number(l.split("\t")[1]) >= now - 86_400_000);
      const mine = recent.filter((l) => l.split("\t")[0] === agent).map((l) => Number(l.split("\t")[1]));
      if (maxHour && mine.filter((t) => t >= now - 3_600_000).length >= maxHour)
        throw new UserError(`Rate limit: max_calls_per_hour (${maxHour}) reached for ${agent}. Change it with \`brighella config set ${agent}.max_calls_per_hour <n>\`.`);
      if (maxDay && mine.length >= maxDay)
        throw new UserError(`Rate limit: max_calls_per_day (${maxDay}) reached for ${agent}. Change it with \`brighella config set ${agent}.max_calls_per_day <n>\`.`);
      if (recent.length !== lines.length) writeFileSync(f, recent.map((l) => l + "\n").join(""));
      appendFileSync(f, `${agent}\t${now}\n`);
    });
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (capped) throw new UserError(`Refused: your limits on calls cannot be checked (${e.message}).`); // without limits, the count is only for information
  }
}

// Prompts are passed as one command-line argument. Linux takes 128 KB per argument, Windows about
// 32,000 characters for the whole line.
export const promptLimit = (platform = process.platform) => (platform === "win32" ? 24_000 : platform === "darwin" ? 600_000 : 120_000);

// inWorktree: a relay already works in a worktree of its own.
// chat: a message of the user from the watch page, in a conversation shared with their CLI.
export function prepare(adapter, a, { inWorktree = false, chat = false } = {}) {
  const { values: cfg, problems } = effective(adapter.id);
  // A limit the user set and that cannot be read must not quietly become the default.
  if (problems.length) {
    for (const p of problems) log("error", { event: "config", problem: p });
    throw new UserError(`Refused: your Brighella settings have a problem, so your limits cannot be applied.\n${problems.join("\n")}\nFix it with \`brighella config\`, or by editing ${configFile()}.`);
  }

  if (!cfg.enabled)
    throw new UserError(`${adapter.label} is turned off (enabled=false). Turn it on with \`brighella config set ${adapter.id}.enabled true\`.`);

  const d = depth();
  if (d >= cfg.max_depth)
    throw new UserError(`Refused: this is a nested call (depth ${d}, max_depth ${cfg.max_depth}). Agents called by Brighella cannot call back.`);

  if (typeof a.prompt !== "string" || !a.prompt.trim()) throw new UserError("prompt is required");
  if (!a.cwd || !isAbsolute(a.cwd) || !existsSync(a.cwd) || !statSync(a.cwd).isDirectory())
    throw new UserError("cwd must be an absolute path to an existing folder");
  const cwd = realpathSync.native(a.cwd); // native: long names on Windows (no RUNNER~1)

  const patch = !!a.patch, worktree = !!a.worktree;
  const write = !!a.write || patch || worktree, webSearch = !!a.web_search, background = !!a.background;
  const deny = (what, key) => { throw new UserError(`${what} is disabled by your settings (${key}=false). Change it with \`brighella config set ${adapter.id}.${key} true\`.`); };
  if (patch && worktree) throw new UserError("use patch=true or worktree=true, not both");
  if (a.write && inWorktree && !cfg.allow_worktree) deny("a relay that edits", "allow_worktree");
  if (a.write && !patch && !worktree && !inWorktree && !cfg.allow_write) deny("write=true", "allow_write");
  if (patch && !cfg.allow_patch) deny("patch=true", "allow_patch");
  if (worktree && !cfg.allow_worktree) deny("worktree=true", "allow_worktree");
  if ((patch || worktree) && a.session_id)
    throw new UserError(`${patch ? "patch" : "worktree"}=true starts a new session. To continue in a worktree, call again with cwd=<the worktree> write=true and the session_id.`);
  // A write session belongs to its folder: that is the one Brighella locks and watches.
  const sessionDir = a.session_id ? writeSessionDir(adapter.id, a.session_id) : null;
  if (sessionDir && normPath(cwd) !== normPath(sessionDir))
    throw new UserError(`This ${adapter.label} session was started with write=true in ${sessionDir}. Continue it with that cwd.`);
  // Codex keeps the rights a session was created with, whatever is asked when it is continued
  // (checked live), so a call that did not ask for write must not continue a write session.
  // From the page the conversation may be the user's own: chats.mjs checks that the permission
  // profile, which does apply to a continued session, is there.
  if (a.session_id && adapter.resumeKeepsWrite && !a.write && !(chat && (adapter.profileOnResume || chat.own))) {
    if (sessionDir) throw new UserError(`This ${adapter.label} session was started with write=true, and ${adapter.label} keeps that right when a session is continued. Pass write=true to continue it, or start a new session to stay read-only.`);
    if (!writeSessionDir(`${adapter.id}:read`, a.session_id))
      throw new UserError(`Brighella does not know this ${adapter.label} session (started elsewhere, or too old), so it cannot tell whether it may write. Start a new session, or pass write=true.`);
  }
  if (webSearch && !cfg.allow_web_search) deny("web_search=true", "allow_web_search");
  if (background && !cfg.allow_background) deny("background=true", "allow_background");

  // Working inside a denied folder makes no sense for any agent, and some have no sandbox.
  const hit = deniedFolder(cwd, cfg.deny_paths);
  if (hit) throw new UserError(`Refused: cwd is inside a denied path (${hit}).`);

  // The cap applies to what the master asks for; the user's own default is trusted.
  const allowedEfforts = adapter.extraSchema.effort.enum;
  const level = a.level ?? "standard";
  if (!LEVELS.includes(level)) throw new UserError(`level must be one of ${LEVELS.join(", ")}`);
  let effort = a.effort ?? levelEffort(level, cfg);
  if (a.effort === undefined && !allowedEfforts.includes(effort)) {
    // e.g. "max" -> Codex "xhigh", "xhigh" -> Mistral "high"
    effort = [...allowedEfforts].reverse().find((e) => EFFORTS.indexOf(e) <= EFFORTS.indexOf(effort)) || allowedEfforts[0];
  }
  if (!allowedEfforts.includes(effort)) throw new UserError(`effort must be one of ${allowedEfforts.join(", ")}`);
  if (a.effort !== undefined && EFFORTS.indexOf(effort) > EFFORTS.indexOf(cfg.max_effort))
    throw new UserError(`effort "${effort}" is above max_effort "${cfg.max_effort}". Raise it with \`brighella config set ${adapter.id}.max_effort ${effort}\`.`);

  const cap = background ? cfg.background_max_timeout_s : cfg.max_timeout_s;
  const requested = a.timeout_s ?? cfg.timeout_s;
  if (!Number.isFinite(requested) || requested <= 0) throw new UserError("timeout_s must be a positive number");
  const timeoutMs = Math.min(requested, cap) * 1000;

  const expect = parseExpect(a.expect);
  const maxTries = a.max_tries ?? cfg.max_tries;
  if (!Number.isInteger(maxTries) || maxTries < 1 || maxTries > cfg.max_tries) throw new UserError(`max_tries must be a whole number from 1 to ${cfg.max_tries} (your max_tries setting)`);
  const images = checkImages(a.images, { adapter, cwd, denied: (f) => deniedFolder(f, cfg.deny_paths) || deniedName(f, cfg.deny_paths), strictRead: readsStrictly(adapter.id, cfg) });
  const waitOnQuota = !!a.wait_on_quota;
  if (waitOnQuota && !background) throw new UserError("wait_on_quota=true needs background=true: the quota may take hours to come back");
  const reviewBy = write || expect ? (a.review_by ?? cfg.review_by) || null : null;
  if (reviewBy && !AGENTS.includes(reviewBy)) throw new UserError(`review_by must be one of ${AGENTS.join(", ")}`);
  const fallback = a.fallback ?? (a.wait_on_quota ? [] : cfg.fallback); // waiting was asked for: nobody else takes over, unless named
  if (!Array.isArray(fallback) || !fallback.every((x) => AGENTS.includes(x))) throw new UserError(`fallback must be a list of agents among ${AGENTS.join(", ")}`);

  const bin = agentBin(adapter, cfg);
  if (!bin) throw new UserError(`${adapter.binName} not found in PATH. Install it or run \`brighella config set ${adapter.binSetting} /path/to/${adapter.binName}\`.`);

  let prompt = a.prompt;
  if (a.role) {
    const brief = roleText(a.role);
    if (!brief) { const r = listRoles(); throw new UserError(`Unknown role "${a.role}". Roles: ${[...new Set([...r.own, ...r.builtIn])].join(", ")}. Add your own as a text file in ${r.dir}, for example ${join(r.dir, "my-role.md")}.`); }
    prompt = `${brief}\n\nThe task:\n${a.prompt}`;
  }
  // memory=false: checks and marks, whose answer has a fixed form. A continued session has it already.
  const memory = a.memory === false || a.session_id ? "" : memoryFor(cwd);
  if (memory) prompt = `${memory}${prompt}`;
  const suggests = cfg.memory_suggest && a.memory !== false;
  if (suggests) prompt += SUGGEST;
  const short = a.short ?? cfg.short_answers;
  if (short) prompt += SHORT;
  const max = promptLimit();
  if (Buffer.byteLength(prompt) > max)
    throw new UserError(`The prompt is too long for a command line on this system (${Buffer.byteLength(prompt)} bytes, at most ${max}). Put the long part in a file inside cwd and ask ${adapter.label} to read it.`);

  if (!a.preview) checkRate(adapter.id, cfg.max_calls_per_hour, cfg.max_calls_per_day);

  return {
    chat, expect, maxTries, images, waitOnQuota, short, memory, suggests,
    adapter, cfg, cwd, write, webSearch, background, effort, timeoutMs, bin, depth: d, patch, worktree,
    reviewBy, fallback: fallback.filter((x) => x !== adapter.id),
    sessionId: a.session_id || null,
    prompt, task: a.prompt,
    subagents: a.subagents ?? cfg.subagents,
    model: pickLevelModel(adapter, level, cfg, a), level,
    args: a,
  };
}

// quick, standard or deep: how much model and effort a task deserves. An explicit model or effort
// wins, and max_effort still caps the effort. A model the user chose in the settings is kept.
export const LEVELS = ["quick", "standard", "deep"];
function levelEffort(level, cfg) {
  const i = (e) => EFFORTS.indexOf(e);
  if (level === "quick") return i(cfg.effort) < i("low") ? cfg.effort : "low";
  if (level === "standard") return cfg.effort;
  const top = i(cfg.max_effort) < i("high") ? cfg.max_effort : "high"; // as far as max_effort allows
  return i(cfg.effort) > i(top) ? cfg.effort : top;
}
function pickLevelModel(adapter, level, cfg, a) {
  if (a.model) return a.model;
  // The CLIs go back to their default model when a session is continued: ask again for the first one.
  const before = a.session_id && listJobs({ limit: Infinity, all: true }).find((j) => j.agent === adapter.id && j.sessionId === a.session_id && j.level);
  if (before) return before.askedModel ?? null;
  if (level === "standard" || a.session_id) return cfg.model;
  return cfg[`model_${level}`] ?? cfg.model ?? adapter.levelModel?.(level) ?? null;
}

// Starts a job. Returns the job; job.done resolves to the result text or rejects with an Error.
export function start(p, { onProgress, group, task, run } = {}) {
  const id = newJobId();
  const job = {
    id, agent: p.adapter.id, kind: "agent", status: "running", started: Date.now(), background: p.background, cancelRequested: false,
    cwd: p.cwd, title: task || titleOf(p.task, p.cfg.keep_prompts), task, run, group, chosen: p.chosen, fromChat: !!p.chat || undefined,
    mode: p.patch ? "patch" : p.worktree ? "worktree" : p.write ? "write" : "read",
  };
  let proc = null;
  job.cancel = () => { job.cancelRequested = true; proc?.cancel(); job.reviewer?.cancel(); };
  jobs.set(id, job);
  saveMeta(job);
  let lastSave = 0;
  const progress = (m) => {
    job.progress = String(m).slice(0, 200);
    recordEvent(id, m);
    if (Date.now() - lastSave > 1000) { lastSave = Date.now(); saveMeta(job); }
    onProgress?.(m);
  };
  watchCancelFile(job);
  job.done = withFallback(p, job, progress, (pr) => { proc = pr; if (job.cancelRequested) pr.cancel(); })
    .then((text) => { job.status = "done"; return text; },
      (e) => { job.status = job.cancelRequested ? "cancelled" : "failed"; job.error = e.message; job.quota = !!e.quota || undefined; throw e; })
    .finally(() => { job.ended = Date.now(); saveMeta(job); recordEvent(id, job.status); forgetEvents(id); finished(job); });
  if (group && p.cfg.keep_prompts) saveRequest(id, p.adapter.tool, p.args);
  job.done.catch(() => {}); // background jobs may never be awaited
  return job;
}

// Quota, rate limit or exhausted credits: worth trying another agent.
const QUOTA_RE = /quota|rate[ _-]?limit|usage limit|too many requests|\b429\b|resource[ _-]?exhausted|credit balance|insufficient[ _-]?(credits|balance)|hit your (usage )?limit|limit reached|out of credits/i;
export const quotaLike = (text) => QUOTA_RE.test(String(text || ""));

// wait_on_quota: sleeps until the quota is back, as the CLI says, or 15 minutes, then longer.
async function waitForQuota(p, job, e, onProgress, since, n) {
  const end = since + p.cfg.quota_wait_max_h * 3_600_000;
  const told = resetDelayMs(e.message);
  const ms = process.env.BRIGHELLA_QUOTA_WAIT_MS ? Number(process.env.BRIGHELLA_QUOTA_WAIT_MS) : told !== null ? told + 60_000 : Math.min(15 * 2 ** (n - 1), 60) * 60_000;
  if (Date.now() + ms > end) {
    e.message = `${e.message}\n[brighella] Not waiting: the quota would come back after quota_wait_max_h (${p.cfg.quota_wait_max_h} h).`;
    return null;
  }
  const until = Date.now() + ms;
  onProgress(`waiting for the ${p.adapter.label} quota, next try at ${new Date(until).toLocaleString()}`);
  saveMeta(job);
  while (Date.now() < until) {
    if (job.cancelRequested) throw new Error("Cancelled while waiting for the quota.");
    await new Promise((r) => setTimeout(r, Math.min(1000, until - Date.now())));
  }
  try { checkRate(p.adapter.id, p.cfg.max_calls_per_hour, p.cfg.max_calls_per_day); }
  catch (le) { e.message = `${e.message}\n[brighella] Waited for the quota, then stopped: ${le.message}`; return null; }
  return `[brighella] Waited ${Math.max(1, Math.round(ms / 60_000))} min for the ${p.adapter.label} quota.`;
}

async function withFallback(p, job, onProgress, setProc) {
  let cur = p;
  const deadline = Date.now() + p.timeoutMs;
  const notes = [];
  let waitSince = 0, waits = 0;
  for (;;) {
    try {
      const text = await execute(cur, job, onProgress, setProc);
      if (!notes.length) return text;
      job.footer = `${notes.join("\n")}\n${job.footer}`; // read later with get_job, it must say so too
      return `${notes.join("\n")}\n\n${text}`;
    } catch (e) {
      if (e.quota && !e.changed && !cur.fallback.length && cur.waitOnQuota && !job.cancelRequested) {
        const again = await waitForQuota(cur, job, e, onProgress, (waitSince ||= Date.now()), ++waits);
        if (again) { notes.push(again); continue; }
      }
      if (!(e.quota && !e.changed && cur.fallback.length && !job.cancelRequested)) {
        if (notes.length) e.message = `${notes.join("\n")}\n${e.message}`;
        throw e;
      }
      const next = BY_ID[cur.fallback[0]];
      const why = String(e.message).split("\n")[0].slice(0, 200);
      onProgress(`${cur.adapter.label} hit a quota or rate limit, trying ${next.label}`);
      let np;
      try {
        const effort = cur.args.effort !== undefined && next.extraSchema.effort.enum.includes(cur.args.effort) ? cur.args.effort : undefined;
        np = prepare(next, { ...cur.args, session_id: undefined, model: undefined, subagents: undefined, effort, fallback: cur.fallback.slice(1),
          timeout_s: Math.max(1, (deadline - Date.now()) / 1000) });
      } catch (pe) {
        e.message = `${e.message}\n[brighella] Fallback to ${next.label} refused: ${pe.message}`;
        throw e;
      }
      notes.push(`[brighella] ${cur.adapter.label} hit a quota or rate limit (${why}); this answer is from ${next.label}.`);
      log("info", { event: "fallback", job: job.id, from: cur.adapter.id, to: next.id });
      if (job.chosen) job.chosen += ` ${cur.adapter.label} hit its quota: ${next.label} took over.`;
      cur = np;
      job.agent = next.id;
      saveMeta(job);
    }
  }
}

function autoReviewPrompt(label, task, diff, files) {
  [task, diff] = fit([task, diff], promptLimit() * 0.9 - 6500 - Buffer.byteLength(files.join(", ")), "\n[cut here: read the files for the rest]");
  return [
    `You are reviewing a change that another coding agent (${label}) just made. This is read-only: do not edit anything.`,
    "", "The task it was given:", "<task>", task, "</task>", "",
    diff ? `Its diff:\n\`\`\`diff\n${diff}\n\`\`\`` : `Files it changed (no git diff available, read them): ${files.join(", ")}`,
    "",
    "Look for bugs, regressions, security problems and parts of the task it missed. Read the files around the changes when you need context. Skip style nits.",
    "Answer with: 1) a verdict on the first line: KEEP, FIX or DISCARD; 2) the problems found, each with file:line and a concrete fix; 3) nothing else.",
  ].join("\n");
}

// KEEP, FIX or DISCARD, from the first line of a review. null when it gives none.
export function verdictOf(text) {
  return String(text || "").trim().split("\n", 1)[0].match(/\b(KEEP|FIX|DISCARD)\b/)?.[1] || null;
}
// For the ranking in `usage` and in the watch page.
export function noteVerdict(author, model, text, job) {
  const verdict = verdictOf(text);
  if (verdict) log("info", { event: "verdict", agent: author, model, job, verdict });
}

async function runReview(p, job, { diff, files, cwd, leftMs }) {
  const reviewer = BY_ID[p.reviewBy];
  if (leftMs < 30_000) return `## Review by ${reviewer.label}\n(not run: no time left in this call. Ask for it with review_job job_id="${job.id}")`;
  let rp;
  try {
    rp = prepare(reviewer, { prompt: autoReviewPrompt(p.adapter.label, p.task, diff, files), ...PLAIN, cwd, write: false, level: p.level, timeout_s: leftMs / 1000 });
  } catch (e) { return `## Review by ${reviewer.label}\n(not run: ${e.message})`; }
  const child = start(rp, { group: job.id });
  job.reviewer = child; // not job.review, which holds what review_job needs
  try {
    const text = await child.done;
    const body = bareAnswer(text);
    noteVerdict(p.adapter.id, job.model, body, job.id);
    return `## Review by ${reviewer.label} (job ${child.id})\n${body}`;
  } catch (e) {
    return `## Review by ${reviewer.label} (job ${child.id})\n(failed: ${String(e.message).slice(0, 500)})`;
  } finally { job.reviewer = null; }
}

async function execute(p, job, onProgress = () => {}, setProc) {
  const { adapter, cfg } = p;
  const t0 = Date.now();
  const isolated = p.patch || p.worktree;
  const lockTarget = !isolated && p.write ? p.cwd : null;
  let release = () => {};
  let waited = 0;
  if (lockTarget && cfg.lock) {
    const lockDeadline = t0 + Math.min(cfg.lock_wait_s * 1000, Math.max(0, p.timeoutMs - 30_000));
    release = await acquireWriteLock(lockTarget, {
      deadline: lockDeadline, ttl: p.timeoutMs + 120_000, agent: adapter.label, job: job.id, isCancelled: () => job.cancelRequested,
      pollMs: Number(process.env.BRIGHELLA_LOCK_POLL_MS || 2000),
      onWait: (h) => onProgress(`waiting: ${h.agent || "an agent"} from another conversation is writing in ${h.cwd}`),
    });
    waited = Date.now() - t0;
  }
  // Named after this process, so that what a killed server leaves behind can be found and removed.
  mkdirSync(callsDir(), { recursive: true });
  const tmp = mkdtempSync(join(callsDir(), `${process.pid}-`));
  let iso = null;
  try {
    if (job.cancelRequested) throw new Error("Cancelled before start.");
    if (isolated) {
      try { iso = isolate(p.cwd, job.id, { keep: p.worktree, denyPaths: cfg.deny_paths }); }
      catch (e) { throw new UserError(`Could not make an isolated copy: ${e.message}`); }
      onProgress(`${p.patch ? "patch" : "worktree"}: working in ${iso.agentCwd}`);
    }
    const workCwd = iso ? iso.agentCwd : p.cwd;
    const snap = !iso && lockTarget && cfg.checkpoint ? snapshot(lockTarget, job.id, cfg.retention_days) : null;
    job.base = iso?.kind === "git" ? iso.base : snap?.kind === "git" ? snap.sha : undefined; // where `bench add` starts from
    const unsaved = snap?.kind === "none" ? `Warning: no checkpoint for this call, so no undo and no list of changes (${snap.reason}).` : "";
    if (unsaved) onProgress(unsaved);
    const outFile = join(tmp, "last.txt");
    const budget = p.timeoutMs - (Date.now() - t0);
    const deadline = t0 + p.timeoutMs;
    if (budget < 5_000) throw new Error(`No time left after waiting ${Math.round(waited / 1000)} s for the folder.`);
    const o = {
      chat: p.chat, prompt: p.prompt, cwd: workCwd, write: p.write, webSearch: p.webSearch, sessionId: p.sessionId,
      effort: p.effort, subagents: p.subagents, model: p.model, outFile, outDir: join(tmp, "out"),
      denyPaths: [...cfg.deny_paths, pageFile(), lookDir()], strictRead: cfg.strict_read, maxBudgetUsd: cfg.max_budget_usd,
      maxTurns: cfg.max_turns, timeLimitS: budget / 1000 - 5,
      images: placeImages(p.images, { adapter, cwd: p.cwd, workCwd }),
    };
    if (adapter.images !== "option") o.prompt += imageNote(o.images);
    const caps = adapter.capabilities(p.bin);
    const left = () => p.timeoutMs - (Date.now() - t0);
    let st, r, answer, ch = null, changedText = "", tries = 0, checks = null, checkedBy = null;
    let failed, tail, quota, nChanged = 0;
    for (;;) {
      tries++;
      ({ st, r } = await callCli(p, o, caps, job, { deadline, onProgress, setProc, onPid: (pid) => release.setAgent?.(pid) }));
      answer = adapter.finalText(st, outFile).trim();

      if (iso) {
        try { ch = collect(iso, { message: `brighella ${job.id}: ${titleOf(p.task, cfg.keep_prompts).slice(0, 72)}` }); }
        catch (e) {
          iso.keep = true; // never delete edits we could not read
          throw new Error(`${adapter.label} ran, but its changes could not be read (${e.message}). They are kept in ${iso.wt}.`);
        }
      } else if (snap) {
        try { ch = changes(snap); changedText = unsaved || formatChanges(ch); }
        catch (e) {
          const undo = undoOf(snap);
          ch = null;
          changedText = `The list of changed files could not be read (${e.message}).${undo ? `\nUndo: ${undo}` : ""}`;
        }
      }
      nChanged = ch ? ch.added.length + ch.modified.length + ch.deleted.length : 0;
      // An error counts even when the agent had started to answer: a quota message or half an
      // answer must not pass for the result.
      failed = !!st.error || r.code !== 0;
      tail = failed ? (st.error || r.stderr.trim().split("\n").slice(-15).join("\n")).slice(-4000) : "";
      quota = failed && (adapter.isQuotaError ? adapter.isQuotaError(tail, st) : quotaLike(tail));
      const status = r.cancelled ? "cancelled" : r.timedOut ? "timeout" : failed ? "failed" : "ok";
      if (quota) quotaHit(adapter.id, tail); else if (status === "ok") quotaOk(adapter.id);
      log("info", { event: "call", agent: adapter.id, job: job.id, status, quota, ms: r.ms, waitedMs: waited, code: r.code,
        timedOut: r.timedOut, cancelled: r.cancelled, write: p.write, mode: job.mode, webSearch: p.webSearch, model: job.model, effort: job.effort, level: p.level,
        resumed: !!o.sessionId, background: p.background, changed: nChanged, usage: st.usage }, cfg.log_level);

      if (!p.expect || failed || r.cancelled || r.timedOut || job.cancelRequested) break;
      saveOutput(job.id, answer); // a slow or cancelled check never loses the answer
      onProgress("checking the expected result");
      ({ checks, by: checkedBy } = await checkResult(p, job, { answer, diff: diffForPrompt(p, iso, ch, snap), ch, cwd: workCwd, leftMs: left() }));
      const missing = checks.filter((c) => c.verdict !== "PASS");
      if (!missing.length || missing.every((c) => c.verdict === "NOT CHECKED") || tries >= p.maxTries || !st.sessionId || left() < 60_000 || job.cancelRequested) break;
      try { checkRate(adapter.id, cfg.max_calls_per_hour, cfg.max_calls_per_day); } // another run of the CLI
      catch (e) { onProgress(`no other try: ${e.message}`); break; }
      onProgress(`${missing.length} of ${checks.length} criteria not met, try ${tries + 1} of ${p.maxTries}`);
      Object.assign(o, { sessionId: st.sessionId, newSessionId: undefined, prompt: retryPrompt(checks), images: [], timeLimitS: left() / 1000 - 5 });
      rmSync(outFile, { force: true });
    }
    if (iso && ch) {
      if (iso.keep && !ch.patch) {
        discard(iso);
        try { git(iso.root, ["branch", "-D", iso.branch]); } catch { /* best effort */ }
        changedText = "Files changed: none (worktree removed).";
      } else changedText = formatIsolated(iso, ch);
    }
    // What a later review_job needs: where the snapshot or patch is and which files changed (no prompt text).
    if (iso && ch?.patchFile) job.review = { cwd: iso.keep ? iso.agentCwd : p.cwd, root: iso.root, snap: { kind: "patch", patchFile: ch.patchFile, prefix: iso.prefix }, rootId: iso.rootId, blobs: ch.blobs, changes: { added: ch.added, modified: ch.modified, deleted: ch.deleted } };
    else if (snap && snap.kind !== "none" && ch) job.review = { cwd: lockTarget, snap: snap.kind === "git" ? { kind: "git", root: snap.root, sha: snap.sha, tree: snap.tree, prefix: snap.prefix, cwd: snap.cwd } : { kind: "fs" }, changes: ch };
    if (p.write && st.sessionId && (!p.sessionId || !writeSessionDir(adapter.id, p.sessionId))) recordWriteSession(adapter.id, st.sessionId, workCwd);
    if (!p.write && !p.sessionId && st.sessionId && adapter.resumeKeepsWrite) recordWriteSession(`${adapter.id}:read`, st.sessionId, p.cwd);
    job.sessionId = st.sessionId;
    job.tokens = tokens(st.usage);

    const ids = `job_id: ${job.id}\n[session_id: ${st.sessionId ?? "unknown"}]`;
    // What the agent had written when the run stopped, and how to go on from there.
    const partial = answer && answer !== tail ? `\n\nPartial answer:\n${answer.slice(0, cfg.output_max_chars)}` : "";
    if (answer && (r.cancelled || r.timedOut || failed)) { job.footer = [changedText, ids].filter(Boolean).join("\n"); saveOutput(job.id, answer); }
    if (r.cancelled) throw new Error(`Cancelled.${changedText ? `\n${changedText}` : ""}${partial}\n\n---\n${ids}`);
    if (r.timedOut) throw Object.assign(new Error(`${adapter.label} hit the time limit of ${Math.round(budget / 1000)} s` +
      (waited > 1000 ? ` (after waiting ${Math.round(waited / 1000)} s for the folder)` : "") + `. Continue with the session_id below, or use background=true for more time.` +
      `${changedText ? `\n${changedText}` : ""}${partial}\n\n---\n${ids}`), { timedOut: true });
    if (failed) {
      const head = r.code === 0 ? `${adapter.label}:` : `${adapter.label} failed (exit ${r.code}):`;
      const err = new Error(`${head} ${tail}${changedText ? `\n${changedText}` : ""}${partial}${answer ? `\n\n---\n${ids}` : ""}`);
      // Unknown changes (no checkpoint) count as changes: never retry a write elsewhere then.
      // So do files git ignores: changed, or too many to check.
      const ignoredUnsure = snap?.kind === "git" && (!ch?.ignored || ch.ignored.length > 0);
      err.quota = quota; err.changed = nChanged > 0 || (o.write && !ch) || ignoredUnsure;
      throw err;
    }

    let noted = "";
    if (p.suggests) {
      const t = takeSuggestion(answer);
      answer = t.answer;
      try { if (suggest(p.cwd, { line: t.line, agent: adapter.label, job: job.id })) noted = `Suggested for the project memory, not used until the user accepts it (\`brighella memory\`): ${t.line}`; } catch { /* the answer matters more */ }
    }
    job.empty = !answer;
    let full = answer || `(${adapter.label} returned no final message)`;
    if (checks) {
      job.expect = { met: checks.filter((c) => c.verdict === "PASS").length, total: checks.length, tries };
      full = `${formatExpect(checks, { by: checkedBy, tries })}\n\n${full}`;
      log("info", { event: "expect", agent: adapter.id, model: job.model, job: job.id, ...job.expect }, cfg.log_level);
    }
    const footer = [job.chosen, noted, changedText, modelText(job), adapter.usageText(st), ids].filter(Boolean).join("\n");
    job.footer = footer;
    saveOutput(job.id, full); // before the review: a cancelled or slow review never loses the answer
    if (checks && job.cancelRequested) throw new Error(`Cancelled during the check. The work itself is done:\n\n${answer}\n\n---\n${footer}`);
    if (p.reviewBy && nChanged > 0 && !job.cancelRequested) {
      onProgress(`review by ${BY_ID[p.reviewBy].label}`);
      const diff = diffForPrompt(p, iso, ch, snap);
      const files = [...ch.added, ...ch.modified, ...ch.deleted];
      const reviewCwd = iso ? (iso.keep ? iso.agentCwd : p.cwd) : p.cwd;
      full += `\n\n${await runReview(p, job, { diff, files, cwd: reviewCwd, leftMs: p.timeoutMs - (Date.now() - t0) })}`;
      if (job.cancelRequested) throw new Error(`Cancelled during the review. The work itself is done:\n\n${answer}\n\n---\n${footer}`);
    }
    job.chars = full.length;
    saveOutput(job.id, full);
    return p.short ? shortPage(full, job.id, footer) : page(full, 0, cfg.output_max_chars, job.id, footer);
  } finally {
    release();
    if (iso && !iso.keep) discard(iso);
    rmSync(tmp, { recursive: true, force: true });
  }
}

// One run of the CLI. o.sessionId continues a session.
async function callCli(p, o, caps, job, { deadline, onProgress, setProc, onPid }) {
  const { adapter, cfg } = p;
  o.bin = p.bin;
  const args = adapter.build(o, caps);
  // Shown while it runs as it was asked, then as the CLI reports it. null: the CLI's own default.
  job.level = p.level;
  job.askedModel = p.model;
  job.model = p.model || adapter.defaultModel?.() || null;
  job.effort = adapter.effortUsed ? adapter.effortUsed(o, caps) : caps.effort === false ? null : p.effort;
  saveMeta(job);
  const toArchive = o.sessionId ? !!adapter.beforeResume?.(p.bin, o.sessionId, caps) : cfg.archive_sessions && !p.chat; // the user's own list keeps the conversations of the page
  const env = { ...process.env, ...(adapter.env?.(o) || {}), BRIGHELLA_DEPTH: String(p.depth + 1), BRIGHELLA_JOB: job.id };
  delete env.CLAUDECODE; // a nested `claude -p` refuses to start otherwise

  // Counted now: bringing an archived session back takes time too.
  const t0 = Date.now(), budget = deadline - t0;
  if (budget < 1_000) throw new Error("No time left in this call: use a longer timeout_s, or background=true.");
  const st = { sessionId: o.newSessionId || o.sessionId || null, final: "", usage: null, error: null, write: o.write, outDir: o.outDir };
  let told = !p.chat?.onSession;
  const tell = () => { if (told || !st.sessionId) return; try { p.chat.onSession(st.sessionId, job); told = true; } catch (e) { log("error", { event: "chat", job: job.id, error: e.message }); } };
  const proc = runProcess(p.bin, args, {
    cwd: o.cwd, env, timeoutMs: budget,
    onLine: (line) => { const m = adapter.parse(line, st); tell(); if (m) onProgress(m); },
  });
  setProc(proc);
  onPid(proc.pid);
  job.agentPid = proc.pid; // it can outlive this process
  saveMeta(job);
  const r = await proc.done;
  r.ms = Date.now() - t0;
  adapter.afterRun?.(st, r);
  tell();
  if (st.model) job.model = st.model;
  if (st.effort) job.effort = st.effort;
  if (toArchive && st.sessionId) adapter.archive?.(p.bin, st.sessionId, caps);
  return { st, r };
}

// The changes of a call as a diff, for another agent. The prompts that hold it cut it to size.
const diffForPrompt = (p, iso, ch, snap) => (!ch ? null : iso ? ch.patch : diffText(snap, { denyPaths: p.cfg.deny_paths, files: [...ch.added, ...ch.modified, ...ch.deleted] }));

// The agent asked for when it can be called, or the first other one that can, or `avoid` itself when
// it is alone.
export function otherAgent(avoid, wanted, fallback = true) {
  const ok = (id) => BY_ID[id] && effective(id).values.enabled && agentBin(BY_ID[id]);
  if (wanted && ok(wanted)) return BY_ID[wanted];
  if (wanted && !fallback) return null;
  return BY_ID[[...AGENTS.filter((x) => x !== avoid), avoid].find(ok)] || null;
}

// expect: a second agent reads the work, this code reads its verdicts.
export async function checkResult(p, job, { answer, diff, ch, cwd, leftMs }) {
  const checker = otherAgent(p.adapter.id, p.reviewBy, false);
  const none = (why) => ({ by: checker?.label || "nobody", checks: p.expect.map((criterion) => ({ criterion, verdict: "NOT CHECKED", why })) });
  if (!checker) return none(p.reviewBy ? `requested checker ${p.reviewBy} is unavailable` : "no agent to check it");
  if (leftMs < 30_000) return none("no time left in this call");
  let child;
  try {
    const files = ch ? [...ch.added, ...ch.modified, ...ch.deleted] : [];
    const prompt = checkPrompt({ label: p.adapter.label, task: p.task, criteria: p.expect, answer, diff, files }, promptLimit() * 0.9);
    child = start(prepare(checker, { ...PLAIN, memory: false, prompt, cwd, level: p.level, timeout_s: leftMs / 1000 }), { group: job.id });
    job.reviewer = child;
    return { by: checker.label, checks: readVerdicts(bareAnswer(await child.done), p.expect) };
  } catch (e) { return none(`the check failed: ${String(e.message).split("\n")[0].slice(0, 200)}`); }
  finally { job.reviewer = null; }
}

// Arguments of the calls Brighella makes itself: none of the user's defaults that would start others.
export const PLAIN = { fallback: [], review_by: "", short: false };
// An answer without the footer Brighella adds.
export const bareAnswer = (text) => { const i = text.lastIndexOf("\n\n---\n"); return (i < 0 ? text : text.slice(0, i)).trim(); };

const SHORT = "\n\nWrite your final answer in two parts. First a line with only SUMMARY, then what matters most in at most 8 lines. Then a line with only DETAILS, then everything else.";
function shortPage(full, id, footer) {
  const m = full.match(/^([\s\S]*?)^[#*\s]*SUMMARY[*:\s]*$([\s\S]*?)^[#*\s]*DETAILS[*:\s]*$/m);
  const text = (m ? `${m[1].trim()}\n\n${m[2].trim()}` : full).trim();
  const cut = text.length > 3000 ? `${text.slice(0, 3000)} [cut]` : text;
  return `${cut}${cut.length < full.length ? `\n\n[Short version. Full answer, ${full.length} characters: get_job job_id="${id}"]` : ""}\n\n---\n${footer}`;
}

export const modelText = (j) => `model: ${j.model || "CLI default"}, effort: ${j.effort || "CLI default"}${j.level ? `, level: ${j.level}` : ""}`;

export function page(full, offset, max, id, footer) {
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
    if (!job || job.status !== "running") {
      const r = requestCancel(id); // a job of another conversation: ask its process
      return r === "requested" ? `Asked the process running job ${id} to cancel it.` : `Job ${id} cancelled.`;
    }
    job.cancel();
    try { await job.done; } catch { /* expected */ }
    return `Job ${id} cancelled.`;
  }
  if (job && job.status === "running") {
    const waitMs = Math.min(Math.max(Number(a.wait_s) || 0, 0), 540) * 1000;
    if (waitMs) await Promise.race([job.done.catch(() => {}), new Promise((r) => setTimeout(r, waitMs))]);
    if (job.status === "running") {
      const kids = job.children?.length ? ` ${job.children.filter((c) => jobs.get(c)?.status !== "running").length}/${job.children.length} tasks finished.` : "";
      return `Job ${id} (${job.agent}) is still running, for ${Math.round((Date.now() - job.started) / 1000)} s.${kids}${job.progress ? ` Last step: ${job.progress}.` : ""} Call get_job again, with wait_s to wait.`;
    }
  }
  // A relay that was waiting may go on in another window: its file says more than our memory of it.
  let meta = job?.kind === "relay" && job.status !== "running" ? undefined : job;
  const read = () => { try { return JSON.parse(readFileSync(metaFile(id), "utf8")); } catch { throw new UserError(`Unknown job ${id}.`); } };
  if (!meta) {
    // A job of another conversation: followed through its file.
    meta = read();
    const until = Date.now() + Math.min(Math.max(Number(a.wait_s) || 0, 0), 540) * 1000;
    while (meta.status === "running" && pidAlive(meta.pid) && Date.now() < until) { await new Promise((r) => setTimeout(r, 1000)); meta = read(); }
    if (meta.status === "running") {
      if (!pidAlive(meta.pid)) throw new UserError(`Job ${id} was lost: the process running it stopped before the end.${meta.cwd ? ` It was working in ${meta.cwd}.` : ""}`);
      return `Job ${id} (${meta.agent}, started by another conversation) is still running, for ${Math.round((Date.now() - meta.started) / 1000)} s.${meta.progress ? ` Last step: ${meta.progress}.` : ""} Call get_job again, with wait_s to wait.`;
    }
  }
  // A group that was cancelled or failed still has the results of its finished tasks.
  if (meta.status !== "done" && !(meta.children?.length && existsSync(outFileOf(id)))) throw new UserError(`Job ${id} ${meta.status}: ${meta.error || "no details"}`);
  let full;
  try { full = readFileSync(outFileOf(id), "utf8"); } catch { throw new UserError(`The answer of job ${id} is no longer on disk.`); }
  const offset = Math.max(0, Math.floor(Number(a.offset) || 0));
  if (offset > full.length) throw new UserError(`offset ${offset} is past the end (${full.length} characters).`);
  return page(full, offset, cfgMax, id, meta.footer || `job_id: ${id}`);
}

const parsed = new Map(); // the watch page asks every second and a half: only the files that changed are read again
// Jobs of every conversation, newest first, from the files on disk.
export function listJobs({ limit = 30, all = false } = {}) {
  let files = [];
  try { files = readdirSync(jobsDir()).filter((f) => /^[0-9a-f]{8}\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const path = join(jobsDir(), f), { mtimeMs } = statSync(path);
      if (parsed.get(path)?.mtimeMs !== mtimeMs) parsed.set(path, { mtimeMs, m: JSON.parse(readFileSync(path, "utf8")) });
      const m = { ...parsed.get(path).m };
      if (m.status === "running" && m.pid && !pidAlive(m.pid)) m.status = "lost";
      out.push(m);
    } catch { /* being written */ }
  }
  out.sort((a, b) => (b.started || 0) - (a.started || 0));
  const top = all ? out : out.filter((m) => !m.group || out.find((g) => g.id === m.group) === undefined);
  return top.slice(0, limit);
}

export function formatJobList(list) {
  if (!list.length) return "No jobs.";
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`; };
  return list.map((m) => {
    const dur = m.ended ? `${Math.round((m.ended - m.started) / 1000)} s` : `running ${ago(m.started)}`;
    const kids = m.children?.length ? `, ${m.children.length} tasks` : "";
    return `${m.id}  ${String(m.status).padEnd(9)} ${String(m.agent).padEnd(8)} ${String(m.mode || m.kind || "").padEnd(8)} ${dur}${kids}, started ${ago(m.started)} ago` +
      (m.level ? `, ${modelText(m)}` : "") +
      `\n          ${m.title || ""}${m.cwd ? `  [${m.cwd}]` : ""}${m.progress && m.status === "running" ? `\n          last step: ${m.progress}` : ""}`;
  }).join("\n");
}

// Folders of calls whose server was killed: they can hold a copy of Vibe's sign-in file.
export function pruneCalls() {
  let list;
  try { list = readdirSync(callsDir()); } catch { return; }
  for (const d of list) if (!pidAlive(Number(d.split("-")[0]))) rmSync(join(callsDir(), d), { recursive: true, force: true });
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
export function reviewPrompt(id, focus, denyPaths = effective(null).values.deny_paths) {
  if (!/^[0-9a-f]{8}$/.test(String(id || ""))) throw new UserError("job_id is required (8 hex characters)");
  let meta = jobs.get(id);
  if (!meta) { try { meta = JSON.parse(readFileSync(metaFile(id), "utf8")); } catch { throw new UserError(`Unknown job ${id}.`); } }
  if (meta.status === "running") throw new UserError(`Job ${id} is still running: review it when it is done.`);
  if (!meta.review) throw new UserError(`Job ${id} has nothing to review: only write, patch and worktree calls that changed files can be reviewed.`);
  const { cwd, root, snap, changes: ch } = meta.review;
  const files = ch && [...ch.added, ...ch.modified, ...ch.deleted];
  if (files && !files.length) throw new UserError(`Job ${id} changed nothing.`);
  if (snap.kind === "patch" && (!files || !root)) throw new UserError(`Job ${id} has no changed paths to review safely.`);
  if (snap.kind === "patch" && files) for (const file of files) {
    const path = join(root, snap.prefix || "", file);
    const hit = deniedName(path, denyPaths) || deniedFolder(path, denyPaths);
    if (hit) throw new UserError(`Cannot review job ${id}: changed path ${file} is denied by ${hit}.`);
  }
  let diff = null;
  if (snap.kind === "git") diff = diffText(snap, { denyPaths, files: ch && [...ch.added, ...ch.modified, ...ch.deleted] });
  else if (snap.kind === "patch") { try { diff = readFileSync(snap.patchFile, "utf8"); } catch { /* pruned */ } }
  if (diff) diff = cutBytes(diff, promptLimit() * 0.7, "\n[diff cut here: read the files for the rest]");
  const author = meta.author || meta.agent;
  const parts = [
    `You are reviewing changes that another AI agent (${author}) just made in ${cwd}. Do not edit anything.`,
    focus ? `Focus: ${focus}` : "",
    ch ? formatChanges(ch).replace(/\nUndo:.*$/s, "") : "",
    diff ? `Diff (snapshot before the change -> folder now):\n\`\`\`diff\n${diff || "(no difference)"}\n\`\`\`` : "No git repository: read the changed files listed above.",
    "Look for bugs, security problems, broken behaviour and anything that does not belong. Read the files around the changes when you need context.",
    "Answer with: 1) a verdict on the first line: KEEP, FIX or DISCARD; 2) the problems found, each with file:line and a concrete fix; 3) nothing else.",
  ];
  return { prompt: parts.filter(Boolean).join("\n\n"), cwd, author, model: meta.model };
}
