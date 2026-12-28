// `brighella usage` (alias `stats`) and the watch page's numbers: calls, failures, time, tokens
// and cost per agent, from the metadata log (brighella.log and its rotations). Prompts and
// answers are never in that log, so neither are they here.
import { readFileSync } from "node:fs";
import { logFile } from "./paths.mjs";
import { LABELS } from "./config.mjs";

function events(days) {
  const min = Date.now() - days * 86_400_000;
  const out = [];
  for (const f of [`${logFile()}.3`, `${logFile()}.2`, `${logFile()}.1`, logFile()]) {
    let text;
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (Date.parse(e.ts) >= min) out.push(e);
    }
  }
  return out;
}

const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null);

const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
// Token fields differ by CLI: Codex (input/cached_input/output), Claude (input/output, cost),
// Antigravity (input/output/thinking/cache_read), Mistral (prompt/completion).
function tokens(u) {
  if (!u || typeof u !== "object") return { in: 0, out: 0, cached: 0, thinking: 0, cost: null };
  return {
    in: n(u.input_tokens ?? u.prompt_tokens), out: n(u.output_tokens ?? u.completion_tokens),
    cached: n(u.cached_input_tokens) + n(u.cache_read_tokens) + n(u.cache_read_input_tokens),
    thinking: n(u.thinking_tokens), cost: typeof u.cost === "number" ? u.cost : null,
  };
}

// Old log lines (before 0.4) have no status: work it out from the other fields.
const statusOf = (e) => e.status || (e.cancelled ? "cancelled" : e.timedOut ? "timeout" : e.code === 0 ? "ok" : "failed");

export function computeStats(days = 30) {
  const ev = events(days);
  const by = {};
  let fallbacks = 0;
  for (const e of ev) {
    if (e.event === "fallback") { fallbacks++; continue; }
    if (e.event !== "call") continue;
    if (!e.agent) continue;
    const s = (by[e.agent] ||= { agent: e.agent, calls: 0, ok: 0, failed: 0, timeout: 0, cancelled: 0, quota: 0, writes: 0, ms: [], totalMs: 0,
      tokensIn: 0, tokensOut: 0, cached: 0, thinking: 0, cost: 0, withCost: 0, models: {} });
    s.calls++;
    const st = statusOf(e);
    s[st in s ? st : "failed"]++;
    if (e.level) { const k = `${e.model || "CLI default"} · ${e.effort || "default effort"}`; s.models[k] = (s.models[k] || 0) + 1; }
    if (e.quota) s.quota++;
    if (e.write || (e.mode && e.mode !== "read")) s.writes++;
    if (Number.isFinite(e.ms)) { s.ms.push(e.ms); s.totalMs += e.ms; }
    const t = tokens(e.usage);
    s.tokensIn += t.in; s.tokensOut += t.out; s.cached += t.cached; s.thinking += t.thinking;
    if (t.cost !== null) { s.cost += t.cost; s.withCost++; }
  }
  const agents = Object.values(by).map((s) => {
    const ms = s.ms.sort((a, b) => a - b);
    const { ms: _drop, ...rest } = s;
    return { ...rest, label: LABELS[s.agent] || s.agent, successRate: s.calls ? s.ok / s.calls : null, medianMs: quantile(ms, 0.5), p90Ms: quantile(ms, 0.9) };
  }).sort((a, b) => b.calls - a.calls);
  const total = agents.reduce((t, a) => ({ calls: t.calls + a.calls, ok: t.ok + a.ok }), { calls: 0, ok: 0 });
  return { days, since: new Date(Date.now() - days * 86_400_000).toISOString(), agents, total, fallbacks };
}

const secs = (ms) => (ms === null ? "-" : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);
const num = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : String(n));

// JSON for `usage --json`: agents by id.
export function statsJson(s) {
  return { days: s.days, since: s.since, total: s.total, fallbacks: s.fallbacks, agents: Object.fromEntries(s.agents.map((a) => [a.agent, a])) };
}

export function formatStats(s) {
  if (!s.agents.length) return `No calls in the last ${s.days} days.`;
  const head = ["agent", "calls", "ok", "failed", "timeout", "cancel", "quota", "writes", "median", "p90", "time", "input", "cached", "output", "thinking", "cost"];
  const rows = s.agents.map((a) => [a.agent, a.calls, `${Math.round(100 * a.successRate)}%`, a.failed, a.timeout, a.cancelled, a.quota, a.writes,
    secs(a.medianMs), secs(a.p90Ms), `${Math.round(a.totalMs / 60000)} min`, num(a.tokensIn), num(a.cached), num(a.tokensOut), num(a.thinking),
    a.withCost ? `$${a.cost.toFixed(2)}` : "-"].map(String));
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join("  ");
  const models = s.agents.flatMap((a) => Object.entries(a.models).sort((x, y) => y[1] - x[1]).map(([k, c]) => `  ${a.agent.padEnd(8)} ${k}  x${c}`));
  return [`Brighella usage, last ${s.days} days (${s.total.calls} calls, ${s.total.calls ? Math.round(100 * s.total.ok / s.total.calls) : 0}% ok` +
    `${s.fallbacks ? `, ${s.fallbacks} fallbacks` : ""})`, "", line(head), ...rows.map(line), "", ...(models.length ? ["Models and effort used:", ...models, ""] : []),
    "Cost is shown only where the CLI reports it (Claude). Subscription plans bill by quota, not by these numbers."].join("\n");
}
