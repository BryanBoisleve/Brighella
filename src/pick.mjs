// ask_auto, and agent="auto": which agent should do this? No model is asked: the choice comes from
// what each agent did on the user's own work, and the answer always says why.
import { readFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir, privateState } from "./paths.mjs";
import { withMutexSync } from "./mutex.mjs";
import { resetDelayMs } from "./quota.mjs";
import { effective, LABELS } from "./config.mjs";
import { agentBin, UserError } from "./run.mjs";
import { computeStats } from "./stats.mjs";
import { latestResults, KINDS } from "./bench.mjs";

export const MIN_RESULTS = 3;

// ---------- quotas already known to be used up ----------

const quotaFile = () => join(stateDir(), "quota.json");
const readQuota = () => { try { return JSON.parse(readFileSync(quotaFile(), "utf8")) || {}; } catch { return {}; } };
function changeQuota(f) {
  try {
    privateState();
    mkdirSync(stateDir(), { recursive: true });
    withMutexSync(`${quotaFile()}.mutex`, () => {
      const q = readQuota();
      f(q);
      const t = `${quotaFile()}.${process.pid}.tmp`;
      writeFileSync(t, JSON.stringify(q), { mode: 0o600 });
      renameSync(t, quotaFile());
    });
  } catch { /* only a hint: never breaks a call */ }
}
// The CLI said when it comes back, or a guess of 15 minutes.
export function quotaHit(agent, message, now = Date.now()) {
  const told = resetDelayMs(message, new Date(now));
  changeQuota((q) => { q[agent] = { until: now + Math.min(told ?? 15 * 60_000, 8 * 86_400_000), told: told !== null }; });
}
export function quotaOk(agent) { if (readQuota()[agent]) changeQuota((q) => { delete q[agent]; }); }
export function quotaUntil(agent, now = Date.now()) { const e = readQuota()[agent]; return e?.until > now ? e : null; }

// ---------- the choice ----------

const rate = (s) => (s.pass + 1) / (s.n + 2); // 1 of 1 is not better than 9 of 10
const shown = (s) => `${s.pass}/${s.n}`;
const median = (l) => (l.length ? [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] : Infinity);

// Compares only on tasks they all did: { agent: { pass, n, ms } }, or null when there are too few.
export function onCommonTasks(results, ids) {
  let pool = ids.map((id) => ({ id, tasks: new Map(results.filter((r) => r.agent === id).map((r) => [r.task, r])) })).filter((x) => x.tasks.size >= MIN_RESULTS);
  while (pool.length > 1) {
    const common = [...pool[0].tasks.keys()].filter((t) => pool.every((x) => x.tasks.has(t)));
    if (common.length >= MIN_RESULTS) return Object.fromEntries(pool.map((x) => { const l = common.map((t) => x.tasks.get(t)); return [x.id, { pass: l.filter((r) => r.pass).length, n: l.length, ms: median(l.map((r) => r.ms ?? Infinity)) }]; }));
    pool = pool.sort((a, b) => b.tasks.size - a.tasks.size).slice(0, -1);
  }
  return null;
}

// The user's own calls: reviews that said KEEP, and calls that met all their criteria.
function onRealWork(ids) {
  const s = computeStats(90), out = {};
  for (const id of ids) {
    const l = s.ranking.filter((r) => r.agent === id), sum = (k) => l.reduce((t, r) => t + r[k], 0);
    const n = sum("keep") + sum("fix") + sum("discard") + sum("checked");
    if (n >= MIN_RESULTS) out[id] = { pass: sum("keep") + sum("allMet"), n, ms: s.agents.find((x) => x.agent === id)?.medianMs ?? Infinity };
  }
  return Object.keys(out).length > 1 ? out : null;
}

// What ask_auto has to compare these agents: { ready, has: [{ id, label, n }] }.
export function choiceData(ids) {
  const results = latestResults(), s = computeStats(90);
  const real = (id) => s.ranking.filter((r) => r.agent === id).reduce((t, r) => t + r.keep + r.fix + r.discard + r.checked, 0);
  return { ready: !!(onCommonTasks(results, ids) || onRealWork(ids)),
    has: ids.map((id) => ({ id, label: LABELS[id], n: Math.max(results.filter((r) => r.agent === id).length, real(id)) })) };
}

function unfit(ad, a) {
  const { values: cfg } = effective(ad.id);
  if (!cfg.enabled) return "turned off";
  if (!agentBin(ad, cfg)) return "not installed";
  if (a.images?.length && !ad.images) return "cannot see images";
  if (a.patch && !cfg.allow_patch) return "allow_patch is off";
  if (a.worktree && !cfg.allow_worktree) return "allow_worktree is off";
  if (a.write && !a.patch && !a.worktree && !cfg.allow_write) return "allow_write is off";
  if (a.web_search && !cfg.allow_web_search) return "allow_web_search is off";
  const q = !a.wait_on_quota && quotaUntil(ad.id);
  if (q) return `its quota is used up until ${q.told ? "" : "about "}${new Date(q.until).toLocaleString()}`;
  return null;
}

// { order: [adapter], why }: best first.
export function choose(adapters, a) {
  if (a.kind !== undefined && !KINDS.includes(a.kind)) throw new UserError(`kind must be one of ${KINDS.join(", ")}`);
  const out = [], left = [];
  for (const ad of adapters) { const why = unfit(ad, a); if (why) out.push(`${ad.label}: ${why}`); else left.push(ad); }
  if (!left.length) throw new UserError(`No agent can take this:\n${out.map((x) => `- ${x}`).join("\n") || "- none is available here"}\nask_<agent> tries one anyway.`);
  const ids = left.map((x) => x.id), results = left.length > 1 ? latestResults() : [];
  const levels = [
    a.kind && [`your ${a.kind} bench tasks`, onCommonTasks(results.filter((r) => r.kind === a.kind), ids)],
    ["your bench tasks", onCommonTasks(results, ids)],
    ["reviews and criteria of your own calls", left.length > 1 ? onRealWork(ids) : null],
  ].filter(Boolean);
  const found = levels.find(([, s]) => s);
  let order = left, reason;
  if (left.length === 1) reason = "the only one that can take it";
  else if (!found) reason = `not enough results yet to compare the agents (at least ${MIN_RESULTS} for two of them), so the usual order. \`brighella bench\` gives some`;
  else {
    const [what, s] = found;
    // Without enough results: in the middle, before an agent that mostly fails and after a good one.
    const val = (ad) => rate(s[ad.id] || { pass: 0, n: 0 });
    order = [...left].sort((x, y) => val(y) - val(x) || (s[x.id]?.ms ?? Infinity) - (s[y.id]?.ms ?? Infinity) || 0);
    reason = `${what}: ${order.filter((x) => s[x.id]).map((x) => `${x.label} ${shown(s[x.id])}`).join(", ")}${order.length > 1 && s[order[0].id] && s[order[1].id] && val(order[0]) === val(order[1]) ? "; a tie, the faster one" : ""}${order.some((x) => !s[x.id]) ? `; too few results for ${order.filter((x) => !s[x.id]).map((x) => x.label).join(", ")}` : ""}`;
  }
  return { order, why: `Chosen: ${LABELS[order[0].id]} (${reason}).${out.length ? ` Left out: ${out.join("; ")}.` : ""}` };
}
