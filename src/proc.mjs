// Runs an agent CLI in its own process group, line by line, with a time limit and a kill switch.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { join, delimiter, isAbsolute } from "node:path";
import { existsSync, statSync } from "node:fs";
import { spawnedDir } from "./paths.mjs";

const running = new Set();

function killGroup(child, sig) {
  try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } }
}

export function runProcess(cmd, args, { cwd, env, timeoutMs, onLine } = {}) {
  const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  running.add(child);
  // Marker used to detect agent -> agent loops (see depth()).
  const marker = child.pid ? join(spawnedDir(), String(child.pid)) : null;
  if (marker) { try { mkdirSync(spawnedDir(), { recursive: true }); writeFileSync(marker, ""); } catch { /* best effort */ } }

  let stderr = "", buf = "", timedOut = false, cancelled = false, killTimer = null;
  const stop = (why) => {
    if (why === "timeout") timedOut = true; else cancelled = true;
    killGroup(child, "SIGTERM");
    killTimer = setTimeout(() => killGroup(child, "SIGKILL"), 5000);
    killTimer.unref?.();
  };
  const timer = timeoutMs ? setTimeout(() => stop("timeout"), Math.max(1, timeoutMs)) : null;

  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) > -1) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (line.trim() && onLine) { try { onLine(line); } catch { /* a bad line must not kill the run */ } }
    }
    if (buf.length > 10_000_000) buf = "";
  });
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-200_000); });

  const done = new Promise((resolve) => {
    const finish = (code, err) => {
      if (timer) clearTimeout(timer);
      running.delete(child);
      if (marker) rmSync(marker, { force: true });
      if (buf.trim() && onLine) { try { onLine(buf); } catch { /* ignore */ } buf = ""; }
      resolve({ code, stderr: err ? stderr + String(err) : stderr, timedOut, cancelled });
    };
    child.on("error", (e) => finish(-1, e));
    child.on("close", (code) => finish(code));
  });
  return { done, cancel: () => stop("cancel"), pid: child.pid };
}

export function killAll() {
  for (const c of running) killGroup(c, "SIGTERM");
}

// How many Brighella-spawned agents sit above this process: env first, then the process tree
// (some CLIs do not pass custom env vars to their MCP servers).
// The ancestors of a process never change, so the tree walk is done once.
let treeDepth = null;
export function depth() {
  const env = Number(process.env.BRIGHELLA_DEPTH);
  if (treeDepth === null) treeDepth = walkTree();
  return Math.max(Number.isFinite(env) ? env : 0, treeDepth);
}

function walkTree() {
  let fromTree = 0;
  try {
    const markers = new Set(readdirSync(spawnedDir()));
    if (markers.size && process.platform !== "win32") {
      let pid = process.ppid;
      for (let i = 0; i < 40 && pid > 1; i++) {
        if (markers.has(String(pid))) fromTree++;
        const r = spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" });
        const next = Number(r.stdout.trim());
        if (!next || next === pid) break;
        pid = next;
      }
    }
  } catch { /* no markers */ }
  return fromTree;
}

// Finds an executable: explicit path, else PATH lookup.
export function which(name, explicit) {
  if (explicit) return explicit;
  if (isAbsolute(name)) return name;
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    try { if (existsSync(p) && statSync(p).isFile()) return p; } catch { /* skip */ }
  }
  return null;
}
