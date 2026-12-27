// brighella usage: calls, time, tokens and cost per agent, from the log (metadata only).
import { readFileSync, existsSync } from "node:fs";
import { logFile } from "./paths.mjs";

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

// Token fields differ by CLI: Codex (input/cached_input/output), Claude (input/output, cost),
// Antigravity (input/output/thinking/cache_read).
export function summarize(entries, { since = 0 } = {}) {
  const by = {};
  for (const e of entries) {
    if (e.event !== "call" || !e.agent) continue;
    if (Date.parse(e.ts) < since) continue;
    const a = (by[e.agent] ||= { calls: 0, failed: 0, ms: 0, input: 0, cached: 0, output: 0, thinking: 0, cost: 0, withCost: 0 });
    a.calls++;
    if (e.code !== 0 || e.timedOut || e.cancelled) a.failed++;
    a.ms += num(e.ms);
    const u = e.usage || {};
    a.input += num(u.input_tokens);
    a.cached += num(u.cached_input_tokens) + num(u.cache_read_tokens) + num(u.cache_read_input_tokens);
    a.output += num(u.output_tokens);
    a.thinking += num(u.thinking_tokens);
    if (typeof u.cost === "number") { a.cost += u.cost; a.withCost++; }
  }
  return by;
}

export function readLog() {
  const out = [];
  const base = logFile();
  for (const f of [`${base}.3`, `${base}.2`, `${base}.1`, base]) {
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch { /* skip a damaged line */ }
    }
  }
  return out;
}

const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

export function usage(args = []) {
  const di = args.indexOf("--days");
  const days = di > -1 ? Number(args[di + 1]) : 30;
  if (!Number.isFinite(days) || days <= 0) throw new Error("--days expects a positive number");
  const by = summarize(readLog(), { since: Date.now() - days * 86_400_000 });
  if (args.includes("--json")) return console.log(JSON.stringify({ days, agents: by }, null, 2));
  const agents = Object.keys(by).sort();
  console.log(`Brighella usage, last ${days} day(s) (from ${logFile()})`);
  if (!agents.length) return console.log("No calls logged yet.");
  const rows = [["agent", "calls", "failed", "time", "input", "cached", "output", "thinking", "cost"]];
  for (const name of agents) {
    const a = by[name];
    rows.push([name, String(a.calls), String(a.failed), `${Math.round(a.ms / 60000)} min`, fmt(a.input), fmt(a.cached), fmt(a.output), fmt(a.thinking),
      a.withCost ? `$${a.cost.toFixed(2)}` : "-"]);
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  for (const r of rows) console.log(r.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join("  "));
  console.log("Cost is shown only where the CLI reports it (Claude). Subscription plans bill by quota, not by these numbers.");
}
