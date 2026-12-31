// Finds and runs the agent CLIs: line by line, with a time limit and a kill switch that also stops
// the agent's children. macOS, Linux and Windows.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, delimiter as hostDelimiter, isAbsolute, extname, dirname, resolve as resolvePath } from "node:path";
import { homedir } from "node:os";
import { spawnedDir } from "./paths.mjs";

const running = new Set();
const isWin = (platform = process.platform) => platform === "win32";
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

// ---------- finding an executable ----------

// Candidate file names for `base`: on Windows the PATHEXT extensions (.exe, .cmd...) come first,
// because npm also drops an extensionless shell script next to its .cmd shim.
function candidates(base, platform, env) {
  if (!isWin(platform) || extname(base)) return [base];
  const exts = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase());
  return exts.map((e) => base + e);
}

// Explicit path, else PATH lookup. `opts` lets tests simulate another platform.
export function which(name, explicit, { platform = process.platform, env = process.env, exists = isFile } = {}) {
  const pick = (base) => candidates(base, platform, env).find(exists);
  if (explicit) {
    const full = /^~[\\/]/.test(explicit) ? join(homedir(), explicit.slice(2)) : explicit;
    return pick(full) || full;
  }
  if (isAbsolute(name) || /^[A-Za-z]:[\\/]/.test(name)) return pick(name) || null;
  const sep = isWin(platform) ? ";" : hostDelimiter;
  for (const dir of (env.PATH || env.Path || "").split(sep)) {
    if (!dir) continue;
    const found = pick(join(dir, name));
    if (found) return found;
  }
  return null;
}

// ---------- launching it ----------

