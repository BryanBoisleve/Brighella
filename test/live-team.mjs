// Live checks of ask_team with the real CLIs. Run alone with `node test/live-team.mjs`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { server } from "./helpers.mjs";
import { findBin } from "../src/setup.mjs";
import { BY_ID } from "../src/agents/index.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "brighella-team-")));
const env = { ...process.env, BRIGHELLA_OPEN_DASHBOARD: "never", BRIGHELLA_CONFIG_DIR: join(root, "config"), BRIGHELLA_STATE_DIR: join(root, "state") };
for (const k of ["CLAUDECODE", "BRIGHELLA_DEPTH", "BRIGHELLA_JOB"]) delete env[k];
const cwd = join(root, "repo");
spawnSync("git", ["init", "-q", cwd]);
const code = "// Average of a list of numbers.\nexport function mean(xs) {\n  let sum = 0;\n  for (let i = 0; i <= xs.length; i++) sum += xs[i];\n  return sum / xs.length;\n}\n";
writeFileSync(join(cwd, "mean.mjs"), code);

const ids = ["codex", "claude", "gemini"].filter((id) => findBin(BY_ID[id]));
if (ids.length < 2) { console.log("skip  ask_team: needs two of Codex, Claude, Gemini"); process.exit(0); }
const srv = server(ids.map((id) => BY_ID[id].tool).join(","), env);
const step = async (name, f) => {
  const t0 = Date.now();
  try { await f(); console.log(`ok    ${name} (${Math.round((Date.now() - t0) / 1000)} s)`); }
  catch (e) { console.log(`FAIL  ${name}: ${e.message}`); process.exitCode = 1; }
};
const show = (t) => { if (process.env.SHOW) console.log(t); };

await step("race: one winner, the others stopped", async () => {
  const r = await srv.call("ask_team", { mode: "race", prompt: "What is the bug in mean.mjs? One sentence.", cwd, role: "debugger" });
  show(r.text);
  assert.ok(!r.isError && /won the race/.test(r.text), r.text);
});
await step("race with patch: a diff, the folder untouched", async () => {
  const r = await srv.call("ask_team", { mode: "race", prompt: "Fix the loop bound bug in mean.mjs. Change nothing else.", cwd, patch: true });
  show(r.text);
  assert.ok(!r.isError && /won the race/.test(r.text) && /mean\.mjs/.test(r.text), r.text);
  assert.equal(readFileSync(join(cwd, "mean.mjs"), "utf8"), code);
});
await step("debate: two rounds, every agent answers twice", async () => {
  const r = await srv.call("ask_team", { mode: "debate", prompt: "Should mean([]) return 0, NaN, or throw? Pick one for a small library, in at most 80 words.", cwd });
  show(r.text);
  assert.ok(!r.isError && /^Debate between/.test(r.text), r.text);
  assert.equal((r.text.match(/round 2: job/g) || []).length, ids.length, r.text);
});
srv.kill();
if (existsSync(root)) rmSync(root, { recursive: true, force: true });
process.exit(process.exitCode || 0);
