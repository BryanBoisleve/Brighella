// A short critical section between processes, without waiting for a promise: mkdir is atomic.
import { mkdirSync, rmSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pidAlive } from "./lock.mjs";
import { UserError } from "./errors.mjs";

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// maxAgeMs: for how long a live owner is believed. busy: what to say instead of waiting for ever.
export function withMutexSync(dir, fn, { maxAgeMs = 60_000, busy } = {}) {
  for (const t0 = Date.now(); ;) {
    try { mkdirSync(dir); writeFileSync(join(dir, "pid"), String(process.pid)); break; } catch (e) {
      if (e.code === "ENOENT") throw e;
      if (Date.now() - t0 > 12_000) throw busy ? new UserError(busy) : e;
      try {
        let pid = 0;
        try { pid = Number(readFileSync(join(dir, "pid"), "utf8")); } catch { /* creator may still be writing */ }
        const age = Date.now() - statSync(dir).mtimeMs;
        // After a while, the number of a dead process may have been given to another one.
        if (age > maxAgeMs || (pid > 0 ? !pidAlive(pid) : age > 5_000)) rmSync(dir, { recursive: true, force: true });
      } catch { /* gone */ }
      pause(10);
    }
  }
  try { return fn(); } finally { try { if (Number(readFileSync(join(dir, "pid"), "utf8")) === process.pid) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 }); } catch { /* expires */ } }
}
