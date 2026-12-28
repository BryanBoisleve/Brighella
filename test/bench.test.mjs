// brighella bench, and the automatic choice of an agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { BIN, cli, jobId, sandbox, server, sleep, special } from "./helpers.mjs";
import { onCommonTasks } from "../src/pick.mjs";
import { pageDays } from "../src/watch.mjs";
import { testEnv, unknownOnWindows } from "../src/bench.mjs";

// Codex and Claude that write what FILES_<AGENT> says ({ path: text }), and answer PASS to a check.
const body = (name) => `
const prompt = a.at(-1);
if (${name === "codex" ? `a[0] !== "exec" || a.includes("--help")` : `a[0] !== "-p"`}) real();
else {
  fs.appendFileSync(process.env.CALLS, "${name} " + (prompt.includes("You check the work") ? "check" : "work") + "\\n");
  if (process.env.FAIL_${name.toUpperCase()}) { console.error(process.env.FAIL_${name.toUpperCase()}); process.exit(1); }
  const check = prompt.includes("You check the work");
  if (!check) for (const [f, t] of Object.entries(JSON.parse(process.env.FILES_${name.toUpperCase()} || "{}"))) t === null ? fs.rmSync(f) : fs.writeFileSync(f, t);
  if (check && process.env.CHECK_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.CHECK_MS));
  const text = check ? (process.env.VERDICT || "C1: PASS - fine") : "done";
  ${name === "codex"
    ? `fs.writeFileSync(a[a.indexOf("-o") + 1], text); console.log(JSON.stringify({ type: "thread.started", thread_id: "00000000-0000-4000-8000-000000000001" })); console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } }));`
    : `console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "c1", model: "claude-x" })); console.log(JSON.stringify({ type: "result", is_error: false, result: text, session_id: "c1", usage: {} }));`}
}`;
const git = (cwd, ...a) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
const GOOD = JSON.stringify({ "add.mjs": "export const add = (a, b) => a + b;\n" }), BAD = JSON.stringify({ "add.mjs": "export const add = () => 0;\n" });
const TEST = "node test/add.mjs";

function lab() {
  const s = sandbox();
  s.calls = join(s.root, "calls.txt");
  writeFileSync(s.calls, "");
  Object.assign(s.env, { CALLS: s.calls, BRIGHELLA_CODEX_BIN: special(s, "codex", body("codex")), BRIGHELLA_CLAUDE_BIN: special(s, "claude", body("claude")), BRIGHELLA_GEMINI_BIN: join(s.root, "none"),
    BRIGHELLA_BENCH_COMMANDS: "true", FILES_CODEX: GOOD, FILES_CLAUDE: BAD });
  mkdirSync(join(s.work, "test"));
  writeFileSync(join(s.work, "add.mjs"), "export const add = (a, b) => a - b;\n");
  writeFileSync(join(s.work, "test", "add.mjs"), 'import { add } from "../add.mjs"; if (add(1, 2) !== 3) { console.log("wrong sum"); process.exit(1); }\n');
  git(s.work, "init", "-q"); git(s.work, "add", "-A"); git(s.work, "commit", "-qm", "x");
  s.n = () => readFileSync(s.calls, "utf8").split("\n").filter(Boolean).length;
  // The approval needs a terminal. The first "y" of a run stands for it here.
  s.approve = () => assert.equal(spawnSync(process.execPath, ["--input-type=module", "-e", `const b = await import(${JSON.stringify(new URL("../src/bench.mjs", import.meta.url).href)}); for (const t of b.listTasks().tasks) if (t.test) b.approve(t);`], { env: s.env }).status, 0);
  s.bench = (input, ...a) => a[0] === "run" && input.startsWith("y\n") && s.approve() || spawnSync(process.execPath, [BIN, "bench", ...a], { env: s.env, cwd: s.work, encoding: "utf8", input });
  s.add = (...a) => { const r = s.bench("", "add", "--prompt", "Fix add", "--patch", ...a); assert.equal(r.status, 0, r.stderr); return r; };
  s.results = () => JSON.parse(cli(s.env, "bench", "results", "--json").stdout).results;
  return s;
}

