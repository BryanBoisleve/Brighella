// Apply and undo, from the watch page, the change of a patch or worktree job.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { jobsDir } from "./paths.mjs";
import { git } from "./checkpoint.mjs";
import { acquireWriteLock } from "./lock.mjs";
import { log } from "./log.mjs";
import { UserError } from "./errors.mjs";

const metaFile = (id) => join(jobsDir(), `${id}.json`);
export function readJob(id) {
  if (!/^[0-9a-f]{8}$/.test(String(id || ""))) throw new UserError("bad job id");
  try { return JSON.parse(readFileSync(metaFile(id), "utf8")); } catch { throw new UserError(`Unknown job ${id}.`); }
}

export const patchOf = (m) => (m.review?.snap?.kind === "patch" && m.review.root && existsSync(m.review.snap.patchFile) ? m.review.snap.patchFile : null);
export function readPatch(id) {
  const f = patchOf(readJob(id));
  if (!f) throw new UserError(`Job ${id} has no patch.`);
  return readFileSync(f, "utf8");
}

export async function applyJob(id, { undo = false } = {}) {
  const m = readJob(id), file = patchOf(m);
  if (!file) throw new UserError(`Job ${id} has no patch to apply.`);
  if (m.status === "running") throw new UserError(`Job ${id} is still running.`);
  if (undo ? !m.applied : m.applied) throw new UserError(undo ? `The change of job ${id} is not applied.` : `The change of job ${id} is already applied.`);
  const { root } = m.review;
  if (!existsSync(root)) throw new UserError(`${root} no longer exists.`);
  const release = await acquireWriteLock(root, { deadline: Date.now() + 5_000, ttl: 60_000, agent: "Brighella (apply)", job: id, isCancelled: () => false, pollMs: 500, onWait: () => {} });
  try {
    const args = ["apply", ...(undo ? ["-R"] : []), "--whitespace=nowarn"];
    // All or nothing: --check first says why without touching a file.
    try { git(root, [...args, "--check", file]); }
    catch (e) { throw new UserError(`${undo ? "It cannot be undone" : "It does not apply"}: these files have changed since. Nothing was modified.\n${e.message.split("\n").slice(0, 8).join("\n")}`); }
    git(root, [...args, file]);
    const now = readJob(id);
    now.applied = undo ? null : Date.now();
    const t = `${metaFile(id)}.${process.pid}.tmp`;
    writeFileSync(t, JSON.stringify(now));
    renameSync(t, metaFile(id));
    log("info", { event: undo ? "undo" : "apply", agent: m.author || m.agent, model: m.model, job: id });
    const c = m.review.changes, n = c.added.length + c.modified.length + c.deleted.length;
    return `${undo ? "Undone" : "Applied"}: ${n} file${n > 1 ? "s" : ""} in ${root}.`;
  } finally { release(); }
}
