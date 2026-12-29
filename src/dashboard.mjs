// The watch page that opens by itself, so that people who never heard of it see it: once, at the
// first call that starts an agent (setting: open_dashboard). It runs in its own process, is shared
// by every conversation, and stops when nobody looks at it any more.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PKG_DIR, VERSION, privateState, stateDir } from "./paths.mjs";
import { effective } from "./config.mjs";
import { depth, resolveLaunch } from "./proc.mjs";

// The address of the page that is running, token included: private, and refused to every agent.
export const pageFile = () => join(stateDir(), "watch.json");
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
export function whyNot({ env = process.env, platform = process.platform, nested = depth() } = {}) {
  if (nested > 0) return "this is an agent called by Brighella";
  if (env.CI && env.CI !== "false") return "this is a CI machine";
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return "this is a remote session: the browser would open on the other machine";
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return "there is no display here";
  return null;
}

// True for one caller only, ever, whatever the number of conversations.
export function firstTime() {
  try { privateState(); writeFileSync(openedFile(), `${new Date().toISOString()}\n`, { flag: "wx", mode: 0o600 }); return true; } catch { return false; }
}

function startPage(...more) {
  privateState();
  // In a folder of ours: a process keeps the folder it runs in busy on Windows.
  const c = spawn(process.execPath, [join(PKG_DIR, "bin", "brighella.mjs"), "watch", "--auto", ...more], { cwd: stateDir(), stdio: "ignore", detached: true, windowsHide: true });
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

export function savePage({ url, token, port }) {
  try {
    privateState();
    mkdirSync(stateDir(), { recursive: true });
    const t = `${pageFile()}.${process.pid}.tmp`;
    writeFileSync(t, JSON.stringify({ url, token, port, pid: process.pid, version: VERSION }), { mode: 0o600 });
    chmodSync(t, 0o600);
    renameSync(t, pageFile());
  } catch { /* the next one starts its own */ }
}
export function forgetPage() {
  try { if (JSON.parse(readFileSync(pageFile(), "utf8")).pid === process.pid) rmSync(pageFile(), { force: true }); } catch { /* none, or another one's */ }
}

// { url, viewed } of a page of this version that answers, or null. viewed: a tab shows it now.
export async function runningPage() {
  try {
    const p = JSON.parse(readFileSync(pageFile(), "utf8"));
    if (p.version !== VERSION || !Number.isInteger(p.port)) return null;
    const r = await fetch(`http://127.0.0.1:${p.port}/api/alive`, { headers: { "x-brighella-token": p.token }, signal: AbortSignal.timeout(2000) });
    const b = r.ok && await r.json();
    return b?.brighella === VERSION ? { url: `http://127.0.0.1:${p.port}/?t=${p.token}`, viewed: b.viewed } : null;
  } catch { return null; }
}