// Node refuses to start .cmd/.bat files without a shell (since 20.12). npm shims are .cmd files
// that only run `node <script>`: read the script path from the shim and start node directly,
// so the prompt never goes through cmd.exe quoting. Other shims fall back to the shell.
export function resolveLaunch(bin, args = [], { platform = process.platform, read = (p) => readFileSync(p, "utf8"), exists = isFile, node = process.execPath } = {}) {
  const ext = extname(bin).toLowerCase();
  if (!isWin(platform) || (ext !== ".cmd" && ext !== ".bat")) return { cmd: bin, args, shell: false };
  let text = "";
  try { text = read(bin); } catch { /* unreadable: shell fallback */ }
  const tokens = [...text.matchAll(/"%~?dp0%?[\\/]?([^"%]+)"/gi)].map((m) => m[1]).filter((t) => !/(^|[\\/])node(\.exe)?$/i.test(t));
  const rel = tokens.pop();
  if (rel) {
    const script = resolvePath(dirname(bin), rel.replace(/\\/g, "/"));
    if (exists(script)) return { cmd: node, args: [script, ...args], shell: false };
  }
  // Shims with the full path of the program (Scoop and others).
  const full = [...text.matchAll(/"([A-Za-z]:[\\/][^"%]+\.(?:exe|[cm]?js))"/gi)].map((m) => m[1]).filter((t) => !/[\\/]node\.exe$/i.test(t)).pop();
  if (full && exists(full)) return /\.exe$/i.test(full) ? { cmd: full, args, shell: false } : { cmd: node, args: [full, ...args], shell: false };
  // cmd.exe would expand %VAR% and cut at a line break, whatever the quoting: never with a prompt.
  if (args.some((a) => /["%\r\n]/.test(String(a)))) throw new Error(`${bin} is a script Brighella cannot start safely. Set the path of the real program (.exe, or the npm install) with \`brighella config\`.`);
  return { cmd: `"${bin}"`, args: args.map(cmdQuote), shell: true };
}

// Quoting for cmd.exe (only used for shims Brighella cannot read).
export function cmdQuote(a) {
  return `"${String(a).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

// spawnSync for short helper calls (--help, --version, auth status), Windows shims included.
export function spawnSyncBin(bin, args, opts = {}) {
  const l = resolveLaunch(bin, args);
  return spawnSync(l.cmd, l.args, { windowsHide: true, ...opts, shell: l.shell });
}

// The same without waiting: returns the child process.
export function spawnBin(bin, args, opts = {}) {
  const l = resolveLaunch(bin, args);
  return spawn(l.cmd, l.args, { windowsHide: true, ...opts, shell: l.shell });
}

// What a short command prints.
export const output = (spawner, bin, args) => new Promise((resolve, reject) => {
  const c = spawner(bin, args, { stdio: ["ignore", "pipe", "ignore"], timeout: 20_000 });
  let text = "";
  c.stdout.setEncoding("utf8").on("data", (d) => (text += d));
  c.on("error", reject);
  c.on("close", () => resolve(text));
});

// ---------- stopping it ----------

export function killTree(child, sig) {
  if (isWin()) {
    // No process groups on Windows: taskkill /T ends the whole tree.
    try { spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); } catch { /* gone */ }
    return;
  }
  try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } }
}

// shell: cmd is a command line the user wrote (bench tests), for sh or cmd.exe.
export function runProcess(cmd, args, { cwd, env, timeoutMs, onLine, shell = false } = {}) {
  const l = shell ? { cmd, args: [], shell: true } : resolveLaunch(cmd, args);
  const child = spawn(l.cmd, l.args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: !isWin(), windowsHide: true, shell: l.shell });
  running.add(child);
  // Marker used to detect agent -> agent loops (see depth()).
  const marker = child.pid ? join(spawnedDir(), String(child.pid)) : null;
  if (marker) { try { mkdirSync(spawnedDir(), { recursive: true }); writeFileSync(marker, ""); } catch { /* best effort */ } }

  child.stdout?.setEncoding("utf8"); // a character split between two chunks stays whole
  child.stderr?.setEncoding("utf8");
  let stderr = "", buf = "", timedOut = false, cancelled = false, killTimer = null;
  const stop = (why) => {
    if (why === "timeout") timedOut = true; else cancelled = true;
    killTree(child, "SIGTERM");
    if (!isWin()) {
      killTimer = setTimeout(() => killTree(child, "SIGKILL"), 5000);
      killTimer.unref?.();
    }
  };
  const timer = timeoutMs ? setTimeout(() => stop("timeout"), Math.max(1, timeoutMs)) : null;

  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) > -1) {
      const line = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
      if (line.trim() && onLine) { try { onLine(line); } catch { /* a bad line must not kill the run */ } }
    }
    if (buf.length > 10_000_000) buf = "";
  });
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-200_000); });

  const done = new Promise((resolve) => {
    const finish = (code, err) => {
      if (timer) clearTimeout(timer);
      running.delete(child);
      if (shell && !isWin() && child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* nothing left behind */ } }
      if (marker) rmSync(marker, { force: true });
      if (buf.trim() && onLine) { try { onLine(buf); } catch { /* ignore */ } buf = ""; }
      resolve({ code, stderr: err ? stderr + String(err) : stderr, timedOut, cancelled });
    };
    child.on("error", (e) => finish(-1, e));
    child.on("close", (code) => finish(code));
  });
  return { done, cancel: () => stop("cancel"), pid: child.pid };
}

export function killAll(sig = "SIGTERM") {
  for (const c of running) killTree(c, sig);
}
// A program that is not an agent, stopped with the rest.
export function track(child) { running.add(child); const off = () => running.delete(child); child.once("error", off); child.once("close", off); return child; }
export const anyRunning = () => running.size > 0;

// ---------- loop guard ----------

// How many Brighella-spawned agents sit above this process: env first, then the process tree
// (some CLIs do not pass custom env vars to their MCP servers).
// The ancestors of a process never change, so the tree walk is done once.
let treeDepth = null;
export function depth() {
  const env = Number(process.env.BRIGHELLA_DEPTH);
  if (treeDepth === null) treeDepth = walkTree();
  return Math.max(Number.isFinite(env) ? env : 0, treeDepth);
}

// What is still alive of an agent started by a process that died: a pid, or null. The agent may be
// gone and what it started not: they share a process group, except on Windows.
export function alivePart(pid) {
  if (!isWin()) { try { process.kill(-pid, 0); return pid; } catch (e) { return e.code === "EPERM" ? pid : null; } }
  try { process.kill(pid, 0); return pid; } catch (e) { if (e.code === "EPERM") return pid; }
  for (const [p, parent] of windowsParents()) if (parent === pid) return p;
  return null;
}

// pid -> parent pid for the whole machine, in one call.
function windowsParents() {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }"],
  { encoding: "utf8", windowsHide: true, timeout: 20_000 });
  const map = new Map();
  for (const line of (r.stdout || "").split(/\r?\n/)) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (p) map.set(p, pp);
  }
  return map;
}
function parentTable() {
  if (isWin()) { const map = windowsParents(); return (pid) => map.get(pid); }
  return (pid) => Number(spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
}

function walkTree() {
  let fromTree = 0;
  try {
    const markers = new Set(readdirSync(spawnedDir()));
    if (!markers.size) return 0;
    const parentOf = parentTable();
    let pid = process.ppid;
    for (let i = 0; i < 40 && pid > 1; i++) {
      if (markers.has(String(pid))) fromTree++;
      const next = parentOf(pid);
      if (!next || next === pid) break;
      pid = next;
    }
  } catch { /* no markers */ }
  return fromTree;
}

