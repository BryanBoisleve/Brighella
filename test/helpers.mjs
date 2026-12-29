// Test helpers: an isolated environment and an MCP client for a Brighella server process.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, mkdirSync, realpathSync, existsSync, writeFileSync, chmodSync } from "node:fs";
import { delimiter } from "node:path";
import { tmpdir } from "node:os";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const BIN = join(HERE, "..", "bin", "brighella.mjs");
export const FAKES = join(HERE, "fakes");
// On Windows the fakes are started through npm-style .cmd shims, like the real CLIs.
export const fake = (name) => join(FAKES, process.platform === "win32" ? `${name}.cmd` : name);

// Fresh config/state/home folders and a work folder.
export function sandbox() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "brighella-test-")));
  const dirs = { root, config: join(root, "config"), state: join(root, "state"), home: join(root, "home"), work: join(root, "work") };
  for (const d of [dirs.home, dirs.work]) mkdirSync(d, { recursive: true });
  dirs.env = {
    ...process.env,
    BRIGHELLA_CONFIG_DIR: dirs.config, BRIGHELLA_STATE_DIR: dirs.state,
    BRIGHELLA_CODEX_BIN: fake("codex"), BRIGHELLA_CLAUDE_BIN: fake("claude"), BRIGHELLA_GEMINI_BIN: fake("agy"),
    BRIGHELLA_OPEN_DASHBOARD: "never", // no test opens a browser
    BRIGHELLA_LOCK_POLL_MS: "50", BRIGHELLA_DEPTH: "", CODEX_HOME: join(root, "codex-home"),
  };
  delete dirs.env.BRIGHELLA_DEPTH;
  // A real Vibe CLI on this machine must not leak into the tests: Mistral is opt-in per test.
  const vibeNames = process.platform === "win32" ? ["vibe.exe", "vibe.cmd"] : ["vibe"];
  dirs.env.PATH = (process.env.PATH || "").split(delimiter).filter((d) => !vibeNames.some((n) => existsSync(join(d, n)))).join(delimiter);
  delete dirs.env.MISTRAL_API_KEY; delete dirs.env.CLAUDE_CONFIG_DIR;
  // Same for Grok and Copilot: a path that does not exist means "not installed".
  dirs.env.BRIGHELLA_GROK_BIN = dirs.env.BRIGHELLA_COPILOT_BIN = join(root, "not-installed");
  return dirs;
}

export function cli(env, ...args) {
  return spawnSync(process.execPath, [BIN, ...args], { env, encoding: "utf8" });
}

export function server(expose, env, extra = {}) {
  const p = spawn(process.execPath, [BIN, "serve", "--expose", expose], { stdio: ["pipe", "pipe", "inherit"], env: { ...env, ...extra } });
  const pending = new Map();
  const progress = [];
  let buf = "", next = 1;
  p.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) > -1) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m.method === "notifications/progress") { progress.push(m.params); continue; }
      pending.get(m.id)?.(m); pending.delete(m.id);
    }
  });
  const write = (m) => p.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const request = (method, params) => {
    const id = next++;
    const t0 = Date.now();
    const promise = new Promise((resolve) => pending.set(id, (m) => resolve({ ...m, ms: Date.now() - t0 })));
    write({ id, method, params });
    return { id, promise };
  };
  // Tool call: resolves to { text, isError, ms }.
  const call = (name, args, meta) => {
    const { id, promise } = request("tools/call", { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
    const done = promise.then((m) => ({ text: m.result?.content?.[0]?.text ?? m.error?.message, isError: !!m.result?.isError || !!m.error, ms: m.ms, raw: m }));
    done.id = id;
    return done;
  };
  return { call, request, notify: (method, params) => write({ method, params }), progress, proc: p, kill: () => p.kill() };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sid = (t) => (t.match(/\[session_id: ([^\]]+)\]/) || [])[1];
export const jobId = (t) => (t.match(/job_id: ([0-9a-f]{8})/) || t.match(/job ([0-9a-f]{8})/) || [])[1];
export function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

// A CLI made for one test, in place of a fake. `body` is the script, `a` its arguments.
export function special(s, name, body) {
  const js = join(s.root, `${name}-special.mjs`);
  writeFileSync(js, `import { spawnSync } from "node:child_process"; import * as fs from "node:fs"; const a = process.argv.slice(2);
const real = () => { const r = spawnSync(process.execPath, [${JSON.stringify(join(FAKES, name))}, ...a], { stdio: "inherit" }); process.exit(r.status ?? 1); };
${body}`);
  if (process.platform === "win32") { const p = join(s.root, `${name}-special.cmd`); writeFileSync(p, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`); return p; }
  const p = join(s.root, `${name}-special`);
  writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`); chmodSync(p, 0o755);
  return p;
}