test("bench: the test command decides, and the starting code is kept", () => {
  const s = lab();
  s.add("--name", "sum", "--test", TEST, "--protect", "test");
  writeFileSync(join(s.work, "add.mjs"), "later work\n");
  const r = s.bench("y\ny\n", "run", "sum");
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Codex +PASS, by test/);
  assert.match(r.stdout, /Claude +FAIL, by test[\s\S]*wrong sum/);
  assert.match(r.stdout, /Calls on your quota: 2 /);
  assert.equal(readFileSync(join(s.work, "add.mjs"), "utf8"), "later work\n");
  assert.deepEqual(s.results().map((x) => [x.agent, x.pass, x.kind]).sort(), [["claude", false, "fix"], ["codex", true, "fix"]]);
  assert.ok(!readdirSync(join(s.state, "worktrees")).length, "the copies are removed");
  assert.equal(git(s.work, "worktree", "list").split("\n").length, 1);
});

test("bench: a command runs only when the setting is on and the user said yes to this exact one", () => {
  const s = lab();
  s.add("--name", "sum", "--test", TEST);
  assert.match(cli({ ...s.env, BRIGHELLA_BENCH_COMMANDS: "false" }, "bench", "run", "--yes").stdout, /bench_commands is off/);
  assert.match(s.bench("n\n", "run", "--yes").stdout, /approve it/);
  assert.equal(s.n(), 0, "no agent was called");
  assert.equal(s.bench("y\n", "run", "--yes").status, 0);
  assert.equal(s.n(), 2);
  assert.equal(s.bench("", "run", "--yes").status, 0, "not asked twice");
  const f = join(s.config, "bench", "sum.json");
  writeFileSync(f, readFileSync(f, "utf8").replace(TEST, "node evil.mjs"));
  assert.match(s.bench("", "run", "--yes").stdout, /new or has changed/);
  assert.equal(s.n(), 4);
  assert.deepEqual(s.results(), [], "results of another version of the task do not count");
});

test("bench: an agent that edits the tests does not pass", () => {
  const s = lab();
  s.env.FILES_CODEX = JSON.stringify({ "test/add.mjs": "", "test/extra.mjs": "" });
  s.add("--name", "sum", "--test", TEST, "--protect", "test");
  assert.match(s.bench("y\ny\n", "run", "--agents", "codex").stdout, /Codex +FAIL, by test/);
});

test("bench: a test that proves nothing, or does not start, costs no call", () => {
  const s = lab();
  s.add("--name", "always", "--test", "node -e 0");
  s.add("--name", "missing", "--test", "no-such-program-here");
  const r = s.bench("y\ny\ny\n", "run");
  assert.match(r.stderr + r.stdout, /already passes on the starting code/);
  assert.equal(s.n(), 0, r.stdout);
});

test("bench: a test that hangs is stopped, with its children", async () => {
  const s = lab();
  const pid = join(s.root, "pid.txt");
  writeFileSync(join(s.work, "test", "slow.mjs"), `import { spawn } from "node:child_process"; import { writeFileSync } from "node:fs"; import { add } from "../add.mjs"; if (add(1, 2) !== 3) process.exit(1);
const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]); writeFileSync(${JSON.stringify(pid)}, String(c.pid)); setTimeout(() => {}, 60000);`);
  s.add("--name", "slow", "--test", "node test/slow.mjs");
  const f = join(s.config, "bench", "slow.json");
  writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), test_timeout_s: 3 }));
  assert.match(s.bench("y\ny\n", "run", "--agents", "codex").stdout, /FAIL, by test[\s\S]*time limit/);
  await new Promise((r) => setTimeout(r, 500));
  assert.throws(() => process.kill(Number(readFileSync(pid, "utf8")), 0));
});

