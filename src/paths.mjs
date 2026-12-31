// Where brighella keeps its files. Never inside the package: the npx cache is ephemeral.
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, mkdirSync, chmodSync, statSync, writeFileSync } from "node:fs";

export const NAME = "brighella";
export const PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")).version;

// Defaults: XDG on macOS and Linux; %APPDATA% (settings) and %LOCALAPPDATA% (state, copy) on
// Windows. BRIGHELLA_*_DIR and XDG_* always win. `env`/`platform` let tests simulate Windows.
export function defaultDirs({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === "win32") {
    const roaming = env.APPDATA || join(home, "AppData", "Roaming");
    const local = env.LOCALAPPDATA || join(home, "AppData", "Local");
    return {
      config: join(env.XDG_CONFIG_HOME || roaming, NAME),
      state: join(env.XDG_STATE_HOME || local, NAME, "state"),
      data: join(env.XDG_DATA_HOME || local, NAME, "versions"),
    };
  }
  return {
    config: join(env.XDG_CONFIG_HOME || join(home, ".config"), NAME),
    state: join(env.XDG_STATE_HOME || join(home, ".local", "state"), NAME),
    data: join(env.XDG_DATA_HOME || join(home, ".local", "share"), NAME),
  };
}
export function configDir() {
  return process.env.BRIGHELLA_CONFIG_DIR || defaultDirs().config;
}
export function stateDir() {
  return process.env.BRIGHELLA_STATE_DIR || defaultDirs().state;
}
export function dataDir() {
  return process.env.BRIGHELLA_DATA_DIR || defaultDirs().data;
}
// The state folder holds answers, diffs and copies of source code: for this user only.
export function privateState() {
  privateFolder();
  // Moved into a repository: git, and so the copies and diffs given to agents, leaves it out.
  try { writeFileSync(join(stateDir(), ".gitignore"), "*\n", { flag: "wx" }); } catch { /* already there */ }
}
function privateFolder() {
  try { mkdirSync(stateDir(), { recursive: true, mode: 0o700 }); chmodSync(stateDir(), 0o700); } catch { /* best effort */ }
}
export const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
// Printed commands are meant to be pasted: single quotes, so that nothing in a folder name runs.
// Windows: double quotes, which cmd, PowerShell and Git Bash all take, except around a $ or a `,
// that the last two would replace ("$id.tsx").
export const shellQuote = (s, platform = process.platform) => (platform === "win32" && !/[$`]/.test(s) ? `"${s}"` : platform === "win32" ? `'${String(s).replace(/'/g, "''")}'` : `'${String(s).replace(/'/g, `'\\''`)}'`);
export const callsDir = () => join(stateDir(), "calls");
export const configFile = () => join(configDir(), "config.json");
export const lockDir = () => join(stateDir(), "locks");
export const jobsDir = () => join(stateDir(), "jobs");
export const logFile = () => join(stateDir(), "brighella.log");
export const spawnedDir = () => join(stateDir(), "spawned");
// The address of the watch page that is running, token included: refused to every agent.
export const lookDir = () => resolve(stateDir(), "looking"); // archives being checked: no agent may read there
export const pageFile = () => resolve(stateDir(), "watch.json");
export const callsFile = () => join(stateDir(), "calls.log");

// A folder replaced by another one, or by a link, is not the same folder any more.
export const folderId = (p) => { try { const s = statSync(p, { bigint: true }); return `${s.dev}:${s.ino}`; } catch { return null; } };
