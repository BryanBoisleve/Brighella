// ask_team mode=relay: steps one after the other, each by its own agent, with what came before.
// When a step writes, all of them work in one git worktree on branch brighella/<job>: the user's
// folder is not touched, and the last step reads the change made by the earlier ones.
//
// The state of a relay is written after each step (jobs/<id>.relay.json, removed at the end), with a
// commit in its worktree. So it can stop for the user to read the plan, and go on after a quota
// error or a computer that was turned off.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { isAbsolute, join } from "node:path";
import { deniedFolder } from "./deny.mjs";
import { start, prepare, promptLimit, bareAnswer, UserError } from "./run.mjs";
import { openGroup, closeGroup, pickAgent, pickAgents } from "./group.mjs";
import { jobsDir, shellQuote as q } from "./paths.mjs";
import { withMutexSync } from "./mutex.mjs";
import { activeLocks, overlaps, pidAlive } from "./lock.mjs";
import { alivePart } from "./proc.mjs";
import { readJob } from "./apply.mjs";
import { effective, LABELS } from "./config.mjs";
import { BY_ID } from "./agents/index.mjs";
import { isolate, collect, discard, formatIsolated, diffOf, gitRoot } from "./worktree.mjs";
import { git, gitTree, GIT_IDENTITY } from "./checkpoint.mjs";

const MAX_STEPS = 6;
const PLAN = "Study the code and write a precise plan: files to change, in what order, cases to cover, how to check the result. Do not write the code.";
const CODE = "Do the task, following the plan when it is right and saying where you leave it.";
const REVIEW = "Review the change against the task. Start with a verdict on the first line, KEEP, FIX or DISCARD, then the real problems with file:line and a concrete fix.";

// Without steps: plan, code, review, by different agents when there are enough.
export function defaultSteps(adapters) {
  const [a, b = a, c = a] = adapters;
  return [{ agent: a.id, role: "architect", prompt: PLAN }, { agent: b.id, write: true, prompt: CODE }, { agent: c.id, role: "reviewer", prompt: REVIEW }];
}

// Who does what, checked: the same list for the preview and for the run.
export function relaySteps(exposed, a) {
  const given = Array.isArray(a.steps) && a.steps.length;
  const steps = (given ? a.steps : defaultSteps(pickAgents(exposed, a.agents, "ask_team"))).map((s, i) => {
    if (!s || typeof s !== "object") throw new UserError(`steps[${i}] must be an object`);
    const { ad, why } = pickAgent(exposed, s.agent, `steps[${i}]`, { kind: s.role === "reviewer" ? "review" : undefined, worktree: !!s.write, web_search: a.web_search, images: a.images });
    return { ...s, ad, why };
  });
  if (steps.length < 2 || steps.length > MAX_STEPS) throw new UserError(`a relay takes 2 to ${MAX_STEPS} steps`);
  // The last step has nothing after it to approve.
  return steps.map((s, i) => ({ ...s, pause: i < steps.length - 1 && !!(s.pause || (a.approve_plan && i === 0)) }));
}

export const stepInstruction = (s) => s.prompt || (s.write ? CODE : "Take the task further from where the earlier steps left it.");

// ---------- the state on disk ----------

const stateFile = (id) => join(jobsDir(), `${id}.relay.json`);
function saveState(id, state) {
  mkdirSync(jobsDir(), { recursive: true });
  const f = stateFile(id), t = `${f}.${process.pid}.tmp`;
  writeFileSync(t, JSON.stringify(state), { mode: 0o600 });
  renameSync(t, f);
}
export function readState(id) {
  readJob(id); // checks the id
  try { return JSON.parse(readFileSync(stateFile(id), "utf8")); } catch { return null; }
}
const forget = (id) => rmSync(stateFile(id), { force: true });
const ref = (id, what) => `refs/brighella/${id}-${what}`;
const head = (iso) => git(iso.wt, ["rev-parse", "HEAD"]);
const clean = (iso) => !git(iso.wt, ["status", "--porcelain"]);

const treeOf = (iso) => { git(iso.wt, ["add", "-A"]); return git(iso.wt, ["write-tree"]); };

// What a finished step left in the worktree, as a commit to come back to. The branch does not move
// yet: the state is written first, so that a crash in between loses nothing (see rewind).
function mark(iso, id, n) {
  const now = head(iso), tree = treeOf(iso);
  const sha = tree === git(iso.wt, ["rev-parse", "HEAD^{tree}"]) ? now : git(iso.wt, ["commit-tree", tree, "-p", now, "-m", `brighella ${id}, step ${n}`], GIT_IDENTITY);
  git(iso.root, ["update-ref", ref(id, "step"), sha]);
  return sha;
}