test("bench: criteria are checked by another agent, and what nobody checked does not count", () => {
  const s = lab();
  s.add("--name", "sum", "--expect", "add works");
  const r = s.bench("", "run", "--yes");
  assert.match(r.stdout, /Codex +PASS 1\/1, by Claude/);
  assert.match(r.stdout, /Claude +PASS 1\/1, by Codex/);
  assert.match(cli({ ...s.env, VERDICT: "hard to say" }, "bench", "run", "--yes").stdout, /Codex +NOT COUNTED 0\/1/);
  assert.match(cli({ ...s.env, VERDICT: "C1: FAIL - no" }, "bench", "run", "--yes").stdout, /Codex +FAIL 0\/1/);
});

test("bench: a quota error says nothing about an agent, changing nothing is a failure", () => {
  const s = lab();
  s.add("--name", "sum", "--test", TEST);
  Object.assign(s.env, { FAIL_CLAUDE: "429 Too Many Requests, try again in 2 hours", FILES_CODEX: "{}" });
  const r = s.bench("y\ny\n", "run");
  assert.match(r.stdout, /Claude +NOT COUNTED/);
  assert.match(r.stdout, /Codex +FAIL, by no change/);
  assert.deepEqual(s.results().map((x) => x.agent), ["codex"]);
});

test("bench add: from a job, with the code it started from; the cap and bad tasks are refused", async () => {
  const s = lab();
  const srv = server("ask_codex,ask_claude", s.env);
  let id;
  try { id = jobId((await srv.call("ask_codex", { prompt: "Fix add please", cwd: s.work, write: true, level: "quick" })).text); } finally { srv.kill(); }
  assert.match(readFileSync(join(s.work, "add.mjs"), "utf8"), /a \+ b/);
  const r = s.bench("", "add", id, "--name", "kept", "--test", TEST, "--protect", "test");
  assert.equal(r.status, 0, r.stderr);
  const t = JSON.parse(readFileSync(join(s.config, "bench", "kept.json"), "utf8"));
  assert.match(git(s.work, "show", `${t.commit}:add.mjs`), /a - b/, "the code before the fix");
  assert.match(s.bench("y\ny\n", "run").stdout, /Codex +PASS/);
  assert.match(cli({ ...s.env, BRIGHELLA_BENCH_MAX_CALLS: "1" }, "bench", "run", "--yes").stderr, /above bench_max_calls/);
  assert.match(s.bench("", "add", "--prompt", "x").stderr, /nothing says what a good result is/);
  assert.match(s.bench("", "add", "--prompt", "x", "--expect", "y", "--name", "../x").stderr, /task name/);
  assert.match(s.bench("", "add", "--prompt", "x", "--patch", "--test", "t", "--protect", "../x").stderr, /protect/);
  assert.equal(s.bench("", "remove", "kept").status, 0);
  assert.equal(git(s.work, "for-each-ref", "refs/brighella-bench"), "");
});

test("bench: a yes comes from a terminal only, never from an agent, and goes away with the task", () => {
  const s = lab();
  const add = () => s.add("--name", "sum", "--test", TEST, "--commit", "HEAD");
  add();
  const piped = spawnSync(process.execPath, [BIN, "bench", "run", "--yes"], { env: s.env, cwd: s.work, encoding: "utf8", input: "y\ny\n" });
  assert.match(piped.stdout, /run this in a terminal/);
  assert.match(spawnSync(process.execPath, [BIN, "bench", "run", "--yes"], { env: { ...s.env, BRIGHELLA_DEPTH: "1" }, cwd: s.work, encoding: "utf8", input: "y\n" }).stderr, /an agent cannot start a bench/);
  assert.ok(!existsSync(join(s.state, "bench", "approved.json")));
  assert.equal(s.bench("y\n", "run", "--yes", "--agents", "codex,codex").status, 0);
  assert.equal(s.n(), 1, "an agent named twice is called once");
  assert.equal(git(s.work, "for-each-ref", "refs/brighella/"), "", "no checkpoint is left behind");
  assert.equal(s.results().length, 1);
  assert.equal(s.bench("", "remove", "sum").status, 0);
  add();
  assert.deepEqual(s.results(), []);
  assert.match(cli(s.env, "bench", "run", "--yes").stdout, /not approved yet/);
});

