// `brighella open <job>`: go on by hand with the session of a call, in the agent's own CLI.
// Codex needs help here: it saves the name of the permission profile of a call, not its content,
// and refuses to open the session without it. The profile cannot live in config.toml: Codex then
// asks for a default profile and stops starting (checked with 0.180).
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jobsDir, lookDir, pageFile } from "./paths.mjs";
import { effective, ConfigError } from "./config.mjs";
import { BY_ID } from "./agents/index.mjs";
import { agentBin } from "./run.mjs";
import { resolveLaunch } from "./proc.mjs";

export function openPlan(ref, { write = false } = {}) {
  let agent = "codex", sessionId = ref, cwd = null;
  if (/^[0-9a-f]{8}$/.test(ref || "")) {
    let m;
    try { m = JSON.parse(readFileSync(join(jobsDir(), `${ref}.json`), "utf8")); } catch { throw new ConfigError(`unknown job ${ref} (see \`brighella watch\`)`); }
    if (m.children) throw new ConfigError(`job ${ref} is a group: open one of its jobs (${m.children.join(", ")})`);
    if (!m.sessionId) throw new ConfigError(`job ${ref} has no session to open`);
    ({ agent, sessionId, cwd } = m);
  } else if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(ref || "")) throw new ConfigError("use: brighella open <job_id>, or a Codex session id");
  const adapter = BY_ID[agent];
  if (!adapter?.openArgs) throw new ConfigError(`${adapter?.label || agent} sessions started by Brighella are kept apart from yours: continue them with session_id="${sessionId}" in ask_${agent}`);
  const { values: cfg } = effective(agent);
  if (write && !cfg.allow_write) throw new ConfigError("--write is disabled by your settings (allow_write=false)");
  const bin = agentBin(adapter, cfg);
  if (!bin) throw new ConfigError(`${adapter.binName} not found`);
  return { adapter, bin, sessionId, cwd: cwd && existsSync(cwd) ? cwd : process.cwd(), args: adapter.openArgs({ sessionId, write, denyPaths: [...cfg.deny_paths, pageFile(), lookDir()], strictRead: cfg.strict_read }, adapter.capabilities(bin)) };
}

export function open(ref, opts) {
  const p = openPlan(ref, opts);
  p.adapter.beforeResume?.(p.bin, p.sessionId, p.adapter.capabilities(p.bin));
  const l = resolveLaunch(p.bin, p.args);
  return new Promise((resolve, reject) => {
    const c = spawn(l.cmd, l.args, { cwd: p.cwd, stdio: "inherit", shell: l.shell });
    c.on("error", reject);
    c.on("exit", (code) => resolve(code ?? 1));
  });
}
