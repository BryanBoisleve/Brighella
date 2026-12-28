// PreToolUse hook (optional, installed by `brighella setup --hook`) for the three master CLIs:
// blocks an edit by the master in a folder that an agent is currently writing in, for any
// conversation. Each CLI sends a different payload and expects a different answer:
//   Claude Code : tool_input.file_path            -> exit 2, reason on stderr
//   Codex       : tool_input.command (a patch)    -> exit 2, reason on stderr
//   Antigravity : toolCall.args.Path              -> exit 0, {"decision":"deny","reason":...}
// Any internal error lets the edit through (a lock hook must never break the master).
import { existsSync, realpathSync } from "node:fs";
import { dirname, basename, isAbsolute, resolve } from "node:path";
import { activeLocks, inside } from "./lock.mjs";

export function readStdin() {
  return new Promise((res) => {
    let s = "";
    process.stdin.on("data", (d) => { s += d; });
    process.stdin.on("end", () => res(s));
    process.stdin.on("error", () => res(s));
  });
}

// realpath of the nearest existing ancestor, so a new file is resolved like its folder.
function real(p) {
  let cur = p;
  const rest = [];
  while (!existsSync(cur) && dirname(cur) !== cur) { rest.unshift(basename(cur)); cur = dirname(cur); }
  try { return resolve(realpathSync.native(cur), ...rest); } catch { return p; }
}

// Paths touched by a Codex apply_patch payload.
export function patchPaths(patch) {
  const out = [];
  for (const m of String(patch || "").matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) out.push(m[1].trim());
  return out;
}

// Which client sent this payload, and which files it is about to change.
export function targets(input) {
  if (input.toolCall) return { client: "agy", files: [input.toolCall.args?.Path || input.toolCall.args?.path].filter(Boolean) };
  const ti = input.tool_input || {};
  if (input.tool_name === "apply_patch" || (typeof ti.command === "string" && ti.command.includes("*** Begin Patch"))) {
    return { client: "codex", files: patchPaths(ti.command || ti.patch || ti.input) };
  }
  return { client: "claude", files: [ti.file_path || ti.notebook_path || ti.path].filter(Boolean) };
}

export async function hook() {
  let input = {};
  try { input = JSON.parse(await readStdin()); } catch { process.exit(0); }
  let t;
  try { t = targets(input); } catch { process.exit(0); }
  const ownJob = process.env.BRIGHELLA_JOB; // an agent run by Brighella may edit its own folder
  let lock = null, file = null;
  try {
    const locks = activeLocks();
    for (const f of t.files) {
      const abs = real(isAbsolute(f) ? f : resolve(input.cwd || process.cwd(), f));
      lock = locks.find((l) => inside(abs, l.cwd) && l.job !== ownJob);
      if (lock) { file = abs; break; }
    }
  } catch { process.exit(0); }
  if (!lock) process.exit(0);
  const reason = `Brighella: ${lock.agent || "an agent"} is writing in ${lock.cwd} for another conversation ` +
    `(job ${lock.job}, ${Math.round((Date.now() - lock.ts) / 1000)} s), so ${file} cannot be edited now. Wait for it to finish or edit another folder.`;
  if (t.client === "agy") {
    process.stdout.write(JSON.stringify({ decision: "deny", reason }) + "\n");
    process.exit(0);
  }
  process.stderr.write(reason + "\n");
  process.exit(2);
}
