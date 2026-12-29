// brighella digest: the last days in a few lines, from the same local log as `usage`. No agent is
// called. Every remark says how many calls it rests on, and none is made on fewer than 5.
import { computeStats } from "./stats.mjs";
import { listJobs } from "./run.mjs";
import { UserError } from "./errors.mjs";
import { choiceData, MIN_RESULTS } from "./pick.mjs";

const ENOUGH = 5;
const done = (a) => (a ? a.calls - a.cancelled : 0);
const pct = (x) => `${Math.round(100 * x)}%`;

export function computeDigest(days = 7, now = Date.now()) {
  const cur = computeStats(days, now), before = computeStats(days, now - days * 86_400_000);
  const agents = cur.agents.map((a) => {
    const b = before.agents.find((x) => x.agent === a.agent), rk = cur.ranking.filter((r) => r.agent === a.agent), sum = (k) => rk.reduce((t, r) => t + r[k], 0);
    return { agent: a.agent, label: a.label, calls: a.calls, done: done(a), ok: a.ok, rate: a.successRate, before: done(b) >= ENOUGH ? b.successRate : null, medianMs: a.medianMs,
      failed: Math.max(0, a.failed - a.quota), timeout: a.timeout, quota: a.quota, keep: sum("keep"), fix: sum("fix") + sum("discard"), checked: sum("checked"), allMet: sum("allMet") };
  });
  const tips = [];
  for (const a of agents) {
    const reviews = a.keep + a.fix;
    if (a.done >= ENOUGH) {
      if (a.timeout >= 2 && a.timeout / a.done >= 0.2) tips.push(`${a.label} ran out of time on ${a.timeout} of ${a.done} calls: ask for background=true, or cut the task into parts.`);
      if (a.quota >= 2) tips.push(`${a.label} hit its quota ${a.quota} times in ${a.done} calls: ask_auto leaves it out until it is back, and fallback names who takes over.`);
      if (a.failed >= 2 && a.failed / a.done >= 0.3) tips.push(`${a.label} failed ${a.failed} of ${a.done} calls for another reason than time or quota: see \`brighella doctor\`.`);
      if (a.before !== null && Math.abs(a.rate - a.before) >= 0.2) tips.push(`${a.label} ${a.rate > a.before ? "does better" : "does worse"} than the ${days} days before: ${pct(a.rate)} of calls ended well, ${pct(a.before)} then.`);
    }
    if (reviews >= ENOUGH && a.fix / reviews >= 0.5) tips.push(`Reviewers asked to fix or discard ${a.fix} of the ${reviews} changes by ${a.label}: give it criteria with expect, or a deeper level.`);
    if (a.checked >= ENOUGH && a.allMet / a.checked < 0.5) tips.push(`${a.label} met all the criteria in only ${a.allMet} of ${a.checked} calls: try another agent for these, or \`brighella bench\` to compare.`);
  }
  // What ask_auto still misses: it needs MIN_RESULTS for two agents.
  const choice = agents.length ? choiceData(agents.map((a) => a.agent)) : null;
  if (choice && !choice.ready) {
    const enough = choice.has.filter((h) => h.n >= MIN_RESULTS).length > 1;
    tips.push(`ask_auto cannot compare your agents yet: it takes ${MIN_RESULTS} results for two of them${enough ? ", on the same tasks" : ""} (now ${choice.has.map((h) => `${h.label} ${h.n}`).join(", ")}). Keep good jobs as tests on the watch page, then \`brighella bench run\`.`);
  }
  const jobs = listJobs({ limit: Infinity });
  return { days, calls: cur.total.calls, ok: cur.total.ok, callsBefore: before.total.calls, agents, tips, waiting: jobs.filter((j) => j.status === "waiting").map((j) => ({ id: j.id, title: j.title })) };
}

export function formatDigest(d) {
  if (!d.calls) return `No calls in the last ${d.days} days.${d.waiting.length ? `\nWaiting for you: ${d.waiting.map((w) => w.id).join(", ")}` : ""}`;
  const why = (a) => [a.timeout && `${a.timeout} out of time`, a.quota && `${a.quota} quota`, a.failed && `${a.failed} failed otherwise`].filter(Boolean).join(", ");
  return [`Last ${d.days} days: ${d.calls} calls, ${d.ok} ended well (${d.callsBefore} calls in the ${d.days} days before).`, "",
    ...d.agents.map((a) => `${a.label.padEnd(8)} ${a.ok} of ${a.done} ended well${why(a) ? ` (${why(a)})` : ""}${a.keep + a.fix ? `; reviews: ${a.keep} KEEP, ${a.fix} to fix` : ""}${a.checked ? `; all criteria met in ${a.allMet} of ${a.checked}` : ""}`), "",
    ...(d.tips.length ? ["Worth a look:", ...d.tips.map((t) => `- ${t}`)] : [d.agents.some((a) => a.done >= ENOUGH) ? "Nothing stands out." : `Too few calls to conclude anything (${ENOUGH} for one agent at least).`]),
    ...(d.waiting.length ? ["", "Waiting for you:", ...d.waiting.map((w) => `- relay ${w.id}: ${w.title} (brighella resume ${w.id})`)] : [])].join("\n");
}

export function digest(args = []) {
  const i = args.indexOf("--days"), days = i > -1 ? Number(args[i + 1]) : 7;
  if (!Number.isFinite(days) || days <= 0 || days > 365) throw new UserError("--days expects a number from 1 to 365");
  const d = computeDigest(days);
  console.log(args.includes("--json") ? JSON.stringify(d, null, 2) : formatDigest(d));
}
