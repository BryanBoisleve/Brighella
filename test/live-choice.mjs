// Live checks of the bench, ask_auto, a relay that waits or is cut, and the project memory, with two
// real agents (LIVE_AGENTS=codex,gemini). About 20 calls. `node test/live-choice.mjs [name]` runs one
// check; ask_auto on results needs the bench before it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { server, BIN, jobId, sleep } from "./helpers.mjs";

const [A, B] = (process.env.LIVE_AGENTS || "codex,gemini").split(",");
const root = realpathSync(mkdtempSync(join(tmpdir(), "brighella-choice-")));
const env = { ...process.env, BRIGHELLA_OPEN_DASHBOARD: "never", BRIGHELLA_CONFIG_DIR: join(root, "config"), BRIGHELLA_STATE_DIR: join(root, "state"), BRIGHELLA_BENCH_COMMANDS: "true", BRIGHELLA_MAX_PARALLEL: "2" };
for (const k of ["CLAUDECODE", "BRIGHELLA_DEPTH", "BRIGHELLA_JOB"]) delete env[k];
const cwd = join(root, "repo"), file = join(cwd, "mean.mjs");
mkdirSync(cwd);
const code = "// Average of a list of numbers.\nexport function mean(xs) {\n  let sum = 0;\n  for (let i = 0; i <= xs.length; i++) sum += xs[i];\n  return sum / xs.length;\n}\n";
writeFileSync(file, code);
writeFileSync(join(cwd, "check.mjs"), 'import { mean } from "./mean.mjs";\nif (mean([1, 2, 3]) !== 2) { console.error("mean([1,2,3]) is", mean([1, 2, 3])); process.exit(1); }\n');
for (const c of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]]) assert.equal(spawnSync("git", c, { cwd }).status, 0);

const only = process.argv[2];
const show = (t) => { if (process.env.SHOW) console.log(t, "\n========"); return t; };
const step = async (name, f) => {
  if (only && !name.startsWith(only)) return;
  const t0 = Date.now();
  try { await f(); console.log(`ok    ${name} (${Math.round((Date.now() - t0) / 1000)} s)`); }
  catch (e) { console.log(`FAIL  ${name}: ${e.message}`); process.exitCode = 1; }
};
const run = (args, input = "") => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, env, encoding: "utf8", input, timeout: 1_800_000 }); assert.equal(r.status, 0, r.stdout + r.stderr); return show(r.stdout); };
// In real use this yes is given in a terminal.
const approve = () => assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", `const b = await import(${JSON.stringify(new URL("../src/bench.mjs", import.meta.url).href)}); for (const t of b.listTasks().tasks) if (t.test) b.approve(t);`], { env }).status, 0);
let srv = server(`ask_${A},ask_${B}`, env);
const ask = async (tool, args) => { const r = await srv.call(tool, { cwd, ...args }); show(r.text); assert.ok(!r.isError, r.text); return r.text; };

await step("auto: without results, it says so", async () => assert.match(await ask("ask_auto", { prompt: "Which file holds the mean function? One line.", kind: "question", level: "quick" }), /not enough|fewer than/i));
await step("bench: three tasks on two agents", async () => {
  run(["bench", "add", "--name", "fix-mean", "--kind", "fix", "--patch", "--prompt", "Fix the loop bound bug in mean.mjs.", "--test", "node check.mjs", "--protect", "check.mjs"]);
  run(["bench", "add", "--name", "find-bug", "--kind", "question", "--prompt", "Why does mean([1, 2, 3]) return NaN? At most 40 words.", "--expect", "says that the loop goes one step past the end of the list"]);
  run(["bench", "add", "--name", "empty-list", "--kind", "question", "--prompt", "With the loop bound fixed, what would mean([]) return in mean.mjs, and why? At most 40 words.", "--expect", "says NaN", "--expect", "says it is 0 divided by 0"]);
  approve();
  run(["bench", "run", "--agents", `${A},${B}`, "--level", "quick"], "y\n");
  const { results } = JSON.parse(run(["bench", "results", "--json"]));
  assert.equal(results.length, 6);
  assert.ok(results.filter((r) => r.task === "fix-mean").every((r) => r.pass), "the simple fix passes the test command");
  assert.equal(readFileSync(file, "utf8"), code, "the folder was not touched");
});
await step("auto: chosen from the bench", async () => assert.match(await ask("ask_auto", { prompt: "Which file holds the mean function? One line.", kind: "question", level: "quick" }), /\d\/\d/));
await step("memory: followed by both agents", async () => {
  run(["memory", "add", "End every answer with the word PINEAPPLE on its own line."]);
  for (const a of [A, B]) assert.match(await ask(`ask_${a}`, { prompt: "What does mean.mjs do? One sentence.", level: "quick" }), /PINEAPPLE/, a);
  run(["memory", "forget", "--all"]);
});
await step("relay: waits for the plan, then follows what the user said", async () => {
  const t = await ask("ask_team", { mode: "relay", prompt: "Fix the loop bound bug in mean.mjs.", level: "quick", approve_plan: true });
  assert.match(t, /waiting for the user/);
  const end = await ask("ask_team", { mode: "relay", prompt: "", level: "quick", resume: jobId(t), note: "Also add the comment // fixed at the end of mean.mjs." });
  assert.match(end, /relay: 3\/3 steps/);
  assert.match(end, /\/\/ fixed|fixed/);
  assert.equal(readFileSync(file, "utf8"), code);
});
await step("relay: cut in its second step, then resumed", async () => {
  const id = jobId(await ask("ask_team", { mode: "relay", prompt: "Fix the loop bound bug in mean.mjs, and handle the empty list by throwing a RangeError.", level: "quick", background: true }));
  const state = () => { try { return JSON.parse(readFileSync(join(root, "state", "jobs", `${id}.relay.json`), "utf8")); } catch { return { done: [] }; } };
  for (let i = 0; i < 600 && !state().done.length; i++) await sleep(500);
  assert.equal(state().done.length, 1);
  await sleep(4000);
  srv.kill("SIGKILL");
  await sleep(1000);
  srv = server(`ask_${A},ask_${B}`, env);
  let t;
  for (let i = 0; i < 40; i++) { // an agent that outlived its server is waited for
    const r = await srv.call("ask_team", { cwd, mode: "relay", prompt: "", level: "quick", resume: id });
    t = show(r.text);
    if (!r.isError) break;
    await sleep(5000);
  }
  assert.match(t, /relay: 3\/3 steps/);
  assert.equal(readFileSync(file, "utf8"), code);
});
srv.kill();
rmSync(root, { recursive: true, force: true });
process.exit(process.exitCode || 0);
