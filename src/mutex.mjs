// A short critical section between processes, without waiting for a promise: mkdir is atomic.
import { mkdirSync, rmSync, statSync } from "node:fs";

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function withMutexSync(dir, fn) {
  for (const t0 = Date.now(); ;) {
    try { mkdirSync(dir); break; } catch (e) {
      if (e.code === "ENOENT" || Date.now() - t0 > 12_000) throw e;
      try { if (Date.now() - statSync(dir).mtimeMs > 5_000) rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ }
      pause(10);
    }
  }
  try { return fn(); } finally { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 10 }); } catch { /* expires */ } }
}
