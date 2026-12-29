// The user's own opinion of a job: good or bad. It replaces what the reviewers and the criteria said
// of that job in the choice of an agent (pick.mjs). Kept in <state>/ratings.jsonl, with the agent and
// the model, so that it outlives the job itself. No tool of the server can write here.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir, privateState } from "./paths.mjs";
import { AGENTS } from "./config.mjs";
import { readJob } from "./apply.mjs";
import { depth } from "./proc.mjs";
import { UserError } from "./errors.mjs";

const file = () => join(stateDir(), "ratings.jsonl");
export const RATINGS = ["good", "bad", "clear"];

// { job: { rating, agent, model, ts } }: the last word on each job.
export function readRatings() {
  const out = new Map();
  let text = "";
  try { text = readFileSync(file(), "utf8"); } catch { return out; }
  for (const line of text.split("\n")) {
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!r || typeof r.job !== "string" || !RATINGS.includes(r.rating) || !AGENTS.includes(r.agent)) continue;
    if (r.rating === "clear") out.delete(r.job); else out.set(r.job, r);
  }
  return out;
}

export function rate(id, rating) {
  if (depth() > 0) throw new UserError("Refused: an agent cannot rate the work of agents.");
  if (!RATINGS.includes(rating)) throw new UserError(`a rating is one of ${RATINGS.join(", ")}`);
  const m = readJob(id);
  if (!AGENTS.includes(m.agent)) throw new UserError(`Job ${id} is the work of several agents: rate one of its jobs${m.children?.length ? ` (${m.children.slice(0, 8).join(", ")})` : ""}.`);
  if (m.status !== "done") throw new UserError(`Job ${id} is ${m.status}: only a finished job can be rated.`);
  privateState();
  appendFileSync(file(), JSON.stringify({ ts: new Date().toISOString(), job: id, agent: m.agent, model: m.model || null, rating }) + "\n", { mode: 0o600 });
  return rating === "clear" ? `Job ${id}: rating removed.` : `Job ${id} (${m.agent}) rated ${rating}.`;
}