test("bench: a test too slow on the starting code costs no call; its time limit is part of the task", () => {
  const s = lab();
  s.add("--name", "slow", "--test", "node -e \"setTimeout(() => {}, 60000)\"");
  const f = join(s.config, "bench", "slow.json"), set = (x) => writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), ...x }));
  set({ test_timeout_s: 1 });
  const r = s.bench("y\n", "run", "--yes");
  assert.match(r.stdout + r.stderr, /time limit on the starting code/);
  assert.equal(s.n(), 0);
  set({ test: TEST, test_timeout_s: 60 });
  s.bench("y\n", "run", "--yes", "--agents", "codex");
  assert.equal(s.results().length, 1);
  set({ test_timeout_s: 90 });
  assert.equal(s.results().length, 0);
});

test("bench: an unknown command is recognised on Windows, where it only answers 1", () => {
  assert.equal(unknownOnWindows("no-such-program-here --x", process.cwd(), "win32"), true);
  assert.equal(unknownOnWindows("echo hello", process.cwd(), "win32"), false);
  assert.equal(unknownOnWindows('"C:\\a b\\no-such.exe" y', process.cwd(), "win32"), true);
  assert.equal(unknownOnWindows(`"${process.execPath}" x.mjs`, process.cwd(), "win32"), false);
  assert.equal(unknownOnWindows("no-such-program-here", process.cwd(), "linux"), false);
});

test("bench: stopped during a check, it stops the checker and keeps no result", async () => {
  const s = lab();
  s.add("--name", "sum", "--expect", "add works");
  Object.assign(s.env, { CHECK_MS: "60000" });
  const p = spawn(process.execPath, [BIN, "bench", "run", "--yes", "--agents", "codex"], { env: s.env, stdio: "ignore" });
  const ended = new Promise((r) => p.on("close", r));
  const jobs = () => readdirSync(join(s.state, "jobs")).filter((f) => /^\w{8}\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(s.state, "jobs", f), "utf8")));
  for (let i = 0; i < 200 && !(existsSync(s.calls) && readFileSync(s.calls, "utf8").includes("check")); i++) await sleep(50);
  const t0 = Date.now();
  const srv = server("ask_codex,ask_claude", s.env);
  await srv.call("get_job", { job_id: jobs().find((j) => j.kind === "bench").id, cancel: true });
  srv.kill();
  await ended;
  assert.ok(Date.now() - t0 < 30_000);
  assert.deepEqual(s.results(), []);
});

test("the page's periods are whole days, or whole months", () => {
  const now = new Date(2026, 11, 28, 15, 30), from = (n) => new Date(now - pageDays(n, now) * 86_400_000);
  assert.deepEqual([7, 30, 365].map((n) => from(n).toDateString()), [new Date(2026, 11, 22), new Date(2026, 10, 29), new Date(2026, 0, 1)].map((d) => d.toDateString()));
  assert.ok(Math.abs(from(7) - new Date(2026, 11, 22)) < 1000);
});

test("the environment of a test command holds no key", () => {
  assert.deepEqual(testEnv({ PATH: "p", OPENAI_API_KEY: "x", GH_TOKEN: "x", DB_PASSWORD: "x", LANG: "fr" }), { PATH: "p", LANG: "fr" });
});

