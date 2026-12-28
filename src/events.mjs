// What each job did, step by step (jobs/<id>.events.jsonl), and what it was asked
// (jobs/<id>.req.json), for the watch page. Both are private to the user and are removed with the
// job after retention_days.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { jobsDir } from "./paths.mjs";

const MAX_EVENTS = 1000;
const eventsFile = (id) => join(jobsDir(), `${id}.events.jsonl`);
const requestFile = (id) => join(jobsDir(), `${id}.req.json`);
const counts = new Map();

export function recordEvent(id, text) {
  const c = counts.get(id) || { n: 0, last: "" };
  const t = String(text).slice(0, 500);
  if (t === c.last || c.n >= MAX_EVENTS) return;
  counts.set(id, { n: c.n + 1, last: t });
  try { appendFileSync(eventsFile(id), JSON.stringify({ t: Date.now(), text: t }) + "\n", { mode: 0o600 }); } catch { /* best effort */ }
}
export const forgetEvents = (id) => counts.delete(id);

export function readEvents(id) {
  try { return readFileSync(eventsFile(id), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; }
}

export function saveRequest(id, tool, args) {
  try { mkdirSync(jobsDir(), { recursive: true }); writeFileSync(requestFile(id), JSON.stringify({ tool, args }), { mode: 0o600 }); } catch { /* best effort */ }
}
export function readRequest(id) {
  try { return JSON.parse(readFileSync(requestFile(id), "utf8")); } catch { return null; }
}
