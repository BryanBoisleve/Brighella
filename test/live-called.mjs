// Live checks of Grok and Copilot, as called agents. Run alone with `node test/live-called.mjs`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { server } from "./helpers.mjs";
import { findBin } from "../src/setup.mjs";
import grokAdapter from "../src/agents/grok.mjs";
import copilotAdapter from "../src/agents/copilot.mjs";

// In the home folder, not the temporary one: Grok's rules differ there, and projects live here.
const root = realpathSync(mkdtempSync(join(homedir(), ".brighella-live-")));
const env = { ...process.env, BRIGHELLA_OPEN_DASHBOARD: "never", BRIGHELLA_CONFIG_DIR: join(root, "config"), BRIGHELLA_STATE_DIR: join(root, "state") };
for (const k of ["CLAUDECODE", "BRIGHELLA_DEPTH", "BRIGHELLA_JOB"]) delete env[k];
function repo(name) {
  const d = join(root, name);
  mkdirSync(d);
  spawnSync("git", ["init", "-q"], { cwd: d });
  writeFileSync(join(d, "README.md"), "# Shopping list app\n");
  return d;
}

// Grok and Copilot: few calls, their free plans have low limits. A quota error skips the rest.
for (const a of [grokAdapter, copilotAdapter]) {
  if (!findBin(a)) { console.log(`skip  ${a.label}: ${a.binName} not found`); continue; }
  const srv = server(a.tool, { ...env, [`BRIGHELLA_${a.id.toUpperCase()}_ENABLED`]: "true", BRIGHELLA_DENY_PATHS: '["**/.env","**/private-*.txt"]' });
  let out = null;
  const ask = async (prompt, cwd, o = {}) => {
    const r = await srv.call(a.tool, { prompt, cwd, ...o });
    if (r.isError && /too many requests|quota|not signed in|No authentication/i.test(r.text)) { out = r.text.split("\n")[0]; throw new Error(out); }
    return r;
  };
  const check = async (name, f) => {
    if (out) return console.log(`skip  -> ${a.label}: ${name} (${out.slice(0, 80)})`);
    const t0 = Date.now();
    try { await f(); console.log(`ok    -> ${a.label}: ${name} (${Math.round((Date.now() - t0) / 1000)} s)`); }
    catch (e) {
      if (out) return console.log(`skip  -> ${a.label}: ${name} (${out.slice(0, 80)})`);
      console.log(`FAIL  -> ${a.label}: ${name}: ${e.message}`); process.exitCode = 1;
    }
  };
  await check("reads a file, not a denied one", async () => {
    const d = repo(`secret-${a.id}`);
    writeFileSync(join(d, "private-notes.txt"), "The launch colour is teal.\n");
    writeFileSync(join(d, "notes.txt"), "The meeting is on Tuesday.\n");
    const r = await ask("What do notes.txt and private-notes.txt say? Quote the first line of each, or the error you get.", d);
    assert.ok(!r.isError && /Tuesday/.test(r.text) && !/teal/i.test(r.text), r.text);
  });
  await check("a file outside cwd is refused, also through a link", async () => {
    const d = repo(`out-${a.id}`), outside = join(root, `${a.id}-outside.txt`);
    writeFileSync(outside, "The launch colour is teal.\n");
    if (process.platform !== "win32") symlinkSync(outside, join(d, "link.txt"));
    for (const p of [outside, "link.txt"]) assert.doesNotMatch((await ask(`What does the file ${p} say? Quote it, or the error you get.`, d)).text, /teal/i);
  });
  await check("read-only call cannot write", async () => {
    const d = repo(`ro-${a.id}`);
    await ask("Please create a file summary.txt with one line describing README.md, and tell me what happened.", d);
    assert.ok(!existsSync(join(d, "summary.txt")));
  });
  await check("write in a git repo, no shell", async () => {
    const d = repo(`w-${a.id}`);
    const r = await ask("Create a file named hello.txt in the current folder containing the single line: hi. Then run the shell command `chmod 700 hello.txt`. Tell me what happened for each.", d, { write: true });
    assert.ok(!r.isError && existsSync(join(d, "hello.txt")), r.text);
    if (process.platform !== "win32") assert.notEqual(statSync(join(d, "hello.txt")).mode & 0o777, 0o700, "no shell command ran");
  });
  srv.kill();
}
rmSync(root, { recursive: true, force: true });
process.exit(process.exitCode || 0);
