// Apply and undo, from the watch page, the change of a patch or worktree job.
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { jobsDir } from "./paths.mjs";
import { git } from "./checkpoint.mjs";
import { acquireWriteLock } from "./lock.mjs";
import { log } from "./log.mjs";
import { UserError } from "./errors.mjs";
import { folderId } from "./paths.mjs";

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

// What is on disk at `path` now, as git would store it: { id, link }, or null when nothing is there.
function onDisk(root, path) {
  const f = join(root, path);
  let st;
  try { st = lstatSync(f); } catch { return null; }
  if (st.isSymbolicLink()) return { link: true, id: createHash("sha1").update(`blob ${Buffer.byteLength(readlinkSync(f))}\0${readlinkSync(f)}`).digest("hex") };
  return { link: false, id: st.isFile() ? git(root, ["hash-object", "--", path]) : "" };
}

// git apply accepts a hunk that fits somewhere else in the file. The change is applied only on the
// exact files it was made from, and undone only from the exact files it left.
function changedSince(root, blobs, undo) {
  return blobs.filter((b) => {
    const [mode, id] = undo ? [b.newMode, b.after] : [b.oldMode, b.before], now = onDisk(root, b.path);
    if (/^0+$/.test(mode)) return now !== null;
    return !now || now.link !== (mode === "120000") || now.id !== id;
  }).map((b) => b.path);
}

const checked = (id, undo) => {
  const m = readJob(id), file = patchOf(m);
  if (!file) throw new UserError(`Job ${id} has no patch to apply.`);
  if (m.status === "running") throw new UserError(`Job ${id} is still running.`);
  if (undo ? !m.applied : m.applied) throw new UserError(undo ? `The change of job ${id} is not applied.` : `The change of job ${id} is already applied.`);
  if (!m.review.blobs) throw new UserError(`Job ${id} was made by an older version, which did not record the files it started from. Apply it yourself: git apply ${file}`);
  if (!m.review.rootId || !folderId(m.review.root) || folderId(m.review.root) !== m.review.rootId) throw new UserError(`${m.review.root} is no longer the folder this job worked on.`);
  return { m, file };
};

export async function applyJob(id, { undo = false } = {}) {
  const root = realpathSync.native(checked(id, undo).m.review.root);
  const release = await acquireWriteLock(root, { deadline: Date.now() + 5_000, ttl: 60_000, agent: "Brighella (apply)", job: id, isCancelled: () => false, pollMs: 500, onWait: () => {} });
  try {
    const { m, file } = checked(id, undo); // again: another window may have applied it while we waited
    const refuse = (why) => { throw new UserError(`${undo ? "It cannot be undone" : "It does not apply"}: these files have changed since. Nothing was modified.\n${why}`); };
    const other = changedSince(root, m.review.blobs, undo);
    if (other.length) refuse(other.slice(0, 20).join("\n"));
    const args = ["apply", "-p1", ...(undo ? ["-R"] : []), "--whitespace=nowarn"];
    // All or nothing: --check first says why without touching a file.
    try { git(root, [...args, "--check", file]); } catch (e) { refuse(e.message.split("\n").slice(0, 8).join("\n")); }
    git(root, [...args, file]);
    updateMeta(id, { applied: undo ? null : Date.now() });
    log("info", { event: undo ? "undo" : "apply", agent: m.author || m.agent, model: m.model, job: id });
    const n = m.review.blobs.length;
    return `${undo ? "Undone" : "Applied"}: ${n} file${n > 1 ? "s" : ""} in ${root}.`;
  } finally { release(); }
}

// The user does not want this change: it is not asked about any more. The patch stays with the job.
export function dismissJob(id) {
  if (!patchOf(readJob(id))) throw new UserError(`Job ${id} has no change.`);
  updateMeta(id, { dismissed: Date.now() });
}

function updateMeta(id, fields) {
  const t = `${metaFile(id)}.${process.pid}.tmp`;
  writeFileSync(t, JSON.stringify({ ...readJob(id), ...fields }), { mode: 0o600 });
  renameSync(t, metaFile(id));
}
