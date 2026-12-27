// Per-folder write lock shared by every Brighella process on the machine (every conversation).
// A write call drops a lock file in <state>/locks. While it exists, no other write call starts in
// the same folder, a parent or a subfolder. Read-only calls are never blocked. A lock is ignored
// when its process is dead or when it is older than its own declared lifetime.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync, statSync, appendFileSync, existsSync } from "node:fs";
import { join, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { lockDir } from "./paths.mjs";

const held = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Windows paths ignore case and accept both separators.
export function normPath(p, platform = process.platform) {
  return platform === "win32" ? p.replace(/\//g, "\\").toLowerCase() : p;
}
const withSep = (p, s) => (p.endsWith(s) ? p : p + s);
export function overlaps(a, b, platform = process.platform) {
  const s = platform === "win32" ? "\\" : sep;
  a = normPath(a, platform); b = normPath(b, platform);
  return a === b || a.startsWith(withSep(b, s)) || b.startsWith(withSep(a, s));
}
export function inside(file, dir, platform = process.platform) {
  const s = platform === "win32" ? "\\" : sep;
  file = normPath(file, platform); dir = normPath(dir, platform);
  return file === dir || file.startsWith(withSep(dir, s));
}

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// Short critical section across processes: mkdir is atomic.
async function withMutex(fn) {
  const m = join(lockDir(), ".mutex");
  for (;;) {
    try { mkdirSync(m); break; } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try { if (Date.now() - statSync(m).mtimeMs > 10_000) rmSync(m, { recursive: true, force: true }); } catch { /* gone */ }
      await sleep(25);
    }
  }
  try { return fn(); } finally { rmSync(m, { recursive: true, force: true }); }
}

const isStale = (l, now = Date.now()) => !pidAlive(l.pid) || now > l.ts + l.ttl;

// Live locks only. With clean=true, stale lock files are removed.
export function activeLocks({ clean = false } = {}) {
  let names;
  try { names = readdirSync(lockDir()); } catch { return []; }
  const out = [];
  for (const f of names) {
    if (!f.endsWith(".lock")) continue;
    const file = join(lockDir(), f);
    let l;
    try { l = { ...JSON.parse(readFileSync(file, "utf8")), file }; } catch { continue; }
    if (typeof l.ttl !== "number") l.ttl = 15 * 60_000;
    if (isStale(l)) { if (clean) rmSync(file, { force: true }); continue; }
    out.push(l);
  }
  return out;
}

export class LockBusyError extends Error {}

// Waits until `dir` is free, then locks it. Returns the release function.
// ttl: how long the lock may live (the call's own time limit plus a margin).
export async function acquireWriteLock(dir, { deadline, ttl, pollMs = 2000, agent = "", job = "", onWait } = {}) {
  mkdirSync(lockDir(), { recursive: true });
  const file = join(lockDir(), `${process.pid}-${randomUUID()}.lock`);
  let holder = null, announced = false;
  for (;;) {
    const ok = await withMutex(() => {
      holder = activeLocks({ clean: true }).find((l) => overlaps(l.cwd, dir)) || null;
      if (holder) return false;
      writeFileSync(file, JSON.stringify({ pid: process.pid, cwd: dir, ts: Date.now(), ttl, agent, job }));
      return true;
    });
    if (ok) {
      held.add(file);
      return () => { held.delete(file); rmSync(file, { force: true }); };
    }
    if (!announced && onWait) { announced = true; onWait(holder); }
    if (Date.now() + pollMs > deadline)
      throw new LockBusyError(`Folder busy: another conversation has ${holder.agent || "an agent"} writing in ${holder.cwd} ` +
        `for ${Math.round((Date.now() - holder.ts) / 1000)} s. Try again later or work in another folder.`);
    await sleep(pollMs);
  }
}

export function releaseAllLocks() {
  for (const f of held) rmSync(f, { force: true });
  held.clear();
}

// Sessions created in write mode, so that resuming them locks their original folder again
// (a resumed session keeps the sandbox it was created with).
const sessionsFile = () => join(lockDir(), "write-sessions.tsv");
export function recordWriteSession(agent, id, dir) {
  try { mkdirSync(lockDir(), { recursive: true }); appendFileSync(sessionsFile(), `${agent}\t${id}\t${dir}\t${Date.now()}\n`); } catch { /* best effort */ }
}
export function writeSessionDir(agent, id) {
  try {
    for (const line of readFileSync(sessionsFile(), "utf8").split("\n")) {
      const [a, sid, dir] = line.split("\t");
      if (a === agent && sid === id && dir) return dir;
    }
  } catch { /* no registry yet */ }
  return null;
}
export function pruneSessions(retentionDays) {
  const f = sessionsFile();
  if (!existsSync(f)) return;
  const min = Date.now() - retentionDays * 86_400_000;
  try {
    const keep = readFileSync(f, "utf8").split("\n").filter((l) => l && Number(l.split("\t")[3] || 0) >= min);
    writeFileSync(f, keep.length ? keep.join("\n") + "\n" : "");
  } catch { /* best effort */ }
}