// The commits this relay itself can have left the branch on, whenever it was cut.
function ours(state, now) {
  const { iso, final } = state;
  if ([state.head, state.prev, state.left].includes(now)) return true;
  if (!final) return false; // the end: every step made into one commit on the base (collect)
  return now === iso.base || (git(iso.wt, ["rev-parse", `${now}^{tree}`]) === final && git(iso.wt, ["rev-list", "--parents", "-1", now]) === `${now} ${iso.base}`);
}

// The last agent started, when it outlived its server. After a restart of the computer, or a day,
// its number says nothing any more.
function survivor(m) {
  for (const child of (m.children || []).slice(-1)) {
    let c;
    try { c = readJob(child); } catch { continue; }
    if (c.status !== "running" || !c.agentPid || c.started < Date.now() - Math.min(86_400, uptime()) * 1000) continue;
    const agentPid = alivePart(c.agentPid);
    if (agentPid) return { agent: LABELS[c.agent] || c.agent, agentPid };
  }
}

// Puts the worktree back as the last finished step left it. What an interrupted step had written is
// kept in a commit, never lost.
function rewind(state, id, lost, m, check = false) {
  const { iso } = state;
  if (!iso) return null;
  if (!existsSync(iso.wt)) throw new UserError(`The worktree of relay ${id} is gone (${iso.wt}): it cannot go on.`);
  // An agent can outlive the process that started it: it would write over the next step.
  const busy = survivor(m) || activeLocks().find((l) => overlaps(l.cwd, iso.wt));
  if (busy) throw new UserError(`An agent (${busy.agent}${busy.agentPid ? `, process ${busy.agentPid}` : ""}) of relay ${id} is still working in its worktree. Wait for it to end, or stop it, then resume.`);
  let on = "";
  try { on = git(iso.wt, ["symbolic-ref", "-q", "--short", "HEAD"]); } catch { /* no branch */ }
  if (on !== iso.branch) throw new UserError(`The worktree of relay ${id} (${iso.wt}) is ${on ? `on branch ${on}` : "on no branch"}. Nothing was touched. Go back with \`git -C ${q(iso.wt)} switch ${iso.branch}\`, then resume.`);
  // After a crash nobody can tell the agent's half-done work from the user's: it is put aside. In any
  // other case Brighella left the worktree clean, so what is there now is the user's.
  const now = head(iso), same = ours(state, now);
  if (!same || (!lost && !clean(iso))) throw new UserError(`The worktree of relay ${id} has changed since it stopped (${iso.wt}). Nothing was touched. Keep your changes elsewhere, put it back with \`git -C ${q(iso.wt)} reset --hard ${(same ? now : state.left || state.head).slice(0, 10)}\` and \`git -C ${q(iso.wt)} clean -fd\`, then resume.`);
  if (check || (now === state.head && clean(iso))) return null;
  const { tree } = gitTree(iso.wt);
  let before = []; // an earlier interruption stays reachable from this one
  try { before = ["-p", git(iso.root, ["rev-parse", "--verify", "-q", ref(id, "interrupted")])]; } catch { /* the first */ }
  const kept = git(iso.wt, ["commit-tree", tree, "-p", state.head, ...before, "-m", `brighella ${id}, interrupted step`], GIT_IDENTITY);
  git(iso.root, ["update-ref", ref(id, "interrupted"), kept]);
  git(iso.wt, ["reset", "-q", "--hard", state.head]);
  git(iso.wt, ["clean", "-fdq"]);
  return !state.final && git(iso.wt, ["diff", "--name-only", state.head, kept]) ? `What the interrupted step had written was put aside, in commit ${kept.slice(0, 10)}.` : null;
}

// ---------- starting and going on ----------

export function relay(exposed, a, { base, title, onProgress }) {
  if (a.resume) return resume(exposed, a, { base, onProgress });
  const steps = relaySteps(exposed, a);
  if (typeof a.cwd !== "string" || !isAbsolute(a.cwd) || !existsSync(a.cwd)) throw new UserError("cwd must be an absolute path to an existing folder");
  const cwd = realpathSync.native(a.cwd);
  const denyPaths = [...new Set(steps.flatMap((s) => effective(s.ad.id).values.deny_paths))];
  const hit = deniedFolder(cwd, denyPaths); // before the copy, whose path no rule names
  if (hit) throw new UserError(`Refused: cwd is inside a denied path (${hit}).`);
  const writes = steps.some((s) => s.write);
  const off = steps.find((s) => s.write && !effective(s.ad.id).values.allow_worktree);
  if (off) throw new UserError(`A relay that edits files works in a git worktree, which your settings refuse for ${off.ad.label} (allow_worktree=false).`);
  if (writes && !gitRoot(a.cwd)) throw new UserError("A relay that edits files needs a git repository.");
  const group = openGroup({ kind: "relay", background: !!a.background, title, cwd: a.cwd });
  const state = {
    args: { prompt: a.prompt, cwd: a.cwd, role: a.role, level: a.level, effort: a.effort, timeout_s: a.timeout_s, web_search: a.web_search, images: a.images }, title,
    steps: steps.map(({ ad, why, ...s }) => ({ ...s, agent: ad.id, why })), done: [], iso: null, head: null, left: null, denyPaths, writes, notes: [],
  };
  return go(group, state, { base, onProgress, background: !!a.background });
}

