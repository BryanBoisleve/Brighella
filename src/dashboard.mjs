// The watch page that opens by itself, so that people who never heard of it see it: once, at the
// first call that starts an agent (setting: open_dashboard). It runs in its own process, is shared
// by every conversation, and stops when nobody looks at it any more.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PKG_DIR, VERSION, configDir, dataDir, pageFile, privateState, stateDir } from "./paths.mjs";
import { effective } from "./config.mjs";
import { depth, resolveLaunch, which } from "./proc.mjs";

const openedFile = () => join(stateDir(), "dashboard-opened");

export function openBrowser(url) {
  // BRIGHELLA_BROWSER: another program to open the page with.
  const own = process.env.BRIGHELLA_BROWSER;
  const [cmd, args] = own ? [own, [url]] : process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const l = resolveLaunch(cmd, args);
    const c = spawn(l.cmd, l.args, { stdio: "ignore", detached: true, windowsHide: true, shell: l.shell });
    c.on("error", () => {}); // no browser: the address is printed
    c.unref();
  } catch { /* the address is printed */ }
}

// Why a page must not open here, or null. An agent called by Brighella never opens one.
export function whyNot({ env = process.env, platform = process.platform, nested = depth(), opener = env.BRIGHELLA_BROWSER || which("xdg-open") } = {}) {
  if (nested > 0) return "this is an agent called by Brighella";
  if (env.CI && env.CI !== "false") return "this is a CI machine";
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return "this is a remote session: the browser would open on the other machine";
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return "there is no display here";
  if (platform === "linux" && !opener) return "xdg-open, which opens the browser, is not installed";
  return null;
}

// True for one caller only, ever, whatever the number of conversations.
export function firstTime() {
  try { privateState(); writeFileSync(openedFile(), `${new Date().toISOString()}\n`, { flag: "wx", mode: 0o600 }); return true; } catch { return false; }
}

function startPage(...more) {
  privateState();
  // From a folder of ours, since a process keeps the folder it runs in busy on Windows: a relative
  // folder in the environment would then mean another one. Not from bin/, which the plugin lacks.
  const env = { ...process.env, BRIGHELLA_STATE_DIR: resolve(stateDir()), BRIGHELLA_CONFIG_DIR: resolve(configDir()), BRIGHELLA_DATA_DIR: resolve(dataDir()) };
  const c = spawn(process.execPath, [join(PKG_DIR, "src", "main.mjs"), "watch", "--auto", ...more], { cwd: stateDir(), env, stdio: "ignore", detached: true, windowsHide: true });
  c.on("error", () => {});
  c.unref();
}

// After a call that started an agent. Never breaks or delays that call.
let opened = false;
export function openByItself() {
  try {
    if (opened) return;
    const when = effective(null).values.open_dashboard;
    if (when === "never" || (when === "once" && existsSync(openedFile())) || whyNot()) return;
    if (!firstTime() && when === "once") return;
    opened = true;
    startPage();
  } catch { /* a page is never worth a failed call */ }
}

// Scheduled tasks need the page: a session of a CLI starts it, without a window.
export async function pageForTasks() {
  try {
    const { tasksOn } = await import("./tasks.mjs");
    if (!tasksOn() || depth() > 0 || (process.env.CI && process.env.CI !== "false") || await runningPage()) return;
    startPage("--no-open");
  } catch { /* the page starts them when it is opened */ }
}
// Whether the page that is registered is this one: only that one stays for the tasks.
export const isThePage = () => { try { return JSON.parse(readFileSync(pageFile(), "utf8")).pid === process.pid; } catch { return false; } };

// The user asked for it (list_jobs open_page=true).
export function openOnRequest() {
  const why = whyNot();
  if (why) return `The page was not opened: ${why}. The user can run \`brighella watch\` in a terminal.`;
  firstTime();
  opened = true;
  startPage("--asked");
  return "Opening the page in the user's browser. If nothing shows up, they can run `brighella watch` in a terminal.";
}

// ---------- the page that is running ----------

export function savePage({ token, port }) {
  const t = `${pageFile()}.${process.pid}.tmp`;
  try {
    privateState();
    writeFileSync(t, JSON.stringify({ token, port, pid: process.pid, version: VERSION }), { mode: 0o600 });
    chmodSync(t, 0o600);
    renameSync(t, pageFile());
  } catch { rmSync(t, { force: true }); /* the next one starts its own */ }
}
export function forgetPage() {
  try { if (JSON.parse(readFileSync(pageFile(), "utf8")).pid === process.pid) rmSync(pageFile(), { force: true }); } catch { /* none, or another one's */ }
}

// Two sessions that begin together start one page: the second waits for the first.
// f starts the page and registers it. Returns what f returned, or null when a page is running.
export async function onePage(f) {
  const lock = join(stateDir(), "watch.starting");
  privateState();
  for (const t0 = Date.now(); ;) {
    if (await runningPage()) return null;
    try { writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 }); } catch (e) {
      if (Date.now() - t0 > 30_000 || !["EEXIST", "EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; // Windows: EPERM while it is being removed
      try { if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { force: true }); } catch { /* just released */ }
      await new Promise((r) => setTimeout(r, 100));
      continue;
    }
    try { return (await runningPage()) ? null : await f(); } finally { rmSync(lock, { force: true }); }
  }
}

// { url, link } of a page of this version that answers, or null.
// link(): an address for the browser, which works once. link(true): null when a tab shows the page.
export async function runningPage() {
  try {
    const p = JSON.parse(readFileSync(pageFile(), "utf8"));
    if (p.version !== VERSION || !Number.isInteger(p.port)) return null;
    const api = async (path) => { const r = await fetch(`http://127.0.0.1:${p.port}/api/${path}`, { headers: { "x-brighella-token": p.token }, signal: AbortSignal.timeout(2000) }); return r.ok ? r.json() : null; };
    const b = await api("alive");
    if (b?.brighella !== VERSION) return null;
    return { url: `http://127.0.0.1:${p.port}/?t=${p.token}`, link: async (unlessViewed) => (await api(`link${unlessViewed ? "?unless=viewed" : ""}`))?.url };
  } catch { return null; }
}