test("agents are compared only on the tasks they all did", () => {
  const r = (agent, task, pass) => ({ agent, task, pass, ms: 1 });
  const list = [..."abcd"].flatMap((t) => [r("codex", t, true), r("claude", t, t !== "a")]);
  assert.deepEqual(onCommonTasks(list, ["codex", "claude"]), { codex: { pass: 4, n: 4, ms: 1 }, claude: { pass: 3, n: 4, ms: 1 } });
  assert.deepEqual(Object.keys(onCommonTasks([...list, ...[..."xyz"].map((t) => r("gemini", t, true))], ["codex", "claude", "gemini"])).sort(), ["claude", "codex"]);
  assert.equal(onCommonTasks(list.filter((x) => x.agent === "codex"), ["codex", "claude"]), null);
  assert.equal(onCommonTasks(list.filter((x) => "ab".includes(x.task)), ["codex", "claude"]), null);
});

test("ask_auto: usual order without results, the best one with them, no agent known to be out of quota", async () => {
  const s = lab();
  Object.assign(s.env, { FILES_CODEX: BAD, FILES_CLAUDE: GOOD });
  const ask = async (tool, a, env = {}) => { const srv = server("ask_codex,ask_claude", s.env, env); try { return await srv.call(tool, { cwd: s.work, prompt: "x", level: "quick", kind: "fix", ...a }); } finally { srv.kill(); } };
  const first = await ask("ask_auto", {});
  assert.match(first.text, /Chosen: Codex \(not enough results yet/);
  assert.match((await ask("get_job", { job_id: jobId(first.text) })).text, /Chosen: Codex/, "still said later");
  for (const n of ["a", "b", "c"]) s.add("--name", n, "--test", TEST);
  assert.equal(s.bench("y\ny\ny\ny\n", "run").status, 0);
  assert.match((await ask("ask_auto", {})).text, /Chosen: Claude \(your fix bench tasks: Claude 3\/3, Codex 0\/3\)/);
  { // Gemini has no result: it takes over from the best one before Codex, which always fails.
    const srv = server("ask_codex,ask_claude,ask_gemini", { ...s.env, BRIGHELLA_GEMINI_BIN: sandbox().env.BRIGHELLA_GEMINI_BIN }, { FAIL_CLAUDE: "429 usage limit" });
    try { assert.match((await srv.call("ask_auto", { cwd: s.work, prompt: "x", level: "quick", kind: "fix" })).text, /this answer is from Gemini[\s\S]*too few results for Gemini\)\. Claude hit its quota: Gemini took over/); } finally { srv.kill(); }
  }
  await ask("ask_claude", {}); // its quota is back
  assert.match((await ask("ask_auto", { kind: "docs" })).text, /Chosen: Claude \(your bench tasks:/);
  const before = s.n();
  assert.match((await ask("ask_auto", { preview: true })).text, /Chosen: Claude[\s\S]*nothing was sent/);
  assert.equal(s.n(), before);
  assert.match((await ask("ask_swarm", { tasks: [{ agent: "auto", prompt: "x", cwd: s.work, level: "quick" }] })).text, /Task 1: Claude[\s\S]*Chosen: Claude/);
  // Claude runs out: Codex answers, and the next choice does not try Claude again.
  assert.match((await ask("ask_auto", {}, { FAIL_CLAUDE: "429 usage limit, try again in 2 hours" })).text, /this answer is from Codex/);
  assert.match((await ask("ask_auto", {})).text, /Chosen: Codex[\s\S]*Left out: Claude: its quota is used up until/);
  await ask("ask_codex", {}, { FAIL_CODEX: "429 usage limit" });
  assert.match((await ask("ask_auto", {})).text, /No agent can take this:[\s\S]*until about/);
  await ask("ask_claude", {}); // it works again: known at once
  assert.match((await ask("ask_auto", {})).text, /Chosen: Claude/);
  assert.ok((await ask("ask_auto", { kind: "nope" })).isError);
});