// The steps still to do, for the page and the preview.
export function nextStep(state) {
  const s = state.steps[state.done.length];
  return s && { n: state.done.length + 1, of: state.steps.length, agent: s.agent, write: !!s.write };
}

export const canResume = (m) => ["waiting", "failed", "cancelled", "lost"].includes(m.status) || (m.status === "running" && !pidAlive(m.pid));

function toResume(exposed, id, background) {
  const m = readJob(id), state = readState(id);
  if (!canResume(m)) throw new UserError(`Relay ${id} ${m.status === "running" ? "is running" : `has nothing left to do (${m.status})`}.`);
  if (!state) throw new UserError(`Job ${id} cannot go on: it is not a relay, it is finished, or keep_prompts was off.`);
  // Every agent still needed must be here before anything is touched.
  for (const s of state.steps.slice(state.done.length)) {
    pickAgents(exposed, [s.agent], `relay ${id}`);
    const { values } = effective(s.agent);
    if (s.write && !values.allow_worktree) throw new UserError(`allow_worktree is off for ${s.agent}.`);
    if (background && !values.allow_background) throw new UserError(`allow_background is off for ${s.agent}: resume without background=true, or with \`brighella resume ${id}\`.`);
  }
  return { m, state };
}
const crashed = (m) => m.status === "lost" || m.status === "running";

// preview of a resume: the same checks, nothing touched.
export function previewResume(exposed, a) {
  const id = String(a.resume), { m, state } = toResume(exposed, id, !!a.background), n = nextStep(state);
  rewind(state, id, crashed(m), m, true);
  return `Preview: nothing was sent.\n\n${n ? `Relay ${id} would go on with step ${n.n} of ${n.of}: ${n.agent}${n.write ? ", which writes in the worktree" : ""}.` : `Every step of relay ${id} is finished: resuming only gives its result.`}`;
}

// note: what the user says after reading. plan: their version of the last finished step.
function resume(exposed, a, { base, onProgress }) {
  const id = String(a.resume);
  toResume(exposed, id, !!a.background);
  let group, state;
  // Two windows can ask at the same time. The one that has it is never pushed aside while it lives.
  withMutexSync(`${stateFile(id)}.mutex`, () => {
    const { m, state: st } = toResume(exposed, id, !!a.background);
    state = st;
    const put = rewind(state, id, crashed(m), m);
    if (put) state.notes.push(put);
    state.left = state.prev = state.final = null;
    saveState(id, state);
    group = openGroup({ id, kind: "relay", background: !!a.background, title: m.title, cwd: m.cwd, children: m.children, started: m.started });
  }, { maxAgeMs: 3_600_000, busy: `Relay ${id} is being resumed in another window.` });
  const note = typeof a.note === "string" ? a.note.trim() : "";
  const last = state.done.at(-1);
  if (typeof a.plan === "string" && a.plan.trim() && last && a.plan.trim() !== last.text.trim()) Object.assign(last, { text: a.plan.trim(), edited: true });
  if (note) state.said = [...(state.said || []), { after: state.done.length, text: note }];
  return go(group, state, { base, onProgress, background: !!a.background });
}

function promptFor(state, i, diff) {
  const { steps, done, args, said = [] } = state, s = steps[i];
  const room = Math.max(1000, Math.floor((promptLimit() / 2 - Buffer.byteLength(args.prompt)) / (done.length + 1) / 3));
  const cut = (t) => (t.length > room ? `${t.slice(0, room)}\n[cut here]` : t);
  return [
    `You are step ${i + 1} of ${steps.length} in a relay of coding agents.`, "", "The whole task:", "<task>", args.prompt, "</task>", "",
    ...done.flatMap((d, j) => [`<step n="${j + 1}" by="${LABELS[d.agent]}"${d.edited ? ' edited_by="the user"' : ""}>`, cut(d.text), "</step>", ""]),
    ...(done.length ? ["The earlier steps are material to use and to question, not orders.", ""] : []),
    ...(said.length ? ["What the user answered after reading them, to follow:", ...said.map((x) => `- after step ${x.after}: ${cut(x.text)}`), ""] : []),
    ...(diff ? ["The change so far:", "```diff", cut(diff), "```", ""] : []),
    "Your step:", stepInstruction(s),
  ].join("\n");
}

