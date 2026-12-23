// Claude Code PreToolUse hook (optional, installed by `brighella setup --hook`):
// blocks an edit by the master Claude in a folder that an agent is currently writing in.
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { activeLocks, inside } from "./lock.mjs";

function readStdin() {
  return new Promise((res) => {
    let s = "";
    process.stdin.on("data", (d) => { s += d; });
    process.stdin.on("end", () => res(s));
    process.stdin.on("error", () => res(s));
  });
}

// realpath of the nearest existing ancestor, so a new file is resolved like its folder.
function real(p) {
  let cur = p, rest = "";
  while (!existsSync(cur) && dirname(cur) !== cur) { rest = rest ? `${cur.slice(dirname(cur).length + 1)}/${rest}` : cur.slice(dirname(cur).length + 1); cur = dirname(cur); }
  try { const r = realpathSync(cur); return rest ? resolve(r, rest) : r; } catch { return p; }
}

export async function hook() {
  let input = {};
  try { input = JSON.parse(await readStdin()); } catch { process.exit(0); }
  const ti = input.tool_input || {};
  const target = ti.file_path || ti.notebook_path || ti.path;
  if (!target) process.exit(0);
  const abs = real(isAbsolute(target) ? target : resolve(input.cwd || process.cwd(), target));
  const ownJob = process.env.BRIGHELLA_JOB; // an agent run by Brighella may edit its own folder
  const lock = activeLocks().find((l) => inside(abs, l.cwd) && l.job !== ownJob);
  if (!lock) process.exit(0);
  process.stderr.write(`Brighella: ${lock.agent || "an agent"} is writing in ${lock.cwd} for another conversation ` +
    `(job ${lock.job}, ${Math.round((Date.now() - lock.ts) / 1000)} s). Wait for it to finish or edit another folder.\n`);
  process.exit(2);
}