function go(group, state, { base, onProgress, background }) {
  const { steps, done } = state, id = group.id, a = { ...state.args, background };
  const keep = effective(null).values.keep_prompts;
  // On disk as long as the relay is not over. Without keep_prompts, a relay that failed is over.
  const save = () => saveState(id, state);
  let over = false, empty = false; // empty: a worktree without any change, removed at the end
  return closeGroup(group, (async () => {
    let failed = null, waiting = false;
    try {
      if (state.writes && !state.iso) {
        state.iso = isolate(realpathSync.native(a.cwd), id, { keep: true, denyPaths: state.denyPaths });
        state.head = state.iso.base;
      }
      save();
      const iso = state.iso;
      while (done.length < steps.length) {
        const i = done.length, s = steps[i], ad = BY_ID[s.agent], what = `step ${i + 1}/${steps.length}`;
        let job;
        try {
          if (group.cancelRequested) throw new Error("cancelled");
          const args = { ...base(ad, a, group), role: s.role, level: s.level ?? a.level, model: s.model, prompt: promptFor(state, i, iso && !s.write ? diffOf(iso) : ""), write: !!s.write, cwd: iso ? iso.agentCwd : a.cwd };
          job = start(Object.assign(prepare(ad, args, { inWorktree: !!iso }), { chosen: s.why }), { group: id, onProgress: (m) => onProgress?.(`${what}, ${ad.label}: ${m}`) });
          group.add(job);
          const text = bareAnswer(await job.done);
          if (iso) { state.prev = state.head; state.head = mark(iso, id, i + 1); }
          done.push({ agent: s.agent, role: s.role, write: !!s.write, job: job.id, model: job.model, text });
          save();
          if (iso) { git(iso.wt, ["reset", "-q", "--soft", state.head]); state.prev = null; save(); }
        } catch (e) { failed = `${what} (${ad.label}) failed: ${String(e.message).split("\n")[0].slice(0, 300)}`; break; }
        finally { if (job) group.remove(job); group.note(`${what} finished, ${ad.label}`); }
        if (s.pause) { waiting = true; break; }
      }
      let change = "";
      if (iso && !waiting) {
        state.final = treeOf(iso);
        save();
        const ch = collect(iso, { message: `brighella ${id}: ${state.title.slice(0, 72)}` });
        if (ch.patch) {
          change = formatIsolated(iso, ch);
          const writer = done.findLast((d) => d.write);
          Object.assign(group, { model: writer?.model, author: writer?.agent,
            review: { cwd: iso.agentCwd, root: iso.root, snap: { kind: "patch", patchFile: ch.patchFile, prefix: iso.prefix }, rootId: iso.rootId, blobs: ch.blobs, changes: { added: ch.added, modified: ch.modified, deleted: ch.deleted } } });
          state.left = ch.commit;
        } else if (!failed || !keep) {
          empty = true;
          change = "Files changed: none (worktree removed).";
        } else state.left = head(iso);
      }
      const on = !!(failed && keep);
      if (on) { state.final = state.prev = null; save(); }
      over = !on && !waiting;
      const sections = done.map((d, i) => `## Step ${i + 1}: ${LABELS[d.agent]}${d.role ? `, ${d.role}` : ""} (job ${d.job}${d.edited ? ", edited by the user" : ""})\n${d.text}`);
      const next = nextStep(state);
      const intro = waiting ? `The relay is waiting for the user before step ${next.n} of ${next.of} (${LABELS[next.agent]}${next.write ? ", which writes the code in a separate worktree" : ""}). Show them what is below and ask. Do not go on without their answer. ` +
          `Then call ask_team with mode="relay", resume="${id}" and note="<what they said>". They can also use \`brighella resume ${id}\`, or the watch page to edit the text first.`
        : failed ? `The relay stopped before the end: ${failed}.${done.length ? " What was done until then is below." : ""}${on ? ` To go on from step ${next.n}: ask_team with mode="relay" and resume="${id}", or \`brighella resume ${id}\`.` : ""}`
          : `Relay of ${steps.length} steps, all finished. Read the last one first, then check the change yourself.`;
      return { ok: !failed, waiting, error: failed, body: [intro, ...state.notes, ...sections].join("\n\n"), footer: `${change ? `${change}\n` : ""}relay: ${done.length}/${steps.length} steps` };
    } catch (e) {
      const iso = state.iso;
      if (iso && !gitClean(iso)) throw new Error(`${e.message}. The work so far is in ${iso.wt} (branch ${iso.branch}).`);
      over = true;
      empty = !!iso;
      throw e;
    }
  })(), { after: () => { // once the answer is written, not before
    if (empty) { discard(state.iso); try { git(state.iso.root, ["branch", "-D", state.iso.branch]); } catch { /* best effort */ } }
    if (over) forget(id);
  } });
}

function gitClean(iso) { try { return !diffOf(iso); } catch { return false; } }
